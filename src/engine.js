// One picture in, one finished frame out. The live camera, the video preview and the export all use this.

import { drawOverlay } from './draw.js';
import { FaceTracker } from './faces.js';

const LOOK = 6; // a face is remembered as LOOK x LOOK pixels

export class Engine {
  tracker = new FaceTracker();
  fps = 0;
  #times = [];
  #t = 0;
  #repairing = false;
  #lookCanvas = Object.assign(document.createElement('canvas'), { width: LOOK, height: LOOK });
  #lookCtx = this.#lookCanvas.getContext('2d', { willReadFrequently: true });

  /** `show` is the live settings object: { box, mesh, label, stats }. */
  constructor(canvas, detector, show) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.detector = detector;
    this.show = show;
  }

  resize(width, height) {
    if (this.canvas.width === width && this.canvas.height === height) return;
    this.canvas.width = width;
    this.canvas.height = height;
  }

  /** `paint(ctx, width, height)` draws the clean picture. `t`: the video's time in ms. */
  frame(paint, t) {
    this.#paint(paint);
    this.#countFrame(t);
    const detected = this.detector.detect(this.canvas, t);
    this.#t = t;
    this.#overlay(this.tracker.update(detected, t, this.#look));
  }

  /** frame() for a live view: if detection breaks, skip pictures until it is repaired. */
  tryFrame(paint, t) {
    if (this.#repairing) return;
    try {
      this.frame(paint, t);
    } catch (error) {
      console.error('Detection broke, starting it again', error);
      this.#repairing = true;
      this.detector.rebuild().catch(console.error).finally(() => { this.#repairing = false; });
    }
  }

  /** The same moment again, after a setting changed. */
  redraw(paint) {
    this.#paint(paint);
    this.#overlay(this.tracker.visible());
  }

  /** `paint` as in frame(); the clean picture is needed to remember who is who. */
  calibrate(paint) {
    this.#paint(paint);
    return this.tracker.calibrate(this.#look);
  }

  /** Forget where faces were and all timing, for a jump in the video or a new source. */
  async reset() {
    this.tracker.reset();
    this.#times = [];
    this.fps = 0;
    await this.detector.reset();
  }

  #paint(paint) {
    const { ctx, canvas } = this;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    paint(ctx, canvas.width, canvas.height);
  }

  #overlay(faces) {
    drawOverlay(this.ctx, faces, this.#t, this.show, { fps: this.fps, count: faces.length });
  }

  #countFrame(t) {
    const times = this.#times;
    if (times.length && (t <= times.at(-1) || t - times.at(-1) > 1000)) times.length = 0;
    times.push(t);
    while (times.at(-1) - times[0] > 1000) times.shift();
    if (times.length > 2) this.fps = ((times.length - 1) * 1000) / (times.at(-1) - times[0]);
  }

  /** The face, hair and collar shrunk to a few pixels. Called before anything is drawn over the picture. */
  #look = ({ x, y, w, h }) => {
    const { width, height } = this.canvas;
    const x0 = Math.max(0, x - w * 0.25), y0 = Math.max(0, y - h * 0.35);
    const x1 = Math.min(width, x + w * 1.25), y1 = Math.min(height, y + h * 1.25);
    this.#lookCtx.imageSmoothingQuality = 'high';
    this.#lookCtx.drawImage(this.canvas, x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0), 0, 0, LOOK, LOOK);
    return [...this.#lookCtx.getImageData(0, 0, LOOK, LOOK).data].filter((_, i) => i % 4 !== 3);
  };
}
