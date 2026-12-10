import test from 'node:test';
import assert from 'node:assert/strict';
import { diameterFromBytes, imageSeed, extractPalette, createSculpture, createGradientTexture, disposeSculpture, DEFAULT_SETTINGS } from '../generator.js';
import { extractSilhouette, interiorDistance } from '../silhouette.js';

const palette = [{ hex: '#ff0000', weight: 0.6 }, { hex: '#0000ff', weight: 0.4 }];
const source = { seed: 1234567, bytes: 987654, width: 1200, height: 800, palette };
const dispose = disposeSculpture;

test('model diameter strictly increases with byte size across the supported range', () => {
  const bytes = [0, 1, 1024, 4096, 65536, 1000000, 25000000];
  for (let i = 1; i < bytes.length; i++) assert.ok(diameterFromBytes(bytes[i]) > diameterFromBytes(bytes[i - 1]));
});

test('fingerprint is repeatable and changes with image bytes, embedded data, or dimensions', () => {
  const bytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);
  const a = imageSeed(bytes, 1200, 800);
  assert.equal(a, imageSeed(bytes.slice(), 1200, 800));
  assert.notEqual(a, imageSeed(new Uint8Array([...bytes, 5]), 1200, 800));
  assert.notEqual(a, imageSeed(bytes, 800, 1200));
});

test('dominant colors are ranked by frequency, with transparent pixels excluded', () => {
  const pixels = new Uint8ClampedArray([255,0,0,255, 254,1,0,255, 255,0,0,255, 0,0,255,255, 0,255,0,0]);
  const result = extractPalette(pixels);
  assert.equal(result.length, 2);
  assert.deepEqual(result[0].rgb, [255, 0, 0]);
  assert.equal(result[0].weight, 0.75);
  assert.equal(result[1].hex, '#0000ff');
  assert.equal(result[1].weight, 0.25);
  assert.throws(() => extractPalette(new Uint8ClampedArray([255,0,0,0])), /transparent/);
});

test('same image and settings recreate geometry and colors; variations produce new geometry', () => {
  const a = createSculpture(source), b = createSculpture(source), c = createSculpture(source, DEFAULT_SETTINGS, 1);
  assert.deepEqual(a.mesh.geometry.attributes.position.array, b.mesh.geometry.attributes.position.array);
  assert.deepEqual(a.mesh.material.map.image.data, b.mesh.material.map.image.data);
  assert.equal(a.mesh.geometry.attributes.color, undefined);
  assert.notDeepEqual(a.mesh.geometry.attributes.position.array, c.mesh.geometry.attributes.position.array);
  [a, b, c].forEach(dispose);
});

test('byte size controls actual mesh diameter regardless of seed, detail, and distortion', () => {
  for (const seed of [0, 1, 7, 345, 54321, 1234567]) {
    for (const settings of [{ detail: 0, distortion: 0 }, { detail: 100, distortion: 100 }]) {
      const result = createSculpture({ ...source, seed }, settings, 0);
      assert.ok(Math.abs(result.mesh.geometry.boundingSphere.radius * 2 - diameterFromBytes(source.bytes)) < 0.00001);
      assert.ok(result.mesh.geometry.attributes.position.array.every(Number.isFinite));
      dispose(result);
    }
  }
});

test('detail increases mesh resolution and exports carry the reproducible recipe', () => {
  const low = createSculpture(source, { detail: 0, distortion: 45 });
  const high = createSculpture(source, { detail: 100, distortion: 45 });
  assert.ok(high.faces > low.faces);
  assert.equal(high.mesh.userData.seed, source.seed);
  assert.equal(high.mesh.userData.sourceBytes, source.bytes);
  assert.deepEqual(high.mesh.userData.palette, ['#ff0000', '#0000ff']);
  dispose(low); dispose(high);
});

function fixture(width, height, subject, transparent = false) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    pixels.set(subject(x, y) ? [30, 60, 130, 255] : [240, 240, 240, transparent ? 0 : 255], (y * width + x) * 4);
  }
  return pixels;
}

test('foreground extraction preserves a person outline on opaque and transparent backgrounds', () => {
  const person = (x, y) => Math.hypot(x - 32, y - 12) < 7 ||
    (x >= 29 && x <= 35 && y > 15 && y < 29) ||
    (x >= 23 && x <= 41 && y >= 23 && y <= 47) ||
    (x >= 12 && x <= 52 && y >= 26 && y <= 32) ||
    (y >= 44 && y < 77 && ((x >= 23 && x <= 29) || (x >= 35 && x <= 41)));
  for (const alpha of [true, false]) {
    const result = extractSilhouette(fixture(64, 84, person, alpha), 64, 84);
    assert.ok(result);
    assert.equal(result.method, alpha ? 'alpha' : 'contrast');
    assert.ok(result.height > result.width);
    // Background gap between legs remains open.
    const y = result.height - 7, x = Math.floor(result.width / 2);
    assert.equal(result.mask[y * result.width + x], 0);
  }
});

test('silhouette extraction retains internal holes and rejects an uninformative image', () => {
  const ring = (x, y) => { const d = Math.hypot(x - 24, y - 24); return d < 18 && d > 8; };
  const silhouette = extractSilhouette(fixture(48, 48, ring), 48, 48);
  assert.ok(silhouette);
  assert.equal(silhouette.mask[Math.floor(silhouette.height / 2) * silhouette.width + Math.floor(silhouette.width / 2)], 0);
  assert.equal(extractSilhouette(fixture(48, 48, () => false), 48, 48), null);
  assert.equal(extractSilhouette(fixture(48, 48, () => true), 48, 48), null);
});

test('interior distance gives broad parts more depth than narrow edges', () => {
  const mask = Uint8Array.from({ length: 81 }, (_, i) => i % 9 > 0 && i % 9 < 8 && i > 8 && i < 72 ? 1 : 0);
  const distance = interiorDistance(mask, 9, 9);
  assert.equal(distance[0], 0);
  assert.equal(distance[10], 1);
  assert.ok(distance[40] > distance[10]);
});

test('silhouette geometry is closed, retains its hole, and obeys byte scale', () => {
  const ring = (x, y) => { const d = Math.hypot(x - 24, y - 24); return d < 18 && d > 8; };
  const silhouette = extractSilhouette(fixture(48, 48, ring), 48, 48);
  const model = createSculpture({ ...source, silhouette }, { detail: 25, distortion: 0 });
  assert.equal(model.mesh.userData.shapeMode, 'silhouette');
  assert.ok(Math.abs(model.mesh.geometry.boundingSphere.radius * 2 - diameterFromBytes(source.bytes)) < 1e-5);
  const geometry = model.mesh.geometry, indices = geometry.index.array, edges = new Map();
  for (let i = 0; i < indices.length; i += 3) {
    for (const [a, b] of [[indices[i], indices[i + 1]], [indices[i + 1], indices[i + 2]], [indices[i + 2], indices[i]]]) {
      const key = a < b ? a + ',' + b : b + ',' + a;
      edges.set(key, (edges.get(key) || 0) + 1);
    }
  }
  assert.ok([...edges.values()].every(count => count === 2), 'every edge belongs to two triangles');
  const p = geometry.attributes.position;
  // No front/back surface bridges the central opening.
  for (let i = 0; i < p.count; i++) assert.ok(Math.hypot(p.getX(i), p.getY(i)) > model.diameter * 0.13);
  assert.ok(geometry.attributes.normal.array.every(Number.isFinite));
  dispose(model);
});

test('gradient texture interpolates colors without vertex colors and handles single-color images', () => {
  const texture = createGradientTexture([{ hex: '#ff0000' }, { hex: '#0000ff' }]);
  const data = texture.image.data, middle = 256 * 4;
  assert.deepEqual([...data.slice(0, 4)], [255, 0, 0, 255]);
  assert.deepEqual([...data.slice(-4)], [0, 0, 255, 255]);
  assert.ok(data[middle] > 100 && data[middle + 2] > 100);
  const one = createGradientTexture([{ hex: '#123456' }]);
  assert.deepEqual([...one.image.data.slice(0, 4)], [18, 52, 86, 255]);
  assert.deepEqual([...one.image.data.slice(-4)], [18, 52, 86, 255]);
  texture.dispose(); one.dispose();
});

test('silhouette variations are repeatable and retain their extracted proportions', () => {
  const silhouette = extractSilhouette(fixture(40, 80, (x, y) => x > 12 && x < 27 && y > 8 && y < 72), 40, 80);
  const a = createSculpture({ ...source, silhouette });
  const b = createSculpture({ ...source, silhouette });
  const c = createSculpture({ ...source, silhouette }, DEFAULT_SETTINGS, 1);
  assert.deepEqual(a.mesh.geometry.attributes.position.array, b.mesh.geometry.attributes.position.array);
  assert.notDeepEqual(a.mesh.geometry.attributes.position.array, c.mesh.geometry.attributes.position.array);
  const bounds = a.mesh.geometry.boundingBox;
  assert.ok((bounds.max.y - bounds.min.y) / (bounds.max.x - bounds.min.x) > 3.5);
  [a, b, c].forEach(dispose);
});
