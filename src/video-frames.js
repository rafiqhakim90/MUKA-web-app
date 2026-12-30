// Calls back once for every new picture a <video> shows. Returns a function that stops it.

export function onVideoFrames(video, callback) {
  let running = true;
  let lastSeen = performance.now();
  let lastTime = -1;
  const exact = 'requestVideoFrameCallback' in video;

  const deliver = (time) => {
    lastSeen = performance.now();
    lastTime = time;
    callback(time);
  };
  const onFrame = (_, { mediaTime }) => {
    if (!running) return;
    video.requestVideoFrameCallback(onFrame);
    deliver(mediaTime);
  };
  if (exact) video.requestVideoFrameCallback(onFrame);

  // For browsers without frame callbacks, or that stop sending them for a hidden <video>.
  const poll = () => {
    if (!running) return;
    const silent = !exact || performance.now() - lastSeen > 600;
    if (silent && !video.paused && !video.seeking && video.readyState >= 2 && video.currentTime !== lastTime) deliver(video.currentTime);
    requestAnimationFrame(poll);
  };
  requestAnimationFrame(poll);
  return () => { running = false; };
}
