import type { Region } from '@core/shared/schema';

const MAX_CHARS = 440_000; // base64 characters; one upload must fit Forge's 500 KB request limit
const MAX_SIDE = 1600;

export async function decode(source: Blob): Promise<ImageBitmap> {
  if (!/^image\/(png|jpeg)$/.test(source.type)) throw new Error('Use a PNG or JPEG image.');
  if (source.size > 25_000_000) throw new Error('That image is over 25 MB.');
  try {
    return await createImageBitmap(source);
  } catch {
    throw new Error('That image could not be read.');
  }
}

export const toBlob = (base64: string, type: string) => new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type });

/** Cuts out one region at full resolution, then shrinks only as far as the upload limit requires. */
export function crop(bitmap: ImageBitmap, r: Region): { base64: string; url: string } {
  const sx = Math.round(r.x * bitmap.width);
  const sy = Math.round(r.y * bitmap.height);
  const sw = Math.max(1, Math.min(bitmap.width - sx, Math.round(r.w * bitmap.width)));
  const sh = Math.max(1, Math.min(bitmap.height - sy, Math.round(r.h * bitmap.height)));
  let scale = Math.min(1, MAX_SIDE / Math.max(sw, sh));
  for (let i = 0; i < 6; i++, scale *= 0.75) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(sw * scale));
    canvas.height = Math.max(1, Math.round(sh * scale));
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    for (const [type, quality] of [['image/png', undefined], ['image/jpeg', 0.9], ['image/jpeg', 0.75]] as const) {
      const url = canvas.toDataURL(type, quality);
      const base64 = url.slice(url.indexOf(',') + 1);
      if (base64.length <= MAX_CHARS) return { base64, url };
    }
  }
  throw new Error('That region is too detailed to send. Mark a smaller one.');
}
