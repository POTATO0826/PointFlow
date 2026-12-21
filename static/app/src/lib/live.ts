/** Only computers can share a tab. */
export const canWatch = () => typeof navigator.mediaDevices?.getDisplayMedia === 'function';

/**
 * Asks the browser for one tab, window or screen to watch. The browser shows its own chooser every time.
 * Returns null when the visitor closes it. Has to be called straight from a click.
 */
export async function watch(): Promise<MediaStream | null> {
  // Without this the browser jumps to the shared tab. Not every browser has it.
  const Controller = (window as any).CaptureController;
  const controller = Controller ? new Controller() : undefined;
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: 'browser', frameRate: 15 }, audio: false,
      controller, selfBrowserSurface: 'exclude', surfaceSwitching: 'include',
    } as DisplayMediaStreamOptions);
    try { controller?.setFocusBehavior('no-focus-change'); } catch { /* only applies to tabs and windows */ }
    return stream;
  } catch (e) {
    const { name, message } = e as DOMException;
    if (/polic/i.test(message)) throw new Error('This page does not let apps watch a tab. Take a screenshot and paste it here instead.');
    if (/system/i.test(message)) throw new Error('Your computer is blocking screen sharing for this browser. Share a tab instead, or allow the browser under screen recording in your privacy settings.');
    if (name === 'NotAllowedError' || name === 'AbortError') return null;
    throw new Error('The live view could not start. Take a screenshot and paste it here instead.');
  }
}

export const stop = (stream: MediaStream | null) => stream?.getTracks().forEach((t) => t.stop());

/** The picture on screen right now, at full size. Stays in this browser. */
export function still(video: HTMLVideoElement): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext('2d')!.drawImage(video, 0, 0);
  return new Promise((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error('That moment could not be captured.'))), 'image/png'));
}
