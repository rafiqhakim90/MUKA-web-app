// Small shared pieces of the page: toast, settings, and the preview with Save, Share and Discard.

export const $ = (id) => document.getElementById(id);

let toastTimer = 0;
export function toast(text, ms = 3200) {
  $('toast').textContent = text;
  $('toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), ms);
}

export function clockText(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(s / 60) % 60, hours = Math.floor(s / 3600);
  const tail = String(s % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${tail}` : `${minutes}:${tail}`;
}

// ---- Settings ----

export const settings = { box: true, mesh: true, label: true, stats: false, maxFaces: 6 };
try {
  const saved = JSON.parse(localStorage.getItem('muka') ?? '{}');
  for (const key of Object.keys(settings)) if (typeof saved[key] === typeof settings[key]) settings[key] = saved[key];
} catch { /* private mode: defaults are fine */ }

const TOGGLES = { 'show-box': 'box', 'show-mesh': 'mesh', 'show-label': 'label', 'show-stats': 'stats' };

/** `onChange(key)` runs after a setting changed. */
export function setUpSettings(onChange) {
  const save = (key) => {
    try { localStorage.setItem('muka', JSON.stringify(settings)); } catch { /* see above */ }
    onChange(key);
  };
  for (const [id, key] of Object.entries(TOGGLES)) {
    $(id).checked = settings[key];
    $(id).addEventListener('change', () => { settings[key] = $(id).checked; save(key); });
  }
  for (let n = 1; n <= 10; n++) $('max-faces').append(new Option(n, n));
  $('max-faces').value = settings.maxFaces;
  $('max-faces').addEventListener('change', () => { settings.maxFaces = Number($('max-faces').value); save('maxFaces'); });
}

// ---- Preview of a finished video ----

const isApple = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let result = null;

/** `file`: the video. `note`: optional text. `cleanUp`: runs when the user is done with it. */
export function showResult({ file, note = '', cleanUp = () => {} }) {
  const url = URL.createObjectURL(file);
  result = { file, url, cleanUp, kept: false, sure: false };
  $('result-video').src = url;
  $('save').href = url;
  $('save').download = file.name;
  $('share').hidden = !navigator.canShare?.({ files: [file] });
  $('result-note').textContent = [
    note,
    isApple && !$('share').hidden ? 'To put it in Photos, tap Share, then Save Video.' : '',
  ].filter(Boolean).join(' ');
  $('discard').textContent = 'Discard';
  $('result').showModal();
}

function kept() {
  result.kept = true;
  $('discard').textContent = 'Close';
}
$('save').addEventListener('click', kept);
$('share').addEventListener('click', async () => {
  try {
    await navigator.share({ files: [result.file] });
    kept();
  } catch (error) {
    if (error.name !== 'AbortError') toast('Sharing did not work. Use Save instead.');
  }
});
$('discard').addEventListener('click', () => {
  if (!result.kept && !result.sure) { // one tap must not throw away a long export
    result.sure = true;
    $('discard').textContent = 'Tap again to discard';
    return;
  }
  $('result').close();
});
$('result').addEventListener('cancel', (e) => { if (!result.kept) e.preventDefault(); });
$('result').addEventListener('close', () => {
  $('result-video').pause();
  $('result-video').removeAttribute('src');
  $('result-video').load();
  const { url, cleanUp } = result;
  result = null;
  setTimeout(() => { URL.revokeObjectURL(url); cleanUp(); }, 30_000); // a download may still be reading it
});

export function fileName(extension) {
  const now = new Date();
  const two = (n) => String(n).padStart(2, '0');
  return `MUKA-${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}.${extension}`;
}
