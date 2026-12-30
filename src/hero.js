// The start screen: three drawn faces changing expression, using the app's own drawing code.

import { drawOverlay, prepareMesh } from './draw.js';
import { loadVision } from './detector.js';
import { EXPRESSIONS } from './expressions.js';
import { STANDARD_FACE } from './standard-face.js';

const FACE = [];
for (let i = 0; i < STANDARD_FACE.length; i += 3) FACE.push(STANDARD_FACE.slice(i, i + 3).map((v) => v / 100));
// The standard face has no irises: add a centre and an edge point for each eye.
for (const [a, b] of [[33, 133], [362, 263]]) {
  const eye = FACE[a].map((v, k) => (v + FACE[b][k]) / 2);
  FACE.push([eye[0], eye[1] + 0.08, eye[2] + 0.4]);
  for (let i = 0; i < 4; i++) FACE.push([eye[0] + 0.62, eye[1] + 0.08, eye[2] + 0.4]);
}

// [point, move x (outwards), y (up), z, reach]: pulls the skin around a point. Both sides get it.
const PULLS = {
  neutral: [],
  happy: [[61, 0.95, 1.05, -0.5, 1.15], [50, 0.2, 0.5, 0.3, 1.6], [145, 0, 0.22, 0, 0.7], [14, 0, -0.35, 0, 0.8]],
  sad: [[61, 0.1, -0.85, -0.1, 1.2], [55, 0.05, 0.75, 0, 1], [46, 0.1, -0.5, 0, 1.1], [159, 0, -0.18, 0, 0.7]],
  angry: [[55, -0.3, -0.85, 0.1, 1.1], [105, -0.1, -0.35, 0, 1.2], [159, 0, -0.16, 0, 0.7], [61, -0.35, -0.3, 0, 1], [98, 0.15, 0.2, 0, 0.8]],
  surprised: [[105, 0, 1.05, 0, 1.8], [55, 0, 0.9, 0, 1.3], [159, 0, 0.3, 0, 0.7], [145, 0, -0.16, 0, 0.7], [61, -0.75, 0, 0, 1]],
};
const JAW = { surprised: 2.1, happy: 0.75 };

const SHAPES = Object.fromEntries(EXPRESSIONS.map((name) => [name, FACE.map(([x, y, z], i) => {
  let [dx, dy, dz] = [0, 0, 0];
  for (const [at, px, py, pz, reach] of PULLS[name]) {
    const [ax, ay, az] = FACE[at];
    const d = (Math.abs(x) - Math.abs(ax)) ** 2 + (y - ay) ** 2 + (z - az) ** 2;
    const k = Math.exp(-d / (2 * reach * reach)) * (i >= 468 ? 0 : 1);
    dx += Math.sign(x) * px * k;
    dy += py * k;
    dz += pz * k;
  }
  const below = Math.max(0, Math.min(1, (-4.2 - y) / 0.3)) * Math.max(0, 1 - (Math.abs(x) / 7.4) ** 3);
  return [dx, dy - (JAW[name] ?? 0) * below, dz];
})]));

const CAST = [
  { start: 'happy', order: ['happy', 'surprised', 'neutral', 'happy', 'sad'], every: 2600, sway: 0 },
  { start: 'surprised', order: ['surprised', 'happy', 'angry', 'neutral'], every: 3300, sway: 2 },
  { start: 'angry', order: ['angry', 'sad', 'happy', 'surprised'], every: 3900, sway: 4 },
];
// Where each face stands: x, y and face height as shares of the screen.
const WIDE = [[0.75, 0.62, 0.46], [0.56, 0.17, 0.19], [0.93, 0.15, 0.16]];
const TALL = [[0.5, 0.345, 0.19], [0.2, 0.115, 0.095], [0.78, 0.1, 0.08]];

export class Hero {
  #running = false;
  #calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.faces = CAST.map((c) => ({
      ...c, expression: c.start, confidence: 0.9, changedAt: -1e9, spot: 'top',
      blend: Object.fromEntries(EXPRESSIONS.map((e) => [e, +(e === c.start)])),
    }));
    this.ready = Promise.all([
      loadVision().then(({ FaceLandmarker }) => prepareMesh(FaceLandmarker)),
      document.fonts.load('800 20px "Archivo Expanded"').catch(() => {}),
    ]);
  }

  async start() {
    if (this.#running) return;
    this.#running = true;
    this.canvas.hidden = false;
    await this.ready;
    let last = performance.now();
    const loop = (now) => {
      if (!this.#running) return;
      this.#draw(now, Math.min(60, now - last));
      last = now;
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  stop() {
    this.#running = false;
    this.canvas.hidden = true;
  }

  #draw(now, dt) {
    const { canvas, ctx } = this;
    const ratio = Math.min(devicePixelRatio, 2);
    const width = Math.round(innerWidth * ratio), height = Math.round(innerHeight * ratio);
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    ctx.clearRect(0, 0, width, height);
    const places = width > height ? WIDE : TALL;

    this.faces.forEach((face, n) => {
      const turn = Math.floor((now + n * 900) / face.every);
      const name = this.#calm ? face.start : face.order[turn % face.order.length];
      if (name !== face.expression) Object.assign(face, { expression: name, changedAt: now });
      const k = 1 - Math.exp(-dt / 110);
      for (const e of EXPRESSIONS) face.blend[e] += k * (+(e === name) - face.blend[e]);
      face.confidence = 0.88 + 0.09 * Math.sin(now / 700 + n * 2) * (this.#calm ? 0 : 1);

      const time = this.#calm ? 0 : now / 1000 + face.sway;
      const yaw = 0.34 * Math.sin(time * 0.7), pitch = 0.1 * Math.sin(time * 0.9 + 1), roll = 0.07 * Math.sin(time * 0.6 + 2);
      const [px, py, share] = places[n];
      const scale = (share * height) / 17.5;
      const cx = px * width, cy = py * height + Math.sin(time * 0.8) * scale * 0.4;
      const [sy, cyaw, sp, cp, sr, cr] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch), Math.sin(roll), Math.cos(roll)];
      face.points = FACE.map((p, i) => {
        let [x, y, z] = p;
        for (const e of EXPRESSIONS) {
          const d = SHAPES[e][i], b = face.blend[e];
          x += d[0] * b; y += d[1] * b; z += d[2] * b;
        }
        [x, z] = [x * cyaw + z * sy, z * cyaw - x * sy];
        [y, z] = [y * cp - z * sp, z * cp + y * sp];
        const near = 1 + z / 60;
        return { x: cx + (x * cr - y * sr) * scale * near, y: cy - (y * cr + x * sr) * scale * near };
      });
      const xs = face.points.map((p) => p.x), ys = face.points.map((p) => p.y);
      const x = Math.min(...xs), y = Math.min(...ys);
      face.box = { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
    });
    drawOverlay(ctx, this.faces, now, { box: true, mesh: true, label: true, stats: false }, {});
  }
}
