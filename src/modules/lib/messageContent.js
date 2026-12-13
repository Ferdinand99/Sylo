// What a message held besides its text, in one shape for Discord and Fluxer: attachments, stickers and
// embeds, and the embed fields the logging module shows for a deleted or edited message.
//
// The two platforms hand over different objects. discord.js has `attachment.name` and a Collection of
// stickers; the Fluxer SDK has `attachment.filename` and a plain array of stickers; and a Fluxer delete
// event carries a PartialMessage that never has attachments, even when the message was cached. So
// everything here reads either spelling, and `MessageSnapshots` keeps what a Fluxer delete event drops.

/** The most lines one embed field lists before it says how many more there are. */
const MAX_LINES = 10;
const FIELD_LIMIT = 1024;

const toList = (value) => {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value.values === 'function') return [...value.values()];
  return [];
};

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|svg|heic|heif|tiff?)$/i;
const VIDEO_EXT = /\.(mp4|mov|webm|mkv|avi|m4v)$/i;
const AUDIO_EXT = /\.(mp3|ogg|oga|opus|wav|flac|m4a|aac)$/i;

/** 'image' | 'video' | 'audio' | 'file' from the declared type, or the file extension when there is none. */
export function attachmentKind(contentType, name) {
  const type = String(contentType ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  if (type) return 'file';
  const file = String(name ?? '');
  if (IMAGE_EXT.test(file)) return 'image';
  if (VIDEO_EXT.test(file)) return 'video';
  if (AUDIO_EXT.test(file)) return 'audio';
  return 'file';
}

/** 1536 -> "1.5 KB". Binary units, one decimal under 10. */
export function formatBytes(bytes) {
  const n = bytes == null ? NaN : Number(bytes);
  if (!Number.isFinite(n) || n < 0) return 'unknown size';
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  const text = value < 10 ? value.toFixed(1).replace(/\.0$/, '') : String(Math.round(value));
  return `${text} ${units[i]}`;
}

/**
 * One attachment in a neutral shape. Works on a discord.js attachment, a Fluxer one, and on its own output.
 * @returns {{ id: string, name: string, size: number | null, contentType: string, url: string, kind: string }}
 */
export function describeAttachment(a) {
  const name = String(a?.name ?? a?.filename ?? 'file');
  const contentType = String(a?.contentType ?? '');
  const size = Number.isFinite(Number(a?.size)) && a?.size != null ? Number(a.size) : null;
  return {
    id: String(a?.id ?? ''),
    name,
    size,
    contentType,
    url: String(a?.url ?? a?.proxyURL ?? a?.proxyUrl ?? ''),
    kind: attachmentKind(contentType, name),
  };
}

const describeSticker = (s) => ({ name: String(s?.name ?? 'sticker') });

/** An embed's type, title and link, from a discord.js embed (data under `.data`) or a Fluxer one. */
function describeEmbed(e) {
  const data = e?.data ?? e ?? {};
  return {
    type: String(e?.type ?? data.type ?? ''),
    title: String(e?.title ?? data.title ?? ''),
    url: String(e?.url ?? data.url ?? ''),
  };
}

/**
 * What a message holds. `textKnown` is false when the platform never told us the text: a message that was
 * not in the cache arrives with `content` null (discord.js partial, Fluxer PartialMessage).
 */
export function summariseMessage(message) {
  const content = message?.content;
  const textKnown = typeof content === 'string';
  const attachments = toList(message?.attachments).map(describeAttachment);
  const stickers = toList(message?.stickers ?? message?.stickerItems).map(describeSticker);
  // A link preview repeats a link that is in the text: only embeds that add something are listed.
  const embeds = toList(message?.embeds)
    .map(describeEmbed)
    .filter((e) => !(textKnown && e.url && content.includes(e.url)));
  return {
    textKnown,
    text: textKnown ? content : '',
    attachments,
    stickers,
    embeds,
    hasExtras: attachments.length + stickers.length + embeds.length > 0,
  };
}

/** A file name as a code span: no backticks or line breaks in it, so it cannot break out of the field. */
export const codeSpan = (name, max = 80) => {
  const clean = String(name).replace(/[`\r\n]+/g, "'");
  return `\`${clean.length > max ? `${clean.slice(0, max - 1)}…` : clean}\``;
};

const capitalise = (word) => word.charAt(0).toUpperCase() + word.slice(1);

/** "Image — `cat.png` (1.2 MB)" */
export function attachmentLine(a) {
  const att = describeAttachment(a);
  return `${capitalise(att.kind)} — ${codeSpan(att.name)} (${formatBytes(att.size)})`;
}

const embedLine = (e) => {
  const title = e.title || e.url || 'no title';
  return `Embed — ${title.length > 100 ? `${title.slice(0, 99)}…` : title}`;
};

/** Cut text to an embed field's limit. An empty value reads "none". */
export function truncate(text, max = FIELD_LIMIT) {
  if (!text) return '*none*';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Lines joined into one field value: at most MAX_LINES, and under the field limit, with a "…and N more". */
function linesField(lines) {
  const out = [];
  let used = 0;
  for (const line of lines) {
    const rest = lines.length - out.length - 1;
    const reserve = rest > 0 ? 24 : 0; // room for "…and 12 more"
    if (out.length >= MAX_LINES || used + line.length + 1 + reserve > FIELD_LIMIT) break;
    out.push(line);
    used += line.length + 1;
  }
  if (out.length < lines.length) out.push(`…and ${lines.length - out.length} more`);
  return out.join('\n');
}

/** The note that stands in for text Sylo never saw. */
export const UNKNOWN_CONTENT = "*Content unknown — the message wasn't in Sylo's cache*";
const UNKNOWN_TEXT = "*Text unknown — the message wasn't in Sylo's cache*";
const NO_TEXT = '*No text*';

/** The note for text the platform keeps from Sylo (Discord without the Message Content intent). */
export const CONTENT_UNAVAILABLE = '*Content not available (Message Content intent is off)*';

/**
 * The embed fields for a deleted message: the text (or why there is none), then the attachments, stickers
 * and embeds it carried.
 * @param {ReturnType<typeof summariseMessage>} summary
 * @param {{ contentAvailable?: boolean }} [opts]  false when the platform sends no message text to this bot
 * @returns {{ name: string, value: string }[]}
 */
export function deletedMessageFields(summary, { contentAvailable = true } = {}) {
  const fields = [];
  if (!summary.textKnown) {
    fields.push({ name: 'Content', value: summary.hasExtras ? UNKNOWN_TEXT : UNKNOWN_CONTENT });
  } else if (summary.text) {
    fields.push({ name: 'Content', value: truncate(summary.text) });
  } else if (!contentAvailable) {
    fields.push({ name: 'Content', value: CONTENT_UNAVAILABLE });
  } else if (!summary.hasExtras) {
    fields.push({ name: 'Content', value: NO_TEXT });
  }
  if (summary.attachments.length) {
    fields.push({
      name: `Attachments (${summary.attachments.length})`,
      value: linesField(summary.attachments.map(attachmentLine)),
    });
  }
  if (summary.stickers.length) {
    fields.push({
      name: `Stickers (${summary.stickers.length})`,
      value: linesField(summary.stickers.map((s) => codeSpan(s.name))),
    });
  }
  if (summary.embeds.length) {
    fields.push({
      name: `Embeds (${summary.embeds.length})`,
      value: linesField(summary.embeds.map(embedLine)),
    });
  }
  return fields;
}

/** Was this message edited? discord.js has `editedTimestamp`, the Fluxer SDK `editedAt`. */
export const wasEdited = (message) => Boolean(message?.editedTimestamp ?? message?.editedAt);

/** The channel as text for an entry's first line: the object, or a mention by id when it was not cached. */
export const channelLabel = (message) =>
  message?.channel ?? (message?.channelId ? `<#${message.channelId}>` : 'a channel');

const keyOf = (a) => a.id || a.url || a.name;

/**
 * The attachments an edit took away and added. Null when that cannot be told: one side is a message Sylo
 * never had in full (uncached or partial), so a missing list would read as "everything was removed".
 */
export function attachmentChanges(before, after) {
  const known = (m) => m && !m.partial && m.attachments != null;
  if (!known(before) || !known(after)) return null;
  const was = toList(before.attachments).map(describeAttachment);
  const now = toList(after.attachments).map(describeAttachment);
  const nowKeys = new Set(now.map(keyOf));
  const wasKeys = new Set(was.map(keyOf));
  return {
    removed: was.filter((a) => !nowKeys.has(keyOf(a))),
    added: now.filter((a) => !wasKeys.has(keyOf(a))),
  };
}

/** The embed fields an edit's attachment changes add (none when nothing changed). */
export function attachmentChangeFields(changes) {
  const fields = [];
  if (changes?.removed.length) {
    fields.push({
      name: `Attachments removed (${changes.removed.length})`,
      value: linesField(changes.removed.map(attachmentLine)),
    });
  }
  if (changes?.added.length) {
    fields.push({
      name: `Attachments added (${changes.added.length})`,
      value: linesField(changes.added.map(attachmentLine)),
    });
  }
  return fields;
}

/**
 * Remembers what a Fluxer message held, until it is deleted. The SDK's delete event carries a
 * PartialMessage that has the cached text but never the attachments, stickers or embeds, and it empties its
 * own cache before it emits. Only messages that held something are kept, only in memory, and the oldest go
 * first once `max` is reached.
 */
export class MessageSnapshots {
  constructor(max = 2000) {
    this.max = max;
    /** @type {Map<string, { guildId: string | null, attachments: object[], stickers: object[], embeds: object[] }>} */
    this.items = new Map();
  }

  /** Remember (or, for an edit that left nothing, forget) what this message holds. */
  note(message) {
    const id = message?.id;
    if (!id || message.partial) return;
    const { attachments, stickers, embeds, hasExtras } = summariseMessage(message);
    this.items.delete(id);
    if (!hasExtras) return;
    this.items.set(id, { guildId: message.guildId ?? null, attachments, stickers, embeds });
    if (this.items.size > this.max) this.items.delete(this.items.keys().next().value);
  }

  /** The message, with what was remembered of it put back; the message itself when nothing was. */
  restore(message) {
    const snap = message?.id ? this.items.get(message.id) : undefined;
    if (!snap) return message;
    this.items.delete(message.id);
    return Object.create(message, {
      attachments: { value: snap.attachments, enumerable: true },
      stickers: { value: snap.stickers, enumerable: true },
      embeds: { value: snap.embeds, enumerable: true },
    });
  }

  /** Forget these messages (a bulk delete does not log their files). */
  forget(ids) {
    for (const id of ids) this.items.delete(id);
  }

  /** Forget everything of one server (Sylo was removed from it). */
  forgetGuild(guildId) {
    for (const [id, snap] of this.items) if (snap.guildId === guildId) this.items.delete(id);
  }
}
