import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FaceTracker, HOLD_MS } from '../src/faces.js';
import { ANGRY, HAPPY, face } from './helpers.js';

const at = (tracker, x) => tracker.visible().find((f) => Math.abs(f.box.x + f.box.w / 2 - x) < 30);

/** Feeds the same values from `from` to `to` ms at the given frame rate. */
function run(tracker, from, to, fps, make) {
  for (let t = from; t <= to; t += 1000 / fps) tracker.update(make(t), t);
}

// ---- Identity ----

test('faces keep their id when the model lists them in another order', () => {
  const tracker = new FaceTracker();
  tracker.update([face(100, 100), face(400, 100), face(700, 100)], 0);
  const ids = [100, 400, 700].map((x) => at(tracker, x).id);
  tracker.update([face(705, 100), face(102, 100), face(395, 100)], 33);
  assert.deepEqual([102, 395, 705].map((x) => at(tracker, x).id), ids);
});

test('two people walking past each other do not swap', () => {
  const tracker = new FaceTracker();
  let left, right;
  for (let i = 0; i <= 60; i++) {
    const a = face(100 + i * 10, 100), b = face(700 - i * 10, 190); // one a little lower
    tracker.update(i % 2 ? [a, b] : [b, a], i * 33);
    if (!i) [left, right] = [at(tracker, 100).id, at(tracker, 700).id];
  }
  assert.equal(tracker.visible().length, 2);
  assert.equal(at(tracker, 700).id, left);
  assert.equal(at(tracker, 100).id, right);
});

test('a face missed for a few frames keeps its id, a long gone face does not', () => {
  const tracker = new FaceTracker();
  tracker.update([face(100, 100)], 0);
  const [{ id }] = tracker.faces;
  tracker.update([], 100);
  assert.equal(tracker.visible().length, 1, 'still drawn after one missed frame');
  tracker.update([], 300);
  assert.equal(tracker.visible().length, 0, 'no ghost box');
  tracker.update([face(110, 100)], 500);
  assert.equal(tracker.visible()[0].id, id);
  tracker.update([], 2000);
  tracker.update([face(110, 100)], 2033);
  assert.notEqual(tracker.visible()[0].id, id);
});

test('the same face reported twice is drawn once', () => {
  const tracker = new FaceTracker();
  assert.equal(tracker.update([face(100, 100), face(105, 103), face(400, 100)], 0).length, 2);
});

test('a still face is steady although the model jitters', () => {
  const tracker = new FaceTracker();
  let low = Infinity, high = -Infinity;
  for (let i = 0; i < 90; i++) {
    const [f] = tracker.update([face(100 + (i % 2 ? 0.8 : -0.8), 100)], i * 33);
    if (i > 10) [low, high] = [Math.min(low, f.points[0].x), Math.max(high, f.points[0].x)];
  }
  assert.ok(high - low < 0.9, `moves ${(high - low).toFixed(2)} px instead of 1.6`);
});

test('the box keeps up with a fast face', () => {
  const tracker = new FaceTracker();
  let f;
  for (let i = 0; i <= 30; i++) [f] = tracker.update([face(100 + i * 12, 100)], i * 33);
  assert.ok(Math.abs(f.box.x + 50 - 460) < 8, `lags ${(460 - f.box.x - 50).toFixed(1)} px`);
});

// ---- Label smoothing ----

test('a new face gets its label at once', () => {
  assert.equal(new FaceTracker().update([face(100, 100, HAPPY)], 0)[0].expression, 'happy');
});

test('a flash of another expression does not change the label', () => {
  const tracker = new FaceTracker();
  const seen = new Set();
  run(tracker, 0, 3000, 30, (t) => {
    const flash = t % 1000 > 500 && t % 1000 < 640;
    for (const f of tracker.visible()) seen.add(f.expression);
    return [face(100, 100, flash ? HAPPY : {})];
  });
  assert.deepEqual([...seen], ['neutral']);
});

test('the label changes once an expression holds, after the same video time at any frame rate', () => {
  for (const fps of [10, 30, 60]) {
    const tracker = new FaceTracker();
    const changes = [];
    run(tracker, 0, 3000, fps, (t) => {
      const [f] = tracker.visible();
      if (f && f.expression !== changes.at(-1)?.name) changes.push({ name: f.expression, t });
      return [face(100, 100, t < 1000 ? {} : HAPPY)];
    });
    assert.deepEqual(changes.map((c) => c.name), ['neutral', 'happy']);
    const delay = changes[1].t - 1000;
    assert.ok(delay >= HOLD_MS && delay < HOLD_MS + 320, `${fps} fps: ${delay.toFixed(0)} ms`);
  }
});

test('the clock does not matter, only the timestamps', () => {
  const tracker = new FaceTracker();
  tracker.update([face(100, 100)], 50_000);
  tracker.update([face(100, 100, HAPPY)], 50_001);
  assert.equal(tracker.visible()[0].expression, 'neutral');
});

test('jumping back in the video, or reset(), starts clean', () => {
  const tracker = new FaceTracker();
  tracker.update([face(100, 100)], 5000);
  const { id } = tracker.visible()[0];
  const [f] = tracker.update([face(100, 100, HAPPY)], 1000);
  assert.notEqual(f.id, id);
  assert.equal(f.expression, 'happy');
  tracker.reset();
  assert.equal(tracker.visible().length, 0);
});

test('each face has its own label', () => {
  const tracker = new FaceTracker();
  run(tracker, 0, 1000, 30, () => [face(100, 100, HAPPY), face(400, 100, ANGRY), face(700, 100)]);
  assert.deepEqual([100, 400, 700].map((x) => at(tracker, x).expression), ['happy', 'angry', 'neutral']);
});

// ---- Calibration ----

const lookOf = (box) => (box.x < 250 ? [200, 150, 120, 30] : [90, 60, 50, 220]); // two people who look different

test('calibrating relabels every visible face at once, each with its own rest', () => {
  const tracker = new FaceTracker();
  const frowning = { browDown: 0.98 };
  tracker.update([face(100, 100, frowning), face(400, 100, HAPPY)], 0, lookOf);
  assert.equal(at(tracker, 100).expression, 'angry');
  assert.equal(tracker.calibrate(lookOf), 2);
  assert.deepEqual([100, 400].map((x) => at(tracker, x).expression), ['neutral', 'neutral']);
  tracker.calibrate(lookOf);
  assert.equal(tracker.calibrations.length, 2, 'calibrating again replaces, not adds');
  tracker.clearCalibration();
  assert.equal(at(tracker, 100).expression, 'angry');
});

test('calibration survives a scrub and an export, and finds the right person by look', () => {
  const preview = new FaceTracker();
  preview.update([face(100, 100, { browDown: 0.98 }), face(400, 100)], 9000, lookOf);
  preview.calibrate(lookOf);
  const other = new FaceTracker(); // as the export does
  other.calibrations = [...preview.calibrations];
  const swapped = (box) => lookOf({ x: box.x < 250 ? 400 : 100 }); // at the start they stand the other way round
  other.update([face(100, 100, { browDown: 0.98 }), face(400, 100, { browDown: 0.98 })], 0, swapped);
  assert.equal(at(other, 400).expression, 'neutral', 'the frowning person, now on the right');
  assert.equal(at(other, 100).expression, 'angry', 'the other person really frowns');
});

test('a stranger does not get someone else\'s calibration', () => {
  const tracker = new FaceTracker();
  tracker.update([face(100, 100, { browDown: 0.98 })], 0, () => [250, 250, 250]);
  tracker.calibrate(() => [250, 250, 250]);
  tracker.update([], 2000);
  const [f] = tracker.update([face(100, 100, { browDown: 0.98 })], 2033, () => [20, 40, 20]);
  assert.equal(f.calibration, null);
});
