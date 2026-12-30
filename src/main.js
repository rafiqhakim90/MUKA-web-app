// The page: start screen, switching between the two modes, and what they share.

import { cameraProblem } from './camera.js';
import { loadDetector, loadVision } from './detector.js';
import { prepareMesh } from './draw.js';
import { Engine } from './engine.js';
import { FilmMode } from './film.js';
import { Hero } from './hero.js';
import { LiveMode } from './live.js';
import { $, setUpSettings, settings, toast } from './ui.js';

const hero = new Hero($('hero'));
const live = new LiveMode(async () => {
  await goHome();
  $('problem').textContent = 'The camera was disconnected or taken by another app. Open it again when it is free.';
});
const film = new FilmMode();
let mode = null; // null on the start screen, else live or film
let engine = null;
let starting = false;

/** Loads the model once. A failed download can be tried again. */
let loading = null;
function getEngine(onProgress) {
  loading ??= (async () => {
    const [detector, { FaceLandmarker }] = await Promise.all([loadDetector(onProgress), loadVision()]);
    prepareMesh(FaceLandmarker);
    await document.fonts.load('800 20px "Archivo Expanded"').catch(() => {});
    if (detector.maxFaces !== settings.maxFaces) await detector.setMaxFaces(settings.maxFaces);
    engine = new Engine($('stage'), detector, settings);
    $('engine-note').textContent = `Face detection runs on this device's ${detector.delegate}, which was the faster choice.`;
  })();
  loading.catch(() => { loading = null; });
  return loading;
}

/** `open`: gets the camera or file ready while the model loads. */
async function start(next, button, open) {
  if (starting) return;
  starting = true;
  const label = button.querySelector('span');
  const words = label.textContent;
  for (const id of ['open-camera', 'open-video']) $(id).disabled = true;
  $('problem').textContent = '';
  label.textContent = 'Starting';
  try {
    await open();
    await getEngine((p) => { label.textContent = p < 1 ? `Loading ${Math.round(p * 100)}%` : 'Almost ready'; });
    hero.stop();
    $('intro').hidden = true;
    $('stage').hidden = false;
    document.body.classList.toggle('film', next === film);
    $('live-dock').hidden = next !== live;
    $('film-dock').hidden = next !== film;
    $('mic-row').hidden = next !== live;
    mode = next;
    await next.start(engine);
  } catch (error) {
    console.error(error);
    await goHome();
    $('problem').textContent = error.friendly ?? cameraProblem(error)
      ?? 'MUKA could not start. Check your internet connection, then try again.';
  }
  label.textContent = words;
  for (const id of ['open-camera', 'open-video']) $(id).disabled = false;
  starting = false;
}

async function goHome() {
  mode = null;
  live.closeCamera();
  await Promise.all([live.stop(), film.stop()]);
  for (const id of ['stage', 'live-dock', 'film-dock']) $(id).hidden = true;
  document.body.classList.remove('film');
  $('intro').hidden = false;
  hero.start();
}

const openFile = (file) => start(film, $('open-video'), () => film.load(file));

$('open-camera').addEventListener('click', () => start(live, $('open-camera'), () => live.openCamera()));
$('open-video').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', () => {
  const [file] = $('file').files;
  $('file').value = ''; // so the same file can be picked again
  if (file) openFile(file);
});
for (const button of document.querySelectorAll('.home')) button.addEventListener('click', goHome);
for (const button of document.querySelectorAll('.calibrate')) {
  button.addEventListener('click', () => {
    const count = mode.calibrate();
    mode.redraw();
    toast(count
      ? `Neutral face stored for ${count} ${count === 1 ? 'face' : 'faces'}`
      : 'No face in view. Calibrate when everyone looks neutral.');
  });
}

// ---- Drag and drop ----

let dragDepth = 0;
const canDrop = (e) => e.dataTransfer?.types.includes('Files') && !starting && !document.querySelector('dialog[open]') && mode !== live;
addEventListener('dragenter', (e) => { if (canDrop(e)) { dragDepth += 1; $('drop').hidden = false; } });
addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('drop').hidden = true; });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', async (e) => {
  e.preventDefault(); // never let the browser navigate to the file
  dragDepth = 0;
  $('drop').hidden = true;
  const [file] = e.dataTransfer.files;
  if (!file || !canDrop(e)) return;
  if (mode) await goHome();
  openFile(file);
});

// ---- Settings ----

setUpSettings(async (key) => {
  if (!mode) return;
  if (key === 'maxFaces') {
    await engine.detector.setMaxFaces(settings.maxFaces);
    await mode.refresh?.();
  } else mode.redraw();
});
function showCalibrationState() {
  const count = engine?.tracker.calibrations.length ?? 0;
  $('calibration-state').textContent = count ? `Calibrated faces: ${count}` : 'No face calibrated';
  $('clear-calibration').disabled = !count;
}
for (const button of document.querySelectorAll('.open-settings')) {
  button.addEventListener('click', () => { showCalibrationState(); $('settings').showModal(); });
}
$('settings').addEventListener('click', (e) => { if (e.target === $('settings')) $('settings').close(); });
$('clear-calibration').addEventListener('click', () => {
  engine.tracker.clearCalibration();
  mode.redraw();
  showCalibrationState();
});

hero.start();
