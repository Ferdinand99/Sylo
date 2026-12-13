// Best-effort copies of the images in a deleted message, for the logging module's "Attach a copy of deleted
// images" option. The files come from the platform's CDN, which may already have dropped them: a copy that
// cannot be had is reported, never an error, and the log entry goes out either way.
//
// What keeps this safe to run on a message anyone can delete:
//  - the link must be the platform's own: on Discord only its two image hosts (trustedImageUrl), on Fluxer
//    the attachment's URL as the platform sent it; never a redirect, never a private address;
//  - a budget: a few downloads at once for the whole process and a number per server per minute, the same
//    shape as the event page images (eventImage.js), and a server that deletes in bulk gets "too many
//    deletions at once" instead of a flood of downloads;
//  - the bytes have to show a PNG, JPEG, GIF or WebP (sniffImageType), whatever the file said it was, and the
//    copy is named from what was found, never from the uploaded name;
//  - the downloads run one after the other against what is left of the size budget, so a file of unknown
//    size cannot make Sylo hold several large buffers at once.
import { safeFetch } from '../../lib/safeFetch.js';
import { splitPlatformGuildId } from '../../lib/platformId.js';
import { describeAttachment, formatBytes } from './messageContent.js';
import { sniffImageType } from './eventImage.js';
import { trustedImageUrl } from './eventPage.js';

export const IMAGE_COPY_LIMITS = {
  /** Images copied per deleted message. */
  maxFiles: 4,
  /** One image, in bytes. */
  maxFileBytes: 8 * 1024 * 1024,
  /** All images of one message together, in bytes: the upload limit of a server without a boost is 10 MiB. */
  maxTotalBytes: 8 * 1024 * 1024,
  /** All the downloads of one message together, in milliseconds: also the most the log entry waits. */
  timeoutMs: 6000,
};

/** Downloads one server may start per minute, and downloads running at once for all servers. */
export const COPIES_PER_MINUTE = 20;
export const MAX_CONCURRENT_COPIES = 4;
const BUSY = 'too many deletions at once';

let running = 0;
/** server -> { start, count }: downloads started in the current minute. */
const windows = new Map();

/** Tests only. */
export function _resetCopyBudget() {
  running = 0;
  windows.clear();
}

/** May this server start another download now? Counts it when yes. */
function takeSlot(owner, now = Date.now()) {
  if (running >= MAX_CONCURRENT_COPIES) return false;
  let w = windows.get(owner);
  if (!w || now - w.start >= 60_000) {
    w = { start: now, count: 0 };
    windows.set(owner, w);
  }
  if (w.count >= COPIES_PER_MINUTE) return false;
  w.count += 1;
  return true;
}

// What can be told from the bytes. AVIF and BMP are left out: sniffImageType does not know them.
const EXT = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/gif', 'gif'],
  ['image/webp', 'webp'],
]);
const DECLARED = new Set(EXT.keys());
const DECLARED_EXT = /\.(png|jpe?g|gif|webp)$/i;

const isCopyable = (att) => {
  const type = att.contentType.split(';')[0].trim().toLowerCase();
  return type ? DECLARED.has(type) : DECLARED_EXT.test(att.name);
};

const defaultDownload = (url, { maxBytes, timeoutMs }) =>
  safeFetch(url, { maxBytes, timeoutMs, maxRedirects: 0, allowPrivate: false });

/** The link to fetch from, or null when it is not one Sylo may download from. */
function linkFor(platform, url) {
  if (!url) return null;
  if (platform === 'discord') return trustedImageUrl(url);
  try {
    return new URL(url).protocol === 'https:' ? url : null; // Fluxer: the platform's own link
  } catch {
    return null;
  }
}

/**
 * Download the images among these attachments.
 * @param {object[]} attachments  as described by `describeAttachment` (or raw ones)
 * @param {{ guildId?: string, download?: (url: string, opts: { maxBytes: number, timeoutMs: number }) => Promise<{ ok?: boolean, status: number, body: Buffer }>, limits?: Partial<typeof IMAGE_COPY_LIMITS> }} [opts]
 * @returns {Promise<{ files: { attachment: Buffer, name: string }[], skipped: { name: string, reason: string }[] }>}
 */
export async function fetchImageCopies(
  attachments,
  { guildId = '', download = defaultDownload, limits = {} } = {}
) {
  const max = { ...IMAGE_COPY_LIMITS, ...limits };
  const platform = splitPlatformGuildId(guildId)?.platform ?? 'discord';
  const files = [];
  const skipped = [];
  const wanted = [];
  let planned = 0;
  for (const raw of attachments) {
    const att = describeAttachment(raw);
    if (att.kind !== 'image') continue; // a video or a document is listed, never copied
    const url = linkFor(platform, att.url);
    if (!isCopyable(att)) {
      skipped.push({ name: att.name, reason: 'not a supported image type' });
    } else if (!url) {
      skipped.push({ name: att.name, reason: "not on the platform's own image servers" });
    } else if (wanted.length >= max.maxFiles) {
      skipped.push({ name: att.name, reason: `only the first ${max.maxFiles} images are copied` });
    } else if (att.size != null && att.size > max.maxFileBytes) {
      skipped.push({ name: att.name, reason: `too large (${formatBytes(att.size)})` });
    } else if (att.size != null && planned + att.size > max.maxTotalBytes) {
      skipped.push({ name: att.name, reason: 'over the size limit for one log entry' });
    } else {
      planned += att.size ?? 0;
      wanted.push({ ...att, url });
    }
  }

  const deadline = Date.now() + max.timeoutMs;
  let total = 0;
  for (const att of wanted) {
    const left = max.maxTotalBytes - total;
    const timeLeft = deadline - Date.now();
    if (left <= 0) {
      skipped.push({ name: att.name, reason: 'over the size limit for one log entry' });
      continue;
    }
    if (timeLeft <= 0) {
      skipped.push({ name: att.name, reason: 'download timed out' });
      continue;
    }
    if (!takeSlot(guildId)) {
      skipped.push({ name: att.name, reason: BUSY });
      continue;
    }
    running += 1;
    let res;
    try {
      res = await download(att.url, { maxBytes: Math.min(max.maxFileBytes, left), timeoutMs: timeLeft });
    } catch (err) {
      const message = String(err?.message ?? err ?? '');
      skipped.push({
        name: att.name,
        reason: /too large/i.test(message)
          ? 'too large'
          : /abort|timeout|timed out/i.test(message)
            ? 'download timed out'
            : 'download failed',
      });
      continue;
    } finally {
      running -= 1;
    }
    const { status, body } = res;
    if (status !== 200) {
      const gone = status === 404 || status === 410 || status === 403;
      skipped.push({
        name: att.name,
        reason: gone ? `no longer available (HTTP ${status})` : `download failed (HTTP ${status})`,
      });
      continue;
    }
    if (!Buffer.isBuffer(body) || !body.length) {
      skipped.push({ name: att.name, reason: 'download was empty' });
      continue;
    }
    if (body.length > left) {
      skipped.push({ name: att.name, reason: 'over the size limit for one log entry' });
      continue;
    }
    const ext = EXT.get(sniffImageType(body));
    if (!ext) {
      skipped.push({ name: att.name, reason: 'not a supported image type' });
      continue;
    }
    total += body.length;
    files.push({ attachment: body, name: `deleted-image-${files.length + 1}.${ext}` });
  }
  return { files, skipped };
}
