// Mode 1: the live camera and recording it.

import { keepAwake } from './awake.js';
import { Camera, openMicrophone } from './camera.js';
import { canRecord, startRecording } from './recorder.js';
import { $, clockText, showResult, toast } from './ui.js';
import { onVideoFrames } from './video-frames.js';

export class LiveMode {
  #camera = new Camera($('camera'));
  #engine = null;
  #stopFrames = null;
  #recording = null;
  #microphone = null;
  #busy = false;
  #hintTimer = 0;

  /** `onLost`: the camera went away while running. */
  constructor(onLost) {
    this.onLost = onLost;
    $('record').addEventListener('click', () => this.#toggleRecording());
    $('flip').addEventListener('click', () => this.#switchCamera());
    $('mic').addEventListener('change', () => this.#toggleMicrophone());
    document.addEventListener('visibilitychange', () => {
      if (this.running && document.visibilityState === 'visible') $('camera').play().catch(() => {});
    });
  }

  get running() { return !!this.#stopFrames; }
  get engine() { return this.#engine; }

  openCamera() { return this.#camera.open(); }
  closeCamera() { this.#camera.close(); }

  async start(engine) {
    this.#engine = engine;
    engine.tracker.clearCalibration();
    await engine.reset();
    this.#watch();
    this.#stopFrames = onVideoFrames($('camera'), () => this.#frame());
    keepAwake(true);
    $('hint').textContent = 'Look neutral and tap Calibrate for better readings';
    $('hint').hidden = false;
    this.#hintTimer = setTimeout(() => { $('hint').hidden = true; }, 9000);
    $('record').hidden = !canRecord();
    $('flip').hidden = !(await this.#camera.canSwitch());
  }

  async stop() {
    this.#stopFrames?.();
    this.#stopFrames = null;
    clearTimeout(this.#hintTimer);
    $('hint').hidden = true;
    const recording = this.#recording;
    this.#endRecordingView();
    await recording?.cancel();
    this.#closeMicrophone();
    this.#camera.close();
    keepAwake(false);
  }

  calibrate() {
    $('hint').hidden = true;
    return this.#engine.calibrate(this.#paint);
  }
  redraw() { if (this.running) this.#engine.redraw(this.#paint); }

  #paint = (ctx, width, height) => {
    const video = $('camera');
    if (!video.videoWidth) return;
    // Turning the phone while recording changes the camera's shape but not the file's: fit it inside.
    const scale = Math.min(width / video.videoWidth, height / video.videoHeight);
    const w = video.videoWidth * scale, h = video.videoHeight * scale;
    ctx.save();
    if (this.#camera.mirrored) {
      ctx.translate(width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, (width - w) / 2, (height - h) / 2, w, h);
    ctx.restore();
  };

  #frame() {
    const video = $('camera');
    if (this.#busy || video.readyState < 2 || !video.videoWidth) return;
    if (!this.#recording) this.#engine.resize(2 * Math.round(video.videoWidth / 2), 2 * Math.round(video.videoHeight / 2)); // encoders need even sizes
    this.#engine.tryFrame(this.#paint, performance.now());
    if (this.#recording) $('clock').textContent = clockText((performance.now() - this.#recording.since) / 1000);
  }

  #watch() {
    this.#camera.stream.getVideoTracks()[0].addEventListener('ended', () => { if (this.running) this.onLost(); });
  }

  async #switchCamera() {
    if (this.#busy || this.#recording) return;
    this.#busy = true;
    $('flip').disabled = true;
    try {
      await this.#camera.switch();
    } catch (error) {
      console.warn(error);
      if (!this.#camera.stream) return this.onLost();
      toast('That camera could not start.');
    } finally {
      this.#busy = false;
      $('flip').disabled = false;
    }
    this.#watch();
    await this.#engine.reset();
  }

  async #toggleMicrophone() {
    $('mic-problem').textContent = '';
    if (!$('mic').checked) return this.#closeMicrophone();
    try {
      this.#microphone = await openMicrophone();
      if (!$('mic').checked || !this.running) this.#closeMicrophone();
    } catch (error) {
      $('mic').checked = false;
      $('mic-problem').textContent = error.message;
    }
  }

  #closeMicrophone() {
    this.#microphone?.getTracks().forEach((t) => t.stop());
    this.#microphone = null;
    $('mic').checked = false;
  }

  async #toggleRecording() {
    if (!this.#recording) {
      try {
        const recorder = startRecording($('stage'), this.#microphone?.getAudioTracks() ?? []);
        this.#recording = Object.assign(recorder, { since: performance.now() });
      } catch (error) {
        console.error(error);
        return toast('This browser could not start recording.');
      }
      $('record').setAttribute('aria-pressed', 'true');
      $('record').lastElementChild.textContent = 'Stop';
      $('clock').textContent = '0:00';
      $('clock').hidden = false;
      $('flip').disabled = $('mic').disabled = true;
      return;
    }
    const recording = this.#recording;
    this.#endRecordingView();
    $('record').disabled = true;
    try {
      showResult({ file: await recording.stop() });
    } catch (error) {
      console.error(error);
      toast('The recording failed. Please try again.');
    }
    $('record').disabled = false;
  }

  #endRecordingView() {
    this.#recording = null;
    $('record').setAttribute('aria-pressed', 'false');
    $('record').lastElementChild.textContent = 'Record';
    $('clock').hidden = true;
    $('flip').disabled = $('mic').disabled = false;
  }
}
