// Turns an uploaded video into the same video with everything drawn on it.
// First choice: read, draw and write every frame (Mediabunny + WebCodecs). Fallback: play it and record.

import { openSink } from './file-sink.js';
import { startRecording } from './recorder.js';
import { fileName } from './ui.js';

const library = () => import('mediabunny');

export class ExportCanceled extends Error {}

/** What is in the file and whether this browser can export it frame by frame. */
export async function inspect(file) {
  const M = await library();
  const input = new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) return { ok: false };
    const audio = await input.getPrimaryAudioTrack();
    const [displayWidth, displayHeight, codec, stats, start, end] = await Promise.all([
      video.getDisplayWidth(), video.getDisplayHeight(), video.getCodec(), video.computePacketStats(), input.getFirstTimestamp(), input.computeDuration(),
    ]);
    const width = 2 * Math.round(displayWidth / 2), height = 2 * Math.round(displayHeight / 2); // encoders need even sizes
    const fps = stats.averagePacketRate || 30;
    const pixels = width * height * fps;
    // Redrawn lines cost extra bits, and newer codecs than H.264 pack the same picture into fewer.
    const bitrate = Math.round(Math.min(pixels * 0.3, Math.max(pixels * 0.11, stats.averageBitrate * (codec === 'avc' ? 1.3 : 1.9))));
    const quality = new M.Quality({ bitrate });
    const canDecode = typeof VideoDecoder !== 'undefined' && await video.canDecode();
    const target = typeof VideoEncoder === 'undefined' ? null
      : await M.getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width, height, quality });
    return {
      ok: canDecode && !!target,
      width, height, fps, codec, target, bitrate,
      frames: stats.packetCount,
      seconds: end - Math.max(0, start),
      hdr: await video.hasHighDynamicRange(),
      hasSound: !!audio,
      keepsSound: !!audio && (await audio.getCodec() === 'aac' || await audio.canDecode()),
      bytes: (bitrate * (end - start)) / 8 * 1.03 + (audio ? 24_000 * (end - start) : 0),
    };
  } finally {
    input.dispose();
  }
}

/**
 * `engine`: draws on a canvas of its own. `onProgress(share 0..1)`. `signal`: AbortSignal for Cancel.
 * Returns { file, cleanUp, note }.
 */
export async function exportFrames(source, info, engine, { onProgress, signal }) {
  const M = await library();
  const input = new M.Input({ source: new M.BlobSource(source), formats: M.ALL_FORMATS });
  const sink = await openSink();
  let conversion = null;
  try {
    if (info.keepsSound) await prepareSound(M, input);
    engine.resize(info.width, info.height);
    await engine.reset();

    const output = new M.Output({
      format: new M.Mp4OutputFormat({ fastStart: false }), // the index goes last, so nothing has to wait in memory
      target: new M.StreamTarget(new WritableStream({
        write: ({ data, position }) => sink.write(position, data),
      }), { chunked: true, chunkSize: 4 * 2 ** 20 }),
    });
    let done = 0;
    conversion = await M.Conversion.init({
      input,
      output,
      tracks: 'primary',
      showWarnings: false,
      video: {
        codec: info.target,
        quality: new M.Quality({ bitrate: info.bitrate }),
        width: info.width,
        height: info.height,
        fit: 'fill',
        allowTransformationMetadata: false, // turn the picture itself, so it is upright in every app
        forceTranscode: true,
        keyFrameInterval: 2,
        process: (sample) => {
          engine.frame((ctx, w, h) => sample.draw(ctx, 0, 0, w, h), sample.timestamp * 1000);
          done += 1;
          onProgress(Math.min(0.995, done / Math.max(1, info.frames)));
          return engine.canvas;
        },
      },
      // AAC is copied untouched, so it stays in sync and loses nothing. Anything else becomes AAC, which plays everywhere.
      audio: async (track) => (await track.getCodec() === 'aac' ? {} : { codec: 'aac', quality: new M.Quality({ bitrate: 192_000 }) }),
    });
    const usesVideo = conversion.utilizedTracks.some((t) => t.type === 'video');
    if (!conversion.isValid || !usesVideo || (info.keepsSound && conversion.utilizedTracks.length < 2)) {
      throw new Error(`Cannot convert: ${conversion.discardedTracks.map((d) => d.reason).join(', ')}`);
    }
    const cancel = () => conversion.cancel().catch(() => {});
    if (signal.aborted) throw new ExportCanceled();
    signal.addEventListener('abort', cancel, { once: true });
    await conversion.execute();
    const blob = await sink.finish();
    onProgress(1);
    return {
      file: new File([blob], fileName('mp4'), { type: 'video/mp4' }),
      cleanUp: () => sink.delete(),
      note: '',
    };
  } catch (error) {
    await sink.remove();
    if (signal.aborted) throw new ExportCanceled();
    throw error;
  } finally {
    input.dispose();
  }
}

/** Phones record AAC, which is copied. For other sound, load a small AAC encoder if the browser has none. */
async function prepareSound(M, input) {
  const track = await input.getPrimaryAudioTrack();
  if (await track.getCodec() === 'aac' || await M.canEncodeAudio('aac')) return;
  const { registerAacEncoder } = await import('../vendor/mediabunny/aac-encoder.min.mjs');
  registerAacEncoder();
}

/** For browsers without WebCodecs: play the video once and record the canvas. Slow devices may drop frames. */
export async function exportByPlaying(film, engine, { width, height }, { onProgress, signal, onFrames }) {
  const scale = Math.min(1, 1920 / Math.max(width, height));
  engine.resize(2 * Math.round((width * scale) / 2), 2 * Math.round((height * scale) / 2));
  await engine.reset();

  // The sound goes into the file and not to the speakers.
  const audio = soundOf(film);
  await audio.context.resume();
  audio.toFile();
  const before = { muted: film.muted, volume: film.volume };
  Object.assign(film, { muted: false, volume: 1 });
  let recorder = null;
  let stopFrames = () => {};
  try {
    await seekTo(film, 0);
    const paint = (ctx, w, h) => ctx.drawImage(film, 0, 0, w, h);
    engine.frame(paint, 0);
    recorder = startRecording(engine.canvas, audio.stream.getAudioTracks());
    stopFrames = onFrames(film, (time) => {
      engine.frame(paint, time * 1000);
      onProgress(Math.min(0.995, time / film.duration));
    });
    await new Promise((resolve, reject) => {
      film.addEventListener('ended', resolve, { once: true });
      film.addEventListener('error', () => reject(new Error('Playback failed')), { once: true });
      signal.addEventListener('abort', () => reject(new ExportCanceled()), { once: true });
      film.play().catch(reject);
    });
    const file = await recorder.stop();
    onProgress(1);
    return { file, cleanUp: () => {}, note: 'Made by playing and recording, so the quality may be lower than the original.' };
  } catch (error) {
    await recorder?.cancel();
    throw error;
  } finally {
    stopFrames();
    film.pause();
    Object.assign(film, before);
    audio.toSpeakers();
  }
}

let sound = null;
/** A <video> can be connected to Web Audio only once, so keep the connection. */
function soundOf(film) {
  if (!sound) {
    const context = new AudioContext();
    const node = context.createMediaElementSource(film);
    const file = context.createMediaStreamDestination();
    sound = {
      context,
      stream: file.stream,
      toFile() { node.disconnect(); node.connect(file); },
      toSpeakers() { node.disconnect(); node.connect(context.destination); },
    };
  }
  return sound;
}

export function seekTo(video, time) {
  if (!video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - time) < 1e-4) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const done = () => { video.removeEventListener('error', fail); resolve(); };
    const fail = () => { video.removeEventListener('seeked', done); reject(video.error ?? new Error('Cannot read the video')); };
    video.addEventListener('seeked', done, { once: true });
    video.addEventListener('error', fail, { once: true });
    video.currentTime = time;
  });
}
