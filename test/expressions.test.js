import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pick, score, signals } from '../src/expressions.js';
import { ANGRY, HAPPY, SAD, SURPRISED, shapes } from './helpers.js';

const read = (values, rest = null) => pick(score(signals(shapes(values)), rest && signals(shapes(rest))));

test('clear expressions are recognised', () => {
  assert.equal(read(HAPPY).name, 'happy');
  assert.equal(read(SAD).name, 'sad');
  assert.equal(read(ANGRY).name, 'angry');
  assert.equal(read(SURPRISED).name, 'surprised');
  assert.equal(read({}).name, 'neutral');
});

test('resting faces read as neutral, not sad or angry', () => {
  // Resting levels measured on real people.
  const resting = [
    { browDown: 0.53, eyeSquint: 0.62 }, // naturally low brows
    { browDown: 0.66, eyeSquint: 0.68, mouthSmile: 0.05 },
    { browInnerUp: 0.4, browOuterUp: 0.4 }, // naturally high brows
    { browInnerUp: 0.3, browOuterUp: 0.1, mouthShrugLower: 0.15 },
    { mouthFrown: 0.02, mouthPress: 0.1, mouthShrugLower: 0.18 },
    { browDown: 0.25, mouthFrown: 0.12 }, // measured on a small resting face
  ];
  for (const values of resting) assert.equal(read(values).name, 'neutral', JSON.stringify(values));
});

test('talking alone is not an expression', () => {
  for (const jawOpen of [0.1, 0.25, 0.4, 0.6]) assert.equal(read({ jawOpen }).name, 'neutral');
});

test('a calibrated face is neutral at its own rest, whatever that is', () => {
  for (const rest of [{ browDown: 0.8 }, { browInnerUp: 0.7, browOuterUp: 0.1 }, { browInnerUp: 0.7, browOuterUp: 0.7 }, { mouthSmile: 0.4 }]) {
    assert.equal(read(rest, rest).name, 'neutral', JSON.stringify(rest));
  }
});

test('calibration makes a small frown of the brows count', () => {
  const frown = { browDown: 0.4, mouthPress: 0.15 };
  assert.equal(read(frown).name, 'neutral');
  assert.equal(read(frown, { browDown: 0.02 }).name, 'angry');
});

test('a smile wins over lowered brows', () => {
  assert.equal(read({ ...HAPPY, browDown: 0.7 }).name, 'happy');
});

test('confidence stays between 50% and 99% and grows with the expression', () => {
  const small = read({ mouthSmile: 0.45 }), big = read({ mouthSmile: 0.9 });
  assert.equal(small.name, 'happy');
  assert.ok(small.confidence >= 0.5 && small.confidence < big.confidence);
  assert.ok(big.confidence <= 0.99);
  assert.ok(read({}).confidence > 0.95);
});

test('missing blendshapes do not break the rules', () => {
  assert.equal(pick(score(signals({}))).name, 'neutral');
});
