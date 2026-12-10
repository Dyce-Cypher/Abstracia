// Foreground extraction for transparent images and subjects against a distinct
// background. This intentionally makes no semantic claims about the subject.
export function extractSilhouette(pixels, width, height) {
  const count = width * height;
  if (width < 4 || height < 4 || pixels.length !== count * 4) return null;
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const rgb = i => [pixels[i * 4], pixels[i * 4 + 1], pixels[i * 4 + 2]];
  let transparent = 0;
  for (let i = 0; i < count; i++) if (pixels[i * 4 + 3] < 128) transparent++;
  const hasAlpha = transparent / count > 0.015;
  let mask = new Uint8Array(count);
  let confidence = 1;

  if (hasAlpha) {
    for (let i = 0; i < count; i++) mask[i] = pixels[i * 4 + 3] >= 128 ? 1 : 0;
  } else {
    const border = [];
    for (let x = 0; x < width; x++) border.push(x, (height - 1) * width + x);
    for (let y = 1; y < height - 1; y++) border.push(y * width, y * width + width - 1);
    const bins = new Map();
    for (const i of border) {
      const color = rgb(i);
      const key = color.map(c => c >> 5).join(',');
      const group = bins.get(key) || { sum: [0, 0, 0], count: 0 };
      group.count++;
      group.sum = group.sum.map((n, j) => n + color[j]);
      bins.set(key, group);
    }
    const ranked = [...bins.values()].sort((a, b) => b.count - a.count);
    // A highly varied border is usually a scene, not an isolated silhouette.
    const consensus = ranked.slice(0, 4).reduce((n, g) => n + g.count, 0) / border.length;
    if (consensus < 0.45) return null;
    const background = ranked.slice(0, 4).filter(g => g.count >= ranked[0].count * 0.12).map(g => g.sum.map(n => n / g.count));
    const noise = border.reduce((n, i) => n + Math.min(...background.map(c => distance(rgb(i), c))), 0) / border.length;
    const threshold = Math.max(30, Math.min(64, 22 + noise * 1.8));
    let contrast = 0, foreground = 0;
    for (let y = 0; y < height; y++) {
      const left = rgb(y * width), right = rgb(y * width + width - 1);
      const useRow = distance(left, right) < 55;
      for (let x = 0; x < width; x++) {
        const i = y * width + x, color = rgb(i);
        let difference = Math.min(...background.map(c => distance(color, c)));
        if (useRow) {
          const rowColor = left.map((n, j) => n + (right[j] - n) * x / (width - 1));
          difference = Math.min(difference, distance(color, rowColor));
        }
        if (difference > threshold) { mask[i] = 1; contrast += difference; foreground++; }
      }
    }
    if (!foreground) return null;
    confidence = Math.min(1, consensus * 0.55 + contrast / foreground / 160 * 0.45);
    if (confidence < 0.5) return null;
  }

  // One light majority pass removes noise while retaining holes and limbs.
  const clean = mask.slice();
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const i = y * width + x;
    let neighbors = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) neighbors += mask[i + dy * width + dx];
    clean[i] = mask[i] ? Number(neighbors >= 3) : Number(neighbors >= 7);
  }
  mask = clean;
  const visited = new Uint8Array(count), components = [];
  for (let start = 0; start < count; start++) {
    if (!mask[start] || visited[start]) continue;
    const component = [start]; visited[start] = 1;
    for (let q = 0; q < component.length; q++) {
      const i = component[q], x = i % width, y = Math.floor(i / width);
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const n = ny * width + nx;
        if (mask[n] && !visited[n]) { visited[n] = 1; component.push(n); }
      }
    }
    components.push(component);
  }
  components.sort((a, b) => b.length - a.length);
  if (!components.length) return null;
  const minimum = Math.max(8, count * 0.002, components[0].length * 0.035);
  mask.fill(0);
  let area = 0, minX = width, minY = height, maxX = 0, maxY = 0;
  for (const component of components.slice(0, 8)) {
    if (component.length < minimum) continue;
    for (const i of component) {
      mask[i] = 1; area++;
      const x = i % width, y = Math.floor(i / width);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  const coverage = area / count;
  if (coverage < 0.015 || coverage > (hasAlpha ? 0.985 : 0.82) || maxX - minX < 3 || maxY - minY < 3) return null;
  const cropWidth = maxX - minX + 3, cropHeight = maxY - minY + 3;
  const cropped = new Uint8Array(cropWidth * cropHeight);
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
    cropped[(y - minY + 1) * cropWidth + x - minX + 1] = mask[y * width + x];
  }
  return { mask: cropped, width: cropWidth, height: cropHeight, confidence, coverage, method: hasAlpha ? 'alpha' : 'contrast' };
}

// Two-pass chamfer distance. Interior distance supplies local volume: broad
// parts become thick, while narrow features such as limbs stay slender.
export function interiorDistance(mask, width, height) {
  const field = Float32Array.from(mask, filled => filled ? width + height : 0);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    if (!mask[i]) continue;
    field[i] = Math.min(field[i], x ? field[i - 1] + 1 : 1, y ? field[i - width] + 1 : 1,
      x && y ? field[i - width - 1] + Math.SQRT2 : Infinity, x < width - 1 && y ? field[i - width + 1] + Math.SQRT2 : Infinity);
  }
  for (let y = height - 1; y >= 0; y--) for (let x = width - 1; x >= 0; x--) {
    const i = y * width + x;
    if (!mask[i]) continue;
    field[i] = Math.min(field[i], x < width - 1 ? field[i + 1] + 1 : 1, y < height - 1 ? field[i + width] + 1 : 1,
      x < width - 1 && y < height - 1 ? field[i + width + 1] + Math.SQRT2 : Infinity, x && y < height - 1 ? field[i + width - 1] + Math.SQRT2 : Infinity);
  }
  return field;
}
