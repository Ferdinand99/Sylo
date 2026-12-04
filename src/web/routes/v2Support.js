// The member side of web tickets: /api/v2/support/<token> for the page /support/<token> (which opens
// /v2/support/<token>). A signed-in member of a server writes to the staff there instead of in a DM; the rules of
// every write are the ones of modules/ticketsWeb.js, and this file only checks who is asking and shapes the answer.
//
// Nothing here is public, and every visitor who may not use it gets the SAME answer, a 404 with the same body:
//   - not signed in with the browser session (an app token does not count), or open mode with no login
//   - the address token is unknown (or was replaced by "New link"), the Tickets module is off or web tickets are off
//   - the signed-in person has no identity on the platform the server is on, or is not a member of that server
//     (checked live, with their identity on THAT platform, so a Discord id is never looked up in a Fluxer server)
//   - for a ticket route: the ticket is not a web ticket of THIS person in THIS server, or the id is not a whole
//     number that fits the database (a ticket that exists but is somebody else's looks exactly like one that does not)
// This router is mounted before the sign-in wall (server.js), so a signed-out call also gets that 404 and not the
// 401 of the rest of /api/v2; the page then sends the person back to /support/<token> to sign in.
//
// All of a ticket's data is read through the scoped helpers (getMemberTicket, memberTicketMessages,
// memberTicketFiles, getTicketFile, markMemberSeen) and written through modules/ticketsWeb.js; there is no other
// path to ticket data here. A staff member's own id and the text of an internal note never leave the server: staff
// are shown as a name and a picture (or just "Staff") from staffDisplay, and notes are another table the member
// helpers cannot read.
//
// Writes need the CSRF token (the global csrf middleware, as for the shop and the application form). The rate limits
// are checked before anything is written (ticketsWeb.js takes them first, and an upload is refused before it is
// read when the member is at the limit or the body is over the size cap).
import { accessRouter, refreshStaleMember, useMiddleware } from '../middleware/access.js';
import { config as appConfig } from '../../config.js';
import { clientKey, rateLimit } from '../middleware/rateLimit.js';
import { asyncHandler } from '../lib/asyncHandler.js';
import { sweepMap } from '../../lib/sweepMap.js';
import { guildByKey, guildKey } from '../../platform/platformOf.js';
import { isPlatformGuildId, splitPlatformGuildId } from '../../lib/platformId.js';
import { identityFor } from '../lib/accountAuth.js';
import { lookRef } from '../lib/publicLook.js';
import { iconLink } from './support.js';
import { getSession, identitiesOf } from '../../db/accounts.js';
import { getMemberTicket, markMemberSeen, memberTicketMessages, memberTickets } from '../../db/tickets.js';
import { TOKEN_RE, getTicketFile, guildForToken, memberTicketFiles } from '../../db/ticketWeb.js';
import { readFile } from '../../lib/ticketFiles.js';
import { ImageError, TICKET_IMAGE, acceptTicketImage, isMultipartRequest } from '../../lib/ticketImages.js';
import {
  CHAT_LIMITS,
  addMemberMessage,
  memberMayStartTicket,
  memberTyping,
  reserveMemberImage,
  staffDisplay,
  startWebTicket,
  systemMessageText,
  webSettings,
} from '../../modules/ticketsWeb.js';
import { memberTopic, subscribe } from '../lib/ticketHub.js';

const router = accessRouter('/support/:token', { mergeParams: true });

/** For tests: how often an open stream checks that its member still may have it (the plan: every 60 seconds). */
export const _streamSettings = { recheckEveryMs: 60_000 };

/** How much of a multipart body is refused before it is read: the image's limit and a little for the envelope. */
const MAX_UPLOAD_BODY = TICKET_IMAGE.maxBytes + 64 * 1024;

/**
 * Limits every call of this router, counted per signed-in account (per client address for a visitor who is not signed
 * in). Mounted by server.js ahead of the router; a stuck page or script cannot hammer the API.
 */
export const supportApiLimit = rateLimit({
  windowMs: 60_000,
  max: 240,
  message: 'Too many requests: wait a moment and try again.',
  keyFn: (req) => `support-api|${req.account?.id ?? clientKey(req)}`,
});

/** New live connections: 30 a minute per person (counted only for those who may have one). */
const streamLimit = rateLimit({
  windowMs: 60_000,
  max: 30,
  message: 'Too many connections: wait a moment and try again.',
  keyFn: (req) => `support-stream|${req.account?.id ?? clientKey(req)}`,
});

const notFound = (res) => {
  res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow, noarchive' });
  return res.status(404).json({ error: 'Not found' });
};

/** `${server}:${person}` -> when a lookup that found no member may be tried again. */
const notMembers = new Map();
/** How long "not a member" is remembered: a person who just joined waits at most this long. */
export const NOT_MEMBER_MS = 30_000;
sweepMap(notMembers, (until, now) => until <= now, 60_000);
/** For tests: forget who was found not to be a member. */
export const _forgetNotMembers = () => notMembers.clear();

/**
 * The member of a server by the person's id: the bot's cache, else one lookup. Bots are never members here. A lookup that
 * finds nobody is remembered for a short while, so a signed-in person who is no member cannot make the bot ask the
 * platform on every one of their requests (240 a minute is the limit of this API).
 */
async function memberOf(guild, userId) {
  const cached = guild.members.cache.get(userId);
  if (cached) return cached.user?.bot ? null : cached;
  const id = `${guildKey(guild)}:${userId}`;
  if ((notMembers.get(id) ?? 0) > Date.now()) return null;
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member || member.user?.bot) {
    if (notMembers.size >= 10_000) notMembers.clear();
    notMembers.set(id, Date.now() + NOT_MEMBER_MS);
    return null;
  }
  return member;
}

/**
 * Who this request may be, or null for the one not-found answer: `{ guild, key, member, settings, token, platform }`.
 * Every request of this router starts here, and a stream asks again every minute (see the stream route).
 */
async function openSupport(req) {
  if (!appConfig.authEnabled) return null;
  // Only the browser's own session counts, never an app (Bearer) token.
  if (!req.account || req.viaToken) return null;
  const token = String(req.params.token ?? '');
  if (!TOKEN_RE.test(token)) return null;
  const key = await guildForToken(token);
  if (!key || !isPlatformGuildId(key)) return null;
  const guild = guildByKey(key);
  if (!guild) return null;
  const settings = await webSettings(key);
  if (!settings.on) return null;
  const platform = splitPlatformGuildId(key)?.platform ?? 'discord';
  const identity = identityFor(req.account, platform);
  if (!identity) return null;
  await refreshStaleMember(key, identity.platformUserId, { write: false });
  const member = await memberOf(guild, identity.platformUserId);
  if (!member) return null;
  return { guild, key: guildKey(guild), member, settings, token, platform };
}

/** The member's own web ticket named by the address, or undefined: the one rule for every ticket route. */
async function ownTicket(req, open) {
  const raw = String(req.params.id ?? '');
  if (!/^\d{1,10}$/.test(raw)) return undefined;
  return getMemberTicket(open.key, open.member.id, Number(raw));
}

/** A route that needs the person to be a member who may use the page. */
const guard = (handler) =>
  asyncHandler(async (req, res) => {
    const open = await openSupport(req);
    if (!open) return notFound(res);
    res.set({ 'Cache-Control': 'private, no-store' });
    return handler(req, res, open);
  });

/** A route about one ticket: the same 404 for every way the ticket can fail to be the member's. */
const ticketGuard = (handler) =>
  guard(async (req, res, open) => {
    const ticket = await ownTicket(req, open);
    if (!ticket) return notFound(res);
    return handler(req, res, open, ticket);
  });

// --- what the page is given ------------------------------------------------------------------------------------

const avatarOf = (member) =>
  member?.displayAvatarURL?.({ size: 64, extension: 'png', forceStatic: true }) ?? null;
const nameOf = (member) => member?.displayName ?? member?.user?.globalName ?? member?.user?.username ?? 'You';

/** open + waiting + solved, the one status word of a ticket for the page. */
const stateOf = (t) => (t.status === 'closed' ? 'solved' : t.waiting_on === 'member' ? 'waiting' : 'open');

/** A ticket as the member sees it: no member id, no assignee, no server. */
function ticketShape(t, extra = {}) {
  return {
    id: t.id,
    categoryLabel: t.category_label,
    status: t.status,
    waitingOn: t.waiting_on,
    state: stateOf(t),
    createdAt: t.created_at,
    lastAt: t.last_at,
    closedAt: t.closed_at ?? null,
    ...extra,
  };
}

/** One line of text for the ticket list: the last message, or what it was when it had no words. */
function previewOf(t) {
  if (t.previewKind === 'system') return systemMessageText(t.preview, 'Staff');
  return t.preview || 'Image';
}

/** Where a ticket's image is served (this router, the scoped file route). */
const fileUrl = (token, ticketId, fileId) => `/api/v2/support/${token}/tickets/${ticketId}/files/${fileId}`;

/**
 * The messages of one of the member's tickets after `after`, shaped for the page: a message the member wrote, one
 * from staff (a name and a picture, or "Staff" when the server hides names) or a system line, with its images.
 */
async function conversation(open, ticket, after = 0) {
  const { key, member, token, settings } = open;
  const showNames = settings.web.showStaffNames;
  // A poll asks for what is new, and that is all it reads. One thing needs the whole conversation: with names off a
  // second "Staff joined the conversation" says nothing, so which of the lines to show depends on the earlier ones.
  const readFrom = after > 0 && showNames ? after : 0;
  const read = await memberTicketMessages(key, member.id, ticket.id, readFrom);
  const rows = after > 0 ? read.filter((m) => m.id > after) : read;
  const files = rows.length ? await memberTicketFiles(key, member.id, ticket.id) : [];
  // One look-up of the staff names for everything shown (and for the header).
  const staffIds = [...new Set(read.filter((m) => m.author_kind !== 'user').map((m) => m.author_id))];
  const names = await staffDisplay(open.guild, staffIds, showNames);
  const shownIds = new Set(rows.map((m) => m.id));
  const byMessage = new Map();
  for (const f of files) {
    if (!shownIds.has(f.message_id)) continue;
    const list = byMessage.get(f.message_id) ?? [];
    list.push({
      id: f.id,
      url: fileUrl(token, ticket.id, f.id),
      width: f.width,
      height: f.height,
      mime: f.mime,
    });
    byMessage.set(f.message_id, list);
  }
  let joinedShown = false;
  const messages = [];
  for (const m of read) {
    const shown = names.get(m.author_id);
    const visible = shownIds.has(m.id);
    const base = { id: m.id, createdAt: m.created_at, files: byMessage.get(m.id) ?? [] };
    if (m.author_kind === 'user') {
      // The ticket is the member's own, so every 'user' message is theirs.
      if (visible) messages.push({ ...base, kind: 'me', text: m.content });
    } else if (m.author_kind === 'staff') {
      if (visible)
        messages.push({ ...base, kind: 'staff', text: m.content, name: shown.name, avatar: shown.avatar });
    } else {
      // A system line. With names off, a second "Staff joined the conversation" is left out.
      if (m.content === 'joined' && !showNames) {
        if (joinedShown) continue;
        joinedShown = true;
      }
      if (visible) {
        messages.push({
          ...base,
          kind: 'system',
          text: systemMessageText(m.content, shown?.name ?? 'Staff'),
        });
      }
    }
  }
  // Who wrote in what was read, for the header: names and pictures, or just "Staff" with names off. A poll gives the
  // staff of the new messages, and the page adds them to those it has.
  const answered = [...new Set(read.filter((m) => m.author_kind === 'staff').map((m) => m.author_id))];
  const staff = showNames
    ? answered.map((id) => names.get(id)).filter(Boolean)
    : answered.length
      ? [{ name: 'Staff', avatar: null }]
      : [];
  return { messages, staff };
}

/** What the member sees of one ticket and its messages after `after`; opening it marks the staff's replies as seen. */
async function ticketView(open, ticket, after = 0, { markSeen = true } = {}) {
  if (markSeen) await markMemberSeen(open.key, open.member.id, ticket.id);
  const fresh = (await getMemberTicket(open.key, open.member.id, ticket.id)) ?? ticket;
  return { ticket: ticketShape(fresh), ...(await conversation(open, fresh, after)) };
}

/** The page's first data: the server, the person, the categories and their tickets. */
async function overview(open) {
  const { guild, key, member, settings, token } = open;
  const tickets = await memberTickets(key, member.id);
  const list = tickets.map((t) => ticketShape(t, { unread: Boolean(t.unread), preview: previewOf(t) }));
  return {
    // No icon address when the server has none (the page shows its initials), so the browser makes no request that 404s.
    guild: { name: guild.name, icon: iconLink(guild) ? `/support/${token}/icon` : null },
    look: await lookRef(key),
    viewer: { id: member.id, name: nameOf(member), avatar: avatarOf(member) },
    categories: settings.web.categories.map((c) => ({
      id: c.id,
      name: c.name,
      emoji: c.emoji,
      description: c.description,
      prompt: c.prompt,
    })),
    tickets: list,
    dmOnReply: settings.web.dmOnReply,
    limits: {
      messageMaxLength: CHAT_LIMITS.messageMaxLength,
      imageMaxBytes: TICKET_IMAGE.maxBytes,
      imageMaxSide: TICKET_IMAGE.maxSide,
      maxOpenPerMember: settings.web.maxOpenPerMember,
      openNow: tickets.filter((t) => t.status === 'open').length,
    },
  };
}

/** A refusal of the core as the answer: its status, its sentence, and what the page needs to act on it. */
function refusal(res, r) {
  if (r.retryAfterSec) res.set('Retry-After', String(r.retryAfterSec));
  return res.status(r.status).json({
    error: r.error,
    reason: r.reason,
    ...(r.retryAfterSec && { retryAfterSec: r.retryAfterSec }),
    ...(r.max && { max: r.max }),
  });
}

/**
 * The text and the one image of a post: from JSON (`{ content }`), or from a multipart form (`file` and `content`).
 * An upload is refused before it is read when the member is at the image limit, when the body is over the size cap
 * (by its declared length) and, for a message in an existing ticket, when the ticket is solved. Returns
 * `{ fields, image }` or `{ answered: true }` when the refusal has been sent.
 */
async function readPost(req, res, open, { ticket = null } = {}) {
  if (!isMultipartRequest(req)) {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    return { fields: body, image: undefined };
  }
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_UPLOAD_BODY) {
    req.resume();
    res.status(413).json({ error: `The image is larger than ${TICKET_IMAGE.maxBytes / 1048576} MB.` });
    return { answered: true };
  }
  if (ticket && ticket.status !== 'open') {
    req.resume();
    refusal(res, { status: 409, reason: 'closed', error: 'This conversation is solved. Start a new one.' });
    return { answered: true };
  }
  try {
    const { fields, ...image } = await acceptTicketImage(req, {
      owner: open.key,
      user: String(req.account.id),
      // Once the upload has a place (and before any of its body is read) the member's image allowance is charged: one
      // that is cut off, refused or never finishes has used its turn, so retrying a stuck upload is not free.
      beforeRead: () => {
        const turn = reserveMemberImage(open.key, open.member.id);
        if (turn.ok) return;
        const err = new ImageError('You are sending too many images. Wait a few minutes and try again.', 429);
        err.retryAfterSec = turn.retryAfterSec;
        throw err;
      },
    });
    return { fields, image: { ...image, counted: true } };
  } catch (err) {
    if (!(err instanceof ImageError)) throw err;
    // A cut-off upload (408) is answered, and the connection is closed a second later (ticketImages.js).
    if (err.status === 408) res.set('Connection', 'close');
    if (err.status === 429 || err.status === 503) res.set('Retry-After', String(err.retryAfterSec ?? 5));
    res.status(err.status ?? 400).json({ error: err.message, reason: err.status === 408 ? 'slow' : 'image' });
    return { answered: true };
  }
}

// --- routes ----------------------------------------------------------------------------------------------------

router.get(
  '/',
  guard(async (req, res, open) => {
    res.json(await overview(open));
  })
);

router.post(
  '/tickets',
  guard(async (req, res, open) => {
    // A picture is the costly case (it takes a place, is read and decoded): the topic, the hourly limit and the number
    // of open conversations are checked first, so a member who cannot start one spends neither the allowance nor a place.
    if (isMultipartRequest(req)) {
      const early = await memberMayStartTicket({
        guild: open.guild,
        member: open.member,
        categoryId: String(req.query.categoryId ?? ''),
      });
      if (early) {
        req.resume();
        return refusal(res, early);
      }
    }
    const post = await readPost(req, res, open);
    if (post.answered) return undefined;
    const { fields, image } = post;
    const out = await startWebTicket({
      guild: open.guild,
      member: open.member,
      categoryId: typeof fields.categoryId === 'string' ? fields.categoryId : '',
      content: typeof fields.content === 'string' ? fields.content : '',
      image,
    });
    if (!out.ok) return refusal(res, out);
    return res.json({ ok: true, ...(await ticketView(open, out.ticket)) });
  })
);

router.get(
  '/tickets/:id',
  ticketGuard(async (req, res, open, ticket) => {
    res.json(await ticketView(open, ticket));
  })
);

router.get(
  '/tickets/:id/messages',
  ticketGuard(async (req, res, open, ticket) => {
    // `?after=` is a message id: anything else reads as "from the start" (the data layer clamps it).
    const after = /^\d{1,16}$/.test(String(req.query.after ?? '')) ? Number(req.query.after) : 0;
    res.json(await ticketView(open, ticket, after));
  })
);

router.post(
  '/tickets/:id/messages',
  ticketGuard(async (req, res, open, ticket) => {
    const post = await readPost(req, res, open, { ticket });
    if (post.answered) return undefined;
    const { fields, image } = post;
    const out = await addMemberMessage({
      ticket,
      member: open.member,
      content: typeof fields.content === 'string' ? fields.content : '',
      image,
    });
    if (!out.ok) return refusal(res, out);
    // The new message and whatever staff wrote after it.
    return res.json({
      ok: true,
      ...(await ticketView(open, ticket, out.message.id - 1, { markSeen: false })),
    });
  })
);

router.post(
  '/tickets/:id/typing',
  ticketGuard(async (req, res, open, ticket) => {
    const out = await memberTyping({ ticket, member: open.member });
    if (!out.ok) return refusal(res, out);
    return res.json({ ok: true, sent: Boolean(out.sent) });
  })
);

/** A file name for the download header: made only of what the server made (a hex id), never of the upload's name. */
const safeName = (fileId, mime) => `image-${fileId.slice(0, 8)}.${mime === 'image/gif' ? 'gif' : 'webp'}`;

router.get(
  '/tickets/:id/files/:fileId',
  ticketGuard(async (req, res, open, ticket) => {
    const file = await getTicketFile(open.key, ticket.id, String(req.params.fileId));
    if (!file) return notFound(res);
    const bytes = await readFile(open.key, file.id);
    // The row is there but the file is not (a restored database): the page shows "Image no longer available".
    if (!bytes) return notFound(res);
    const type = file.mime === 'image/gif' ? 'image/gif' : 'image/webp';
    res.set({
      'Content-Type': type,
      'Content-Length': String(bytes.length),
      'X-Content-Type-Options': 'nosniff',
      // Not a page: whatever the bytes are, no script may run from this address.
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Content-Disposition': `inline; filename="${safeName(file.id, type)}"`,
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
      Vary: 'Cookie',
    });
    return res.end(bytes);
  })
);

router.get(
  '/stream',
  asyncHandler(async (req, res) => {
    const open = await openSupport(req);
    if (!open) return notFound(res);
    return streamLimit(req, res, () => {
      const accountId = String(req.account.id);
      const sid = req.session?.sid;
      const { key, token, platform, member } = open;
      // The access check of a stream that stays open: the session is still there, the person still has their sign-in
      // on this platform, the link is still the server's, web tickets are still on and they are still in the server.
      // Anything but a clear yes ends the stream (the hub treats an error or a slow answer as no).
      const recheck = async () => {
        if (!appConfig.authEnabled) return false;
        const session = await getSession(sid);
        if (!session || session.accountId !== accountId) return false;
        const identity = identityFor({ identities: await identitiesOf(accountId) }, platform);
        if (!identity || identity.platformUserId !== member.id) return false;
        if ((await guildForToken(token)) !== key) return false;
        if (!(await webSettings(key)).on) return false;
        const guild = guildByKey(key);
        if (!guild) return false;
        await refreshStaleMember(key, member.id, { write: false });
        return Boolean(await memberOf(guild, member.id));
      };
      res.set({ 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow, noarchive' });
      const off = subscribe(memberTopic(key, member.id), res, {
        owner: accountId,
        recheck,
        everyMs: _streamSettings.recheckEveryMs,
      });
      // The process is full: nothing has been written, so a plain answer is still possible.
      if (!off) {
        return res
          .status(429)
          .json({ error: 'Too many live connections right now. The page will refresh itself.' });
      }
      return undefined;
    });
  })
);

// Everything else under this address (an unknown path, a method the routes do not have) is the same 404 as every other
// refusal, with the same private headers, so the router's "one answer" holds without exception.
router.use(
  useMiddleware(function notFoundHere(_req, res) {
    return notFound(res);
  })
);

export default router;
