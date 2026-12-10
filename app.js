import * as THREE from './vendor/three.module.js';
import { OrbitControls } from './vendor/OrbitControls.js';
import { MAX_FILE_BYTES, DEFAULT_SETTINGS, diameterFromBytes, imageSeed, extractPalette, createSculpture, disposeSculpture } from './generator.js';
import { extractSilhouette } from './silhouette.js';

const $ = id => document.getElementById(id);
const viewer = $('viewer');
const canvas = $('scene');
const settings = { ...DEFAULT_SETTINGS };
let source, sculpture, previewUrl, variation = 0, loading = false, toastTimer;
let renderer, controls, camera, scene, grid, floor;
let needsRender = true;

// Retire the previous experiment's records without touching unrelated storage.
try {
  localStorage.removeItem('visions-abstracia-landmarks');
  sessionStorage.removeItem('visions-abstracia-wiped-once');
} catch { /* Storage can be disabled; this studio does not need it. */ }

function notify(message) {
  $('toast').textContent = message;
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), 3200);
}

function toggle(button, enabled) {
  button.classList.toggle('active', enabled);
  button.setAttribute('aria-pressed', String(enabled));
}

function showViewportError(message) {
  $('viewer-error').hidden = false;
  $('viewer-error-message').textContent = message;
  $('form-name').textContent = 'Viewer unavailable';
  $('export-button').disabled = true;
}

function initializeViewer() {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(38, 1, 0.01, 200);
  camera.position.set(0.7, 0.55, 6.4);
  controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.075;
  controls.autoRotateSpeed = 0.7;
  controls.maxPolarAngle = Math.PI * 0.94;
  controls.addEventListener('change', () => { needsRender = true; });

  scene.add(new THREE.HemisphereLight(0xf2f5dc, 0x51563d, 2));
  const key = new THREE.DirectionalLight(0xfff3dc, 2.5);
  key.position.set(-3, 6, 5);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xdce5ff, 1.3);
  fill.position.set(4, 2, 1);
  scene.add(fill);
  const rim = new THREE.DirectionalLight(0xd4ed81, 2);
  rim.position.set(1, 3, -4);
  scene.add(rim);
  grid = new THREE.GridHelper(40, 80, 0x687c4e, 0x47523c);
  grid.material.transparent = true;
  grid.material.opacity = 0.17;
  scene.add(grid);

  // A procedural soft grounding shadow avoids any external image dependency.
  const shadowCanvas = document.createElement('canvas');
  shadowCanvas.width = shadowCanvas.height = 128;
  const ctx = shadowCanvas.getContext('2d');
  const gradient = ctx.createRadialGradient(64, 64, 2, 64, 64, 64);
  gradient.addColorStop(0, '#080c07a0');
  gradient.addColorStop(0.5, '#080c0755');
  gradient.addColorStop(1, '#080c0700');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(shadowCanvas), transparent: true, depthWrite: false }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);

  new ResizeObserver(() => {
    const { width, height } = viewer.getBoundingClientRect();
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    if (sculpture) fitView();
    needsRender = true;
  }).observe(viewer);
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    showViewportError('The graphics context was interrupted. Reload to restore the 3D viewer.');
  });
  canvas.addEventListener('keydown', event => {
    if (!sculpture) return;
    const offset = camera.position.clone().sub(controls.target);
    const spherical = new THREE.Spherical().setFromVector3(offset);
    if (event.key === 'ArrowLeft') spherical.theta -= 0.12;
    else if (event.key === 'ArrowRight') spherical.theta += 0.12;
    else if (event.key === 'ArrowUp') spherical.phi = Math.max(0.1, spherical.phi - 0.12);
    else if (event.key === 'ArrowDown') spherical.phi = Math.min(Math.PI * 0.94, spherical.phi + 0.12);
    else if (event.key === '+' || event.key === '=') spherical.radius = Math.max(controls.minDistance, spherical.radius * 0.9);
    else if (event.key === '-') spherical.radius = Math.min(controls.maxDistance, spherical.radius * 1.1);
    else if (event.key.toLowerCase() === 'r') { fitView(); event.preventDefault(); return; }
    else return;
    event.preventDefault();
    camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(spherical));
    controls.update();
    needsRender = true;
  });
  const clock = new THREE.Clock();
  renderer.setAnimationLoop(() => {
    const delta = Math.min(clock.getDelta(), 0.1);
    controls.update(delta);
    if (needsRender || controls.autoRotate) {
      renderer.render(scene, camera);
      drawAxes();
      needsRender = false;
    }
  });
}

function drawAxes() {
  const ctx = $('axis').getContext('2d');
  ctx.clearRect(0, 0, 160, 160);
  const rotation = camera.quaternion.clone().invert();
  const axes = [
    { v: new THREE.Vector3(1, 0, 0), color: '#d69b89', label: 'X' },
    { v: new THREE.Vector3(0, 1, 0), color: '#d4ed81', label: 'Y' },
    { v: new THREE.Vector3(0, 0, 1), color: '#a9b7df', label: 'Z' }
  ].map(a => ({ ...a, v: a.v.applyQuaternion(rotation) })).sort((a, b) => a.v.z - b.v.z);
  for (const axis of axes) {
    const x = 80 + axis.v.x * 48, y = 80 - axis.v.y * 48;
    ctx.beginPath(); ctx.moveTo(80, 80); ctx.lineTo(x, y);
    ctx.strokeStyle = axis.color; ctx.lineWidth = 2; ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y, 12, 0, Math.PI * 2); ctx.fillStyle = '#242d1e'; ctx.fill();
    ctx.fillStyle = axis.color; ctx.font = '19px monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(axis.label, x, y + 1);
  }
}

function fitView() {
  if (!sculpture || !controls) return;
  const radius = sculpture.diameter / 2;
  const vFov = THREE.MathUtils.degToRad(camera.fov);
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * camera.aspect);
  const distance = radius / Math.sin(Math.min(vFov, hFov) / 2) * 1.35;
  controls.target.set(0, 0, 0);
  camera.position.set(distance * 0.12, distance * 0.16, distance);
  camera.position.add(controls.target);
  controls.minDistance = radius * 1.25;
  controls.maxDistance = radius * 18;
  camera.near = Math.max(0.001, radius / 100);
  camera.far = radius * 100;
  camera.updateProjectionMatrix();
  controls.update();
  needsRender = true;
}

function regenerate(refit = false) {
  if (!source || !renderer) return;
  const next = createSculpture({ ...source, silhouette: $('silhouette-toggle').checked ? source.silhouette : null }, settings, variation);
  next.mesh.material.wireframe = $('wireframe-button').getAttribute('aria-pressed') === 'true';
  if (sculpture) {
    scene.remove(sculpture.mesh);
    disposeSculpture(sculpture);
  }
  sculpture = next;
  scene.add(sculpture.mesh);
  grid.position.y = sculpture.mesh.geometry.boundingBox.min.y - next.diameter * 0.14;
  floor.position.y = grid.position.y + 0.001;
  floor.scale.set(next.diameter * 1.55, next.diameter * 1.55, 1);
  $('form-name').textContent = next.name;
  $('face-count').textContent = next.faces.toLocaleString();
  $('variant-label').textContent = 'Variation ' + (variation + 1);
  $('model-scale').textContent = next.diameter.toFixed(3) + ' units';
  if (refit) fitView();
  needsRender = true;
}

function prettyBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function displaySource() {
  $('model-scale').textContent = diameterFromBytes(source.bytes).toFixed(3) + ' units';
  $('file-size').textContent = prettyBytes(source.bytes);
  $('file-size').title = source.bytes.toLocaleString() + ' bytes';
  $('dimensions').textContent = source.width + ' × ' + source.height;
  $('seed-value').textContent = source.seed.toString(16).padStart(8, '0').toUpperCase();
  $('source-card').hidden = false;
  $('source-preview').src = previewUrl;
  $('source-name').textContent = source.name;
  $('source-name').title = source.name;
  const colors = source.palette.map(color => color.hex);
  $('palette').style.background = colors.length === 1 ? colors[0] : 'linear-gradient(90deg, ' + colors.join(', ') + ')';
  $('palette').title = colors.join(' · ');
  $('palette').setAttribute('aria-label', 'Palette gradient: ' + colors.join(', '));
  $('silhouette-toggle').checked = Boolean(source.silhouette);
  $('silhouette-status').textContent = source.silhouette ? '' : 'Not found';
  $('silhouette-status').title = 'Clear backgrounds or transparent images work best.';
}

function setLoading(value) {
  loading = value;
  $('processing').hidden = !value;
  for (const id of ['sample-button', 'image-input', 'replace-image', 'variation-button', 'reset-settings', 'complexity', 'distortion', 'export-button', 'silhouette-toggle']) {
    $(id).disabled = value || (id === 'export-button' && !renderer) || (id === 'silhouette-toggle' && !source?.silhouette);
  }
  viewer.setAttribute('aria-busy', String(value));
}

async function decodeImage(file) {
  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    image.src = url;
    await image.decode();
    const width = image.naturalWidth, height = image.naturalHeight;
    if (!width || !height || width * height > 80_000_000) throw new Error('Choose an image with fewer than 80 million pixels.');
    const sample = document.createElement('canvas');
    const ratio = Math.min(1, 192 / Math.max(width, height));
    sample.width = Math.max(1, Math.round(width * ratio));
    sample.height = Math.max(1, Math.round(height * ratio));
    const context = sample.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0, sample.width, sample.height);
    const pixels = context.getImageData(0, 0, sample.width, sample.height).data;
    const palette = extractPalette(pixels);
    const silhouette = extractSilhouette(pixels, sample.width, sample.height);
    return { url, width, height, palette, silhouette };
  } catch (error) {
    URL.revokeObjectURL(url);
    if (error.message.includes('pixels') || error.message.includes('transparent')) throw error;
    throw new Error('This file couldn’t be read as an image. Try a JPG, PNG, or WEBP.');
  }
}

async function loadImage(file, sample = false) {
  if (!file || loading) return;
  $('upload-status').textContent = '';
  if (file.size > MAX_FILE_BYTES) { $('upload-status').textContent = 'This image is too large. Choose a file up to 25 MB.'; return; }
  if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') { $('upload-status').textContent = 'Choose a raster image such as JPG, PNG, or WEBP.'; return; }
  let decoded;
  setLoading(true);
  try {
    // Let the progress overlay paint before decoding and hashing.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const [image, buffer] = await Promise.all([decodeImage(file), file.arrayBuffer()]);
    decoded = image;
    const next = { name: file.name, bytes: file.size, width: image.width, height: image.height, type: (file.type.split('/')[1] || 'IMAGE').toUpperCase().replace('JPEG', 'JPG'), seed: imageSeed(new Uint8Array(buffer), image.width, image.height), palette: image.palette, silhouette: image.silhouette, sample };
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = image.url;
    source = next;
    variation = 0;
    resetSettings(false);
    displaySource();
    regenerate(true);
  } catch (error) {
    if (decoded) URL.revokeObjectURL(decoded.url);
    $('upload-status').textContent = error.message || 'Could not process this image. Try another file.';
  } finally {
    setLoading(false);
    $('image-input').value = '';
  }
}

// A real, locally generated PNG goes through the same pipeline as an upload.
async function loadSample() {
  if (loading) return;
  const sample = document.createElement('canvas');
  sample.width = 800; sample.height = 900;
  const ctx = sample.getContext('2d');
  ctx.fillStyle = '#ece8da'; ctx.fillRect(0, 0, 800, 900);
  const paint = ctx.createLinearGradient(150, 100, 620, 800);
  paint.addColorStop(0, '#adb5dd'); paint.addColorStop(0.35, '#9b6678'); paint.addColorStop(0.7, '#c78963'); paint.addColorStop(1, '#d3c27c');
  ctx.fillStyle = paint;
  ctx.beginPath(); ctx.arc(400, 167, 58, 0, Math.PI * 2); ctx.fill();
  ctx.fillRect(380, 208, 40, 55);
  ctx.beginPath();
  const outline = [[364,250],[318,268],[263,360],[210,444],[230,464],[252,453],[307,383],[330,349],[339,481],[320,617],[300,767],[277,786],[282,804],[349,804],[375,637],[400,545],[425,637],[451,804],[518,804],[523,786],[500,767],[480,617],[461,481],[470,349],[493,383],[548,453],[570,464],[590,444],[537,360],[482,268],[436,250]];
  outline.forEach(([x,y],i) => i ? ctx.lineTo(x,y) : ctx.moveTo(x,y)); ctx.closePath(); ctx.fill();
  const blob = await new Promise(resolve => sample.toBlob(resolve, 'image/png'));
  if (!blob) { notify('Could not create the sample image. Try uploading your own.'); return; }
  await loadImage(new File([blob], 'Figure.png', { type: 'image/png', lastModified: 0 }), true);
}

function resetSettings(render = true) {
  Object.assign(settings, DEFAULT_SETTINGS);
  variation = 0;
  if (source) $('silhouette-toggle').checked = Boolean(source.silhouette);
  for (const [id, key] of [['complexity', 'detail'], ['distortion', 'distortion']]) {
    $(id).value = settings[key];
    $(id + '-value').value = settings[key] + '%';
    $(id).style.setProperty('--fill', settings[key] + '%');
  }
  if (render) regenerate();
}

$('image-input').addEventListener('change', event => loadImage(event.target.files[0]));
$('replace-image').onclick = () => $('image-input').click();
const dropzone = $('dropzone');
for (const type of ['dragenter', 'dragover']) dropzone.addEventListener(type, event => { event.preventDefault(); dropzone.classList.add('dragover'); });
dropzone.addEventListener('dragleave', event => { if (!dropzone.contains(event.relatedTarget)) dropzone.classList.remove('dragover'); });
dropzone.addEventListener('drop', event => { event.preventDefault(); dropzone.classList.remove('dragover'); loadImage(event.dataTransfer.files[0]); });
// Keep accidental drops outside the target from navigating away from the studio.
window.addEventListener('dragover', event => event.preventDefault());
window.addEventListener('drop', event => event.preventDefault());
$('sample-button').onclick = loadSample;
$('variation-button').onclick = () => { variation++; regenerate(); };
$('reset-settings').onclick = () => resetSettings();
$('silhouette-toggle').onchange = () => regenerate(true);
let regenerateFrame;
for (const [id, key] of [['complexity', 'detail'], ['distortion', 'distortion']]) {
  $(id).addEventListener('input', event => {
    settings[key] = Number(event.target.value);
    $(id + '-value').value = settings[key] + '%';
    $(id).style.setProperty('--fill', settings[key] + '%');
    cancelAnimationFrame(regenerateFrame);
    regenerateFrame = requestAnimationFrame(() => regenerate());
  });
}
$('rotate-button').onclick = () => {
  if (!controls) return;
  controls.autoRotate = !controls.autoRotate;
  toggle($('rotate-button'), controls.autoRotate);
  needsRender = true;
};
$('wireframe-button').onclick = () => {
  if (!sculpture) return;
  const enabled = !sculpture.mesh.material.wireframe;
  sculpture.mesh.material.wireframe = enabled;
  toggle($('wireframe-button'), enabled);
  needsRender = true;
};
$('grid-button').onclick = () => {
  if (!grid) return;
  grid.visible = !grid.visible;
  toggle($('grid-button'), grid.visible);
  needsRender = true;
};
$('fit-button').onclick = fitView;

function closeExport() { $('export-menu').hidden = true; $('export-button').setAttribute('aria-expanded', 'false'); }
$('export-button').onclick = () => {
  if (!sculpture) { notify('Load an image before exporting.'); return; }
  $('export-menu').hidden = !$('export-menu').hidden;
  $('export-button').setAttribute('aria-expanded', String(!$('export-menu').hidden));
  if (!$('export-menu').hidden) $('export-glb').focus();
};
document.addEventListener('click', event => { if (!event.target.closest('.export-wrapper')) closeExport(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape' && !$('export-menu').hidden) { closeExport(); $('export-button').focus(); } });
function download(blob, extension) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const filename = source.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64) || 'image';
  link.href = url;
  link.download = 'abstracia-' + filename + '-v' + (variation + 1) + '.' + extension;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
$('export-glb').onclick = async () => {
  if (!sculpture) return;
  closeExport();
  const button = $('export-button');
  button.disabled = true;
  let exportMesh;
  try {
    const { GLTFExporter } = await import('./vendor/GLTFExporter.js');
    exportMesh = sculpture.mesh.clone();
    exportMesh.material = sculpture.mesh.material.clone();
    // GLB stores the solid object even when the inspection wireframe is active.
    exportMesh.material.wireframe = false;
    const buffer = await new GLTFExporter().parseAsync(exportMesh, { binary: true });
    download(new Blob([buffer], { type: 'model/gltf-binary' }), 'glb');
    notify('GLB saved.');
  } catch (error) { console.error(error); notify('Could not export the model. Please try again.'); }
  finally { exportMesh?.material.dispose(); button.disabled = false; }
};
$('export-png').onclick = async () => {
  if (!renderer || !sculpture) return;
  closeExport();
  // Render an opaque copy of the viewport background for a useful standalone PNG.
  renderer.render(scene, camera);
  const image = document.createElement('canvas'); image.width = canvas.width; image.height = canvas.height;
  const ctx = image.getContext('2d');
  const gradient = ctx.createRadialGradient(image.width / 2, image.height * 0.43, 0, image.width / 2, image.height * 0.43, Math.max(image.width, image.height) * 0.72);
  gradient.addColorStop(0, '#30392a'); gradient.addColorStop(0.5, '#242c20'); gradient.addColorStop(1, '#191e17');
  ctx.fillStyle = gradient; ctx.fillRect(0, 0, image.width, image.height); ctx.drawImage(canvas, 0, 0);
  const blob = await new Promise(resolve => image.toBlob(resolve, 'image/png'));
  if (blob) { download(blob, 'png'); notify('PNG saved.'); }
  else notify('Could not export the image. Please try again.');
};

resetSettings(false);
try { initializeViewer(); }
catch (error) { console.error(error); renderer = null; showViewportError('WebGL is unavailable. Enable hardware acceleration or try a browser with WebGL support.'); }
await loadSample();
