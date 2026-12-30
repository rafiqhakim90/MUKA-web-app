// Turns MediaPipe's blendshape scores into Happy, Sad, Angry, Surprised or Neutral.
// Everything worth tuning is in this first block.

/**
 * Resting level of each signal before anyone presses Calibrate. Only movement above it counts.
 * Measured on 33 people: these sit near the top of the normal range, because a resting face must not
 * read as Sad or Angry. Calibrate replaces them with the person's own level, which makes Sad and Angry far easier to trigger.
 */
export const DEFAULT_REST = {
  smile: 0.05, frown: 0.15, browDown: 0.65, browInnerUp: 0.33, browOuterUp: 0.35,
  eyeWide: 0.02, jawOpen: 0.15, press: 0.06, sneer: 0.02, pout: 0.12, teeth: 0.05,
};
export const REST_MARGIN = 0.03; // a calibrated face still moves this much while resting
export const LEAST_ROOM = 0.3; // someone who rests near the top of a scale must not become over-sensitive

/** Each signal: [where it starts to count, where it counts fully], after the resting level is taken off. */
export const RAMPS = {
  smile: [0.15, 0.6],
  frown: [0.01, 0.1], // real frowns score very low in this model, hence the small numbers
  sadBrows: [0.04, 0.36], // inner brows up more than the outer brows
  browDown: [0.02, 0.35],
  browsUp: [0.07, 0.5],
  eyeWide: [0.01, 0.08], // also tiny in this model
  jawOpen: [0.1, 0.45],
  press: [0, 0.2],
  sneer: [0.05, 0.3],
  pout: [0, 0.35],
  teeth: [0.05, 0.3],
};

/** Below this strength no expression has won and the face is Neutral. */
export const NEUTRAL_BELOW = 0.4;

// ---------------------------------------------------------------------------------------------

export const EXPRESSIONS = ['happy', 'sad', 'angry', 'surprised', 'neutral'];

const clamp = (x) => Math.max(0, Math.min(1, x));

/** The blendshapes the rules use, with left and right averaged. */
export function signals(shapes) {
  const one = (name) => shapes[name] ?? 0;
  const pair = (name) => (one(`${name}Left`) + one(`${name}Right`)) / 2;
  return {
    smile: pair('mouthSmile'),
    frown: pair('mouthFrown'),
    browDown: pair('browDown'),
    browInnerUp: one('browInnerUp'),
    browOuterUp: pair('browOuterUp'),
    eyeWide: pair('eyeWide'),
    jawOpen: one('jawOpen'),
    press: pair('mouthPress'),
    sneer: pair('noseSneer'),
    pout: one('mouthShrugLower'),
    teeth: pair('mouthLowerDown'),
  };
}

/** How far a signal is above rest, as a share of the room it has left: 0 to 1. */
function above(value, name, rest) {
  const level = rest ? (rest[name] ?? 0) + REST_MARGIN : DEFAULT_REST[name];
  return clamp((value - level) / Math.max(LEAST_ROOM, 1 - level));
}

/**
 * `now`: from signals(). `rest`: the same person's signals() when neutral, or null.
 * Returns the strength of each expression from 0 to 1. Neutral is what the others leave over.
 */
export function score(now, rest = null) {
  const up = {};
  for (const name of Object.keys(DEFAULT_REST)) up[name] = above(now[name] ?? 0, name, rest);
  const ramp = (value, [from, full]) => clamp((value - from) / (full - from));
  const on = (name, value = up[name]) => ramp(value, RAMPS[name]);

  const browsUp = on('browsUp', (up.browInnerUp + up.browOuterUp) / 2);
  const sadBrows = on('sadBrows', up.browInnerUp - up.browOuterUp);
  const browDown = on('browDown');
  const jaw = on('jawOpen');

  // A smile decides Happy, whatever the rest of the face does.
  const happy = on('smile');
  const notSmiling = 1 - happy;

  // Raised brows, wide eyes and an open mouth. Talking opens the mouth too, so that alone is not enough.
  const surprised = notSmiling * (1 - 0.8 * browDown)
    * clamp(0.75 * browsUp + 0.6 * on('eyeWide') + 0.3 * jaw * Math.max(browsUp, on('eyeWide')));

  // Lowered brows, clearer with a tense or shouting mouth.
  const tense = Math.max(on('press'), on('sneer'), on('teeth'), jaw, 0.7 * on('eyeWide'));
  const angry = notSmiling * (1 - sadBrows) * browDown * (0.75 + 0.35 * tense);

  // Mouth corners down, or inner brows up while the outer brows stay.
  const sad = notSmiling * (1 - 0.5 * browsUp)
    * clamp(0.9 * on('frown') + 0.8 * sadBrows + 0.35 * on('pout'));

  const strength = { happy: clamp(happy), sad: clamp(sad), angry: clamp(angry), surprised: clamp(surprised) };
  strength.neutral = 1 - Math.max(strength.happy, strength.sad, strength.angry, strength.surprised);
  return strength;
}

/** The winning expression and a confidence from 0.5 to 0.99 that grows as the expression gets clearer. */
export function pick(strength) {
  let name = 'neutral';
  let best = NEUTRAL_BELOW;
  for (const e of ['happy', 'sad', 'angry', 'surprised']) {
    if (strength[e] >= best) [name, best] = [e, strength[e]];
  }
  return { name, confidence: confidence(name, strength) };
}

export function confidence(name, strength) {
  const lead = name === 'neutral'
    ? (strength.neutral - (1 - NEUTRAL_BELOW)) / NEUTRAL_BELOW
    : (strength[name] - NEUTRAL_BELOW) / (1 - NEUTRAL_BELOW);
  return 0.5 + 0.49 * clamp(lead);
}
