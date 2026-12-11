// Turns an uploaded file into the picture Sylo keeps for a collectible, or refuses it.
//
// Nothing a member of staff uploads is ever stored or served as it came in:
//   1. the size is checked (at most 2 MB);
//   2. the kind is decided by the first bytes of the file (the magic bytes), never by the name or the
//      content type the browser sent: only PNG, JPEG and WebP pass. SVG, HTML and everything else is refused;
//   3. the pixel size is read from the header before anything is decoded: a source of more than 16 million
//      pixels (or a side over 8192) is refused, so a tiny file cannot claim 30000x30000;
//   4. at most two pictures are decoded at the same time. The others wait their turn for a few seconds and are
//      then told the server is busy; at most ten may wait in all, and at most two for the same server (more are
//      told at once), so one server cannot fill the queue for the others. A decode that takes too long gives its
//      place back (decoding and scaling a big picture takes real work, and a request must not be able to start
//      dozens of them at once, or to hold a place for good);
//   5. the picture is decoded by @napi-rs/canvas and drawn onto a new canvas of at most 512x512 (the aspect
//      ratio kept, never enlarged), and that canvas is encoded as a WebP (quality 85).
// The bytes that are stored are the new WebP, so metadata, appended data and anything that was not a real
// picture are gone. A still image only: an animated WebP becomes its first frame (a GIF is refused).
import { log } from './log.js';
import { imageDimensions } from './imageSize.js';

/** The largest upload, in bytes. */
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
/** The stored picture fits in a square of this many pixels. */
export const MAX_SIDE = 512;
/** The quality of the stored WebP. */
export const WEBP_QUALITY = 85;
/** What is stored is always this. */
export const STORED_MIME = 'image/webp';
// What the decoder is willing to open: a side of at most 8192 pixels and 16 million pixels in all (a 12
// megapixel phone photo passes).
const MAX_SOURCE_SIDE = 8192;
const MAX_SOURCE_PIXELS = 16_000_000;
/** How many pictures are decoded at the same time, and how long another one waits for its turn. */
export const MAX_CONCURRENT_DECODES = 2;
export const DECODE_QUEUE_TIMEOUT_MS = 8000;
/** At most this many wait for a place in all, and this many for one server. */
export const MAX_WAITING_DECODES = 10;
export const MAX_WAITING_PER_OWNER = 2;
/** A decode (load, scale, encode) that takes longer than this gives its place back and is refused. */
export const DECODE_TIMEOUT_MS = 15_000;

const tooLarge = (maxBytes) =>
  new ImageError(`The image is larger than ${Math.round((maxBytes / 1048576) * 10) / 10} MB.`, 413);

/** A refusal with a sentence for the person who uploaded and the HTTP status to answer with. */
export class ImageError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ImageError';
    this.status = status;
  }
}

/**
 * The kind of image a buffer is by its first bytes: 'png', 'jpeg' or 'webp', or null for anything else. A GIF is
 * 'gif' only when the caller asks for it ({ gif: true }): every other caller refuses it, as it always did.
 */
export function sniffImage(buf, { gif = false } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (gif && /^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) return 'gif';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

let canvasMod;
async function canvas() {
  if (canvasMod === undefined) {
    try {
      canvasMod = await import('@napi-rs/canvas');
    } catch (err) {
      log.warn('collectibles', 'canvas unavailable: images cannot be processed', err.message);
      canvasMod = null;
    }
  }
  return canvasMod;
}

// --- the decode queue ------------------------------------------------------------------------------------------

let running = 0;
const waiting = [];

const busy = () => new ImageError('The server is busy processing pictures. Try again in a moment.', 503);

/**
 * Wait for one of the decode places. Resolves with a function that gives the place back. `owner` is who is
 * asking (the server): when the queue is full, or the owner already has its share of it waiting, the answer is
 * "busy" at once.
 */
function takePlace(timeoutMs, owner) {
  // A place that has been taken; giving it back (once) hands it to the next one waiting.
  const placeTaken = () => {
    let given = false;
    return () => {
      if (given) return;
      given = true;
      running -= 1;
      const next = waiting.shift();
      if (!next) return;
      clearTimeout(next.timer);
      running += 1;
      next.resolve(placeTaken());
    };
  };
  if (running < MAX_CONCURRENT_DECODES) {
    running += 1;
    return Promise.resolve(placeTaken());
  }
  if (waiting.length >= MAX_WAITING_DECODES) return Promise.reject(busy());
  if (owner != null && waiting.filter((w) => w.owner === owner).length >= MAX_WAITING_PER_OWNER) {
    return Promise.reject(busy());
  }
  return new Promise((resolve, reject) => {
    const entry = { resolve, timer: null, owner };
    entry.timer = setTimeout(() => {
      const at = waiting.indexOf(entry);
      if (at >= 0) waiting.splice(at, 1);
      reject(busy());
    }, timeoutMs);
    entry.timer.unref?.();
    waiting.push(entry);
  });
}

/** For tests: how many pictures are being decoded and how many wait. */
export const _decodeQueue = () => ({ running, waiting: waiting.length });

/**
 * Check and re-encode an uploaded file.
 * @param {Buffer} buf  the bytes of the file
 * @param {{ queueTimeoutMs?: number, owner?: string, decodeTimeoutMs?: number, loadImage?: Function,
 *   maxSide?: number, quality?: number, maxBytes?: number }} [opts]
 *   `owner`: who asks (the server id), for the share of the queue. `loadImage` replaces the decoder (tests only).
 *   `maxSide` and `quality`: the size and the WebP quality of what is stored (a collectible: 512 and 85; the
 *   background of a public page asks for more, see db/publicLook.js). `maxBytes`: the largest upload (2 MB unless
 *   a caller asks for more: ticket images allow 8 MB). Every other check is the same.
 * @returns {Promise<{ data: Buffer, mime: string, width: number, height: number, kind: string }>}
 * @throws {ImageError}
 */
export async function processImage(
  buf,
  {
    queueTimeoutMs = DECODE_QUEUE_TIMEOUT_MS,
    owner = null,
    decodeTimeoutMs = DECODE_TIMEOUT_MS,
    loadImage = null,
    maxSide = MAX_SIDE,
    quality = WEBP_QUALITY,
    maxBytes = MAX_UPLOAD_BYTES,
  } = {}
) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) throw new ImageError('Choose an image to upload.');
  if (buf.length > maxBytes) throw tooLarge(maxBytes);
  const kind = sniffImage(buf);
  if (!kind) throw new ImageError('Use a PNG, JPEG or WebP image.');

  const size = imageDimensions(buf);
  if (
    !size ||
    !(size.width >= 1 && size.height >= 1) ||
    size.width > MAX_SOURCE_SIDE ||
    size.height > MAX_SOURCE_SIDE ||
    size.width * size.height > MAX_SOURCE_PIXELS
  ) {
    throw new ImageError(
      'That image is too large in pixels (at most 16 megapixels), or it is not a valid image.'
    );
  }

  const mod = await canvas();
  if (!mod) throw new ImageError('This server cannot process images right now.', 503);

  const giveBack = await takePlace(queueTimeoutMs, owner);
  let timer;
  try {
    const decode = (async () => {
      let img;
      try {
        img = await (loadImage ?? mod.loadImage)(buf);
      } catch {
        throw new ImageError('That file is not a valid image.');
      }
      const w = Number(img?.width);
      const h = Number(img?.height);
      if (!(w >= 1 && h >= 1) || w * h > MAX_SOURCE_PIXELS)
        throw new ImageError('That file is not a valid image.');

      const scale = Math.min(1, maxSide / Math.max(w, h));
      const width = Math.max(1, Math.round(w * scale));
      const height = Math.max(1, Math.round(h * scale));
      const surface = mod.createCanvas(width, height);
      const ctx = surface.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, width, height);
      const data = await surface.encode('webp', quality);
      if (sniffImage(data) !== 'webp')
        throw new ImageError('This server cannot process images right now.', 503);
      return { data, mime: STORED_MIME, width, height, kind };
    })();
    // If the timeout wins, the decode may still finish later: its result (or error) is dropped.
    decode.catch(() => {});
    const tooLong = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new ImageError('Processing that picture took too long. Try a smaller image.', 503)),
        decodeTimeoutMs
      );
    });
    return await Promise.race([decode, tooLong]);
  } finally {
    clearTimeout(timer);
    giveBack();
  }
}

/**
 * Read the file of a multipart upload (the field `file`) from a request, with a hard limit on the bytes
 * read, and return it as a Buffer. The multipart envelope is parsed by the platform's own parser
 * (Response.formData()), after the size has been capped, so nothing larger than the limit is ever held.
 * @param {import('express').Request} req
 * @param {{ maxBytes?: number }} [opts]  the largest file (2 MB unless a caller asks for more)
 * @returns {Promise<Buffer>}
 * @throws {ImageError}
 */
export async function readUpload(req, opts) {
  return (await readUploadForm(req, opts)).buf;
}

// At most this many text fields come out of an upload form (the rest are dropped).
const MAX_FORM_FIELDS = 16;

/**
 * Like readUpload, and also the plain text fields of the form (a ticket message sends its text with the image).
 * The limits are the same: the envelope is capped before it is parsed, and the file is checked against `maxBytes`.
 * Only string fields come out (never another file), at most 16 of them; the caller checks their length.
 * @param {import('express').Request} req
 * @param {{ maxBytes?: number }} [opts]
 * @returns {Promise<{ buf: Buffer, fields: Record<string, string> }>}
 * @throws {ImageError}
 */
export async function readUploadForm(req, { maxBytes = MAX_UPLOAD_BYTES } = {}) {
  const type = String(req.headers['content-type'] ?? '');
  if (!/^multipart\/form-data;\s*boundary=/i.test(type)) {
    throw new ImageError('Send the image as a multipart upload.', 415);
  }
  // The envelope adds a little to the file: allow 64 KB for it.
  const limit = maxBytes + 64 * 1024;
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) {
    req.resume();
    throw tooLarge(maxBytes);
  }
  // Read to the end, keeping at most `limit` bytes. A body that goes on far past the limit (a lying or
  // missing Content-Length) is cut off; a body just past it is read and dropped so the refusal can be sent.
  const chunks = [];
  let total = 0;
  await new Promise((resolve, reject) => {
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total <= limit) chunks.push(chunk);
      else if (total > limit * 4) req.destroy();
    });
    req.on('end', resolve);
    req.on('close', resolve);
    req.on('error', reject);
  });
  if (total > limit) throw tooLarge(maxBytes);
  let form;
  try {
    form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': type } }).formData();
  } catch {
    throw new ImageError('The upload could not be read.');
  }
  const file = form.get('file');
  if (!file || typeof file === 'string' || typeof file.arrayBuffer !== 'function') {
    throw new ImageError('Choose an image to upload.');
  }
  if (file.size > maxBytes) throw tooLarge(maxBytes);
  const fields = {};
  for (const [name, value] of form.entries()) {
    if (typeof value !== 'string' || Object.keys(fields).length >= MAX_FORM_FIELDS) continue;
    if (name !== '__proto__' && !Object.hasOwn(fields, name)) fields[name] = value;
  }
  return { buf: Buffer.from(await file.arrayBuffer()), fields };
}
