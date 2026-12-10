# Abstracia

A browser-local image-to-3D studio built with Three.js. This replaces the previous shared-field experiment. Its old landmark storage is removed when the new page opens.

Run with Node.js 20 or newer:

```sh
npm start
```

Open `http://127.0.0.1:4173`. No installation or build is needed. Serve the repository with any static HTTP server for deployment; JavaScript modules require HTTP rather than opening `index.html` directly.

## Image-to-object mapping

- **Scale:** diameter in scene units is `0.8 + 0.45 * log2(1 + fileBytes / 4096)`. Larger files always create larger objects. Geometry is normalized to this diameter independently of its shape. The camera fits each object for inspection; the displayed diameter and exported GLB retain the byte-based scale.
- **Palette:** sample up to 192 × 192 pixels, ignore transparent pixels, count quantized RGB groups, merge nearby colors, and use the five most frequent groups. Blend the colors in linear light into a filtered texture gradient, mapped continuously over the mesh. No vertex colors are used. Single-color images produce a solid texture.
- **Silhouette:** extract foreground from transparency or contrast against border colors. Remove small specks, retain significant components and holes, and give the mask rounded depth based on distance from its edges. Relax the resulting surface to smooth the pixel grid. This interprets the visible outline of a person or object; it does not recognize categories or infer hidden anatomy. Clear, contrasting backgrounds work best. Cluttered or low-contrast images may use the abstract generator instead. Turn off Use silhouette to choose an abstract form.
- **Form:** hash every file byte (including embedded metadata) and decoded dimensions. The seed controls depth and folds for silhouettes, or the geometry and proportions of abstract forms. It works without EXIF metadata.
- **Variations:** the variation number and sliders are part of the recipe. Reset returns to variation 1 and the default settings. Reusing the exact file and settings recreates the model.

Upload a raster image up to 25 MiB and 80 million pixels, or use the generated sample PNG. Drag to orbit, scroll/pinch to zoom, and right-drag/two-finger drag to pan. With the canvas focused, arrow keys orbit, `+`/`-` zoom, and `R` fits the object. The viewer also offers auto rotation, wireframe, and a ground grid.

Export a GLB with the embedded gradient texture and generation settings, or a PNG of the current viewport. The GLB contains the object at its generated scale, without the grid or ground shadow. Images and models live only in browser memory; there is no upload server or persistence.

## Verification and dependencies

Run `npm test` for repeatability, dominant-color extraction, byte-scale invariants, silhouette extraction, closed geometry, retained holes, and texture interpolation. Three.js r180 and its OrbitControls/GLTFExporter addons are vendored in `vendor/`, with the upstream MIT license. Space Grotesk and DM Mono fonts are also bundled locally with their OFL licenses. No runtime network dependencies are required.
