// Records a canvas, with sound if given, to one video file while it plays.

import { fileName } from './ui.js';

const withSound = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.640028,opus', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'];
const silent = ['video/mp4;codecs=avc1.640028', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];

export const canRecord = () => typeof MediaRecorder !== 'undefined' && !!HTMLCanvasElement.prototype.captureStream;

/** `audioTracks`: MediaStreamTracks, may be empty. Returns { stop() -> Promise<File>, cancel() }. */
export function startRecording(canvas, audioTracks = [], fps = 30) {
  const picture = canvas.captureStream(fps);
  const stream = new MediaStream([...picture.getVideoTracks(), ...audioTracks]);
  const mimeType = (audioTracks.length ? withSound : silent).find((t) => MediaRecorder.isTypeSupported(t));
  const videoBitsPerSecond = Math.max(8_000_000, Math.round(canvas.width * canvas.height * fps * 0.13));
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond });
  const chunks = [];
  let failure = null;
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  recorder.onerror = (e) => { failure = e.error ?? new Error('Recording failed'); };
  recorder.start(1000);

  const end = () => new Promise((resolve) => {
    const done = () => {
      picture.getTracks().forEach((t) => t.stop());
      resolve();
    };
    if (recorder.state === 'inactive') done();
    else {
      recorder.onstop = done;
      recorder.stop();
    }
  });
  return {
    async stop() {
      await end();
      if (!chunks.length) throw failure ?? new Error('Nothing was recorded');
      const type = recorder.mimeType.split(';')[0];
      return tidy(new File(chunks, fileName(type.includes('mp4') ? 'mp4' : 'webm'), { type }));
    },
    async cancel() {
      await end();
      chunks.length = 0;
    },
  };
}

/**
 * Browsers write recordings as a live stream: no total length, and in pieces that some apps refuse.
 * Rewrite the container (the picture and sound are copied, not re-encoded). Any trouble: keep the original.
 */
async function tidy(file) {
  try {
    const M = await import('mediabunny');
    const mp4 = file.type.includes('mp4');
    const input = new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS });
    const target = new M.BufferTarget();
    if (file.size > 400_000_000) return file; // would need as much memory again
    const output = new M.Output({ format: mp4 ? new M.Mp4OutputFormat({ fastStart: 'in-memory' }) : new M.WebMOutputFormat(), target });
    const conversion = await M.Conversion.init({ input, output, copy: { mode: 'forced', shiftTolerance: Infinity }, showWarnings: false });
    if (!conversion.isValid || conversion.discardedTracks.length) return file;
    await conversion.execute();
    return new File([target.buffer], file.name, { type: file.type });
  } catch (error) {
    console.warn('Keeping the recording as the browser wrote it', error);
    return file;
  }
}
