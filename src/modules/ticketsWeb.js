// Web tickets: a member opens a conversation with the staff on a page of the dashboard instead of in a DM. A web
// ticket is a row of the same `tickets` table as a DM ticket (source = 'web'), so staff work from one inbox; this
// file holds what is different about it. The routes (web/routes/v2Support.js for the member, the tickets router of
// v2Staff.js for staff) call these functions and add nothing of their own to the rules.
//
// The rules that hold for every function that writes:
//   - A member's write starts from that member's own ticket (getMemberTicket is read again here, so a ticket that
//     is not theirs, in this server, and a web ticket is "gone" whoever passes it in).
//   - The rate limits are checked before anything is written or locked (a flood cannot queue up on the database),
//     and the open-ticket limit is the one inside createWebTicket, not a separate count.
//   - An image is checked and re-encoded before it gets here (lib/ticketImages.js). Here it is written to disk first,
//     then the message, then the row that ties them together, and the file is deleted again when a later step fails.
//   - A staff note is a different table and is never sent to the member's stream or shown to the member.
//   - After a change, the live hub is told (web/lib/ticketHub.js: ids, never content) and the staff devices and
//     the notification channel hear about a member's message; those run in the background and never fail a write.
//
// Every function that can be refused answers { ok: false, reason, status, error } (status is the HTTP status a route
// answers with, error a sentence for the person); a collision answers { ok: false, conflict: true, ... } too.
import { randomBytes } from 'node:crypto';
import { EmbedBuilder, escapeMarkdown } from 'discord.js';
import { config } from '../config.js';
import { log } from '../lib/log.js';
import { notifyTicketActivity } from '../lib/push.js';
import { sweepMap } from '../lib/sweepMap.js';
import { putFile, deleteFiles, dataVolumeProblem } from '../lib/ticketFiles.js';
import { clientOfGuild, guildByKey, guildKey } from '../platform/platformOf.js';
import { getGuildModule, setGuildModule } from '../db/modules.js';
import {
  TicketBusyError,
  addJoinedLine,
  addTicketMessage,
  closeTicket,
  countOpenWeb,
  createWebTicket,
  getMemberTicket,
  getTicket,
  postMemberMessage,
  postStaffReply,
  reopenTicket,
  retryBusy,
  setAssignee,
  setCategory,
  setWaitingOn,
  ticketMessages,
} from '../db/tickets.js';
import { addFileRow, addNote, afterCursor, rotateToken, tokenFor } from '../db/ticketWeb.js';
import { closeMemberStreams, hasMemberStream, publishMember, publishStaff } from '../web/lib/ticketHub.js';
import {
  CHAT_LIMITS,
  WEB_LIMITS,
  categoryLabelOf,
  cleanEmoji,
  normaliseWebConfig,
  systemMessageText,
} from './lib/ticketsWebConfig.js';
import {
  actOnMessage,
  channelProblem,
  lookupTextChannel,
  panelPayload,
  permissionProblem,
} from './lib/ticketsPanel.js';
import { webBlockReason, webBlockers } from './lib/ticketsWebStatus.js';
import { closeTicketWithNotice, notifyStaff } from './tickets.js';

/** What this file calls out to, replaceable by a test (the push relay and the image row). */
export const _hooks = { notifyActivity: notifyTicketActivity, addFileRow, addJoinedLine };

export { CHAT_LIMITS, WEB_LIMITS, categoryLabelOf, cleanEmoji, normaliseWebConfig, systemMessageText };

// --- answers --------------------------------------------------------------------------------------------------

const REFUSALS = {
  disabled: [404, 'Web tickets are not available here.'],
  category: [400, 'Choose a category.'],
  empty: [400, 'Write a message first.'],
  too_long: [400, `A message can be at most ${CHAT_LIMITS.messageMaxLength} characters.`],
  note_too_long: [400, `A note can be at most ${CHAT_LIMITS.noteMaxLength} characters.`],
  closed: [409, 'This conversation is solved. Start a new conversation to write again.'],
  limit: [
    409,
    'You have too many open conversations here. Write in one of them, or wait until staff solve one.',
  ],
  rate: [429, 'You are sending too fast. Wait a moment and try again.'],
  gone: [404, 'Not found.'],
  busy: [503, 'This conversation is busy right now. Try again in a moment.'],
  storage: [503, 'The image could not be saved right now. Try again later.'],
  not_web: [409, 'This is a message in a DM ticket, which works differently.'],
  conflict: [409, 'Someone from staff replied while you were writing.'],
  assignee: [409, 'Someone else changed who has this ticket first.'],
  not_staff: [400, 'That person is not on the ticket staff of this server.'],
  bad_status: [400, 'Choose open, waiting or solved.'],
  dm_closed: [
    409,
    'A closed DM ticket cannot be opened again. The member opens a new one by writing to the bot.',
  ],
};

/** A refusal: the reason, the HTTP status a route answers with and a sentence for the person. */
function refuse(reason, extra = {}) {
  const [status, error] = REFUSALS[reason];
  return { ok: false, reason, status, error, ...extra };
}

// --- text ------------------------------------------------------------------------------------------------------

/** The most a closing message to a DM ticket may hold: the same as a staff reply on a DM ticket. */
export const DM_CLOSING_MAX = 2000;

/** The text of a message as stored: no NUL bytes (Postgres refuses them), line ends as \n, trimmed. */
const cleanText = (value) =>
  String(value ?? '')
    .replaceAll('\u0000', '')
    .replace(/\r\n?/g, '\n')
    .trim();
const lengthOf = (s) => [...s].length;

/** The name of a member for staff (the notification channel, the push body): their tag, else their name. */
const memberTag = (member) =>
  member?.user?.tag ?? member?.user?.username ?? member?.displayName ?? String(member?.id ?? '');

/** The name staff see everywhere in the inbox: the server nickname, else the name, else the tag (never "Name#1234" when there is a name). */
const memberLabel = (member) =>
  member?.displayName ?? member?.user?.globalName ?? member?.user?.username ?? memberTag(member);

/** A staff member's own name and avatar: for the member's "joined" and "is typing" lines, when names are on. */
async function profileOf(guild, id) {
  const cached = guild?.members?.cache?.get?.(id);
  const member = cached ?? (await guild?.members?.fetch?.(id).catch(() => null)) ?? null;
  return {
    name: member?.displayName ?? member?.user?.globalName ?? member?.user?.username ?? 'Staff',
    avatar: member?.displayAvatarURL?.({ size: 64, extension: 'png', forceStatic: true }) ?? null,
  };
}

/**
 * How the member sees the staff who wrote in their ticket: a Map from staff id to { name, avatar }. With names off
 * every id maps to { name: 'Staff', avatar: null } (the id is never shown to the member then). A person who left the
 * server is "Staff". Pass every staff id of the conversation; at most 25 are looked up.
 * @param {object} guild
 * @param {Iterable<string>} ids
 * @param {boolean} showNames  the server's "Show staff names" setting
 * @returns {Promise<Map<string, { name: string, avatar: string | null }>>}
 */
export async function staffDisplay(guild, ids, showNames) {
  const unique = [...new Set([...ids].map(String))].slice(0, 25);
  const out = new Map();
  if (!showNames) {
    for (const id of unique) out.set(id, { name: 'Staff', avatar: null });
    return out;
  }
  const profiles = await Promise.all(unique.map((id) => profileOf(guild, id).catch(() => null)));
  unique.forEach((id, i) => out.set(id, profiles[i] ?? { name: 'Staff', avatar: null }));
  return out;
}

// --- limits ----------------------------------------------------------------------------------------------------

/** key -> the times (ms) of the uses that still count. */
const windows = new Map();
const LONGEST_WINDOW_MS = 60 * 60_000;
sweepMap(windows, (list, now) => list.length === 0 || now - list[list.length - 1] > LONGEST_WINDOW_MS);

/** Count one use of `key` if fewer than `limit` happened in the last `windowMs`. Nothing awaits between check and count. */
function take(key, limit, windowMs) {
  const now = Date.now();
  const list = (windows.get(key) ?? []).filter((t) => now - t < windowMs);
  if (list.length >= limit) {
    windows.set(key, list);
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((windowMs - (now - list[0])) / 1000)) };
  }
  list.push(now);
  windows.set(key, list);
  return { ok: true };
}

const peek = (key, limit, windowMs) => {
  const now = Date.now();
  return (windows.get(key) ?? []).filter((t) => now - t < windowMs).length < limit;
};

const IMAGE_WINDOW_MS = 10 * 60_000;
const imageKey = (key, userId) => `image:${key}:${userId}`;

/** Test hook: forget every counted use. */
export function _resetLimits() {
  windows.clear();
  dmSent.clear();
  typingAt.clear();
}

/**
 * May this member send another image now (10 per ten minutes per server)? Does not count one. A route asks this before
 * it decodes an upload, so a member at the limit cannot make the server do the decoding work.
 */
export function memberMayUploadImage(key, userId) {
  return peek(imageKey(key, userId), CHAT_LIMITS.memberImagesPerTenMinutes, IMAGE_WINDOW_MS);
}

/**
 * Count one image of this member against the limit now, when an upload STARTS (before its body is read): a body that
 * is cut off, refused or never finishes has used its turn, so trying again is not free and a sender cannot keep
 * decode places busy for nothing. Returns false (and counts nothing) when the member is at the limit. The image the
 * upload then gives is passed on with `counted: true` so the message functions do not count it a second time.
 * @returns {{ ok: true } | { ok: false, retryAfterSec: number }}
 */
export function reserveMemberImage(key, userId) {
  return take(imageKey(key, userId), CHAT_LIMITS.memberImagesPerTenMinutes, IMAGE_WINDOW_MS);
}

// --- settings --------------------------------------------------------------------------------------------------

/**
 * The settings of web tickets in a server, read when needed (a change in the dashboard takes effect at once).
 * `on` is true only when the tickets module is on and web tickets are on in it.
 */
export async function webSettings(key) {
  const { enabled, config: cfg } = await getGuildModule(key, 'tickets');
  const web = normaliseWebConfig(cfg.web);
  return { on: enabled && web.enabled, moduleOn: enabled, dmEnabled: cfg.dmEnabled !== false, web, cfg };
}

// --- background work -------------------------------------------------------------------------------------------

/** Notifications that are running now; a request never waits for them (tests do, through flushBackground). */
const background = new Set();
function inBackground(work) {
  const p = Promise.resolve()
    .then(work)
    .catch((err) => log.warn('tickets', 'a ticket notification failed:', err?.message ?? err))
    .finally(() => background.delete(p));
  background.add(p);
}
/** For tests: wait until the notifications started so far have finished. */
export async function flushBackground() {
  while (background.size) await Promise.all([...background]);
}

const ticketUrl = (key, id) =>
  config.dashboardUrl ? `${config.dashboardUrl}/v2/guilds/${key}/tickets/${id}` : '';

// --- images ----------------------------------------------------------------------------------------------------

/**
 * Write an image to disk before the message is added, run `work(fileId)`, and delete the file again when `work`
 * does not end ok (or throws). `work` ties the file to its message with addFileRow.
 * @param {string} key  the server key
 * @param {{ buf: Buffer, ext: 'webp' | 'gif' } | undefined} image
 * @param {(fileId: string | null) => Promise<{ ok: boolean }>} work
 */
async function withImage(key, image, rawWork) {
  // A write that gave up waiting for the ticket's lock (db/tickets.js) is "busy, try again", with nothing written.
  const work = async (fileId) => {
    try {
      return await rawWork(fileId);
    } catch (err) {
      if (err instanceof TicketBusyError) return refuse('busy');
      throw err;
    }
  };
  if (!image) return work(null);
  const fileId = randomBytes(16).toString('hex');
  try {
    await putFile(key, fileId, image.buf, image.ext);
  } catch (err) {
    log.error('tickets', 'a ticket image could not be written:', err?.message ?? err);
    return refuse('storage');
  }
  try {
    const result = await work(fileId);
    if (!result.ok) await deleteFiles(key, [fileId]).catch(() => {});
    return result;
  } catch (err) {
    await deleteFiles(key, [fileId]).catch(() => {});
    throw err;
  }
}

/** The row that ties a written file to its message; null (and the caller deletes the file) when the ticket is gone. */
const tieImage = (key, ticket, fileId, messageId, uploaderId, uploaderKind, image) =>
  _hooks.addFileRow({
    id: fileId,
    ticketId: ticket.id,
    messageId,
    guildId: key,
    uploaderId,
    uploaderKind,
    mime: image.mime,
    bytes: image.buf.length,
    width: image.width,
    height: image.height,
  });

// --- the member's side -----------------------------------------------------------------------------------------

/** What staff devices and the notification channel are told about a member's message. */
function tellStaff({ guild, key, ticket, member, text, hasImage, isNew }) {
  const shown = text || (hasImage ? 'Sent an image' : '');
  // Staff devices with the Sylo app: the same rules and the same relay as for a DM ticket.
  _hooks.notifyActivity({ guild, ticketId: ticket.id, member: memberTag(member), content: shown, isNew });
  inBackground(async () => {
    const { cfg } = await webSettings(key);
    const url = ticketUrl(key, ticket.id);
    const link = url ? `\n<${url}>` : '';
    if (isNew) {
      const embed =
        cfg.showMessageInAlert && text
          ? new EmbedBuilder()
              .setColor(0x4aa3df)
              .setDescription(text.length > 1000 ? `${text.slice(0, 1000)}…` : text)
          : null;
      await notifyStaff(
        guild,
        `🎫 New web ticket #${ticket.id} (${ticket.category_label || 'No category'}) from **${escapeMarkdown(memberTag(member))}** (\`${member.id}\`)${link}`,
        embed
      );
    } else {
      await notifyStaff(
        guild,
        `💬 New reply on web ticket #${ticket.id} from **${escapeMarkdown(memberTag(member))}**${link}`
      );
    }
  });
}

/** Tell the live streams that a member's message arrived. */
function publishMemberMessage(key, ticket, messageId, change) {
  publishStaff(key, 'message', { ticketId: ticket.id, id: messageId });
  publishStaff(key, 'ticket', { ticketId: ticket.id, change });
  publishMember(key, ticket.user_id, 'message', { ticketId: ticket.id, id: messageId });
  publishMember(key, ticket.user_id, 'ticket', { ticketId: ticket.id, status: 'open', waitingOn: 'staff' });
}

/**
 * Check the text of a message from a member or staff: the cleaned text, or the refusal.
 * @returns {{ text: string } | { refusal: object }}
 */
function checkMessage(content, hasImage) {
  const text = cleanText(content);
  if (lengthOf(text) > CHAT_LIMITS.messageMaxLength) return { refusal: refuse('too_long') };
  if (!text && !hasImage) return { refusal: refuse('empty') };
  return { text };
}

/**
 * A member opens a conversation: a new web ticket in a category, with its first message (and perhaps an image).
 * @param {{ guild: object, member: object, categoryId: string, content: string, image?: object }} o
 *   `member` is the server member (id, and a name or tag); `image` is what ticketImages.js returned (with
 *   `counted: true` when the route already counted it with reserveMemberImage).
 * @returns {Promise<{ ok: true, ticket: object, message: { id: number }, fileId: string | null } | object>}
 */
export async function startWebTicket({ guild, member, categoryId, content, image }) {
  const key = guildKey(guild);
  const settings = await webSettings(key);
  if (!settings.on) return refuse('disabled');
  const category = settings.web.categories.find((c) => c.id === String(categoryId ?? ''));
  if (!category) return refuse('category');
  const checked = checkMessage(content, Boolean(image));
  if (checked.refusal) return checked.refusal;

  // The limits come first: nothing is written, and nothing waits on the database lock, for a member who is past them.
  const who = `${key}:${member.id}`;
  const newTicket = take(`new:${who}`, CHAT_LIMITS.memberNewTicketsPerHour, 60 * 60_000);
  if (!newTicket.ok) return refuse('rate', { retryAfterSec: newTicket.retryAfterSec });
  const sent = take(`msg:${who}`, CHAT_LIMITS.memberMessagesPerMinute, 60_000);
  if (!sent.ok) return refuse('rate', { retryAfterSec: sent.retryAfterSec });
  if (image && !image.counted) {
    const imageSlot = take(imageKey(key, member.id), CHAT_LIMITS.memberImagesPerTenMinutes, IMAGE_WINDOW_MS);
    if (!imageSlot.ok) return refuse('rate', { retryAfterSec: imageSlot.retryAfterSec });
  }

  const result = await withImage(key, image, async (fileId) => {
    const ticket = await createWebTicket(key, member.id, {
      categoryId: category.id,
      categoryLabel: categoryLabelOf(category),
      maxOpen: settings.web.maxOpenPerMember,
    });
    if (!ticket) return refuse('limit', { max: settings.web.maxOpenPerMember });
    const message = await addTicketMessage(ticket.id, {
      authorId: member.id,
      authorKind: 'user',
      content: checked.text,
    });
    if (fileId && !(await tieImage(key, ticket, fileId, message.id, member.id, 'user', image))) {
      return refuse('gone');
    }
    return { ok: true, ticket, message, fileId };
  });
  if (!result.ok) return result;

  publishMemberMessage(key, result.ticket, result.message.id, 'created');
  tellStaff({
    guild,
    key,
    ticket: result.ticket,
    member,
    text: checked.text,
    hasImage: Boolean(image),
    isNew: true,
  });
  return result;
}

/**
 * Could this member start a conversation now? The same refusals as startWebTicket gives for the topic, the hourly limit
 * and the number of open conversations, but nothing is counted and nothing is written. A route asks before it reads an
 * upload, so a member who cannot start one does not spend the image allowance or an upload place. `categoryId` is
 * optional (a client that does not say is judged by the limits alone; startWebTicket checks it again).
 * @returns {Promise<object | null>}  a refusal, or null when starting looks possible
 */
export async function memberMayStartTicket({ guild, member, categoryId }) {
  const key = guildKey(guild);
  const settings = await webSettings(key);
  if (!settings.on) return refuse('disabled');
  if (categoryId && !settings.web.categories.some((c) => c.id === String(categoryId))) {
    return refuse('category');
  }
  const who = `${key}:${member.id}`;
  if (!peek(`new:${who}`, CHAT_LIMITS.memberNewTicketsPerHour, 60 * 60_000)) {
    const list = (windows.get(`new:${who}`) ?? []).filter((t) => Date.now() - t < 60 * 60_000);
    const wait = list.length ? Math.max(1, Math.ceil((60 * 60_000 - (Date.now() - list[0])) / 1000)) : 1;
    return refuse('rate', { retryAfterSec: wait });
  }
  if ((await countOpenWeb(key, member.id)) >= settings.web.maxOpenPerMember) {
    return refuse('limit', { max: settings.web.maxOpenPerMember });
  }
  return null;
}

/**
 * A member writes in one of their conversations (text, an image, or both).
 * @param {{ ticket: object, member: object, content: string, image?: object }} o
 *   `ticket` is what getMemberTicket returned for this member; it is read again here against the member and the
 *   server before anything is written.
 */
export async function addMemberMessage({ ticket, member, content, image }) {
  const key = ticket?.guild_id;
  const own = key && member?.id ? await getMemberTicket(key, member.id, ticket.id) : undefined;
  if (!own) return refuse('gone');
  const settings = await webSettings(key);
  if (!settings.on) return refuse('disabled');
  if (own.status !== 'open') return refuse('closed');
  const checked = checkMessage(content, Boolean(image));
  if (checked.refusal) return checked.refusal;

  const sent = take(`msg:${key}:${member.id}`, CHAT_LIMITS.memberMessagesPerMinute, 60_000);
  if (!sent.ok) return refuse('rate', { retryAfterSec: sent.retryAfterSec });
  if (image && !image.counted) {
    const slot = take(imageKey(key, member.id), CHAT_LIMITS.memberImagesPerTenMinutes, IMAGE_WINDOW_MS);
    if (!slot.ok) return refuse('rate', { retryAfterSec: slot.retryAfterSec });
  }

  const result = await withImage(key, image, async (fileId) => {
    // One locked transaction: the ticket is still the member's and still open when the message goes in (a ticket staff
    // closed a moment ago refuses it), and the message puts the ball with staff again.
    const posted = await postMemberMessage(key, member.id, own.id, { content: checked.text });
    if (posted.closed) return refuse('closed');
    if (posted.gone) return refuse('gone');
    const message = { id: posted.id };
    if (fileId && !(await tieImage(key, own, fileId, message.id, member.id, 'user', image))) {
      return refuse('gone');
    }
    return { ok: true, ticket: { ...own, waiting_on: 'staff' }, message, fileId };
  });
  if (!result.ok) return result;

  publishMemberMessage(key, own, result.message.id, 'message');
  tellStaff({
    guild: guildByKey(key),
    key,
    ticket: own,
    member,
    text: checked.text,
    hasImage: Boolean(image),
    isNew: false,
  });
  return result;
}

/** At most one "is typing" signal per person and ticket per 3 seconds. */
const typingAt = new Map();
sweepMap(typingAt, (t, now) => now - t > 60_000);
const mayTypeNow = (id) => {
  const now = Date.now();
  if (now - (typingAt.get(id) ?? 0) < CHAT_LIMITS.typingEveryMs) return false;
  typingAt.set(id, now);
  return true;
};

/**
 * The member is typing in a conversation: staff who have the ticket open see "<name> is typing". Only the member's
 * own web ticket counts, and the signal is limited to one per 3 seconds.
 * @returns {Promise<{ ok: boolean, sent?: boolean, reason?: string, status?: number }>}
 */
export async function memberTyping({ ticket, member }) {
  const key = ticket?.guild_id;
  const own = key && member?.id ? await getMemberTicket(key, member.id, ticket.id) : undefined;
  if (!own) return refuse('gone');
  if (own.status !== 'open' || !(await webSettings(key)).on) return { ok: true, sent: false };
  if (!mayTypeNow(`m:${key}:${own.id}:${member.id}`)) return { ok: true, sent: false };
  publishStaff(key, 'typing', { ticketId: own.id, side: 'member', name: memberLabel(member) });
  return { ok: true, sent: true };
}

// --- the staff side --------------------------------------------------------------------------------------------

/**
 * The ticket read again, and only if it is in the server of the call. `key` is the server key the route checked the
 * staff member's access in (the server in the address); the ticket object the route passes is only a way to name the
 * ticket and is never trusted for its server.
 */
async function freshTicket(ticket, key) {
  if (typeof key !== 'string' || !key) throw new TypeError('the server of the call is required (guildId)');
  if (!ticket?.id) return undefined;
  const row = await getTicket(ticket.id);
  return row && row.guild_id === key ? row : undefined;
}

/** Tell the streams about a "joined" line that was just written. */
function publishJoined(ticket, id) {
  publishStaff(ticket.guild_id, 'message', { ticketId: ticket.id, id });
  publishMember(ticket.guild_id, ticket.user_id, 'message', { ticketId: ticket.id, id });
}

/** Add the "joined" line the first time a staff member takes part in a web ticket (at most once, also in parallel). */
async function announceJoin(ticket, staffId) {
  if (ticket.source !== 'web') return null;
  const id = await _hooks.addJoinedLine(ticket.id, staffId);
  if (id !== null) publishJoined(ticket, id);
  return id;
}

/**
 * The "joined" line for a change that has already happened (an assignment, a close): a line that is still locked after a
 * few tries is left out, because the change must not be reported as failed for a line. Any other error is raised.
 */
async function announceJoinAfterChange(ticket, staffId) {
  try {
    await retryBusy(() => announceJoin(ticket, staffId));
  } catch (err) {
    if (!(err instanceof TicketBusyError)) throw err;
    log.warn('tickets', `the joined line of ticket #${ticket.id} was left out (busy)`);
  }
}

/** The state of a web ticket as the member's streams hear it. */
const publishState = (ticket) => {
  if (ticket.source !== 'web') return;
  publishMember(ticket.guild_id, ticket.user_id, 'ticket', {
    ticketId: ticket.id,
    status: ticket.status,
    waitingOn: ticket.waiting_on,
  });
};

/**
 * Staff reply in a web ticket. The reply is visible to the member on their page; no DM carries its text (the member
 * only gets a short DM with a link, see notifyMemberOfReply).
 *
 * `seenUpTo` is the id of the last message the writer saw. When another staff reply came in after it, nothing is
 * written and the answer is `{ ok: false, conflict: true, status: 409, messages }` with what came in, unless `force`
 * is set. Without `seenUpTo` there is no check (a client that does not track messages, like the Sylo app).
 * @param {{ guildId: string, ticket: object, staffId: string, content: string, image?: object, seenUpTo?: number | string, force?: boolean }} o
 *   `guildId`: the server key of the address, in which the route checked the staff member's access.
 */
export async function addStaffWebReply({
  guildId,
  ticket,
  staffId,
  content,
  image,
  seenUpTo,
  force = false,
}) {
  const row = await freshTicket(ticket, guildId);
  if (!row) return refuse('gone');
  if (row.source !== 'web') return refuse('not_web');
  if (row.status !== 'open') return refuse('closed');
  const key = row.guild_id;
  const checked = checkMessage(content, Boolean(image));
  if (checked.refusal) return checked.refusal;
  const checkSeen = !force && seenUpTo != null;
  // Whatever was sent is read as a message id; anything that is not one is "has seen nothing" (the safe side).
  const seen = afterCursor(seenUpTo);

  const conflict = (messages) => refuse('conflict', { conflict: true, messages });
  if (checkSeen) {
    const newer = await ticketMessages(row.id, seen);
    if (newer.some((m) => m.author_kind === 'staff')) return conflict(newer);
  }

  const result = await withImage(key, image, async (fileId) => {
    // One locked transaction: the ticket is still open, no other staff reply has come in after `seenUpTo`, then
    // (only for a reply that is written) the "joined" line, the reply, and waiting_on the member.
    const posted = await postStaffReply(row.id, {
      authorId: staffId,
      content: checked.text,
      seenUpTo: checkSeen ? seen : null,
      announceJoin: true,
    });
    if (posted.conflict) return conflict(await ticketMessages(row.id, seen));
    if (posted.closed) return refuse('closed');
    if (posted.gone) return refuse('gone');
    const message = { id: posted.id };
    if (posted.joinedId != null) publishJoined(row, posted.joinedId);
    if (fileId && !(await tieImage(key, row, fileId, message.id, staffId, 'staff', image)))
      return refuse('gone');
    return { ok: true, ticket: { ...row, waiting_on: 'member' }, message, fileId };
  });
  if (!result.ok) return result;

  publishStaff(key, 'message', { ticketId: row.id, id: result.message.id });
  publishStaff(key, 'ticket', { ticketId: row.id, change: 'message' });
  publishMember(key, row.user_id, 'message', { ticketId: row.id, id: result.message.id });
  publishState(result.ticket);
  inBackground(() => notifyMemberOfReply(result.ticket, 'reply'));
  return result;
}

/**
 * Staff write an internal note. Notes are for staff only: a note is stored in its own table and goes to the
 * staff stream (Inbox and higher), never to the member's.
 * @param {{ guildId: string, ticket: object, staffId: string, content: string }} o
 */
export async function addStaffNote({ guildId, ticket, staffId, content }) {
  const row = await freshTicket(ticket, guildId);
  if (!row) return refuse('gone');
  const text = cleanText(content);
  if (!text) return refuse('empty');
  if (lengthOf(text) > CHAT_LIMITS.noteMaxLength) return refuse('note_too_long');
  const limited = take(`note:${row.guild_id}:${staffId}`, 30, 60_000);
  if (!limited.ok) return refuse('rate', { retryAfterSec: limited.retryAfterSec });
  const note = await addNote(row.id, row.guild_id, String(staffId), text);
  if (!note) return refuse('gone');
  publishStaff(row.guild_id, 'note', { ticketId: row.id, id: note.id });
  return { ok: true, note };
}

/**
 * Staff are typing in a web ticket: the member sees "<name> is typing" (a name, or "Staff" with names off) and other
 * staff with the ticket open see who is writing. At most one signal per person and ticket per 3 seconds.
 * @returns {Promise<{ ok: boolean, sent?: boolean, reason?: string, status?: number }>}
 */
export async function staffTyping({ guild, ticket, staffId }) {
  const row = await freshTicket(ticket, guildKey(guild));
  if (!row) return refuse('gone');
  const key = row.guild_id;
  if (!mayTypeNow(`s:${key}:${row.id}:${staffId}`)) return { ok: true, sent: false };
  const { web } = await webSettings(key);
  const profile = await profileOf(guild, staffId);
  if (row.source === 'web' && row.status === 'open') {
    publishMember(key, row.user_id, 'typing', {
      ticketId: row.id,
      name: web.showStaffNames ? profile.name : 'Staff',
    });
  }
  publishStaff(key, 'typing', {
    ticketId: row.id,
    side: 'staff',
    name: profile.name,
    staffId: String(staffId),
  });
  return { ok: true, sent: true };
}

/**
 * Give a ticket to someone, or to nobody (`assigneeId` null). It is a compare-and-set: `expected` is who the writer
 * believes has it now (null: nobody), and when somebody else changed it first the answer is 409 with the current
 * assignee and nothing changes. You may assign yourself, or a member who has one of the tickets staff roles.
 * @param {{ guild: object, ticket: object, actorId: string, assigneeId: string | null, expected: string | null }} o
 */
export async function assignTicket({ guild, ticket, actorId, assigneeId, expected }) {
  const row = await freshTicket(ticket, guildKey(guild));
  if (!row) return refuse('gone');
  const next = assigneeId == null || assigneeId === '' ? null : String(assigneeId);
  if (next !== null) {
    if (!/^\d{1,25}$/.test(next)) return refuse('not_staff');
    if (next !== String(actorId) && !(await hasStaffRole(guild, next))) return refuse('not_staff');
  }
  const done = await setAssignee(row.id, next, expected == null || expected === '' ? null : String(expected));
  if (!done) return refuse('assignee', { current: (await getTicket(row.id))?.assignee_id ?? null });
  if (next !== null) await announceJoinAfterChange(row, next);
  publishStaff(row.guild_id, 'ticket', { ticketId: row.id, change: 'assigned' });
  return { ok: true, ticket: await getTicket(row.id) };
}

/** Does this member hold one of the tickets module's staff roles? */
async function hasStaffRole(guild, userId) {
  const { cfg } = await webSettings(guildKey(guild));
  const roles = Array.isArray(cfg.staffRoles) ? cfg.staffRoles : [];
  if (!roles.length) return false;
  const member =
    guild.members?.cache?.get?.(userId) ?? (await guild.members?.fetch?.(userId).catch(() => null));
  return Boolean(member && roles.some((r) => member.roles?.cache?.has?.(r)));
}

/**
 * Set the status of a ticket by hand: `open` (waiting on staff; a solved web ticket is opened again), `waiting`
 * (waiting on the member) or `solved` (the existing close path, with an optional closing message).
 * @param {{ guildId: string, ticket: object, staffId: string, status: 'open' | 'waiting' | 'solved', content?: string }} o
 */
export async function setTicketStatus({ guildId, ticket, staffId, status, content }) {
  const row = await freshTicket(ticket, guildId);
  if (!row) return refuse('gone');
  if (!['open', 'waiting', 'solved'].includes(status)) return refuse('bad_status');
  const key = row.guild_id;
  if (status === 'solved') {
    // The closing text is checked first, against the limit of a reply on this kind of ticket: a text that is too long
    // is refused before anything is closed, never after.
    const max = row.source === 'web' ? CHAT_LIMITS.messageMaxLength : DM_CLOSING_MAX;
    if (lengthOf(cleanText(content)) > max) {
      return refuse('too_long', { error: `A closing message can be at most ${max} characters.` });
    }
    if (row.status === 'open') await closeTicketWithNotice(row, staffId, content);
    return { ok: true, ticket: await getTicket(row.id) };
  }
  if (row.status === 'closed') {
    if (status === 'waiting') return refuse('closed');
    if (row.source !== 'web') return refuse('dm_closed');
    if (!(await reopenTicket(row.id))) return refuse('gone');
    const message = await addTicketMessage(row.id, {
      authorId: staffId,
      authorKind: 'system',
      content: 'reopened',
    });
    publishStaff(key, 'message', { ticketId: row.id, id: message.id });
    publishMember(key, row.user_id, 'message', { ticketId: row.id, id: message.id });
  } else {
    await setWaitingOn(row.id, status === 'waiting' ? 'member' : 'staff');
  }
  const fresh = await getTicket(row.id);
  publishStaff(key, 'ticket', { ticketId: row.id, change: 'status' });
  publishState(fresh);
  return { ok: true, ticket: fresh };
}

/**
 * Move a web ticket to another category (the last write wins).
 * @param {{ guildId: string, ticket: object, categoryId: string }} o
 */
export async function setTicketCategory({ guildId, ticket, categoryId }) {
  const row = await freshTicket(ticket, guildId);
  if (!row) return refuse('gone');
  if (row.source !== 'web') return refuse('not_web');
  const { web } = await webSettings(row.guild_id);
  const category = web.categories.find((c) => c.id === String(categoryId ?? ''));
  if (!category) return refuse('category');
  if (!(await setCategory(row.id, { categoryId: category.id, categoryLabel: categoryLabelOf(category) }))) {
    return refuse('gone');
  }
  publishStaff(row.guild_id, 'ticket', { ticketId: row.id, change: 'category' });
  return { ok: true, ticket: await getTicket(row.id) };
}

/**
 * Close a web ticket ("Solved"): the optional closing message is a staff message the member sees on their page, a
 * system line says it was closed, and the member's streams hear the new status. No transcript is sent: the member has
 * the conversation on the page. Called through closeTicketWithNotice, the one close path.
 */
export async function closeWebTicket(ticket, staffId, closingMessage) {
  const key = ticket.guild_id;
  const text = cleanText(closingMessage).slice(0, CHAT_LIMITS.messageMaxLength);
  // The close is the one step that decides: when somebody closed it first, nothing more is written or announced.
  if (!(await closeTicket(ticket.id, staffId))) return;
  if (text) {
    // The ticket is closed now, and the closing message must not be lost: a "joined" line that is still locked after a
    // few tries is left out, the message is not.
    await announceJoinAfterChange(ticket, staffId);
    const message = await addTicketMessage(ticket.id, {
      authorId: staffId,
      authorKind: 'staff',
      content: text,
      delivered: true,
    });
    publishStaff(key, 'message', { ticketId: ticket.id, id: message.id });
    publishMember(key, ticket.user_id, 'message', { ticketId: ticket.id, id: message.id });
  }
  await announceClosed(ticket, staffId);
  const fresh = (await getTicket(ticket.id)) ?? ticket;
  publishStaff(key, 'ticket', { ticketId: ticket.id, change: 'status' });
  publishState(fresh);
  inBackground(() => notifyMemberOfReply(fresh, 'solved'));
}

// The closing system line, after the ticket is closed (the order the DM path uses).
async function announceClosed(ticket, staffId) {
  const message = await addTicketMessage(ticket.id, {
    authorId: staffId,
    authorKind: 'system',
    content: 'Ticket closed by staff.',
  });
  publishStaff(ticket.guild_id, 'message', { ticketId: ticket.id, id: message.id });
  publishMember(ticket.guild_id, ticket.user_id, 'message', { ticketId: ticket.id, id: message.id });
}

// --- telling the member -----------------------------------------------------------------------------------------

/** ticket id -> when the member was last sent a DM about it. */
const dmSent = new Map();
const DM_EVERY_MS = 15 * 60_000;
sweepMap(dmSent, (t, now) => now - t > DM_EVERY_MS);

/**
 * DM the member that staff replied (`kind` 'reply') or solved the ticket ('solved'), when the server has "DM the member
 * when staff reply" on. The DM has no message text, only a link. It is not sent while the member has their page open
 * (a stream is connected), at most one per ticket every 15 minutes, and a failure is ignored (the page shows "New
 * reply" anyway).
 * @param {object} ticket
 * @param {'reply' | 'solved'} kind
 * @returns {Promise<boolean>} whether a DM was sent
 */
export async function notifyMemberOfReply(ticket, kind) {
  if (ticket?.source !== 'web') return false;
  const key = ticket.guild_id;
  const { on, web } = await webSettings(key);
  if (!on || !web.dmOnReply || !config.dashboardUrl) return false;
  if (hasMemberStream(key, ticket.user_id)) return false;
  const guild = guildByKey(key);
  if (!guild) return false;
  const now = Date.now();
  if (now - (dmSent.get(ticket.id) ?? 0) < DM_EVERY_MS) return false;
  dmSent.set(ticket.id, now);
  try {
    const user = await clientOfGuild(guild)?.users?.fetch?.(ticket.user_id);
    if (!user) return false;
    const link = `${config.dashboardUrl}/support/${await tokenFor(key)}/t/${ticket.id}`;
    const what =
      kind === 'solved'
        ? `marked your ticket #${ticket.id} as solved`
        : `replied to your ticket #${ticket.id}`;
    await user.send({
      content: `**${escapeMarkdown(String(guild.name ?? 'The'))}** staff ${what}: ${link}`,
      allowedMentions: { parse: [] },
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * The address of a server's member page (`<dashboard>/support/<token>`), made on first use; null when the instance has
 * no DASHBOARD_URL (web tickets cannot work without one).
 * @param {string} key  the server key
 * @returns {Promise<string | null>}
 */
export async function supportLink(key) {
  if (!config.dashboardUrl) return null;
  return `${config.dashboardUrl}/support/${await tokenFor(key)}`;
}

// --- panels, the link and what the settings page says ------------------------------------------------------------

// The settings of web tickets are one JSON document (the tickets module's config). Everything that changes the panels or
// the link, and the settings form's own save, runs one at a time per server, each reading the stored settings when its
// turn comes: a save of the form can then never write back an older list of panels over a message that was just
// published.
const tails = new Map();
/**
 * Run `fn` after the earlier work of this server's web ticket settings has finished.
 * @template T
 * @param {string} key  the server key
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export function withTicketsLock(key, fn) {
  const run = (tails.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
  const tail = run
    .catch(() => {})
    .finally(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
  tails.set(key, tail);
  return run;
}

const panelFail = (status, error) => ({ ok: false, status, error });
const SNOWFLAKE = /^\d{17,20}$/;
const cut = (value, max) => [...String(value ?? '').trim()].slice(0, max).join('').trimEnd();

/** Store `panels` as the server's panel list, leaving every other setting as stored now. */
async function savePanels(key, guild, panels) {
  const { config: cfg } = await getGuildModule(key, 'tickets');
  const web = normaliseWebConfig(cfg.web, guild);
  const next = normaliseWebConfig({ ...web, panels }, guild);
  await setGuildModule(key, 'tickets', { config: { ...cfg, web: next } });
  return next.panels;
}

/** The refusal for "web tickets cannot be used here", or null. */
function notUsable(guild, settings) {
  if (!settings.moduleOn || !settings.web.enabled) {
    return 'Switch on the Tickets module and web tickets, and save, before you publish a panel.';
  }
  return webBlockReason(guild);
}

/**
 * Publish a panel in a channel: a new one, or (with `panelId`) change one that exists. An existing panel in the same
 * channel is edited in place; in another channel (or when its message was deleted) the new message is sent first and
 * the old one deleted after. The panel's text, button label, channel and message are stored only once the message
 * is there.
 * @param {object} guild
 * @param {{ panelId?: string, channelId: string, text?: string, buttonLabel?: string }} input
 * @returns {Promise<{ ok: true, panel: object, warning?: string } | { ok: false, status: number, error: string }>}
 */
export async function publishPanel(guild, { panelId, channelId, text, buttonLabel } = {}) {
  const key = guildKey(guild);
  return withTicketsLock(key, async () => {
    const settings = await webSettings(key);
    const blocked = notUsable(guild, settings);
    if (blocked) return panelFail(409, blocked);
    const { web } = settings;
    if (!web.categories.length)
      return panelFail(400, 'Add at least one category before you publish a panel.');
    const existing =
      panelId === undefined || panelId === null ? null : web.panels.find((p) => p.id === String(panelId));
    if (panelId !== undefined && panelId !== null && !existing) {
      return panelFail(404, 'That panel does not exist (it may have been removed).');
    }
    const max = WEB_LIMITS['web.panels'].maxItems;
    if (!existing && web.panels.length >= max)
      return panelFail(400, `A server can have at most ${max} panels.`);
    if (!SNOWFLAKE.test(String(channelId ?? '')))
      return panelFail(400, 'Pick the channel for the panel first.');
    const channel = await lookupTextChannel(guild, String(channelId));
    if (!channel) return panelFail(400, 'Sylo cannot find that channel. Pick another one.');
    const problem = permissionProblem(guild, channel);
    if (problem) return panelFail(400, problem);

    const row = {
      id: existing?.id ?? '',
      channelId: channel.id,
      messageId: '',
      text: cut(text, WEB_LIMITS['web.panels[].text'].maxLength),
      buttonLabel: cut(buttonLabel, WEB_LIMITS['web.panels[].buttonLabel'].maxLength),
    };
    const link = await supportLink(key);
    const payload = panelPayload({ link, text: row.text, buttonLabel: row.buttonLabel });

    let warning;
    if (existing?.messageId && existing.channelId === channel.id) {
      const state = await actOnMessage(guild, channel.id, existing.messageId, 'edit', payload);
      if (state === 'ok') row.messageId = existing.messageId;
      else if (state !== 'gone') {
        return panelFail(
          502,
          'Sylo could not update the panel message. Check that it can see the channel, then try again.'
        );
      }
    }
    if (!row.messageId) {
      let sent;
      try {
        sent = await channel.send(payload);
      } catch (err) {
        // What the platform said stays in the log; the admin is told what to check, in plain words.
        log.warn('tickets', `could not publish a web ticket panel: ${err?.message ?? err}`);
        return panelFail(
          502,
          `Sylo could not post the panel. Check that it can see ${channel.name ? `#${channel.name}` : 'that channel'} and has Send Messages and Embed Links there, then try again.`
        );
      }
      row.messageId = sent.id;
      if (existing?.messageId) {
        const state = await actOnMessage(guild, existing.channelId, existing.messageId, 'delete');
        if (state !== 'ok' && state !== 'gone') {
          warning = 'The new panel is published, but the old message could not be deleted.';
        }
      }
    }

    const stored = (await getGuildModule(key, 'tickets')).config;
    const current = normaliseWebConfig(stored.web, guild).panels;
    const panels = existing ? current.map((p) => (p.id === existing.id ? row : p)) : [...current, row];
    const saved = await savePanels(key, guild, panels);
    const panel = existing ? saved.find((p) => p.id === existing.id) : saved.at(-1);
    return { ok: true, panel, ...(warning && { warning }) };
  });
}

/**
 * Take a panel down: delete its message and forget the panel. Sylo may delete its own message without any extra
 * permission, so this fails only on a platform error (the panel then stays, and its message is still known). A message
 * or a channel that is already gone counts as deleted. A channel Sylo can no longer see (it lost access) cannot be
 * reached to delete the message: the panel is still removed from the list, with a warning that the message is left
 * for an admin to delete, so such a panel is never stuck there.
 * @returns {Promise<{ ok: true, warning?: string } | { ok: false, status: number, error: string }>}
 */
export async function unpublishPanel(guild, panelId) {
  const key = guildKey(guild);
  return withTicketsLock(key, async () => {
    const { web } = await webSettings(key);
    const panel = web.panels.find((p) => p.id === String(panelId));
    if (!panel) return panelFail(404, 'That panel does not exist (it may have been removed).');
    let warning;
    if (panel.messageId) {
      const state = await actOnMessage(guild, panel.channelId, panel.messageId, 'delete');
      if (state === 'denied') {
        warning =
          'Sylo can no longer see that channel, so the panel was removed from the list but its message was not deleted. Delete the message yourself.';
      } else if (state !== 'ok' && state !== 'gone') {
        return panelFail(
          502,
          'Sylo could not delete the panel message (the platform did not answer). Try again in a moment.'
        );
      }
    }
    await savePanels(
      key,
      guild,
      web.panels.filter((p) => p.id !== panel.id)
    );
    return { ok: true, ...(warning && { warning }) };
  });
}

/**
 * Make a new link. The old one stops working at once (one statement replaces the token), the member pages that are open
 * on it are closed, and every panel is edited to carry the new link. A panel that cannot be edited is reported (its
 * message may have been deleted, or Sylo lost access); the link is replaced anyway, since the point is to kill the old
 * one. A panel whose message is gone is marked as not published.
 * @returns {Promise<{ ok: true, link: string | null, closed: number, panels: Array<{ id: string, ok: boolean, error?: string }> }>}
 */
export async function rotateLink(guild) {
  const key = guildKey(guild);
  return withTicketsLock(key, async () => {
    await rotateToken(key);
    const closed = closeMemberStreams(key, 'link_changed');
    const link = await supportLink(key);
    const { web } = await webSettings(key);
    const results = [];
    const lost = new Set();
    for (const panel of web.panels) {
      if (!panel.messageId) {
        results.push({ id: panel.id, ok: true });
        continue;
      }
      if (!link) {
        results.push({
          id: panel.id,
          ok: false,
          error: 'The panel still has the old link: this instance has no public dashboard address.',
        });
        continue;
      }
      const payload = panelPayload({ link, text: panel.text, buttonLabel: panel.buttonLabel });
      const state = await actOnMessage(guild, panel.channelId, panel.messageId, 'edit', payload);
      if (state === 'ok') results.push({ id: panel.id, ok: true });
      else if (state === 'gone') {
        lost.add(panel.id);
        results.push({
          id: panel.id,
          ok: false,
          error: 'The panel message was deleted. Publish the panel again.',
        });
      } else {
        results.push({
          id: panel.id,
          ok: false,
          error:
            'Sylo could not edit the panel message, so it still has the old link. Check its permissions and publish the panel again.',
        });
      }
    }
    if (lost.size) {
      // Read again: the list is the stored one now, whatever it was before the edits above.
      const current = normaliseWebConfig((await getGuildModule(key, 'tickets')).config.web, guild).panels;
      await savePanels(
        key,
        guild,
        current.map((p) => (lost.has(p.id) ? { ...p, messageId: '' } : p))
      );
    }
    return { ok: true, link, closed, panels: results };
  });
}

/**
 * What the settings page shows next to the web ticket settings: the link (only for those who may change settings),
 * what stands in the way, and what is wrong with each panel's channel. Never throws.
 * @param {object} guild
 * @param {{ editor?: boolean }} [opts]  `editor`: may see the link
 * @returns {Promise<{ link: string | null, canEnable: boolean, warnings: Array<{ code: string, message: string, panelId?: string }> }>}
 */
export async function webInfo(guild, { editor = false } = {}) {
  const key = guildKey(guild);
  const settings = await webSettings(key);
  const warnings = webBlockers(guild).map((b) => ({ ...b }));
  const volume = dataVolumeProblem();
  if (volume) warnings.push({ code: 'data_volume', message: volume });
  for (const panel of settings.web.panels) {
    if (!panel.messageId) continue;
    const problem = await channelProblem(guild, panel.channelId).catch(() => null);
    if (problem) warnings.push({ code: 'panel_channel', panelId: panel.id, message: problem });
  }
  const blocked = warnings.some((w) => ['no_dashboard_url', 'open_mode', 'no_login'].includes(w.code));
  // The link is made on first use, so a server that never switched web tickets on gets none made by a page view.
  const link = editor && !blocked && settings.web.enabled ? await supportLink(key).catch(() => null) : null;
  return { link, canEnable: !blocked, warnings };
}
