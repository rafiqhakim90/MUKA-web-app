/** Blendshape scores as MediaPipe gives them. `browDown: 0.5` fills browDownLeft and browDownRight. */
export function shapes(values = {}) {
  const single = new Set(['browInnerUp', 'jawOpen', 'mouthShrugLower']);
  const out = {};
  for (const [name, value] of Object.entries(values)) {
    if (single.has(name)) out[name] = value;
    else out[`${name}Left`] = out[`${name}Right`] = value;
  }
  return out;
}

/** A detected face: a grid of points centred on x, y. */
export function face(x, y, values = {}, size = 100) {
  const points = [];
  for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) points.push({ x: x + (i / 4 - 0.5) * size, y: y + (j / 4 - 0.5) * size * 1.2 });
  return { points, shapes: shapes(values) };
}

export const HAPPY = { mouthSmile: 0.85 };
export const ANGRY = { browDown: 0.95, mouthPress: 0.3 };
export const SURPRISED = { browInnerUp: 0.8, browOuterUp: 0.85, eyeWide: 0.15, jawOpen: 0.4 };
export const SAD = { browInnerUp: 0.75, browOuterUp: 0.1, mouthFrown: 0.12, mouthShrugLower: 0.3 };
