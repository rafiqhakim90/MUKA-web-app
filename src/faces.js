// Gives every face a stable identity, steady points and a calm label.
// Coordinates are canvas pixels. Times are ms and come from the video, never from the clock,
// so an export behaves exactly like the live view. No drawing and no browser features in here.

import { EXPRESSIONS, confidence, pick, score, signals } from './expressions.js';

export const HOLD_MS = 250; // a new expression must last this long before the label changes
const SMOOTH_MS = 110; // how quickly the scores follow the face
const PERCENT_MS = 350; // the % moves slower than the scores, so it can be read
const COAST_MS = 150; // keep drawing a face the model missed for a frame or two
const FORGET_MS = 900; // after this a returning face counts as new
const MAX_JUMP = 0.9; // how far a face may move between frames, in face sizes
const JUMP_PER_SECOND = 2.5; // and how much that grows when frames are far apart
const SAME_FACE = 0.55; // two detections that overlap this much are one face
const SAME_LOOK = 0.12; // how different a returning face may look and still get its calibration back

const mix = (dt, ms) => 1 - Math.exp(-dt / ms);

export function boxOf(points) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of points) {
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.y > y1) y1 = p.y;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
const centreOf = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const sizeOf = (b) => Math.max(1, (b.w + b.h) / 2);

function overlap(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (a.w * a.h + b.w * b.h - w * h);
}

/** One Euro filter over all points of a face: stills a resting face, lets a moving one through. */
class PointFilter {
  constructor(points) {
    this.points = points.map((p) => ({ x: p.x, y: p.y }));
    this.speed = points.map(() => ({ x: 0, y: 0 }));
  }
  next(points, size, dt) {
    const seconds = dt / 1000;
    const alpha = (cutoff) => 1 / (1 + 1 / (2 * Math.PI * cutoff * seconds));
    const slow = alpha(2);
    points.forEach((p, i) => {
      const at = this.points[i], v = this.speed[i];
      for (const k of ['x', 'y']) {
        v[k] += slow * ((p[k] - at[k]) / size / seconds - v[k]);
        at[k] += alpha(2.2 + 22 * Math.abs(v[k])) * (p[k] - at[k]);
      }
    });
  }
}

/** Mean difference between two looks (see engine.js), 0 to 1. Unknown looks count as different. */
export function lookDistance(a, b) {
  if (!a || !b || a.length !== b.length) return 1;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length / 255;
}

export class FaceTracker {
  faces = [];
  /** One { rest, look, centre } per calibrated person. Survives reset(), so it carries over to an export. */
  calibrations = [];
  #nextId = 1;
  #t = null;

  /**
   * `detected`: [{ points: [{x, y}], shapes }]. `t`: ms.
   * `lookAt(box)`: optional, returns a few pixels of that face, to recognise a calibrated person.
   * Returns the faces to draw.
   */
  update(detected, t, lookAt = null) {
    if (this.#t !== null && t < this.#t) this.reset(); // the video jumped back
    this.#t = t;
    const found = this.#dedupe(detected.map((d) => ({ ...d, box: boxOf(d.points) })));
    const pairs = this.#match(found, t);
    const fresh = [];
    found.forEach((seen, i) => {
      const face = pairs.get(i);
      if (face) this.#advance(face, seen, t);
      else fresh.push(this.#create(seen, t));
    });
    this.faces.push(...fresh);
    if (fresh.length && this.calibrations.length) this.#recall(fresh, lookAt);
    this.faces = this.faces.filter((f) => t - f.seenAt <= FORGET_MS);
    return this.visible();
  }

  visible() {
    return this.faces.filter((f) => this.#t - f.seenAt <= COAST_MS);
  }

  /** Forget faces and timing, for a jump in the video. Calibrations stay. */
  reset() {
    this.faces = [];
    this.#t = null;
  }

  /** Store what each visible face looks like now as that person's neutral. Returns how many. */
  calibrate(lookAt = null) {
    const faces = this.visible();
    for (const face of faces) {
      const look = lookAt?.(face.box) ?? null;
      const old = this.calibrations.indexOf(face.calibration);
      if (old >= 0) this.calibrations.splice(old, 1);
      face.calibration = { rest: { ...face.signals }, look, centre: centreOf(face.box) };
      this.calibrations.push(face.calibration);
      this.#judgeNow(face);
    }
    return faces.length;
  }

  clearCalibration() {
    this.calibrations = [];
    for (const face of this.faces) {
      face.calibration = null;
      this.#judgeNow(face);
    }
  }

  // The model sometimes reports one face twice.
  #dedupe(found) {
    return found.filter((f, i) => !found.slice(0, i).some((g) => overlap(f.box, g.box) > SAME_FACE));
  }

  #match(found, t) {
    const options = [];
    found.forEach((f, i) => {
      const c = centreOf(f.box), size = sizeOf(f.box);
      for (const face of this.faces) {
        const dt = t - face.seenAt;
        const ahead = Math.min(dt, 200); // expect it a little further along its path
        const was = centreOf(face.box);
        const d = Math.hypot(c.x - was.x - face.velocity.x * ahead, c.y - was.y - face.velocity.y * ahead);
        const other = sizeOf(face.box);
        const ratio = Math.abs(Math.log(size / other));
        const reach = Math.max(size, other) * (MAX_JUMP + (JUMP_PER_SECOND * dt) / 1000);
        if (d < reach && ratio < 0.7) options.push({ i, face, cost: d / Math.max(size, other) + 0.5 * ratio });
      }
    });
    options.sort((a, b) => a.cost - b.cost);
    const pairs = new Map();
    const used = new Set();
    for (const { i, face } of options) {
      if (pairs.has(i) || used.has(face)) continue;
      pairs.set(i, face);
      used.add(face);
    }
    return pairs;
  }

  #create(seen, t) {
    const filter = new PointFilter(seen.points);
    const face = {
      id: this.#nextId++,
      seenAt: t,
      bornAt: t,
      changedAt: -Infinity,
      filter,
      points: filter.points,
      box: seen.box,
      velocity: { x: 0, y: 0 },
      signals: signals(seen.shapes),
      calibration: null,
      waiting: null,
    };
    this.#judgeNow(face);
    return face;
  }

  /** Give new faces the stored calibration of the person who looks like them. Position breaks a tie. */
  #recall(fresh, lookAt) {
    const taken = new Set(this.faces.map((f) => f.calibration));
    const options = [];
    for (const face of fresh) {
      const look = lookAt?.(face.box) ?? null;
      const c = centreOf(face.box), size = sizeOf(face.box);
      for (const calibration of this.calibrations) {
        const difference = lookDistance(look, calibration.look);
        if (taken.has(calibration) || difference > SAME_LOOK) continue;
        const away = Math.hypot(c.x - calibration.centre.x, c.y - calibration.centre.y) / size;
        options.push({ face, calibration, cost: difference + 0.006 * Math.min(away, 5) });
      }
    }
    options.sort((a, b) => a.cost - b.cost);
    for (const { face, calibration } of options) {
      if (face.calibration || taken.has(calibration)) continue;
      face.calibration = calibration;
      taken.add(calibration);
      this.#judgeNow(face);
    }
  }

  #advance(face, seen, t) {
    const dt = Math.max(1, t - face.seenAt);
    const before = centreOf(face.box);
    face.filter.next(seen.points, sizeOf(seen.box), dt);
    face.box = boxOf(face.points);
    const now = centreOf(face.box);
    const k = mix(dt, 120);
    face.velocity.x += k * ((now.x - before.x) / dt - face.velocity.x);
    face.velocity.y += k * ((now.y - before.y) / dt - face.velocity.y);
    face.seenAt = t;

    const fresh = signals(seen.shapes);
    const s = mix(dt, SMOOTH_MS);
    for (const name of Object.keys(fresh)) face.signals[name] += s * (fresh[name] - face.signals[name]);
    const strength = score(face.signals, face.calibration?.rest);
    const { name } = pick(strength);

    if (name === face.expression) {
      face.waiting = null;
    } else if (face.waiting?.name !== name) {
      face.waiting = { name, since: t };
    } else if (t - face.waiting.since >= HOLD_MS) {
      face.expression = name;
      face.changedAt = t;
      face.waiting = null;
      face.confidence = confidence(name, strength);
    }
    face.confidence += mix(dt, PERCENT_MS) * (confidence(face.expression, strength) - face.confidence);
    const c = mix(dt, 90);
    for (const e of EXPRESSIONS) face.blend[e] += c * ((e === face.expression ? 1 : 0) - face.blend[e]);
  }

  /** Label at once, without waiting: for a new face, and right after calibrating. */
  #judgeNow(face) {
    const { name, confidence: sure } = pick(score(face.signals, face.calibration?.rest));
    face.expression = name;
    face.confidence = sure;
    face.waiting = null;
    /** Share of each expression's colour, so a change fades instead of blinking. */
    face.blend = Object.fromEntries(EXPRESSIONS.map((e) => [e, e === name ? 1 : 0]));
  }
}
