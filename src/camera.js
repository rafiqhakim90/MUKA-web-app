// Opening and switching cameras, and the microphone.

const PROBLEMS = {
  NotAllowedError: 'The camera is blocked. Allow the camera for this page in your browser settings, then try again.',
  NotFoundError: 'No camera was found on this device. You can still upload a video.',
  OverconstrainedError: 'No camera was found on this device. You can still upload a video.',
  NotReadableError: 'Another app is using the camera. Close that app, then try again.',
  AbortError: 'The camera stopped before it could start. Close other apps that use it, then try again.',
  InsecureError: 'Browsers only allow the camera on https:// addresses or localhost.',
};
export const cameraProblem = (error) => PROBLEMS[error.name] ?? null;

export const isPhone = matchMedia('(pointer: coarse)').matches;

export class Camera {
  stream = null;
  facing = 'user';
  #deviceId = null; // laptops with several webcams: which one

  constructor(video) {
    this.video = video;
  }

  /** Only a selfie or laptop view is mirrored, never the back camera. */
  get mirrored() {
    const side = this.stream?.getVideoTracks()[0]?.getSettings().facingMode;
    return (side || this.facing) !== 'environment';
  }

  async open() {
    if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('', 'InsecureError');
    this.close(); // phones cannot run two cameras at once
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        ...(this.#deviceId ? { deviceId: { exact: this.#deviceId } } : { facingMode: this.facing }),
        // Phones: 4:3 shows more of the room than 16:9, so more faces fit.
        width: { ideal: isPhone ? 1280 : 1920 },
        height: { ideal: isPhone ? 960 : 1080 },
        frameRate: { ideal: 30 },
      },
    });
    this.video.srcObject = this.stream;
    await this.video.play();
  }

  async canSwitch() {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === 'videoinput').length > 1;
  }

  /** Phones: front or back. Laptops: the next webcam. Goes back to the old one if that fails. */
  async switch() {
    const before = [this.facing, this.#deviceId];
    if (isPhone) this.facing = this.facing === 'user' ? 'environment' : 'user';
    else {
      const current = this.stream?.getVideoTracks()[0]?.getSettings().deviceId;
      const ids = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput').map((d) => d.deviceId);
      this.#deviceId = ids[(ids.indexOf(current) + 1) % ids.length];
    }
    try {
      await this.open();
    } catch (error) {
      [this.facing, this.#deviceId] = before;
      await this.open();
      throw error;
    }
  }

  close() {
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.video.srcObject = null;
  }
}

/** Asks for the microphone. Called only when the setting is turned on. */
export async function openMicrophone() {
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    throw new Error({
      NotAllowedError: 'The microphone is blocked. Allow it for this page in your browser settings.',
      NotFoundError: 'No microphone was found.',
      NotReadableError: 'Another app is using the microphone.',
    }[error.name] ?? 'The microphone could not start.', { cause: error });
  }
}
