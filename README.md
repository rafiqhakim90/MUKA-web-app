# MUKA

Finds every face in the picture at once and labels each expression: Happy, Sad, Angry, Surprised or Neutral.
Works on a live camera and on uploaded videos, and saves a video with the boxes, face meshes and labels drawn on it.
("Muka" is Malay for face.)

Camera pictures and videos are processed on the device and never sent anywhere. The page's security policy also blocks
the usage statistics that MediaPipe would otherwise report to Google.

## Use it

| Button | What it does |
| --- | --- |
| **Open camera** | Live view. The selfie view is mirrored, the back camera is not |
| **Upload video** | Play, pause and scrub to check, then **Export** |
| **Calibrate** | Press while everyone looks neutral. Resting faces differ, so this makes Sad and Angry much more reliable. For a video, pause on a neutral moment first |
| **Record** | Saves the live view. Turn on microphone sound in Settings |
| **Settings** | Show or hide the box, mesh, label and stats, and set the most faces at once |

Best results: good light, faces turned to the camera, and faces that are not tiny: smaller than about 5% of the picture's longest side is usually missed.

## Run it

```sh
npm start        # http://localhost:8000
npm test
```

There is no build step and nothing to install. Browsers only allow the camera on `localhost` or `https://`. To put it
online, turn on GitHub Pages for this repository (Settings, Pages, deploy from a branch, `/ (root)`).

## Code

| File | Job |
| --- | --- |
| `src/expressions.js` | Blendshape scores to expressions. **All thresholds are at the top** |
| `src/faces.js` | Face identity, smoothing, label timing, calibration |
| `src/draw.js` | Box, mesh, label, stats and the colours |
| `src/engine.js` | One picture in, one finished frame out. Live, preview and export all use it |
| `src/detector.js` | The MediaPipe model, on GPU or CPU, whichever is faster |
| `src/live.js`, `src/camera.js`, `src/recorder.js` | Mode 1: camera and recording |
| `src/film.js`, `src/exporter.js`, `src/file-sink.js` | Mode 2: preview, frame-by-frame export, and writing it to disk |
| `src/hero.js` | The moving faces on the start screen |

The confidence % says how strongly the rules match. It is not a measured probability.

`vendor/` holds unmodified copies of [MediaPipe Tasks Vision](https://www.npmjs.com/package/@mediapipe/tasks-vision) 1.5.0
and its Face Landmarker model (Apache-2.0), [Mediabunny](https://mediabunny.dev) 1.66.8 and its AAC encoder (MPL-2.0, with
FFmpeg's LGPL-2.1 encoder inside), and two cuts of the Archivo font (OFL).
