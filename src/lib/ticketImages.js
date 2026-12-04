// What is accepted as an image in a web ticket, and what is stored.
//
// The rules are the ones of collectibleImage.js (the kind is decided by the first bytes, never by the file name or
// the content type; the pixel size is read from the header before anything is decoded; decodes are queued), with
// these differences for a conversation:
//   - up to 8 MB is accepted (a phone screenshot or photo), and the picture is kept up to 2560 pixels on its long
//     side (quality 85). The member page scales a bigger picture down in the browser first, so a 24 megapixel
//     photo stays under the server's limit of 16 megapixels.
//   - PNG, JPEG and WebP are decoded and encoded again as a WebP. What is stored is a new file: EXIF (and with it the
//     GPS position), comments, an appended zip or script and everything else that was not the picture are gone.
//   - A GIF is stored without anything but the picture: the header, the screen and colour tables, the image blocks,
//     the graphic control blocks (timing and transparency) and the looping block. Comment, plain-text, XMP and every
//     other application or unknown block is dropped (that is where a GIF keeps metadata such as a GPS position), and
//     so is whatever follows the trailer. The GIF has to be valid all the way through (the same block walk as the size
//     check), at most 4096 pixels on a side, at most 500 frames and at most 100 million pixels in all its frames. A
//     GIF made only of those blocks comes out byte for byte as it went in.
//   - Anything else (SVG, HTML, a PDF, a file named .png that is none of these) is refused.
//
// An upload also holds memory while it is read and decoded (the body is held several times, and a 16 megapixel decode
// is a few hundred megabytes), so acceptTicketImage lets at most 2 uploads run at once in the process and 1 per person;
// the rest are answered at once with "busy, try again" (503) or "you already have one running" (429).
//
// Nothing here writes a file: the caller stores the bytes (lib/ticketFiles.js) and the row (db/ticketWeb.js).
import { ImageError, processImage, readUploadForm, sniffImage } from './collectibleImage.js';
import { gifLayout } from './imageSize.js';

export { ImageError };

/** The limits of a ticket image, for the page and the tests. */
export const TICKET_IMAGE = Object.freeze({
  /** The largest upload, in bytes. */
  maxBytes: 8 * 1024 * 1024,
  /** A still picture is kept within this many pixels on its long side. */
  maxSide: 2560,
  /** The quality of the stored WebP. */
  quality: 85,
  /** A GIF may be at most this many pixels on a side. */
  maxGifSide: 4096,
  /** A GIF may have at most this many frames. */
  maxGifFrames: 500,
  /** The sum of width x height over all frames of a GIF may be at most this. */
  maxGifPixels: 100_000_000,
});

/** How many uploads are read and decoded at the same time (in the process, and for one person), and how long one may take. */
// (A plain object: a test shortens the timers.)
export const UPLOAD_LIMITS = {
  maxConcurrent: 2,
  perUser: 1,
  /** The whole upload has to be in by then. */
  timeoutMs: 60_000,
  /** No data for this long: the sender has stalled, and the place is given back. */
  idleMs: 10_000,
  /** After this long the upload has to be on its way to finish within timeoutMs, or it is cut off (a slow-loris). */
  rateCheckMs: 5000,
  /** The slowest an upload may go: a body of N bytes has rateCheckMs + max(N, floorBytes) / minBytesPerSec to arrive. */
  minBytesPerSec: 32 * 1024,
  /** A declared body smaller than this is judged as this big, so a tiny declared length cannot shrink the deadline to nothing. */
  floorBytes: 64 * 1024,
  /** After a cut, the connection is closed this long later (the answer needs a moment to leave). */
  dropAfterMs: 1000,
};

const NOT_AN_IMAGE = 'Use a PNG, JPEG, WebP or GIF image.';
const NOT_A_GIF = 'That file is not a valid GIF.';

/**
 * @typedef {{ buf: Buffer, mime: 'image/webp' | 'image/gif', ext: 'webp' | 'gif', width: number, height: number }} TicketImage
 */

const NETSCAPE_LOOP = 'NETSCAPE2.0';

/**
 * Check a GIF and rebuild it from the blocks that are the picture. See the header of this file for what is kept.
 * @returns {{ buf: Buffer, width: number, height: number }}
 * @throws {ImageError}
 */
function sanitiseGif(buf) {
  const layout = gifLayout(buf);
  if (!layout || !(layout.width >= 1 && layout.height >= 1)) throw new ImageError(NOT_A_GIF);
  if (layout.width > TICKET_IMAGE.maxGifSide || layout.height > TICKET_IMAGE.maxGifSide) {
    throw new ImageError(`That GIF is too large in pixels (at most ${TICKET_IMAGE.maxGifSide} on a side).`);
  }
  if (layout.end == null) throw new ImageError('That GIF is incomplete.');
  if (layout.frames > TICKET_IMAGE.maxGifFrames) {
    throw new ImageError(`That GIF has too many frames (at most ${TICKET_IMAGE.maxGifFrames}).`);
  }

  // gifLayout has walked the whole file, so the blocks are known to be well formed: this walk copies the ones to keep.
  const flags = buf[10];
  let i = 13 + (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  const parts = [buf.subarray(0, i)];
  let pixels = 0;
  // A graphic control block belongs to the picture block that follows it: it is kept only when an image comes next (one
  // in front of a dropped plain-text block goes with it, and two in a row leave the last), so the output never has a
  // control block with nothing to control.
  let pendingControl = null;
  const skipSubBlocks = () => {
    while (i < buf.length && buf[i] !== 0) i += 1 + buf[i];
    i += 1;
  };
  while (i < buf.length) {
    const type = buf[i];
    if (type === 0x3b) break;
    const start = i;
    if (type === 0x21) {
      const label = buf[i + 1];
      i += 2;
      skipSubBlocks();
      const length = i - start;
      // Exactly the two blocks that are part of how the picture plays, in exactly their own shape.
      const graphicControl = label === 0xf9 && length === 8 && buf[start + 2] === 4;
      const loop =
        label === 0xff &&
        length === 19 &&
        buf[start + 2] === 11 &&
        buf.toString('latin1', start + 3, start + 14) === NETSCAPE_LOOP &&
        buf[start + 14] === 3 &&
        buf[start + 15] === 1;
      if (graphicControl) pendingControl = buf.subarray(start, i);
      else if (loop) parts.push(buf.subarray(start, i));
      else if (label === 0x01) pendingControl = null; // plain text is dropped, and so is its control block
    } else {
      pixels += buf.readUInt16LE(i + 5) * buf.readUInt16LE(i + 7);
      if (pixels > TICKET_IMAGE.maxGifPixels) {
        throw new ImageError('That GIF has too many pixels in all its frames. Use a smaller or shorter one.');
      }
      const local = buf[i + 9];
      i += 10 + (local & 0x80 ? 3 * 2 ** ((local & 7) + 1) : 0) + 1;
      skipSubBlocks();
      if (pendingControl) parts.push(pendingControl);
      pendingControl = null;
      parts.push(buf.subarray(start, i));
    }
  }
  parts.push(Buffer.from([0x3b]));
  return { buf: Buffer.concat(parts), width: layout.width, height: layout.height };
}

/**
 * Check the bytes of an upload and turn them into what is stored. Not limited in how many run at once: an upload
 * from a request goes through acceptTicketImage.
 * @param {Buffer} bytes
 * @param {{ owner?: string }} [o]  who asks (the server key), for the share of the decode queue
 * @returns {Promise<TicketImage>}
 * @throws {ImageError}  with the status to answer with (400, 413 or 503)
 */
export async function processTicketImage(bytes, { owner = null } = {}) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new ImageError('Choose an image to upload.');
  if (bytes.length > TICKET_IMAGE.maxBytes) {
    throw new ImageError(`The image is larger than ${TICKET_IMAGE.maxBytes / 1048576} MB.`, 413);
  }
  const kind = sniffImage(bytes, { gif: true });
  if (!kind) throw new ImageError(NOT_AN_IMAGE);
  if (kind === 'gif') {
    let gif;
    try {
      gif = sanitiseGif(bytes);
    } catch (err) {
      if (err instanceof ImageError) throw err;
      throw new ImageError(NOT_A_GIF); // a read past the end of a damaged file
    }
    return { buf: gif.buf, mime: 'image/gif', ext: 'gif', width: gif.width, height: gif.height };
  }
  const out = await processImage(bytes, {
    owner,
    maxBytes: TICKET_IMAGE.maxBytes,
    maxSide: TICKET_IMAGE.maxSide,
    quality: TICKET_IMAGE.quality,
  });
  return { buf: out.data, mime: 'image/webp', ext: 'webp', width: out.width, height: out.height };
}

/** Is this request a multipart form (the way the page sends text with an image)? */
export const isMultipartRequest = (req) =>
  /^multipart\/form-data;\s*boundary=/i.test(String(req?.headers?.['content-type'] ?? ''));

// --- uploads in flight --------------------------------------------------------------------------------------------

let uploading = 0;
/** @type {Set<string>} */
const uploaders = new Set();

/** Take a place for one upload, or refuse at once. Returns the function that gives the place back. */
function takeUploadSlot(user) {
  if (uploaders.has(user)) {
    throw new ImageError(
      'Your previous image is still uploading. Wait for it to finish, then try again.',
      429
    );
  }
  if (uploading >= UPLOAD_LIMITS.maxConcurrent) {
    throw new ImageError('The server is busy with other uploads. Try again in a moment.', 503);
  }
  uploading += 1;
  uploaders.add(user);
  let given = false;
  return () => {
    if (given) return;
    given = true;
    uploading -= 1;
    uploaders.delete(user);
  };
}

/** For tests: how many uploads are in flight and for whom. */
export const _uploadsInFlight = () => ({ running: uploading, users: [...uploaders] });

/**
 * Read the image (the form field `file`) of a multipart request and check it. The text fields of the same form
 * come back as `fields` (the message text, and for staff `seenUpTo` and `force`); the caller checks them.
 *
 * At most 2 uploads at once in the process and 1 for one `user`: a third (or a second from the same person) is refused
 * before anything of its body is read, with 503 ("busy, try again") or 429. A place cannot be held by a slow sender:
 * a body that sends nothing for 10 seconds, one that after 5 seconds is not going fast enough to finish within a
 * minute (by its declared length), and one that takes more than a minute are cut off with 408 and give the place
 * back. The 408 is answered first and the connection closed a second later, so the sender gets the answer; the
 * route answers with the error's `status`.
 * @param {import('express').Request} req
 * @param {{ owner?: string, user: string, beforeRead?: () => void }} o  `owner`: the server key; `user`: the person
 *   uploading (their account or member id); `beforeRead`: called once the upload has a place, before its body is read
 * @returns {Promise<TicketImage & { fields: Record<string, string> }>}
 * @throws {ImageError}
 */
export async function acceptTicketImage(req, { owner = null, user, beforeRead } = {}) {
  if (typeof user !== 'string' || !user) throw new TypeError('acceptTicketImage needs the uploader (user)');
  const release = takeUploadSlot(user);
  const timers = new Set();
  let onData;
  try {
    // The caller's last chance to refuse (it counts the upload against the member's allowance), once the upload has a
    // place and before any of its body is read. It may throw an ImageError.
    beforeRead?.();
    const work = (async () => {
      const { buf, fields } = await readUploadForm(req, { maxBytes: TICKET_IMAGE.maxBytes });
      return { ...(await processTicketImage(buf, { owner })), fields };
    })();
    work.catch(() => {});
    const tooSlow = new Promise((_, reject) => {
      const timer = (ms, fn) => {
        const t = setTimeout(fn, ms);
        t.unref?.();
        timers.add(t);
        return t;
      };
      let cut = false;
      const cutOff = (message) => {
        if (cut) return;
        cut = true;
        // Stop reading, answer, and close the connection a moment later (destroying it now would eat the answer).
        req.pause?.();
        timer(UPLOAD_LIMITS.dropAfterMs, () => req.destroy?.()).keepAfter = true;
        reject(new ImageError(message, 408));
      };
      const declared = Number(req.headers?.['content-length']);
      const expected =
        Number.isFinite(declared) && declared > 0 ? declared : TICKET_IMAGE.maxBytes + 64 * 1024;
      let received = 0;
      let idle = timer(UPLOAD_LIMITS.idleMs, () => cutOff('The upload stalled. Try again.'));
      onData = (chunk) => {
        received += chunk.length;
        clearTimeout(idle);
        timers.delete(idle);
        idle = timer(UPLOAD_LIMITS.idleMs, () => cutOff('The upload stalled. Try again.'));
      };
      req.on('data', onData);
      timer(UPLOAD_LIMITS.rateCheckMs, () => {
        // At the speed so far, would the rest be in before the limit?
        if (received * (UPLOAD_LIMITS.timeoutMs / UPLOAD_LIMITS.rateCheckMs) < expected) {
          cutOff('The upload is too slow. Try again with a smaller image or a better connection.');
        }
      });
      // An absolute deadline tied to the declared size: the check above only compares the speed so far with the declared
      // length, so a sender that declares a small body and then drips it would hold its place for the whole minute.
      const deadlineMs = Math.min(
        UPLOAD_LIMITS.timeoutMs,
        UPLOAD_LIMITS.rateCheckMs +
          (Math.max(expected, UPLOAD_LIMITS.floorBytes) / UPLOAD_LIMITS.minBytesPerSec) * 1000
      );
      timer(deadlineMs, () =>
        cutOff('The upload is too slow. Try again with a smaller image or a better connection.')
      );
      timer(UPLOAD_LIMITS.timeoutMs, () => cutOff('The upload took too long. Try again.'));
    });
    return await Promise.race([work, tooSlow]);
  } finally {
    // The drop timer of a cut-off upload must outlive this call; every other timer ends here.
    for (const t of timers) if (!t.keepAfter) clearTimeout(t);
    if (onData) req.off?.('data', onData);
    release();
  }
}
