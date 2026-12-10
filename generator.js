import * as THREE from './vendor/three.module.js';
import { interiorDistance } from './silhouette.js';

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const DEFAULT_SETTINGS = Object.freeze({ detail: 60, distortion: 25 });

// A monotonic logarithmic mapping preserves byte-size differences without
// making a large photograph thousands of times larger than a small icon.
export function diameterFromBytes(bytes) {
  return 0.8 + 0.45 * Math.log2(1 + Math.max(0, bytes) / 4096);
}

export function hashBytes(bytes, initial = 0x811c9dc5) {
  let hash = initial >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    hash = Math.imul(hash ^ bytes[i], 0x01000193);
  }
  return hash >>> 0;
}

export function imageSeed(bytes, width, height) {
  const dimensions = new Uint8Array(8);
  const view = new DataView(dimensions.buffer);
  view.setUint32(0, width, true);
  view.setUint32(4, height, true);
  return hashBytes(dimensions, hashBytes(bytes));
}

export function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Quantize into 32-value RGB bins, then merge nearby bins. Counting groups
// avoids having JPEG noise consume every entry with almost identical colors.
export function extractPalette(pixels, limit = 5) {
  const buckets = new Map();
  let total = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3] / 255;
    if (alpha < 0.1) continue;
    const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
    const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
    const bucket = buckets.get(key) || { r: 0, g: 0, b: 0, count: 0 };
    bucket.r += r * alpha;
    bucket.g += g * alpha;
    bucket.b += b * alpha;
    bucket.count += alpha;
    total += alpha;
    buckets.set(key, bucket);
  }
  if (!total) throw new Error('This image is fully transparent. Choose an image with visible pixels.');

  const groups = [];
  const ranked = [...buckets.values()].sort((a, b) => b.count - a.count);
  for (const bucket of ranked) {
    const rgb = [bucket.r, bucket.g, bucket.b].map(n => n / bucket.count);
    const close = groups.find(g => Math.hypot(...rgb.map((n, i) => n - g.rgb[i])) < 48);
    if (close) {
      const count = close.count + bucket.count;
      close.rgb = close.rgb.map((n, i) => (n * close.count + rgb[i] * bucket.count) / count);
      close.count = count;
    } else {
      groups.push({ rgb, count: bucket.count });
    }
  }
  return groups.sort((a, b) => b.count - a.count).slice(0, limit).map(group => {
    const rgb = group.rgb.map(Math.round);
    return { rgb, hex: '#' + rgb.map(n => n.toString(16).padStart(2, '0')).join(''), weight: group.count / total };
  });
}

export function createGradientTexture(palette) {
  const colors = palette.map(p => new THREE.Color(p.hex));
  const size = 512, data = new Uint8Array(size * 4);
  const color = new THREE.Color();
  for (let i = 0; i < size; i++) {
    const position = i / (size - 1) * (colors.length - 1);
    const a = Math.floor(position), b = Math.min(a + 1, colors.length - 1);
    color.copy(colors[a]).lerp(colors[b], position - a).convertLinearToSRGB();
    data.set([Math.round(color.r * 255), Math.round(color.g * 255), Math.round(color.b * 255), 255], i * 4);
  }
  const texture = new THREE.DataTexture(data, size, 1, THREE.RGBAFormat);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  texture.name = 'Image palette gradient';
  return texture;
}

export function createSilhouetteGeometry(silhouette, detail, depth) {
  const resolution = 96 + Math.round(detail * 96);
  const scale = resolution / Math.max(silhouette.width, silhouette.height);
  const width = Math.max(4, Math.round(silhouette.width * scale));
  const height = Math.max(4, Math.round(silhouette.height * scale));
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const sx = Math.min(silhouette.width - 1, Math.floor((x + 0.5) * silhouette.width / width));
    const sy = Math.min(silhouette.height - 1, Math.floor((y + 0.5) * silhouette.height / height));
    mask[y * width + x] = silhouette.mask[sy * silhouette.width + sx];
  }
  const field = interiorDistance(mask, width, height);
  const maxDistance = field.reduce((n, d) => Math.max(n, d), 1);
  const vertices = [], indices = [], corners = new Map();
  const unit = 2 / Math.max(width, height);
  const filled = (x, y) => x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x];
  const corner = (x, y) => {
    const key = y * (width + 1) + x;
    if (corners.has(key)) return corners.get(key);
    let distance = 0;
    for (const [cx, cy] of [[x - 1, y - 1], [x, y - 1], [x - 1, y], [x, y]]) {
      if (filled(cx, cy)) distance += field[cy * width + cx] / 4;
    }
    const z = 0.012 + Math.sqrt(distance / maxDistance) * depth;
    const front = vertices.length / 3;
    vertices.push((x - width / 2) * unit, (height / 2 - y) * unit, z,
      (x - width / 2) * unit, (height / 2 - y) * unit, -z);
    corners.set(key, front);
    return front;
  };
  const side = (a, b) => indices.push(a, b, b + 1, a, b + 1, a + 1);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!filled(x, y)) continue;
    const a = corner(x, y), b = corner(x + 1, y), c = corner(x + 1, y + 1), d = corner(x, y + 1);
    indices.push(a, d, c, a, c, b, a + 1, c + 1, d + 1, a + 1, b + 1, c + 1);
    if (!filled(x, y - 1)) side(a, b);
    if (!filled(x + 1, y)) side(b, c);
    if (!filled(x, y + 1)) side(c, d);
    if (!filled(x - 1, y)) side(d, a);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  // Relax the sampling grid without closing holes or joining separate parts.
  // Paired positive/negative steps soften stair-stepped edges with little shrinkage.
  const neighbors = Array.from({ length: vertices.length / 3 }, () => new Set());
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = indices.slice(i, i + 3);
    neighbors[a].add(b).add(c); neighbors[b].add(a).add(c); neighbors[c].add(a).add(b);
  }
  const positions = geometry.attributes.position.array;
  const next = new Float32Array(positions.length);
  for (let pass = 0; pass < 8; pass++) {
    const amount = pass % 2 ? -0.47 : 0.45;
    for (let i = 0; i < neighbors.length; i++) {
      for (let axis = 0; axis < 3; axis++) {
        let mean = 0;
        for (const neighbor of neighbors[i]) mean += positions[neighbor * 3 + axis];
        mean /= neighbors[i].size;
        next[i * 3 + axis] = positions[i * 3 + axis] + (mean - positions[i * 3 + axis]) * amount;
      }
    }
    positions.set(next);
  }
  return geometry;
}

export function disposeSculpture(sculpture) {
  sculpture.mesh.geometry.dispose();
  sculpture.mesh.material.map?.dispose();
  sculpture.mesh.material.dispose();
}

export function createSculpture(source, settings = DEFAULT_SETTINGS, variation = 0) {
  const random = seededRandom((source.seed + Math.imul(variation, 0x9e3779b9)) >>> 0);
  const kind = Math.floor(random() * 4);
  const detail = Math.max(0, Math.min(100, settings.detail)) / 100;
  const distortion = Math.max(0, Math.min(100, settings.distortion)) / 100;
  const segments = 32 + Math.round(detail * 64);
  const radial = 10 + Math.round(detail * 18);
  const phase = random() * Math.PI * 2;
  const folds = 2 + Math.floor(random() * 5);
  const twist = (random() - 0.5) * 2.6;
  const stretch = [0.8 + random() * 0.5, 0.95 + random() * 0.55, 0.8 + random() * 0.4];
  const silhouette = source.silhouette;
  let geometry;
  if (silhouette) geometry = createSilhouetteGeometry(silhouette, detail, 0.2 + random() * 0.15);
  else if (kind === 0) geometry = new THREE.TorusGeometry(1, 0.37 + random() * 0.15, radial, segments);
  else if (kind === 1) geometry = new THREE.TorusKnotGeometry(0.85, 0.23 + random() * 0.09, segments * 2, radial, 2, 3 + Math.floor(random() * 2));
  else if (kind === 2) geometry = new THREE.SphereGeometry(1, Math.round(segments / 1.5), radial * 2);
  else geometry = new THREE.TorusGeometry(1, 0.6, radial, segments, Math.PI * 2);

  const positions = geometry.attributes.position;
  for (let i = 0; i < positions.count; i++) {
    let x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i);
    if (silhouette) {
      // Keep the frontal outline legible. Data adds modest folds and depth.
      const warp = Math.sin(y * folds + phase) * distortion * 0.035;
      positions.setXYZ(i, x * (1 + warp), y, z * (1 + Math.sin(x * 4 + phase) * distortion * 0.3) + Math.sin(y * 3 + phase) * distortion * 0.05);
      continue;
    }
    const angle = Math.atan2(y, x);
    const wave = Math.sin(angle * folds + phase) * Math.cos(z * 2.5 + phase);
    const ripple = Math.sin(x * 4 + phase) * Math.sin(y * 3 - phase) * Math.cos(z * 3);
    const amount = 1 + distortion * (0.24 * wave + 0.14 * ripple);
    x *= amount * stretch[0];
    y *= amount * stretch[1];
    z = z * amount * stretch[2] + Math.sin(angle * folds + phase) * distortion * 0.2;
    const turn = y * twist * distortion;
    positions.setXYZ(i, x * Math.cos(turn) - z * Math.sin(turn), y, x * Math.sin(turn) + z * Math.cos(turn));
  }
  if (!silhouette) {
    geometry.rotateX(-0.25 + random() * 0.5);
    geometry.rotateY(-0.45 + random() * 0.9);
    geometry.rotateZ(-0.35 + random() * 0.7);
  }
  geometry.center();
  geometry.computeBoundingSphere();
  const diameter = diameterFromBytes(source.bytes);
  const normalize = diameter / (geometry.boundingSphere.radius * 2);
  geometry.scale(normalize, normalize, normalize);

  // UVs sample a continuous, filtered gradient texture. No vertex colors.
  const position = geometry.attributes.position;
  geometry.computeBoundingBox();
  const bounds = geometry.boundingBox;
  const uv = new Float32Array(position.count * 2);
  for (let i = 0; i < position.count; i++) {
    const y = (position.getY(i) - bounds.min.y) / Math.max(0.001, bounds.max.y - bounds.min.y);
    const x = (position.getX(i) - bounds.min.x) / Math.max(0.001, bounds.max.x - bounds.min.x);
    uv[i * 2] = THREE.MathUtils.clamp(y * 0.84 + x * 0.16, 0, 1);
    uv[i * 2 + 1] = 0.5;
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  const material = new THREE.MeshStandardMaterial({ map: createGradientTexture(source.palette), roughness: 0.48, metalness: 0.06 });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'Abstracia sculpture';
  mesh.userData = { generator: 'Abstracia v2', seed: source.seed, sourceBytes: source.bytes, width: source.width, height: source.height, diameter, variation, settings: { ...settings }, palette: source.palette.map(p => p.hex), colorMode: 'gradient-texture', shapeMode: silhouette ? 'silhouette' : 'abstract', silhouetteMethod: silhouette?.method || null };
  return { mesh, diameter, faces: geometry.index.count / 3, name: silhouette ? 'Silhouette' : 'Abstract' };
}
