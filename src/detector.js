// The MediaPipe face model: loading, GPU or CPU choice, and detection on one picture.
//
// The model shrinks the whole picture to 128 px to look for faces, so it misses any face smaller than
// about 11% of the longest side: a group photo, or people across the room. So there are two copies of it.
// One follows large faces in the whole picture. The other works on enlarged cut-outs: one tile of the
// picture per frame to look for small faces, and a close-up of every small face already found.

import { boxOf } from './faces.js';

const at = (file) => new URL(`../vendor/mediapipe/${file}`, import.meta.url).href;
const WASM = 'vision_wasm_internal.wasm';
const MODEL = 'face_landmarker.task';
const TOTAL_BYTES = 13793926 + 3758596;

const DETECT_SIZE = 1280; // longest side of the picture the model sees; more only costs time
const TILE = 0.42; // side of a search tile, as a share of the longest side: finds faces down to about 5%
const TILE_STEP = 0.28; // tiles overlap, so a small face is always whole in one of them
const TILE_PIXELS = 512;
const CLOSE_UP = 2.2; // side of a close-up, in face sizes
const CLOSE_UP_PIXELS = 320;
const KEEP_LOOKING = 3; // frames a close-up may come up empty before the face is given up
const DOUBLE = 0.4; // two finds that cover this share of the smaller one are the same face
const FAST_ENOUGH_MS = 15; // a GPU this quick needs no comparison with the CPU

export const loadVision = () => import(at('vision_bundle.mjs'));

async function download(file, type, onBytes) {
  const response = await fetch(at(file));
  if (!response.ok) throw new Error(`${file}: ${response.status}`);
  const reader = response.body.getReader();
  const chunks = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return new Blob(chunks, { type });
    chunks.push(value);
    onBytes(value.length);
  }
}

/** A plain drawn face, so the speed test runs the whole model and not only the face search. */
function testPicture() {
  const canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 480 });
  const ctx = canvas.getContext('2d');
  const oval = (x, y, rx, ry, color) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, 7);
    ctx.fill();
  };
  ctx.fillStyle = '#8b949c';
  ctx.fillRect(0, 0, 640, 480);
  oval(320, 215, 118, 150, '#2b1d17'); // hair
  oval(320, 420, 60, 90, '#b98468'); // neck
  oval(320, 245, 96, 128, '#d9a588');
  for (const x of [282, 358]) {
    oval(x, 225, 19, 10, '#f3ece6');
    oval(x, 225, 9, 9, '#2a1a14');
    ctx.fillStyle = '#3a271e';
    ctx.fillRect(x - 24, 200, 48, 7);
    oval(x < 320 ? 311 : 329, 283, 5, 4, '#7d4a38');
  }
  ctx.fillStyle = '#c08a6e';
  ctx.fillRect(314, 225, 12, 50);
  oval(320, 318, 32, 10, '#a5493f');
  return canvas;
}

/** Square cut-outs that cover the picture. */
function tilesOf(width, height) {
  const side = Math.max(width, height) * TILE;
  const starts = (length) => {
    if (length <= side) return [(length - side) / 2];
    const steps = Math.ceil((length - side) / (Math.max(width, height) * TILE_STEP));
    return Array.from({ length: steps + 1 }, (_, i) => ((length - side) * i) / steps);
  };
  return starts(height).flatMap((y) => starts(width).map((x) => ({ x, y, side })));
}

function sameFace(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 && w * h > DOUBLE * Math.min(a.w * a.h, b.w * b.h);
}

const newCanvas = () => document.createElement('canvas').getContext('2d', { alpha: false });

export class Detector {
  #whole; // follows faces from frame to frame in the whole picture
  #zoom; // looks at one cut-out at a time, without memory
  #create;
  #small = newCanvas();
  #cutout = newCanvas();
  #stamp = 0; // the model insists on timestamps that only go up
  #lastT = 0;
  #last = []; // what the previous frame ended with: [{ box, misses }]
  #tile = 0;
  #searchAll = true;
  maxFaces = 6;

  /** `delegate`: 'GPU' or 'CPU'. `create(mode, delegate)`: makes a model. */
  constructor(whole, zoom, delegate, create) {
    this.#whole = whole;
    this.#zoom = zoom;
    this.#create = create;
    this.delegate = delegate;
    this.ms = 30; // average time per frame, for the export estimate
  }

  /** `picture`: a canvas. `t`: ms. Returns one { points: [{x, y} in pixels], shapes: {name: 0..1} } per face. */
  detect(picture, t) {
    const start = performance.now();
    const { width, height } = picture;
    const found = this.#detectWhole(picture, t);
    const isNew = (face) => face && found.length < this.maxFaces && !found.some((f) => sameFace(f.box, face.box));

    // Close-ups of the faces the whole picture lost or never had.
    const waiting = [];
    for (const { box, misses } of this.#last) {
      if (found.length >= this.maxFaces || found.some((f) => sameFace(f.box, box))) continue;
      const face = this.#closeUp(picture, box);
      if (isNew(face)) found.push(face);
      else if (!face && misses + 1 < KEEP_LOOKING) waiting.push({ box, misses: misses + 1 });
    }

    // Search one tile, or all of them on the first frame after a jump.
    const tiles = tilesOf(width, height);
    for (let n = this.#searchAll ? tiles.length : 1; n > 0 && found.length < this.maxFaces; n--) {
      this.#tile = (this.#tile + 1) % tiles.length;
      for (const rough of this.#look(picture, tiles[this.#tile], TILE_PIXELS, found)) {
        if (!isNew(rough)) continue;
        const face = this.#closeUp(picture, rough.box); // sharper, and weeds out false finds
        if (isNew(face)) found.push(face);
      }
    }
    this.#searchAll = false;
    this.#last = [...found.map(({ box }) => ({ box, misses: 0 })), ...waiting];
    this.ms += 0.1 * (performance.now() - start - this.ms);
    return found;
  }

  #detectWhole(picture, t) {
    const { width, height } = picture;
    const scale = Math.min(1, DETECT_SIZE / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
    const { canvas } = this.#small;
    if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
    this.#small.drawImage(picture, 0, 0, w, h);
    const step = t - this.#lastT;
    this.#stamp += step > 0 && step < 1000 ? step : 33;
    this.#lastT = t;
    return this.#read(this.#whole.detectForVideo(canvas, this.#stamp), 0, 0, width, height);
  }

  /** Faces in one square cut-out of the picture. `known` faces are painted over, which saves reading them twice. */
  #look(picture, { x, y, side }, pixels, known = []) {
    const { canvas } = this.#cutout;
    if (canvas.width !== pixels) Object.assign(canvas, { width: pixels, height: pixels });
    const k = pixels / side;
    this.#cutout.setTransform(1, 0, 0, 1, 0, 0);
    this.#cutout.clearRect(0, 0, pixels, pixels);
    this.#cutout.setTransform(k, 0, 0, k, -x * k, -y * k);
    this.#cutout.drawImage(picture, 0, 0);
    this.#cutout.fillStyle = '#777';
    for (const { box } of known) this.#cutout.fillRect(box.x, box.y, box.w, box.h);
    return this.#read(this.#zoom.detect(canvas), x, y, side, side);
  }

  /** The face in the middle of an enlarged view around `box`, or undefined. */
  #closeUp(picture, box) {
    const side = Math.max(box.w, box.h) * CLOSE_UP;
    const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
    const faces = this.#look(picture, { x: cx - side / 2, y: cy - side / 2, side }, CLOSE_UP_PIXELS);
    const away = ({ box: b }) => Math.hypot(b.x + b.w / 2 - cx, b.y + b.h / 2 - cy);
    return faces.filter((f) => away(f) < side * 0.3).sort((a, b) => away(a) - away(b))[0];
  }

  #read({ faceLandmarks, faceBlendshapes }, x, y, width, height) {
    return faceLandmarks.map((landmarks, i) => {
      const points = landmarks.map((p) => ({ x: x + p.x * width, y: y + p.y * height }));
      return {
        points,
        box: boxOf(points),
        shapes: Object.fromEntries(faceBlendshapes[i].categories.map((c) => [c.categoryName, c.score])),
      };
    });
  }

  async setMaxFaces(count) {
    this.maxFaces = count;
    await this.#zoom.setOptions({ numFaces: count });
    await this.reset();
  }

  /** Forget where faces were. Needed after a jump, or the model first looks in the old places. */
  async reset() {
    this.#last = [];
    this.#searchAll = true;
    await this.#whole.setOptions({ numFaces: this.maxFaces });
  }

  /** Phones may take the GPU away from a page in the background. Start again on the CPU. */
  async rebuild() {
    const broken = [this.#whole, this.#zoom];
    [this.#whole, this.#zoom] = await Promise.all([this.#create('VIDEO', 'CPU'), this.#create('IMAGE', 'CPU')]);
    this.delegate = 'CPU';
    this.#stamp = 0;
    await this.setMaxFaces(this.maxFaces);
    for (const model of broken) try { model.close(); } catch { /* it is broken */ }
  }
}

export async function loadDetector(onProgress = () => {}) {
  let got = 0;
  const onBytes = (n) => onProgress(Math.min(1, (got += n) / TOTAL_BYTES));
  const [{ FaceLandmarker }, wasm, model] = await Promise.all([
    loadVision(),
    download(WASM, 'application/wasm', onBytes),
    download(MODEL, 'application/octet-stream', onBytes),
  ]);
  const wasmUrl = URL.createObjectURL(wasm);
  const modelBytes = new Uint8Array(await model.arrayBuffer());
  const create = (runningMode, delegate) => FaceLandmarker.createFromOptions(
    { wasmLoaderPath: at('vision_wasm_internal.js'), wasmBinaryPath: wasmUrl },
    {
      baseOptions: { modelAssetBuffer: modelBytes.slice(), delegate },
      runningMode,
      numFaces: 6,
      outputFaceBlendshapes: true,
    },
  );

  // Warm up now (the first GPU run compiles shaders) and time it. A missing or emulated GPU
  // can be far slower than the CPU, so unless the GPU is clearly quick, time both and keep the faster.
  const picture = testPicture();
  const time = (landmarker) => {
    for (let i = 1; i <= 2; i++) landmarker.detectForVideo(picture, i * 33);
    const start = performance.now();
    for (let i = 3; i <= 6; i++) landmarker.detectForVideo(picture, i * 33);
    return (performance.now() - start) / 4;
  };
  let best = null;
  let ms = Infinity;
  let delegate = 'GPU';
  try {
    best = await create('VIDEO', 'GPU');
    ms = time(best);
  } catch (error) {
    console.warn('GPU detection unavailable, using CPU', error);
    best?.close();
    best = null;
    ms = Infinity;
  }
  if (ms > FAST_ENOUGH_MS) {
    try {
      const cpu = await create('VIDEO', 'CPU');
      const cpuMs = time(cpu);
      console.info(`MUKA speed test: GPU ${ms.toFixed(1)} ms, CPU ${cpuMs.toFixed(1)} ms`);
      if (cpuMs < ms) {
        best?.close();
        [best, delegate] = [cpu, 'CPU'];
      } else cpu.close();
    } catch (error) {
      if (!best) throw error;
    }
  }
  const detector = new Detector(best, await create('IMAGE', delegate), delegate, create);
  await detector.reset();
  return detector;
}
