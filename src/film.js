// Mode 2: an uploaded video. Preview, scrub, and export.

import { keepAwake } from './awake.js';
import { isPhone } from './camera.js';
import { Engine } from './engine.js';
import { ExportCanceled, exportByPlaying, exportFrames, inspect, seekTo } from './exporter.js';
import { freeSpace, removeOldExports } from './file-sink.js';
import { $, clockText, settings, showResult, toast } from './ui.js';
import { onVideoFrames } from './video-frames.js';

const PREVIEW_SIZE = 1920; // longest side of the preview; the export keeps the original size
const MB = 1_000_000;
// Suggested limits before the user is warned. A phone gets hot and slow, and may close a heavy page.
const LONG_MINUTES = isPhone ? 5 : 30;
const MEMORY_LIMIT = isPhone ? 300 * MB : 1500 * MB; // only where the browser gives no disk space

const UNREADABLE = 'This browser cannot read that video. Convert it to MP4 (H.264) and try again, for example with the free HandBrake app.';
const friendly = (message) => Object.assign(new Error(message), { friendly: message });

export class FilmMode {
  #film = $('film');
  #engine = null;
  #file = null;
  #info = null; // promise
  #stopFrames = null;
  #jump = Promise.resolve();
  #wantedTime = null;
  #resetting = false;
  #job = null;

  constructor() {
    $('play').addEventListener('click', () => this.#togglePlay());
    $('seek').addEventListener('input', () => this.#scrub(Number($('seek').value)));
    $('export').addEventListener('click', () => this.#planExport());
    $('export-start').addEventListener('click', () => this.#runExport());
    $('export-close').addEventListener('click', () => $('exporter').close());
    $('export-cancel').addEventListener('click', () => this.#job?.abort());
    $('exporter').addEventListener('cancel', (e) => { if (this.#job) e.preventDefault(); });
    for (const type of ['play', 'pause', 'ended']) {
      this.#film.addEventListener(type, () => {
        if (this.#job) return;
        document.body.classList.toggle('playing', !this.#film.paused);
        $('play').setAttribute('aria-label', this.#film.paused ? 'Play' : 'Pause');
        keepAwake(!this.#film.paused);
      });
    }
    addEventListener('keydown', (e) => {
      if (e.code !== 'Space' || !this.running || e.target.closest?.('button, dialog')) return;
      e.preventDefault();
      this.#togglePlay();
    });
    addEventListener('beforeunload', (e) => { if (this.#job) e.preventDefault(); });
    removeOldExports();
  }

  get running() { return !!this.#stopFrames; }

  /** Opens the file far enough to know that this browser can show it. */
  async load(file) {
    this.#file = file;
    const film = this.#film;
    film.src = URL.createObjectURL(file);
    try {
      await new Promise((resolve, reject) => {
        film.onloadeddata = resolve;
        film.onerror = () => reject(film.error);
        film.load();
        // iPhones load no picture before playback starts, and only allow that without sound.
        setTimeout(() => {
          if (film.readyState >= 2) return;
          film.muted = true;
          film.play().catch(() => {});
        }, 600);
        setTimeout(() => reject(new Error('Loading timed out')), 25_000);
      });
      film.pause();
      film.muted = false;
      if (!film.videoWidth) throw new Error('No picture'); // some browsers play only the sound
      await seekTo(film, 0);
    } catch (error) {
      console.warn(error);
      throw friendly(UNREADABLE);
    } finally {
      film.onloadeddata = film.onerror = null;
    }
    this.#info = inspect(file).catch((error) => {
      console.warn('Cannot inspect the file', error);
      return { ok: false };
    });
  }

  async start(engine) {
    this.#engine = engine;
    const film = this.#film;
    const scale = Math.min(1, PREVIEW_SIZE / Math.max(film.videoWidth, film.videoHeight));
    engine.resize(2 * Math.round((film.videoWidth * scale) / 2), 2 * Math.round((film.videoHeight * scale) / 2));
    engine.tracker.clearCalibration();
    $('seek').max = film.duration;
    this.#stopFrames = onVideoFrames(film, (time) => this.#frame(time));
    await this.refresh();
  }

  async stop() {
    this.#job?.abort();
    this.#stopFrames?.();
    this.#stopFrames = null;
    const film = this.#film;
    film.pause();
    if (film.src) {
      URL.revokeObjectURL(film.src);
      film.removeAttribute('src');
      film.load();
    }
    this.#file = this.#info = null;
    this.#wantedTime = null;
    keepAwake(false);
  }

  calibrate() { return this.#engine.calibrate(this.#paint); }
  redraw() { if (this.running && !this.#job) this.#engine.redraw(this.#paint); }

  /** Detect again on the frame that is showing, from a clean start. */
  async refresh() {
    this.#resetting = true;
    await this.#engine.reset();
    this.#resetting = false;
    if (this.running) this.#frame(this.#film.currentTime);
  }

  #paint = (ctx, width, height) => ctx.drawImage(this.#film, 0, 0, width, height);

  #frame(time) {
    if (!this.running || this.#job || this.#resetting || this.#film.seeking) return;
    this.#engine.tryFrame(this.#paint, time * 1000);
    if (this.#wantedTime === null) this.#showTime(time);
  }

  #showTime(time) {
    $('seek').value = time;
    $('time').textContent = `${clockText(time)} / ${clockText(this.#film.duration)}`;
  }

  async #togglePlay() {
    const film = this.#film;
    if (!film.paused) return film.pause();
    if (film.ended) await this.#scrub(0);
    film.play().catch((error) => {
      console.warn(error);
      toast('The video could not play.');
    });
  }

  /** Follows the finger, but only starts the next jump when the last one has landed. */
  #scrub(time) {
    const idle = this.#wantedTime === null;
    this.#wantedTime = time;
    this.#showTime(time);
    if (!idle) return this.#jump;
    this.#jump = (async () => {
      while (this.#wantedTime !== null) {
        const target = this.#wantedTime;
        await seekTo(this.#film, target).catch(() => {});
        if (!this.running) return;
        await this.refresh();
        if (this.#wantedTime === target) this.#wantedTime = null;
      }
    })();
    return this.#jump;
  }

  // ---- Export ----

  async #planExport() {
    this.#film.pause();
    $('export').disabled = true;
    const info = await this.#info;
    $('export').disabled = false;
    if (!this.running) return;
    const film = this.#film;
    this.#plan = { info, fast: info.ok };
    const warnings = [];
    let stop = '';
    let facts = `${film.videoWidth} × ${film.videoHeight}, ${clockText(film.duration)}`;

    if (info.ok) {
      const megapixels = (info.width * info.height) / 1e6;
      const seconds = (info.frames * (this.#engine.detector.ms + 10 + megapixels * 16)) / 1000;
      facts = `${info.width} × ${info.height}, ${Math.round(info.fps * 100) / 100} fps, ${clockText(info.seconds)}, ${info.hasSound ? 'with sound' : 'no sound'}\n`
        + `Roughly ${timeText(seconds)} to process, about ${Math.max(1, Math.round(info.bytes / MB))} MB`;
      const free = await freeSpace();
      if (free !== null && info.bytes > free * 0.95) {
        stop = `Not enough free space: this needs about ${Math.round(info.bytes / MB)} MB and the browser has ${Math.round(free / MB)} MB. Free some space or trim the video first.`;
      } else if (free === null && info.bytes > MEMORY_LIMIT) {
        stop = `This video is too large for this browser: about ${Math.round(info.bytes / MB)} MB, and the limit is ${MEMORY_LIMIT / MB} MB. Trim it first, or use a laptop.`;
      }
      if (info.seconds > LONG_MINUTES * 60 || (isPhone && (seconds > 900 || (megapixels > 4 && info.seconds > 60)))) {
        warnings.push(isPhone
          ? 'This is a lot of work for a phone. It may get hot or stop halfway. A shorter clip or a laptop is safer. Plug in the charger.'
          : 'This is a long video. Plug in the charger and leave this page in front.');
      }
      if (info.hasSound && !info.keepsSound) warnings.push('This browser cannot read the sound in this video, so the export will be silent. Converting it to MP4 (H.264) first fixes that.');
      if (info.hdr) warnings.push('This is an HDR video. The export is in normal colours, so it may look slightly different.');
    } else {
      warnings.push('This browser cannot export this video frame by frame. MUKA will play it once and record it instead, so the quality may be lower and frames may be skipped.');
      facts += `\nTakes as long as the video itself: ${clockText(film.duration)}`;
    }
    this.#showPlan(facts, warnings, stop);
  }
  #plan = null;

  #showPlan(facts, warnings, stop) {
    $('export-facts').textContent = facts;
    $('export-warnings').replaceChildren(...[...(stop ? [stop] : []), ...warnings].map((text, i) => {
      const li = document.createElement('li');
      li.textContent = text;
      li.classList.toggle('stop', !!stop && i === 0);
      return li;
    }));
    $('export-start').hidden = !!stop;
    $('export-plan').hidden = false;
    $('export-work').hidden = true;
    if (!$('exporter').open) $('exporter').showModal();
  }

  async #runExport() {
    const { info, fast } = this.#plan;
    const film = this.#film;
    this.#job = new AbortController();
    const backTo = film.currentTime;
    const canvas = document.createElement('canvas');
    const engine = new Engine(canvas, this.#engine.detector, { ...settings });
    engine.tracker.calibrations = [...this.#engine.tracker.calibrations];
    $('export-view').replaceChildren(canvas);
    $('export-plan').hidden = true;
    $('export-work').hidden = false;
    $('export-cancel').disabled = false;
    const onProgress = progressDisplay();
    onProgress(0);
    keepAwake(true);

    const options = { onProgress, signal: this.#job.signal, onFrames: onVideoFrames };
    let made = null;
    let failure = null;
    const aborted = () => { $('export-cancel').disabled = true; };
    this.#job.signal.addEventListener('abort', aborted);
    try {
      made = fast
        ? await exportFrames(this.#file, info, engine, options)
        : await exportByPlaying(film, engine, { width: film.videoWidth, height: film.videoHeight }, options);
    } catch (error) {
      failure = error;
    }
    this.#job = null;
    keepAwake(false);
    document.title = 'MUKA';
    $('export-view').replaceChildren();
    canvas.width = canvas.height = 0; // gives the memory back at once on iPhones

    if (this.running) {
      if (!fast) await seekTo(film, backTo).catch(() => {});
      await this.refresh();
    }
    if (made) {
      $('exporter').close();
      showResult(made);
    } else if (failure instanceof ExportCanceled) {
      $('exporter').close();
      if (this.running) toast('Export canceled');
    } else {
      console.error(failure);
      const space = failure.name === 'QuotaExceededError';
      this.#plan = { info, fast: false };
      this.#showPlan('The export stopped before it was finished.', [space
        ? 'The device ran out of storage space. Free some space or trim the video, then export again.'
        : 'Start export now tries the simple way: MUKA plays the video once and records it, so the quality may be lower. To try the normal way again, tap Not now and then Export.'], '');
    }
  }
}

function timeText(seconds) {
  if (seconds < 50) return `${Math.max(5, Math.ceil(seconds / 5) * 5)} seconds`;
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes < 90 ? `${minutes} minute${minutes === 1 ? '' : 's'}` : `${(minutes / 60).toFixed(1)} hours`;
}

/** Shows %, and the time left from the speed of the last stretch. */
function progressDisplay() {
  const marks = [];
  let shown = 0;
  return (share) => {
    const now = performance.now();
    if (now - shown < 200 && share > 0 && share < 1) return;
    shown = now;
    marks.push([now, share]);
    while (marks.length > 2 && now - marks[0][0] > 20_000) marks.shift();
    const percent = `${Math.floor(share * 100)}%`;
    $('export-percent').textContent = percent;
    $('export-bar').value = share;
    document.title = `${percent} MUKA`;
    const [t0, s0] = marks[0];
    if (share >= 0.99) $('export-left').textContent = 'Finishing the file';
    else if (now - t0 > 1500 && share > s0) $('export-left').textContent = `About ${timeText((((1 - share) * (now - t0)) / (share - s0)) / 1000)} left`;
    else if (!share) $('export-left').textContent = 'Working out the time';
  };
}
