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
//   - A GIF is stored as it came in, because a re-encode would lose the animation. It is checked first: the header,
//     every block (the same walk as the size check, so a file that is not a GIF all the way through is refused),
//     at most 4096 pixels on a side, and a trailer. Whatever follows the trailer (a zip behind a GIF header, say) is
//     cut off, so the stored bytes are the GIF and nothing else.
//   - Anything else (SVG, HTML, a PDF, a file named .png that is none of these) is refused.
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
});

const NOT_AN_IMAGE = 'Use a PNG, JPEG, WebP or GIF image.';

/**
 * @typedef {{ buf: Buffer, mime: 'image/webp' | 'image/gif', ext: 'webp' | 'gif', width: number, height: number }} TicketImage
 */

function checkGif(buf) {
  const layout = gifLayout(buf);
  if (!layout || !(layout.width >= 1 && layout.height >= 1)) {
    throw new ImageError('That file is not a valid GIF.');
  }
  if (layout.width > TICKET_IMAGE.maxGifSide || layout.height > TICKET_IMAGE.maxGifSide) {
    throw new ImageError(`That GIF is too large in pixels (at most ${TICKET_IMAGE.maxGifSide} on a side).`);
  }
  if (layout.end == null) throw new ImageError('That GIF is incomplete.');
  return { buf: buf.subarray(0, layout.end), width: layout.width, height: layout.height };
}

/**
 * Check the bytes of an upload and turn them into what is stored.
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
    const gif = checkGif(bytes);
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

/**
 * Read the image (the form field `file`) of a multipart request and check it. The text fields of the same form
 * come back as `fields` (the message text, and for staff `seenUpTo` and `force`); the caller checks them.
 * @param {import('express').Request} req
 * @param {{ owner?: string }} [o]
 * @returns {Promise<TicketImage & { fields: Record<string, string> }>}
 * @throws {ImageError}
 */
export async function acceptTicketImage(req, { owner = null } = {}) {
  const { buf, fields } = await readUploadForm(req, { maxBytes: TICKET_IMAGE.maxBytes });
  return { ...(await processTicketImage(buf, { owner })), fields };
}
