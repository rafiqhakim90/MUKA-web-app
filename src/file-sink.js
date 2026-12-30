// Where an exported file goes while it is being written: on disk if the browser allows it, else in pieces in memory.

const PREFIX = 'muka-export-';

class DiskSink {
  kind = 'disk';
  #worker = new Worker(new URL('./file-sink-worker.js', import.meta.url));
  #waiting = new Map();
  #id = 0;
  #name = `${PREFIX}${Date.now()}.mp4`;

  constructor() {
    this.#worker.onmessage = ({ data: { id, error } }) => {
      const { resolve, reject } = this.#waiting.get(id);
      this.#waiting.delete(id);
      if (error) reject(new DOMException(error.message, error.name));
      else resolve();
    };
    this.#worker.onerror = (e) => {
      for (const { reject } of this.#waiting.values()) reject(new Error(e.message || 'File writer failed'));
      this.#waiting.clear();
    };
  }
  #ask(message, transfer = []) {
    return new Promise((resolve, reject) => {
      const id = ++this.#id;
      this.#waiting.set(id, { resolve, reject });
      this.#worker.postMessage({ id, ...message }, transfer);
    });
  }
  open() { return this.#ask({ action: 'open', name: this.#name }); }
  write(position, bytes) {
    const copy = bytes.slice().buffer;
    return this.#ask({ action: 'write', position, data: copy }, [copy]);
  }
  async finish() {
    await this.#ask({ action: 'close' });
    this.#worker.terminate();
    const folder = await navigator.storage.getDirectory();
    return (await folder.getFileHandle(this.#name)).getFile();
  }
  async remove() {
    await this.#ask({ action: 'close' }).catch(() => {});
    this.#worker.terminate();
    await removeFile(this.#name);
  }
  /** For after finish(): the worker is gone by then. */
  delete() { return removeFile(this.#name); }
}

class MemorySink {
  kind = 'memory';
  #blob = new Blob([]);
  async open() {}
  async write(position, bytes) {
    const size = this.#blob.size;
    this.#blob = new Blob(position === size
      ? [this.#blob, bytes]
      : [this.#blob.slice(0, position), ...(position > size ? [new Uint8Array(position - size)] : []), bytes, this.#blob.slice(position + bytes.length)]);
  }
  async finish() { return this.#blob; }
  async remove() { this.#blob = null; }
  async delete() { this.#blob = null; }
}

async function removeFile(name) {
  try {
    await (await navigator.storage.getDirectory()).removeEntry(name);
  } catch { /* already gone */ }
}

export async function openSink() {
  if (navigator.storage?.getDirectory && typeof Worker !== 'undefined') {
    const sink = new DiskSink();
    try {
      await sink.open();
      return sink;
    } catch (error) { // private windows refuse
      console.warn('No disk space for the export, using memory', error);
      sink.remove();
    }
  }
  return new MemorySink();
}

/** Free bytes on disk for this page, or null if the browser does not say. */
export async function freeSpace() {
  try {
    const { quota, usage } = await navigator.storage.estimate();
    return quota - usage;
  } catch {
    return null;
  }
}

/** Remove exports left behind by a closed or crashed page more than a day ago. */
export async function removeOldExports() {
  try {
    const folder = await navigator.storage.getDirectory();
    for await (const name of folder.keys()) {
      if (name.startsWith(PREFIX) && Date.now() - parseInt(name.slice(PREFIX.length), 10) > 86_400_000) await removeFile(name);
    }
  } catch { /* no private disk space here */ }
}
