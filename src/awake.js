// Stops the screen from sleeping while the camera runs or an export works.

let wanted = false;
let lock = null;

async function request() {
  if (!wanted || document.visibilityState !== 'visible' || (lock && !lock.released)) return;
  try {
    lock = await navigator.wakeLock?.request('screen');
    if (!wanted) await lock?.release();
  } catch { /* low battery mode: nothing to do */ }
}
document.addEventListener('visibilitychange', request); // the browser drops the lock when the page is hidden

export function keepAwake(on) {
  wanted = on;
  if (on) request();
  else lock?.release().catch(() => {});
}
