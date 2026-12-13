// Best-effort copies of the images in a deleted message, for the logging module's "Attach a copy of deleted
// images" option. The files come from the platform's CDN, which may already have dropped them: a copy that
// cannot be had is reported, never an error, and the log entry goes out either way.
import { safeFetch } from '../../lib/safeFetch.js';
import { describeAttachment, formatBytes } from './messageContent.js';

export const IMAGE_COPY_LIMITS = {
  /** Images copied per deleted message. */
  maxFiles: 4,
  /** One image, in bytes. */
  maxFileBytes: 8 * 1024 * 1024,
  /** All images of one message together, in bytes: the upload limit of a server without a boost is 10 MiB. */
  maxTotalBytes: 8 * 1024 * 1024,
  /** How long one download may take. The downloads run side by side, so this is also the most the log waits. */
  timeoutMs: 6000,
};

// Raster formats Discord and Fluxer show inline. SVG is left out (it can carry script), as is anything
// that is "an image" only by name.
const RASTER = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/gif', 'gif'],
  ['image/webp', 'webp'],
  ['image/avif', 'avif'],
  ['image/bmp', 'bmp'],
]);
const RASTER_EXT = /\.(png|jpe?g|gif|webp|avif|bmp)$/i;

const isRaster = (att) => {
  const type = att.contentType.split(';')[0].trim().toLowerCase();
  return type ? RASTER.has(type) : RASTER_EXT.test(att.name);
};

const defaultDownload = (url, { maxBytes, timeoutMs }) => safeFetch(url, { maxBytes, timeoutMs });

/** A name for the copy that cannot collide or carry a path: "deleted-1-cat.png". */
const copyName = (index, name) => {
  const base =
    String(name)
      .replace(/[^\w.\- ]+/g, '_')
      .slice(-80) || 'image';
  return `deleted-${index + 1}-${base}`;
};

/**
 * Download the images among these attachments.
 * @param {object[]} attachments  as described by `describeAttachment` (or raw ones)
 * @param {{ download?: (url: string, opts: { maxBytes: number, timeoutMs: number }) => Promise<{ ok: boolean, status: number, body: Buffer }>, limits?: Partial<typeof IMAGE_COPY_LIMITS> }} [opts]
 * @returns {Promise<{ files: { attachment: Buffer, name: string }[], skipped: { name: string, reason: string }[] }>}
 */
export async function fetchImageCopies(attachments, { download = defaultDownload, limits = {} } = {}) {
  const max = { ...IMAGE_COPY_LIMITS, ...limits };
  const files = [];
  const skipped = [];
  const wanted = [];
  let planned = 0;
  for (const raw of attachments) {
    const att = describeAttachment(raw);
    if (att.kind !== 'image') continue; // a video or a document is listed, never copied
    if (!isRaster(att)) {
      skipped.push({ name: att.name, reason: 'not a supported image type' });
    } else if (!att.url) {
      skipped.push({ name: att.name, reason: 'no download link' });
    } else if (wanted.length >= max.maxFiles) {
      skipped.push({ name: att.name, reason: `only the first ${max.maxFiles} images are copied` });
    } else if (att.size != null && att.size > max.maxFileBytes) {
      skipped.push({ name: att.name, reason: `too large (${formatBytes(att.size)})` });
    } else if (att.size != null && planned + att.size > max.maxTotalBytes) {
      skipped.push({ name: att.name, reason: 'over the size limit for one log entry' });
    } else {
      planned += att.size ?? 0;
      wanted.push(att);
    }
  }

  const results = await Promise.allSettled(
    wanted.map((att) => download(att.url, { maxBytes: max.maxFileBytes, timeoutMs: max.timeoutMs }))
  );
  let total = 0;
  results.forEach((res, i) => {
    const att = wanted[i];
    if (res.status === 'rejected') {
      const message = String(res.reason?.message ?? res.reason ?? '');
      const reason = /too large/i.test(message)
        ? 'too large'
        : /abort|timeout|timed out/i.test(message)
          ? 'download timed out'
          : 'download failed';
      return skipped.push({ name: att.name, reason });
    }
    const { ok, status, body } = res.value;
    if (!ok) {
      const gone = status === 404 || status === 410 || status === 403;
      return skipped.push({
        name: att.name,
        reason: gone ? `no longer available (HTTP ${status})` : `download failed (HTTP ${status})`,
      });
    }
    if (!body?.length) return skipped.push({ name: att.name, reason: 'download was empty' });
    if (body.length > max.maxFileBytes || total + body.length > max.maxTotalBytes) {
      return skipped.push({ name: att.name, reason: 'over the size limit for one log entry' });
    }
    total += body.length;
    files.push({ attachment: body, name: copyName(files.length, att.name) });
  });
  return { files, skipped };
}
