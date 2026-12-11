// The picture of a message on the member's web ticket page, checked in the browser before it is sent (the server
// checks everything again by the picture's own bytes: this only saves a trip and scales big phone photos down).
//
//   - PNG, JPEG, WebP and GIF are taken, by the kind the browser says (the server decides by the bytes);
//   - a still picture bigger than 2560 pixels on its long side is scaled down to that, so a 24 megapixel phone photo
//     comes in under the server's limit of 16 megapixels and is not sent at full size over a mobile connection;
//   - a GIF is sent as it is (scaling would end the animation), so it has to fit in the limit as it is;
//   - nothing bigger than 8 MB is sent.

export const IMAGE_LIMITS = Object.freeze({ maxBytes: 8 * 1024 * 1024, maxSide: 2560 });
export const IMAGE_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
export const IMAGE_ACCEPT = IMAGE_TYPES.join(',');

const TOO_BIG = 'That image is larger than 8 MB. Choose a smaller one.';

/**
 * Scale a still picture down so its long side is at most `maxSide`. Resolves to the new file, or null when the picture
 * does not need it or the browser cannot do it (the caller then sends the original if it fits).
 * @param {File} file
 * @param {number} maxSide
 * @returns {Promise<File | null>}
 */
export async function scaleDown(file, maxSide = IMAGE_LIMITS.maxSide) {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return null;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return null;
  }
  try {
    const long = Math.max(bitmap.width, bitmap.height);
    if (long <= maxSide) return null;
    const ratio = maxSide / long;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
    canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    // A picture with transparency stays a PNG; a photo becomes a WebP (a smaller file than the phone's JPEG).
    const type = file.type === 'image/png' ? 'image/png' : 'image/webp';
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.85));
    if (!blob) return null;
    const name = (file.name || 'image').replace(/\.[^.]+$/, '') + (type === 'image/png' ? '.png' : '.webp');
    return new File([blob], name, { type });
  } finally {
    bitmap.close?.();
  }
}

/**
 * Check a chosen file and scale it if need be.
 * @param {File | null | undefined} file
 * @param {{ maxBytes?: number, scale?: (file: File) => Promise<File | null> }} [o]
 * @returns {Promise<{ ok: true, file: File } | { ok: false, error: string }>}
 */
export async function prepareImage(file, { maxBytes = IMAGE_LIMITS.maxBytes, scale = scaleDown } = {}) {
  if (!file) return { ok: false, error: 'Choose an image.' };
  if (!IMAGE_TYPES.includes(file.type)) return { ok: false, error: 'Use a PNG, JPEG, WebP or GIF image.' };
  if (file.type === 'image/gif')
    return file.size > maxBytes ? { ok: false, error: TOO_BIG } : { ok: true, file };
  let out;
  try {
    out = (await scale(file)) ?? file;
  } catch {
    out = file;
  }
  if (out.size > maxBytes) return { ok: false, error: TOO_BIG };
  return { ok: true, file: out };
}
