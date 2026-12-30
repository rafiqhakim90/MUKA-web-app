// Writes the exported file straight to this browser's private disk space, so long videos never sit in memory.
let handle = null;

self.onmessage = async ({ data: { id, action, name, position, data } }) => {
  try {
    if (action === 'open') {
      const folder = await navigator.storage.getDirectory();
      const file = await folder.getFileHandle(name, { create: true });
      handle = await file.createSyncAccessHandle();
      handle.truncate(0);
    } else if (action === 'write') {
      const bytes = new Uint8Array(data);
      let done = 0;
      while (done < bytes.length) {
        const n = handle.write(bytes.subarray(done), { at: position + done });
        if (!n) throw new DOMException('The device is out of storage space', 'QuotaExceededError');
        done += n;
      }
    } else if (action === 'close') {
      handle?.flush();
      handle?.close();
      handle = null;
    }
    self.postMessage({ id });
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: error.message } });
  }
};
