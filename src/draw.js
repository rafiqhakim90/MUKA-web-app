// Everything drawn on top of the picture: box, face mesh, label, stats.
// Sizes follow the picture and the face, so 4K and a small webcam look alike.

export const COLORS = {
  happy: [255, 214, 10],
  sad: [77, 141, 255],
  angry: [255, 59, 48],
  surprised: [32, 240, 170],
  neutral: [218, 222, 236],
};
export const LABEL_FONT = '"Archivo Expanded", "Arial Black", system-ui, sans-serif';
const INK = '#0b0b10';

const POP_MS = 320; // how long a new expression flashes

/** The line pairs of the mesh, filled in by prepareMesh() from MediaPipe's own lists. */
const mesh = { fine: [], brows: [], eyes: [], lips: [], outline: [] };

export function prepareMesh(FaceLandmarker) {
  const pairs = (list) => list.map(({ start, end }) => [start, end]);
  mesh.brows = [...pairs(FaceLandmarker.FACE_LANDMARKS_LEFT_EYEBROW), ...pairs(FaceLandmarker.FACE_LANDMARKS_RIGHT_EYEBROW)];
  mesh.eyes = [...pairs(FaceLandmarker.FACE_LANDMARKS_LEFT_EYE), ...pairs(FaceLandmarker.FACE_LANDMARKS_RIGHT_EYE)];
  mesh.lips = pairs(FaceLandmarker.FACE_LANDMARKS_LIPS);
  mesh.outline = pairs(FaceLandmarker.FACE_LANDMARKS_FACE_OVAL);
  // The fine list holds every line twice, and the bright lines again.
  const key = ([a, b]) => (a < b ? a * 1000 + b : b * 1000 + a);
  const seen = new Set([...mesh.brows, ...mesh.eyes, ...mesh.lips, ...mesh.outline].map(key));
  mesh.fine = pairs(FaceLandmarker.FACE_LANDMARKS_TESSELATION).filter((pair) => {
    const k = key(pair);
    return !seen.has(k) && seen.add(k);
  });
}

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const rgba = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
const toWhite = (c, k) => c.map((v) => v + (255 - v) * k);

function colorOf(face) {
  const sum = [0, 0, 0];
  for (const [name, share] of Object.entries(face.blend)) COLORS[name].forEach((v, i) => { sum[i] += v * share; });
  return sum;
}

function trace(ctx, points, pairs) {
  ctx.beginPath();
  for (const [a, b] of pairs) {
    ctx.moveTo(points[a].x, points[a].y);
    ctx.lineTo(points[b].x, points[b].y);
  }
}

function drawMesh(ctx, face, color, unit, pop) {
  const size = (face.box.w + face.box.h) / 2;
  const fine = clamp(size * 0.0026, unit * 0.0007, unit * 0.0022);
  const bold = clamp(size * 0.0085, unit * 0.0016, unit * 0.0055);
  const { points } = face;

  // A breath of colour over the whole face.
  ctx.beginPath();
  for (const [a] of mesh.outline) ctx.lineTo(points[a].x, points[a].y);
  ctx.fillStyle = rgba(color, 0.1 + 0.25 * pop);
  ctx.fill();

  trace(ctx, points, mesh.fine);
  ctx.lineWidth = fine * (1 + pop);
  ctx.strokeStyle = rgba(toWhite(color, 0.12 + 0.5 * pop), 0.5 + 0.4 * pop);
  ctx.stroke();

  // Wide faint strokes stand in for a glow; canvas shadows are too slow on phones.
  for (const [lines, width] of [[mesh.outline, 0.8], [mesh.brows, 1.15], [mesh.eyes, 1], [mesh.lips, 1]]) {
    trace(ctx, points, lines);
    ctx.lineWidth = bold * width * 4;
    ctx.strokeStyle = rgba(color, 0.2 + 0.2 * pop);
    ctx.stroke();
    ctx.lineWidth = bold * width;
    ctx.strokeStyle = rgba(toWhite(color, 0.45));
    ctx.stroke();
  }

  // Irises: points 468 and 473 are the centres, the next one of each lies on the edge.
  if (points.length >= 478) {
    for (const c of [468, 473]) {
      const r = Math.hypot(points[c + 1].x - points[c].x, points[c + 1].y - points[c].y);
      ctx.beginPath();
      ctx.arc(points[c].x, points[c].y, r, 0, 7);
      ctx.lineWidth = bold * 0.7;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(points[c].x, points[c].y, Math.max(bold * 0.7, r * 0.28), 0, 7);
      ctx.fillStyle = '#fff';
      ctx.fill();
    }
  }
}

/** The box around the points, with room for the hair and a little air. */
function frameOf(face) {
  const { x, y, w, h } = face.box;
  return { x: x - w * 0.09, y: y - h * 0.13, w: w * 1.18, h: h * 1.19 };
}

function drawBox(ctx, frame, color, line) {
  ctx.lineJoin = 'miter';
  ctx.lineWidth = line * 1.7;
  ctx.strokeStyle = 'rgba(0,0,0,0.3)'; // keeps the box readable on a bright wall
  ctx.strokeRect(frame.x, frame.y, frame.w, frame.h);
  ctx.lineWidth = line;
  ctx.strokeStyle = rgba(color);
  ctx.strokeRect(frame.x, frame.y, frame.w, frame.h);
}

const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function drawLabel(ctx, face, frame, color, unit, line, pop, placed) {
  const { width, height } = ctx.canvas;
  const size = Math.round(clamp(frame.w * 0.115, unit * 0.021, unit * 0.05));
  ctx.font = `800 ${size}px ${LABEL_FONT}`;
  const name = face.expression.toUpperCase();
  const percent = `${Math.round(face.confidence * 100)}%`;
  const pad = size * 0.42;
  const gap = size * 0.36;
  const nameWidth = ctx.measureText(name).width;
  const w = pad * 2 + nameWidth + gap + ctx.measureText('88%').width; // fixed, so digits do not shake the label
  const h = size * 1.5;

  // Above the box, else below, else inside: wherever it fits without covering another label.
  const left = clamp(frame.x - line / 2, 0, Math.max(0, width - w));
  const spots = {
    top: { x: left, y: frame.y - h + line / 2, w, h },
    bottom: { x: left, y: frame.y + frame.h - line / 2, w, h },
    inside: { x: left, y: Math.max(frame.y, 0), w, h },
  };
  const fits = (s) => s.y >= 0 && s.y + h <= height && !placed.some((p) => hit(p, s));
  const order = [face.spot ?? 'top', 'top', 'bottom', 'inside'];
  face.spot = order.find((name) => fits(spots[name])) ?? 'inside';
  const at = spots[face.spot];
  placed.push(at);

  ctx.save();
  // A new expression pops out from the corner that is attached to the box.
  const anchorY = face.spot === 'top' ? at.y + h : at.y;
  const grow = 1 + 0.28 * pop;
  const anchorX = at.x + w * grow > width ? at.x + w : at.x;
  ctx.translate(anchorX, anchorY);
  ctx.scale(grow, grow);
  ctx.translate(-anchorX, -anchorY);
  ctx.fillStyle = rgba(toWhite(color, 0.35 * pop));
  ctx.fillRect(at.x, at.y, w, h);
  ctx.fillStyle = INK;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const baseline = at.y + h / 2 + size * 0.345;
  ctx.fillText(name, at.x + pad, baseline);
  ctx.globalAlpha = 0.66;
  ctx.fillText(percent, at.x + pad + nameWidth + gap, baseline);
  ctx.restore();
}

function drawStats(ctx, { fps, count }, unit) {
  const size = Math.max(9, Math.round(unit * 0.021));
  const text = `${fps ? Math.round(fps) : '–'} FPS   ${count} ${count === 1 ? 'FACE' : 'FACES'}`;
  ctx.font = `800 ${size}px ${LABEL_FONT}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const w = ctx.measureText(text).width + size * 1.4;
  const x = size, y = ctx.canvas.height - size * 3;
  ctx.fillStyle = 'rgba(11,11,16,0.72)';
  ctx.fillRect(x, y, w, size * 2);
  ctx.fillStyle = '#fff';
  ctx.fillText(text, x + size * 0.7, y + size * 1.35);
}

/** `show`: { box, mesh, label, stats }. `t`: the video's time in ms. `stats`: { fps, count }. */
export function drawOverlay(ctx, faces, t, show, stats) {
  const unit = Math.min(ctx.canvas.width, ctx.canvas.height);
  const line = Math.max(1.5, unit * 0.0062);
  const items = faces.map((face) => {
    const k = clamp((t - face.changedAt) / POP_MS, 0, 1);
    return { face, frame: frameOf(face), color: colorOf(face), pop: (1 - k) ** 2 };
  });
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (show.mesh) for (const { face, color, pop } of items) drawMesh(ctx, face, color, unit, pop);
  if (show.box) for (const { frame, color, pop } of items) drawBox(ctx, frame, color, line * (1 + 0.8 * pop));
  const placed = [];
  if (show.label) for (const { face, frame, color, pop } of items) drawLabel(ctx, face, frame, color, unit, line, pop, placed);
  if (show.stats) drawStats(ctx, stats, unit);
  ctx.restore();
}
