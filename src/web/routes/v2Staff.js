// JSON API for the staff pages: the ticket inbox, ban-appeal review, per-command limits, and
// the moderation hub (cases, bans, channel locks, warnings).
//
// Two routers, because they sit behind different guards:
//   ticketsRouter  mounted at /guilds/:guildId/tickets BEFORE the access guard in
//                  v2Api.js — staff-role holders may use tickets without other
//                  dashboard access (see ticketAccess.js).
//   staffRouter    mounted at /guilds/:guildId AFTER the access guard.
// Both are access routers: each route needs the level src/web/lib/routeAccess.js gives it.
import { clientOfGuild, guildByKey, primaryClient, rawGuildId } from '../../platform/platformOf.js';
import { PermissionFlagsBits, EmbedBuilder, ChannelType } from 'discord.js';
import { currentUser, actingUserId, userIdForGuild } from '../middleware/auth.js';
import { clientKey, platformActionLimit, rateLimit } from '../middleware/rateLimit.js';
import { config } from '../../config.js';
import { accountTicketAccess, ticketAccessLevel } from '../middleware/ticketAccess.js';
import {
  accessRouter,
  actorHolds,
  requestCan,
  seesInboxContent,
  useMiddleware,
} from '../middleware/access.js';
import { asyncHandler } from '../lib/asyncHandler.js';
import { getGuild } from '../lib/guildContext.js';
import { guildTextChannels, resolveUserTags } from '../lib/discord.js';
import { timeAgo } from '../lib/format.js';
import { getGuildModule } from '../../db/modules.js';
import { recordAudit } from '../../db/audit.js';
import {
  countEarlierTickets,
  getTicket,
  inboxCounts,
  inboxListCounts,
  INBOX_SOLVED_LISTED,
  listInbox,
  markStaffSeen,
  ticketMessages,
} from '../../db/tickets.js';
import {
  MAX_SAVED_REPLIES,
  afterCursor,
  createSavedReply,
  deleteSavedReply,
  filesFor,
  getTicketFile,
  isRowId,
  listSavedReplies,
  notesFor,
  updateSavedReply,
} from '../../db/ticketWeb.js';
import { getSession, identitiesOf } from '../../db/accounts.js';
import { readFile } from '../../lib/ticketFiles.js';
import { ImageError, TICKET_IMAGE, acceptTicketImage, isMultipartRequest } from '../../lib/ticketImages.js';
import { relayStaffReply, closeTicketWithNotice, buildTranscript } from '../../modules/tickets.js';
import {
  CHAT_LIMITS,
  addStaffNote,
  addStaffWebReply,
  assignTicket,
  publishPanel,
  rotateLink,
  setTicketCategory,
  setTicketStatus,
  staffTyping,
  systemMessageText,
  unpublishPanel,
  webInfo,
  webSettings,
} from '../../modules/ticketsWeb.js';
import { normaliseWebConfig } from '../../modules/lib/ticketsWebConfig.js';
import { staffTopic, subscribe } from '../lib/ticketHub.js';
import { listAppeals, getAppeal } from '../../db/appeals.js';
import { normaliseAppealsConfig, decideAndNotify } from '../../modules/appeals.js';
import { getCommandOverrides, setCommandOverride } from '../../db/commandOverrides.js';
import {
  listGuildCases,
  getCase,
  editCaseReason,
  setCaseActive,
  addWarning,
  clearWarnings,
} from '../../db/modCases.js';
import { notifyTarget, MOD_COLOR, warnRefusal } from '../../bot/lib/moderation.js';
import { postModLog } from '../../bot/lib/modlog.js';
import { applyWarnThresholds } from '../../modules/moderation.js';
import {
  guildChannelLocks,
  lockdownChannelLocks,
  isChannelLocked,
  clearChannelLock,
} from '../../db/channelLocks.js';
import { guildTempBans, clearTempBan } from '../../db/tempBans.js';
import { lockChannel, unlockChannel, lockPreflight } from '../../bot/lib/channelLock.js';
import { formatDuration } from '../../bot/lib/duration.js';

const BAN_DISPLAY_LIMIT = 200;
// The channels a lockdown covers: the same list as /lockdown and the dashboard's lock-all.
const LOCKDOWN_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum];
const WEB_MODERATOR = 'web';

const webModeratorId = (req, guildKeyArg) => actingUserId(req, guildKeyArg, WEB_MODERATOR);
const moderatorDisplayName = (req) =>
  currentUser(req)?.open ? 'Dashboard' : `${currentUser(req).name} (dashboard)`;

const fail = (res, message, status = 400) => res.status(status).json({ error: message });

// Mirrors guilds.js's / v2Api.js's own private parseUserId() — a raw
// snowflake or an `<@id>`/`<@!id>` mention, as pasted straight out of Discord.
function parseUserId(raw) {
  const m = String(raw ?? '')
    .trim()
    .match(/^<@!?(\d{17,20})>$|^(\d{17,20})$/);
  return m ? m[1] || m[2] : null;
}

function loadGuildJson(req, res, next) {
  req.guild = getGuild(req);
  if (!req.guild) return fail(res, 'Unknown or unavailable server', 404);
  next();
}

// --- Tickets -----------------------------------------------------------------
//
// One inbox for DM tickets and web tickets (src/modules/ticketsWeb.js has the rules of the web side). Who may do what:
//   View   the list (who, when, status, category, assignee) without any content, no search in text
//   Inbox  the conversations, the images, replies, internal notes, assigning, status, category, saved replies and
//          the live "someone typed / a note came" events
//   Edit   everything above (the settings page is another router)
// Every function of the core is called with the server of the ADDRESS (req.guild.id), and the core reads the ticket
// again against it, so a ticket of another server is "not found" however its id got here.
// Internal notes live in their own table and go only through the routes of this file to staff; no member route, stream
// or DM reads them.

export const ticketsRouter = accessRouter('/guilds/:guildId/tickets', { mergeParams: true });

// Access first: a 404 for a server Sylo is not in would otherwise tell anyone which servers it is in.
// Sets req.access, which each route's guard checks against its level (src/web/lib/routeAccess.js).
ticketsRouter.use(
  useMiddleware(async function ticketLevel(req, res, next) {
    const level = await ticketAccessLevel(req);
    if (level === 'login') return fail(res, 'Not signed in', 401);
    if (!level)
      return fail(res, 'You need Manage Server, or a configured staff role, to view tickets here.', 403);
    req.access = level;
    next();
  })
);
ticketsRouter.use(useMiddleware(loadGuildJson));

/** Per signed-in person (per client address in open mode): the key of a limit. */
const whoKey = (req) => String(req.account?.id ?? clientKey(req));
/** Every write of the inbox: 120 a minute per person, so a stuck page or script cannot hammer it. */
const staffWrites = rateLimit({
  windowMs: 60_000,
  max: 120,
  message: 'Too many changes: wait a moment and try again.',
  keyFn: (req) => `staff-tickets|${whoKey(req)}`,
});
/** Pictures sent as staff: 20 in ten minutes per person (each one is decoded on the server). */
const staffImages = rateLimit({
  windowMs: 10 * 60_000,
  max: 20,
  message: 'You are sending too many images. Wait a few minutes and try again.',
  keyFn: (req) => `staff-ticket-images|${whoKey(req)}`,
});
/** New live connections: 30 a minute per person. */
const staffStreamLimit = rateLimit({
  windowMs: 60_000,
  max: 30,
  message: 'Too many connections: wait a moment and try again.',
  keyFn: (req) => `staff-ticket-stream|${whoKey(req)}`,
});

/** For tests: how often an open inbox stream checks that its person still has access (the plan: every 5 minutes). */
export const _ticketStreamSettings = { recheckEveryMs: 5 * 60_000 };

/** A DM reply is cut at this many characters (a Discord embed description); the longer web limit does not apply. */
const DM_REPLY_MAX = 2000;
const SAVED_TITLE_MAX = 80;
const SAVED_BODY_MAX = 2000;

/** The numbers and limits the inbox page needs, so it never carries a literal of its own. */
const inboxLimits = () => ({
  webMessageMaxLength: CHAT_LIMITS.messageMaxLength,
  dmMessageMaxLength: DM_REPLY_MAX,
  noteMaxLength: CHAT_LIMITS.noteMaxLength,
  imageMaxBytes: TICKET_IMAGE.maxBytes,
  savedRepliesMax: MAX_SAVED_REPLIES,
  savedTitleMaxLength: SAVED_TITLE_MAX,
  savedBodyMaxLength: SAVED_BODY_MAX,
});

const VIEWS = new Set(['mine', 'unassigned', 'all']);
const STATUSES = new Set(['open', 'waiting', 'solved']);

/** open + waiting + solved: the one status word of a ticket (a DM ticket has it too). */
const stateOf = (t) => (t.status === 'closed' ? 'solved' : t.waiting_on === 'member' ? 'waiting' : 'open');

/** A staff member's or member's display name: the server nickname, else the tag, else the id. */
const nameFrom = (guild, tags, id) =>
  guild?.members?.cache?.get?.(id)?.displayName ?? tags.get(id) ?? String(id);
const avatarFrom = (guild, id) =>
  guild?.members?.cache?.get?.(id)?.displayAvatarURL?.({ size: 64, extension: 'png', forceStatic: true }) ??
  null;

/** The raw server (not the keyed copy) the platform functions of the core want. */
const rawGuildOf = (req) => guildByKey(req.params.guildId) ?? req.guild;

/**
 * The display name and picture of people as the inbox shows them, one source for the list, the header, the
 * messages and the member card: the server member (cached, else fetched, at most `maxFetch` lookups) with
 * the server nickname and the server picture. Someone not in the server has `null` for both, and the caller
 * falls back to the tag. Without this the list showed the tag and a letter where the header showed the name
 * and the picture (a Fluxer member is rarely cached).
 * @returns {Promise<Map<string, { name: string | null, avatar: string | null }>>}
 */
async function memberProfiles(guild, ids, { maxFetch = 40 } = {}) {
  const out = new Map();
  let fetches = 0;
  await Promise.all(
    [...new Set(ids)].filter(Boolean).map(async (id) => {
      let member = guild?.members?.cache?.get?.(id) ?? null;
      if (!member && typeof guild?.members?.fetch === 'function' && fetches < maxFetch) {
        fetches += 1;
        member = await guild.members.fetch(id).catch(() => null);
      }
      out.set(id, {
        name: member?.displayName ?? null,
        avatar: member?.displayAvatarURL?.({ size: 64, extension: 'png', forceStatic: true }) ?? null,
      });
    })
  );
  return out;
}

/** The ticket in the URL if it is a whole number that fits the database and is in the server of the address. */
async function ticketInGuild(req) {
  const raw = String(req.params.ticketId ?? '');
  if (!/^\d{1,10}$/.test(raw)) return null;
  const id = Number(raw);
  if (!isRowId(id)) return null;
  const ticket = await getTicket(id);
  return ticket && ticket.guild_id === req.guild.id ? ticket : null;
}

const shapeTicketMessage = (m, ticketUserTag, { author = null, files = [] } = {}) => ({
  id: m.id,
  kind: m.author_kind,
  who: m.author_kind === 'user' ? ticketUserTag : m.author_kind === 'staff' ? 'Staff' : 'System',
  // A system line of a web ticket is a code ('joined', 'reopened'): the readable sentence is made here.
  content: m.author_kind === 'system' ? systemMessageText(m.content, author ?? 'Staff') : m.content,
  attachments: m.attachments,
  delivered: m.delivered === 1,
  ago: timeAgo(m.created_at),
  // Epoch milliseconds, for clients that group and label messages themselves (the Sylo app).
  at: m.created_at,
  // Added for the web inbox: who wrote it by name, and its pictures. Older clients ignore them.
  author: m.author_kind === 'user' ? ticketUserTag : author,
  authorId: m.author_kind === 'user' ? null : m.author_id,
  files,
});

const fileUrl = (guildId, ticketId, fileId) =>
  `/api/v2/guilds/${encodeURIComponent(guildId)}/tickets/${ticketId}/files/${fileId}`;

const shapeNote = (n, guild, tags) => ({
  id: n.id,
  authorId: n.author_id,
  author: nameFrom(guild, tags, n.author_id),
  content: n.content,
  at: n.created_at,
  ago: timeAgo(n.created_at),
});

/** The topic of a ticket, or null (a DM ticket has none). */
const categoryOf = (t) =>
  t.category_id || t.category_label ? { id: t.category_id, label: t.category_label } : null;

/** A ticket row for the list: the older fields first, then the new ones. */
function shapeRow(t, { tags, guild, content, profiles }) {
  const name = (id) => profiles?.get(id)?.name ?? nameFrom(guild, tags, id);
  return {
    id: t.id,
    // The display name, as the conversation and the member card show it (not the lower-case username).
    user: name(t.user_id),
    userId: t.user_id,
    avatar: profiles?.get(t.user_id)?.avatar ?? null,
    preview: content
      ? t.previewKind === 'system'
        ? systemMessageText(t.preview, 'Staff')
        : t.preview
      : null,
    previewKind: content ? t.previewKind : null,
    ago: timeAgo(t.last_at),
    lastAt: t.last_at,
    unread: t.status === 'open' && t.last_at > t.staff_seen_at,
    // New: the type, the topic, who has it and what it waits for.
    source: t.source,
    status: t.status,
    state: stateOf(t),
    waitingOn: t.waiting_on,
    category: categoryOf(t),
    assignee: t.assignee_id ? { id: t.assignee_id, name: name(t.assignee_id) } : null,
  };
}

/** The filters of the list call, or null for a bad value (400). */
function inboxQuery(req) {
  const one = (v) => (typeof v === 'string' ? v : undefined);
  // A repeated or nested value (?view=mine&view=all) is not a view: refused, not guessed.
  const given = [req.query.view, req.query.status, req.query.category, req.query.q];
  if (given.some((v) => v !== undefined && typeof v !== 'string')) return null;
  const view = one(req.query.view) ?? 'all';
  const status = one(req.query.status) || undefined;
  if (!VIEWS.has(view) || (status !== undefined && !STATUSES.has(status))) return null;
  const category = one(req.query.category)?.slice(0, 64) || undefined;
  const q = one(req.query.q)?.trim().slice(0, 100) || undefined;
  return { view, status, category, q };
}

ticketsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const query = inboxQuery(req);
    if (!query) return fail(res, 'Unknown filter.');
    const guild = req.guild;
    // The last message is ticket content: Inbox and more (View sees who and when).
    const content = seesInboxContent(req);
    const me = userIdForGuild(req, guild.id);
    // Text in messages and notes is searched only for those who may read it (View could otherwise probe content).
    const filters = { ...query, me: me ?? undefined, searchContent: content };
    // Open and closed stay two lists for the Sylo app; the filters narrow both. A status tab picks one of them.
    let open = [];
    let closed = [];
    if (query.status === 'solved') {
      closed = await listInbox(guild.id, { ...filters, limit: 100 });
    } else if (query.status) {
      open = await listInbox(guild.id, { ...filters, limit: 100 });
    } else {
      open = await listInbox(guild.id, { ...filters, status: 'active', limit: 100 });
      closed = await listInbox(guild.id, { ...filters, status: 'solved', limit: INBOX_SOLVED_LISTED });
    }
    const tags = await resolveUserTags(
      clientOfGuild(guild),
      [...[...open, ...closed].flatMap((t) => [t.user_id, t.assignee_id]), me],
      { guild, maxFetch: 60 }
    );
    const profiles = await memberProfiles(
      rawGuildOf(req),
      [...open, ...closed].flatMap((t) => [t.user_id, t.assignee_id])
    );
    const shape = (t) => shapeRow(t, { tags, guild, content, profiles });
    const { web, on } = await webSettings(guild.id);
    res.json({
      open: open.map(shape),
      closed: closed.map(shape),
      contentHidden: !content,
      counts: await inboxCounts(guild.id, me),
      // What the buttons show: the tickets the list holds for each view under the status tab picked.
      listCounts: await inboxListCounts(guild.id, me, query.status),
      me: me ? { id: me, name: nameFrom(guild, tags, me) } : null,
      categories: web.categories.map((c) => ({ id: c.id, name: c.name, emoji: c.emoji })),
      webOn: on,
      limits: inboxLimits(),
    });
  })
);

// --- the live stream ---------------------------------------------------------------------------------------------

ticketsRouter.get(
  '/stream',
  asyncHandler(async (req, res) => {
    // A stream stays open long after its sign-in, so it is tied to the browser's session, which it asks about again.
    if (req.viaToken) return fail(res, 'The live stream needs a signed-in browser session.', 403);
    return staffStreamLimit(req, res, () => {
      const key = req.guild.id;
      const accountId = whoKey(req);
      const sid = req.session?.sid;
      // The access check of an open stream: the session is still there and the person still has access to this
      // server's tickets (checked live through the bot). The answer is the level, so a person who dropped from Inbox
      // to View keeps the stream but stops getting notes and typing; "no access" is `false`, never a login prompt.
      const recheck = async () => {
        if (!config.authEnabled) return 'edit';
        const session = await getSession(sid);
        if (!session || session.accountId !== accountId) return false;
        const account = { id: accountId, identities: await identitiesOf(accountId) };
        const level = await accountTicketAccess(account, key, { live: true });
        return level ?? false;
      };
      res.set({ 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow, noarchive' });
      const off = subscribe(staffTopic(key), res, {
        owner: accountId,
        level: req.access,
        recheck,
        everyMs: _ticketStreamSettings.recheckEveryMs,
      });
      // The process is full: nothing has been written yet, so a plain answer is still possible.
      if (!off) {
        return res
          .status(429)
          .json({ error: 'Too many live connections right now. The page will refresh itself.' });
      }
      return undefined;
    });
  })
);

// --- saved replies -----------------------------------------------------------------------------------------------

/** The text of a saved reply field: no NUL bytes, line ends as \n, trimmed; null when it is not a string. */
const cleanField = (v) =>
  typeof v === 'string' ? v.replaceAll('\u0000', '').replace(/\r\n?/g, '\n').trim() : null;
const lengthOf = (s) => [...s].length;

/** The title and body of a saved reply from a request, or the sentence to answer with (400). */
function savedReplyFields(req) {
  const title = cleanField(req.body?.title);
  const body = cleanField(req.body?.body);
  if (!title) return { error: 'Give the saved reply a title.' };
  if (!body) return { error: 'Write the text of the saved reply.' };
  if (lengthOf(title) > SAVED_TITLE_MAX) {
    return { error: `The title can be at most ${SAVED_TITLE_MAX} characters.` };
  }
  if (lengthOf(body) > SAVED_BODY_MAX) {
    return { error: `The text can be at most ${SAVED_BODY_MAX} characters.` };
  }
  return { title, body };
}

const shapeReply = (r) => ({ id: r.id, title: r.title, body: r.body, updatedAt: r.updated_at });

ticketsRouter.get(
  '/saved-replies',
  asyncHandler(async (req, res) => {
    const rows = await listSavedReplies(req.guild.id);
    res.json({ replies: rows.map(shapeReply), max: MAX_SAVED_REPLIES });
  })
);

ticketsRouter.post(
  '/saved-replies',
  staffWrites,
  asyncHandler(async (req, res) => {
    const fields = savedReplyFields(req);
    if (fields.error) return fail(res, fields.error);
    const out = await createSavedReply(req.guild.id, {
      ...fields,
      createdBy: actingUserId(req, req.guild.id, ''),
    });
    if (!out.ok) return fail(res, `A server can have at most ${MAX_SAVED_REPLIES} saved replies.`, 409);
    res.json({ ok: true, reply: shapeReply(out.reply) });
  })
);

/** The saved reply id of the address, or null (a whole number that fits the database). */
const replyId = (req) => {
  const raw = String(req.params.id ?? '');
  const id = /^\d{1,10}$/.test(raw) ? Number(raw) : 0;
  return isRowId(id) ? id : null;
};

ticketsRouter.post(
  '/saved-replies/:id',
  staffWrites,
  asyncHandler(async (req, res) => {
    const id = replyId(req);
    if (!id) return fail(res, 'Saved reply not found', 404);
    const fields = savedReplyFields(req);
    if (fields.error) return fail(res, fields.error);
    if (!(await updateSavedReply(req.guild.id, id, fields))) return fail(res, 'Saved reply not found', 404);
    res.json({ ok: true });
  })
);

ticketsRouter.post(
  '/saved-replies/:id/delete',
  staffWrites,
  asyncHandler(async (req, res) => {
    const id = replyId(req);
    if (!id || !(await deleteSavedReply(req.guild.id, id))) return fail(res, 'Saved reply not found', 404);
    res.json({ ok: true });
  })
);

// --- one ticket ---------------------------------------------------------------------------------------------------

/**
 * The people a ticket can be given to, for the "Assigned to" list: yourself, whoever has it now, and the members who
 * hold a staff role of the Tickets module (as far as the bot has them in its cache). At most 50.
 */
function assignableStaff(guild, staffRoles, { meId, currentId, tags }) {
  const out = new Map();
  const add = (id) => {
    if (id && !out.has(id)) {
      out.set(id, { id, name: nameFrom(guild, tags, id), avatar: avatarFrom(guild, id) });
    }
  };
  add(meId);
  add(currentId);
  const roles = Array.isArray(staffRoles) ? staffRoles : [];
  if (roles.length) {
    for (const member of guild.members?.cache?.values?.() ?? []) {
      if (out.size >= 50) break;
      if (member?.user?.bot) continue;
      if (roles.some((r) => member.roles?.cache?.has?.(r))) add(member.id);
    }
  }
  return [...out.values()];
}

/** The member's card: a name, a picture, how long they have been in the server and their earlier tickets. */
async function memberCard(req, ticket, tags) {
  const guild = rawGuildOf(req);
  const cached = guild?.members?.cache?.get?.(ticket.user_id);
  const member = cached ?? (await guild?.members?.fetch?.(ticket.user_id).catch(() => null)) ?? null;
  return {
    id: ticket.user_id,
    name: member?.displayName ?? tags.get(ticket.user_id) ?? ticket.user_id,
    tag: tags.get(ticket.user_id) ?? null,
    avatar: member?.displayAvatarURL?.({ size: 128, extension: 'png', forceStatic: true }) ?? null,
    since: Number(member?.joinedTimestamp) || null,
    earlierTickets: await countEarlierTickets(ticket.guild_id, ticket.user_id, ticket.id),
  };
}

/** The ticket as the page shows it at the top of a conversation. */
function headerFrom(ticket, tags, guild) {
  return {
    id: ticket.id,
    status: ticket.status,
    user: tags.get(ticket.user_id) ?? ticket.user_id,
    userId: ticket.user_id,
    openedAgo: timeAgo(ticket.created_at),
    openedAt: ticket.created_at,
    source: ticket.source,
    state: stateOf(ticket),
    waitingOn: ticket.waiting_on,
    category: categoryOf(ticket),
    assignee: ticket.assignee_id
      ? { id: ticket.assignee_id, name: nameFrom(guild, tags, ticket.assignee_id) }
      : null,
  };
}

/** Only the ticket header, read again (after a change): the answer of assign, status and category. */
async function ticketHeader(req, ticket) {
  const guild = rawGuildOf(req);
  const tags = await resolveUserTags(clientOfGuild(guild), [ticket.user_id, ticket.assignee_id], {
    guild,
    maxFetch: 5,
  });
  return headerFrom(ticket, tags, guild);
}

/**
 * What the conversation page is given about one ticket: the ticket, the messages after `after` (with their pictures),
 * the notes after `notesAfter`, and with `card` the member card, the assignable staff and the limits.
 */
async function conversationView(req, ticket, { after = 0, notesAfter = 0, card = false } = {}) {
  const guild = rawGuildOf(req);
  const rows = await ticketMessages(ticket.id, afterCursor(after));
  const notes = await notesFor(ticket.id, ticket.guild_id, notesAfter);
  const files = await filesFor(ticket.id, ticket.guild_id);
  const settings = await webSettings(ticket.guild_id);
  const me = userIdForGuild(req, ticket.guild_id);
  const tags = await resolveUserTags(
    clientOfGuild(guild),
    [
      ticket.user_id,
      ticket.assignee_id,
      me,
      ...rows.map((r) => r.author_id),
      ...notes.map((n) => n.author_id),
    ],
    { guild, maxFetch: 40 }
  );
  // The same name the list and the member card use: the server nickname, else the tag.
  const userProfile = (await memberProfiles(guild, [ticket.user_id], { maxFetch: 1 })).get(ticket.user_id);
  const userTag =
    userProfile?.name ??
    guild?.members?.cache?.get?.(ticket.user_id)?.displayName ??
    tags.get(ticket.user_id) ??
    'User';
  const byMessage = new Map();
  for (const f of files) {
    const list = byMessage.get(f.message_id) ?? [];
    list.push({
      id: f.id,
      url: fileUrl(ticket.guild_id, ticket.id, f.id),
      width: f.width,
      height: f.height,
      mime: f.mime,
    });
    byMessage.set(f.message_id, list);
  }
  const messages = rows.map((m) =>
    shapeTicketMessage(m, userTag, {
      author: m.author_kind === 'user' ? null : nameFrom(guild, tags, m.author_id),
      files: byMessage.get(m.id) ?? [],
    })
  );
  const out = {
    ticket: headerFrom(ticket, tags, guild),
    messages,
    notes: notes.map((n) => shapeNote(n, guild, tags)),
    lastId: rows.length ? rows[rows.length - 1].id : 0,
    lastNoteId: notes.length ? notes[notes.length - 1].id : 0,
  };
  if (card) {
    out.member = await memberCard(req, ticket, tags);
    out.assignable = assignableStaff(guild, settings.cfg.staffRoles, {
      meId: me,
      currentId: ticket.assignee_id,
      tags,
    });
    out.categories =
      ticket.source === 'web'
        ? settings.web.categories.map((c) => ({ id: c.id, name: c.name, emoji: c.emoji }))
        : [];
    out.limits = inboxLimits();
  }
  return out;
}

ticketsRouter.get(
  '/:ticketId',
  asyncHandler(async (req, res) => {
    const ticket = await ticketInGuild(req);
    if (!ticket) return fail(res, 'Ticket not found', 404);
    // Someone with View access only reads: the ticket stays unread for the people who handle it.
    if (requestCan(req, 'inbox')) await markStaffSeen(ticket.id);
    res.json(await conversationView(req, ticket, { card: true }));
  })
);

// New messages since `after` and new notes since `notesAfter` — the page polls this while a ticket is open (and
// after a push of the live stream).
ticketsRouter.get(
  '/:ticketId/messages',
  asyncHandler(async (req, res) => {
    const ticket = await ticketInGuild(req);
    if (!ticket) return fail(res, 'Ticket not found', 404);
    const view = await conversationView(req, ticket, {
      after: afterCursor(req.query.after),
      notesAfter: afterCursor(req.query.notesAfter),
    });
    if (requestCan(req, 'inbox')) await markStaffSeen(ticket.id);
    res.json({
      status: ticket.status,
      messages: view.messages,
      notes: view.notes,
      ticket: view.ticket,
      lastId: view.lastId,
      lastNoteId: view.lastNoteId,
    });
  })
);

ticketsRouter.get(
  '/:ticketId/transcript',
  asyncHandler(async (req, res) => {
    const ticket = await ticketInGuild(req);
    if (!ticket) return res.status(404).type('text/plain').send('Not found');
    const { filename, html } = await buildTranscript(ticket);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.type('html').send(html);
  })
);

/** A file name for the download header: made only of what the server made (a hex id), never of the upload's name. */
const safeName = (fileId, mime) => `image-${fileId.slice(0, 8)}.${mime === 'image/gif' ? 'gif' : 'webp'}`;

// A picture of a ticket. Inbox and more, and also with an app (Bearer) token. The same headers as the member route:
// whatever the bytes are, nothing here can run as a page.
ticketsRouter.get(
  '/:ticketId/files/:fileId',
  asyncHandler(async (req, res) => {
    const ticket = await ticketInGuild(req);
    if (!ticket) return fail(res, 'Ticket not found', 404);
    const file = await getTicketFile(ticket.guild_id, ticket.id, String(req.params.fileId));
    if (!file) return fail(res, 'Image not found', 404);
    const bytes = await readFile(ticket.guild_id, file.id);
    // The row is there but the file is not (a restored database): the page shows "Image no longer available".
    if (!bytes) return fail(res, 'Image not found', 404);
    const type = file.mime === 'image/gif' ? 'image/gif' : 'image/webp';
    res.set({
      'Content-Type': type,
      'Content-Length': String(bytes.length),
      'X-Content-Type-Options': 'nosniff',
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

/** A refusal of the core as the answer: its status, its sentence, and what the page needs to act on it. */
function refusal(res, r, { messages } = {}) {
  if (r.retryAfterSec) res.set('Retry-After', String(r.retryAfterSec));
  return res.status(r.status).json({
    error: r.error,
    reason: r.reason,
    ...(r.retryAfterSec && { retryAfterSec: r.retryAfterSec }),
    ...(messages && { conflict: true, messages }),
  });
}

/** `true`, `"true"` and `1` are yes (a multipart form sends strings); anything else is no. */
const truthy = (v) => v === true || v === 'true' || v === 1 || v === '1';

/**
 * The fields (and the one picture) of a reply: from JSON, or from a multipart form with a `file`. A picture is refused
 * before it is read when the ticket is not a web ticket or the body is over the size cap, and by the person's own
 * limit. Returns `{ fields, image }`, or `{ answered: true }` when the refusal has been sent.
 */
async function readReply(req, res, ticket) {
  if (!isMultipartRequest(req)) {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    return { fields: body, image: undefined };
  }
  if (ticket.source !== 'web') {
    req.resume();
    fail(res, 'Pictures can only be sent in web tickets: a DM ticket carries text.');
    return { answered: true };
  }
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > TICKET_IMAGE.maxBytes + 64 * 1024) {
    req.resume();
    res.status(413).json({ error: `The image is larger than ${TICKET_IMAGE.maxBytes / 1048576} MB.` });
    return { answered: true };
  }
  // The person's own limit: the limiter answers (429) itself when it is used up.
  let within = false;
  staffImages(req, res, () => {
    within = true;
  });
  if (!within) {
    req.resume();
    return { answered: true };
  }
  try {
    const { fields, ...image } = await acceptTicketImage(req, {
      owner: ticket.guild_id,
      user: whoKey(req),
    });
    return { fields, image };
  } catch (err) {
    if (!(err instanceof ImageError)) throw err;
    if (err.status === 408) res.set('Connection', 'close');
    if (err.status === 429 || err.status === 503) res.set('Retry-After', String(err.retryAfterSec ?? 5));
    res.status(err.status ?? 400).json({ error: err.message, reason: err.status === 408 ? 'slow' : 'image' });
    return { answered: true };
  }
}

ticketsRouter.post(
  '/:ticketId/reply',
  staffWrites,
  asyncHandler(async (req, res) => {
    const ticket = await ticketInGuild(req);
    if (!ticket) return fail(res, 'Ticket not found', 404);
    if (ticket.status !== 'open') return fail(res, 'This ticket is closed.', 409);
    const post = await readReply(req, res, ticket);
    if (post.answered) return undefined;
    const { fields, image } = post;
    const staffId = actingUserId(req, ticket.guild_id);
    const seenUpTo = fields.seenUpTo == null || fields.seenUpTo === '' ? undefined : fields.seenUpTo;
    const force = truthy(fields.force);

    if (ticket.source === 'web') {
      const out = await addStaffWebReply({
        guildId: req.guild.id,
        ticket,
        staffId,
        content: typeof fields.content === 'string' ? fields.content : '',
        image,
        seenUpTo,
        force,
      });
      if (out.ok) return res.json({ ok: true, delivered: true, id: out.message.id });
      if (out.conflict) {
        // The newer messages, shaped as the conversation shapes them, so the page can show them at once.
        const view = await conversationView(req, ticket, { after: afterCursor(seenUpTo) });
        return refusal(res, out, { messages: view.messages });
      }
      return refusal(res, out);
    }

    // A DM ticket: the text goes to the member as a DM, as before.
    const content = String(typeof fields.content === 'string' ? fields.content : '')
      .trim()
      .slice(0, DM_REPLY_MAX);
    if (!content) return fail(res, 'Write a reply first.');
    // The collision check is made when the reply is written, in the ticket's lock (not before it), so two staff answering
    // together cannot both pass; the DM is sent after that.
    const out = await relayStaffReply(ticket, staffId, content, {
      seenUpTo: seenUpTo !== undefined && !force ? seenUpTo : null,
    });
    if (out.gone) return fail(res, 'Ticket not found', 404);
    if (out.conflict) {
      const view = await conversationView(req, ticket, { after: afterCursor(seenUpTo) });
      return refusal(
        res,
        { status: 409, reason: 'conflict', error: 'Someone from staff replied while you were writing.' },
        { messages: view.messages }
      );
    }
    return res.json({ ok: true, delivered: out.delivered });
  })
);

ticketsRouter.post(
  '/:ticketId/notes',
  staffWrites,
  asyncHandler(async (req, res) => {
    const ticket = await ticketInGuild(req);
    if (!ticket) return fail(res, 'Ticket not found', 404);
    const out = await addStaffNote({
      guildId: req.guild.id,
      ticket,
      staffId: actingUserId(req, ticket.guild_id),
      content: typeof req.body?.content === 'string' ? req.body.content : '',
    });
    if (!out.ok) return refusal(res, out);
    const guild = rawGuildOf(req);
    const tags = await resolveUserTags(clientOfGuild(guild), [out.note.author_id], { guild, maxFetch: 1 });
    res.json({ ok: true, note: shapeNote(out.note, guild, tags) });
  })
);

ticketsRouter.post(
  '/:ticketId/assign',
  staffWrites,
  asyncHandler(async (req, res) => {
    const ticket = await ticketInGuild(req);
    if (!ticket) return fail(res, 'Ticket not found', 404);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const idOk = (v) => v === null || typeof v === 'string';
    // `expected` is who the page believes has the ticket now (null: nobody); it has to be said, so that a client that
    // forgets it cannot overwrite somebody else's assignment.
    if (!('expected' in body) || !idOk(body.expected) || !('assigneeId' in body) || !idOk(body.assigneeId)) {
      return fail(res, 'Say who to assign, and who has the ticket now.');
    }
    const guild = rawGuildOf(req);
    const out = await assignTicket({
      guild,
      ticket,
      actorId: actingUserId(req, ticket.guild_id),
      assigneeId: body.assigneeId,
      expected: body.expected,
    });
    if (!out.ok) {
      if (out.reason === 'assignee') {
        const tags = await resolveUserTags(clientOfGuild(guild), [out.current], { guild, maxFetch: 1 });
        return res.status(out.status).json({
          error: out.error,
          reason: out.reason,
          current: out.current ? { id: out.current, name: nameFrom(guild, tags, out.current) } : null,
        });
      }
      return refusal(res, out);
    }
    res.json({ ok: true, ticket: await ticketHeader(req, out.ticket) });
  })
);

ticketsRouter.post(
  '/:ticketId/status',
  staffWrites,
  asyncHandler(async (req, res) => {
    const ticket = await ticketInGuild(req);
    if (!ticket) return fail(res, 'Ticket not found', 404);
    const out = await setTicketStatus({
      guildId: req.guild.id,
      ticket,
      staffId: actingUserId(req, ticket.guild_id),
      status: typeof req.body?.status === 'string' ? req.body.status : '',
      content: typeof req.body?.content === 'string' ? req.body.content : '',
    });
    if (!out.ok) return refusal(res, out);
    res.json({ ok: true, ticket: await ticketHeader(req, out.ticket) });
  })
);

ticketsRouter.post(
  '/:ticketId/category',
  staffWrites,
  asyncHandler(async (req, res) => {
    const ticket = await ticketInGuild(req);
    if (!ticket) return fail(res, 'Ticket not found', 404);
    const out = await setTicketCategory({
      guildId: req.guild.id,
      ticket,
      categoryId: typeof req.body?.categoryId === 'string' ? req.body.categoryId : '',
    });
    if (!out.ok) return refusal(res, out);
    res.json({ ok: true, ticket: await ticketHeader(req, out.ticket) });
  })
);

ticketsRouter.post(
  '/:ticketId/typing',
  asyncHandler(async (req, res) => {
    const ticket = await ticketInGuild(req);
    if (!ticket) return fail(res, 'Ticket not found', 404);
    const out = await staffTyping({
      guild: rawGuildOf(req),
      ticket,
      staffId: actingUserId(req, ticket.guild_id),
    });
    if (!out.ok) return refusal(res, out);
    res.json({ ok: true, sent: Boolean(out.sent) });
  })
);

ticketsRouter.post(
  '/:ticketId/close',
  staffWrites,
  asyncHandler(async (req, res) => {
    const ticket = await ticketInGuild(req);
    if (!ticket) return fail(res, 'Ticket not found', 404);
    if (ticket.status === 'open') {
      const closingMessage = String(req.body.content ?? '')
        .trim()
        .slice(0, DM_REPLY_MAX);
      await closeTicketWithNotice(ticket, actingUserId(req, ticket.guild_id), closingMessage);
    }
    res.json({ ok: true });
  })
);

// --- Everything else: behind the server-admin guard -----------------------------

export const staffRouter = accessRouter('/guilds/:guildId', { mergeParams: true });

// Ban appeals ---------------------------------------------------------------------

staffRouter.get(
  '/appeals',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const rows = await listAppeals(guild.id, 100);
    const cfg = normaliseAppealsConfig((await getGuildModule(guild.id, 'appeals')).config);
    // The answers and the note to the member are appeal content: Inbox and more.
    const content = seesInboxContent(req);
    const appeals = rows.map((a) => ({
      id: a.id,
      user: a.user_tag || a.user_id,
      userId: a.user_id,
      banReason: a.ban_reason || '—',
      answers: content ? a.answers : [],
      status: a.status,
      decidedBy: a.decided_by,
      decisionReason: content ? a.decision_reason : null,
      ago: timeAgo(a.created_at),
      decidedAgo: a.decided_at ? timeAgo(a.decided_at) : null,
      // Epoch milliseconds, so the dashboard can write the date in its own format.
      at: Number(a.created_at),
      decidedAt: a.decided_at ? Number(a.decided_at) : null,
    }));
    res.json({
      appeals,
      contentHidden: !content,
      open: appeals.filter((a) => a.status === 'open').length,
      moduleEnabled: (await getGuildModule(guild.id, 'appeals')).enabled,
      configured: cfg.questions.length > 0,
    });
  })
);

staffRouter.post(
  '/appeals/:id/decide',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const appeal = await getAppeal(guild.id, req.params.id);
    if (!appeal || appeal.status !== 'open') return fail(res, 'This appeal has already been decided.', 409);

    const decision =
      req.body.decision === 'accept' ? 'accepted' : req.body.decision === 'deny' ? 'denied' : null;
    if (!decision) return fail(res, 'Choose accept or deny.');
    // Accepting lifts the ban with the bot's rights. With Inbox access (less than Edit) the person must
    // be able to lift it themselves: Ban Members, as /moderation/unban needs Edit.
    if (decision === 'accepted' && !requestCan(req, 'edit') && !(await actorHolds(req, 'BanMembers'))) {
      return fail(res, 'Accepting an appeal lifts the ban, so you need Ban Members in this server.', 403);
    }
    const reason =
      String(req.body.reason ?? '')
        .trim()
        .slice(0, 1000) || 'No reason given';

    const result = await decideAndNotify(guild, appeal, {
      status: decision,
      decidedBy: moderatorDisplayName(req),
      decidedById: actingUserId(req, guild.id, null),
      reason,
    });
    if (!result.recorded) return fail(res, 'This appeal has already been decided.', 409);

    await recordAudit(guild.id, {
      actor: moderatorDisplayName(req),
      action: `appeal:${decision}`,
      detail: `#${appeal.id} ${appeal.user_tag || appeal.user_id}${decision === 'accepted' && !result.unbanned ? ' (unban manually)' : ''}`,
    });
    res.json({
      ok: true,
      status: decision,
      dmDelivered: Boolean(result.dmDelivered),
      unbanned: Boolean(result.unbanned),
    });
  })
);

// Web tickets: the panels and the link -----------------------------------------------
//
// Panels are made, changed and removed here (never through the settings form, which cannot name a message). Each does
// what it says on the platform and answers with the new state of the web ticket settings, so the page needs no second
// request. All three post to a channel or edit messages, so they share the limit of the other publish routes.

const panelAnswer = async (req, extra = {}) => ({
  ...extra,
  web: normaliseWebConfig((await getGuildModule(req.guild.id, 'tickets')).config.web, req.guild),
  webInfo: await webInfo(req.guild, { editor: true }),
});

staffRouter.post(
  '/tickets-web/panels/publish',
  platformActionLimit,
  asyncHandler(async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await publishPanel(req.guild, {
      panelId: body.panelId,
      channelId: body.channelId,
      text: body.text,
      buttonLabel: body.buttonLabel,
    });
    if (!result.ok) return fail(res, result.error, result.status);
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'tickets:panel',
      detail: `${body.panelId ? 'updated' : 'published'} a web ticket panel`,
    });
    return res.json(
      await panelAnswer(req, { panel: result.panel, ...(result.warning && { warning: result.warning }) })
    );
  })
);

staffRouter.post(
  '/tickets-web/panels/:panelId/unpublish',
  platformActionLimit,
  asyncHandler(async (req, res) => {
    const result = await unpublishPanel(req.guild, req.params.panelId);
    if (!result.ok) return fail(res, result.error, result.status);
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'tickets:panel',
      detail: 'removed a web ticket panel',
    });
    return res.json(await panelAnswer(req, result.warning ? { warning: result.warning } : {}));
  })
);

staffRouter.post(
  '/tickets-web/link/rotate',
  platformActionLimit,
  asyncHandler(async (req, res) => {
    const result = await rotateLink(req.guild);
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'tickets:link',
      detail: `replaced the web ticket link (${result.panels.length} panel(s) checked)`,
    });
    return res.json(await panelAnswer(req, { rotated: { closed: result.closed, panels: result.panels } }));
  })
);

// Command limits --------------------------------------------------------------------

staffRouter.get(
  '/commands',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const overrides = await getCommandOverrides(guild.id);
    const commands = [...(primaryClient()?.commands?.values() ?? [])]
      .map(({ data }) => {
        const ov = overrides.get(data.name);
        return {
          name: data.name,
          description: data.description,
          enabled: ov ? ov.enabled : true,
          allowedChannels: ov?.allowedChannels ?? [],
          allowedRoles: ov?.allowedRoles ?? [],
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    const roles = [...guild.roles.cache.values()]
      .filter((r) => r.id !== rawGuildId(guild))
      .sort((a, b) => b.position - a.position)
      .map((r) => ({ id: r.id, name: r.name }));
    res.json({ commands, channels: guildTextChannels(guild), roles });
  })
);

staffRouter.post(
  '/commands/:command',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const command = req.params.command;
    if (!primaryClient()?.commands?.has(command)) return fail(res, 'Unknown command', 404);
    const toIds = (v) =>
      (Array.isArray(v) ? v : v == null ? [] : String(v).split(/[\s,]+/))
        .map((s) => String(s).trim())
        .filter((s) => /^\d{17,20}$/.test(s));
    const enabled = Boolean(req.body.enabled);
    const allowedChannels = toIds(req.body.channels);
    const allowedRoles = toIds(req.body.roles);
    await setCommandOverride(guild.id, command, { enabled, allowedChannels, allowedRoles });
    await recordAudit(guild.id, {
      actor: moderatorDisplayName(req),
      action: `command:/${command}`,
      detail: enabled ? 'updated limits' : 'disabled',
    });
    res.json({ ok: true, command: { name: command, enabled, allowedChannels, allowedRoles } });
  })
);

// Moderation hub ----------------------------------------------------------------------

staffRouter.get(
  '/moderation',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const { rows: caseRows, total: caseTotal } = await listGuildCases(guild.id, 200);
    const tags = await resolveUserTags(
      clientOfGuild(req.guild),
      caseRows.flatMap((c) => [c.user_id, c.moderator_id]).filter((id) => /^\d+$/.test(id))
    );
    const modLabels = { web: 'Dashboard', automod: 'AutoMod', auto: 'auto-threshold', '': 'system' };
    const cases = caseRows.map((c) => ({
      caseNumber: c.case_number,
      action: c.action,
      active: c.active === 1,
      user: tags.get(c.user_id) ?? c.user_id,
      userId: c.user_id,
      moderator:
        c.moderator_id === WEB_MODERATOR
          ? 'Dashboard'
          : (modLabels[c.moderator_id] ?? tags.get(c.moderator_id) ?? c.moderator_id),
      reason: c.reason,
      detail: c.detail,
      ago: timeAgo(c.created_at),
      at: Number(c.created_at),
    }));

    let bans = [];
    let bansError = null;
    let bansTotal = 0;
    if (guild.members.me?.permissions.has(PermissionFlagsBits.BanMembers)) {
      try {
        const fetched = await guild.bans.fetch();
        bansTotal = fetched.size;
        bans = [...fetched.values()].slice(0, BAN_DISPLAY_LIMIT).map((b) => ({
          id: b.user.id,
          tag: b.user.tag,
          reason: b.reason ?? '—',
        }));
      } catch (err) {
        bansError = err.message;
      }
    } else {
      bansError = 'The bot is missing the "Ban Members" permission in this server.';
    }

    const channelLocks = (await guildChannelLocks(guild.id)).map((r) => ({
      channelId: r.channel_id,
      name: guild.channels.cache.get(r.channel_id)?.name ?? null,
      lockedBy: r.locked_by,
      lockdown: r.lockdown === 1,
      ago: timeAgo(r.locked_at),
      at: Number(r.locked_at),
    }));
    const tbRows = await guildTempBans(guild.id);
    const tbTags = await resolveUserTags(
      clientOfGuild(req.guild),
      tbRows.map((r) => r.user_id)
    );
    const now = Date.now();
    const tempBans = tbRows.map((r) => ({
      userId: r.user_id,
      tag: tbTags.get(r.user_id) ?? r.user_id,
      reason: r.reason,
      remaining: r.unban_at > now ? formatDuration(r.unban_at - now) : 'any moment now',
    }));

    res.json({
      cases,
      caseTotal,
      bans,
      bansTotal,
      bansError,
      banLimit: BAN_DISPLAY_LIMIT,
      channelLocks,
      tempBans,
      lockdownActive: channelLocks.some((l) => l.lockdown),
    });
  })
);

staffRouter.post(
  '/moderation/unban',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const userId = parseUserId(req.body.userId);
    if (!userId) return fail(res, 'That is not a user ID or mention.');
    if (!guild.members.me?.permissions.has(PermissionFlagsBits.BanMembers)) {
      return fail(res, 'The bot is missing the "Ban Members" permission in this server.', 403);
    }
    const existing = await guild.bans.fetch(userId).catch(() => null);
    if (!existing) {
      await clearTempBan(guild.id, userId); // stale timer for an already-lifted ban
      return fail(res, 'That user is not banned.', 404);
    }
    await guild.bans.remove(userId, `${moderatorDisplayName(req)}: unbanned via dashboard`);
    await clearTempBan(guild.id, userId);
    const embed = new EmbedBuilder()
      .setColor(MOD_COLOR)
      .setTitle('Ban removed')
      .setDescription(`${existing.user.tag} (\`${existing.user.id}\`)`)
      .addFields({ name: 'Moderator', value: moderatorDisplayName(req) })
      .setTimestamp(Date.now());
    await postModLog(guild, embed);
    res.json({ ok: true });
  })
);

staffRouter.post(
  '/moderation/lock-all',
  platformActionLimit,
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const moderatorTag = moderatorDisplayName(req);
    let locked = 0;
    for (const channel of guild.channels.cache.values()) {
      if (!LOCKDOWN_TYPES.includes(channel.type)) continue;
      if ((await isChannelLocked(guild.id, channel.id)) || lockPreflight(channel)) continue;
      try {
        await lockChannel(channel, { moderatorTag, lockdown: true });
        locked += 1;
      } catch {
        /* skip a channel we can't edit */
      }
    }
    await recordAudit(guild.id, {
      actor: moderatorTag,
      action: 'moderation:lockdown',
      detail: `locked ${locked} channel(s)`,
    });
    const embed = new EmbedBuilder()
      .setColor(MOD_COLOR)
      .setTitle('🔒 Server lockdown started')
      .addFields(
        { name: 'Channels locked', value: String(locked) },
        { name: 'Moderator', value: moderatorTag }
      )
      .setTimestamp(Date.now());
    await postModLog(guild, embed);
    res.json({ ok: true, locked });
  })
);

staffRouter.post(
  '/moderation/unlock-all',
  platformActionLimit,
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const moderatorTag = moderatorDisplayName(req);
    let unlocked = 0;
    for (const row of await lockdownChannelLocks(guild.id)) {
      const channel = guild.channels.cache.get(row.channel_id);
      if (!channel) {
        await clearChannelLock(guild.id, row.channel_id);
        continue;
      }
      try {
        await unlockChannel(channel, { moderatorTag });
        unlocked += 1;
      } catch {
        /* skip */
      }
    }
    await recordAudit(guild.id, {
      actor: moderatorTag,
      action: 'moderation:lockdown',
      detail: `unlocked ${unlocked} channel(s)`,
    });
    const embed = new EmbedBuilder()
      .setColor(MOD_COLOR)
      .setTitle('🔓 Server lockdown ended')
      .addFields(
        { name: 'Channels unlocked', value: String(unlocked) },
        { name: 'Moderator', value: moderatorTag }
      )
      .setTimestamp(Date.now());
    await postModLog(guild, embed);
    res.json({ ok: true, unlocked });
  })
);

staffRouter.post(
  '/moderation/unlock-channel',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const channelId = String(req.body.channelId ?? '');
    if (!/^\d{17,20}$/.test(channelId) || !(await isChannelLocked(guild.id, channelId))) {
      return fail(res, 'That channel is not locked.', 404);
    }
    const moderatorTag = moderatorDisplayName(req);
    const channel = guild.channels.cache.get(channelId);
    if (!channel) {
      await clearChannelLock(guild.id, channelId);
      return res.json({ ok: true });
    }
    if (lockPreflight(channel))
      return fail(res, 'The bot cannot edit that channel (missing permissions).', 403);
    await unlockChannel(channel, { moderatorTag });
    await recordAudit(guild.id, {
      actor: moderatorTag,
      action: 'moderation:unlock',
      detail: `#${channel.name}`,
    });
    const embed = new EmbedBuilder()
      .setColor(MOD_COLOR)
      .setTitle('Channel unlocked')
      .addFields({ name: 'Channel', value: `#${channel.name}` }, { name: 'Moderator', value: moderatorTag })
      .setTimestamp(Date.now());
    await postModLog(guild, embed);
    res.json({ ok: true });
  })
);

staffRouter.post(
  '/moderation/warn',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const userId = parseUserId(req.body.userId);
    const reason = String(req.body.reason ?? '')
      .trim()
      .slice(0, 400);
    if (!userId || reason === '') return fail(res, 'Enter a user ID or mention and a reason.');

    // Only members of this server: a warning DMs the person, and can escalate to a kick or ban.
    const member = await guild.members.fetch(userId).catch(() => null);
    if (!member) return fail(res, 'That user is not a member of this server.', 404);
    if (config.authEnabled) {
      const actorId = actingUserId(req, guild.id, null);
      const actor = actorId ? await guild.members.fetch(actorId).catch(() => null) : null;
      const why = warnRefusal(guild, actor, member);
      if (why) return fail(res, why, 403);
    }
    const user = member.user;
    if (user.bot) return fail(res, 'Bots cannot be warned.');

    const { id, count } = await addWarning({
      guildId: guild.id,
      userId: user.id,
      moderatorId: webModeratorId(req, guild.id),
      reason,
    });
    const dmed = await notifyTarget(user, {
      guildName: guild.name,
      action: 'warned',
      reason,
      extra: `This is warning #${count}.`,
    });
    const embed = new EmbedBuilder()
      .setColor(MOD_COLOR)
      .setTitle('Member warned')
      .setThumbnail(user.displayAvatarURL())
      .addFields(
        { name: 'User', value: `${user.tag} (\`${user.id}\`)` },
        { name: 'Moderator', value: moderatorDisplayName(req) },
        { name: 'Reason', value: reason },
        { name: 'Warning ID', value: `#${id}` },
        { name: 'Total warnings', value: String(count) },
        { name: 'Notified', value: dmed ? 'Yes (DM sent)' : 'No (DMs closed)' }
      )
      .setTimestamp(Date.now());
    const logged = await postModLog(guild, embed);
    await applyWarnThresholds(guild, user, count, moderatorDisplayName(req));
    res.json({ ok: true, warnings: count, dmDelivered: Boolean(dmed), logged: Boolean(logged) });
  })
);

staffRouter.post(
  '/moderation/warnings/clear',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const userId = parseUserId(req.body.userId);
    if (!userId) return fail(res, 'That is not a user ID or mention.');
    const n = await clearWarnings(guild.id, userId);
    if (n === 0) return fail(res, 'That member has no warnings.', 404);
    const target = await clientOfGuild(req.guild)
      .users.fetch(userId)
      .catch(() => null);
    const embed = new EmbedBuilder()
      .setColor(MOD_COLOR)
      .setTitle('Warnings cleared')
      .addFields(
        { name: 'User', value: target ? `${target.tag} (\`${userId}\`)` : `\`${userId}\`` },
        { name: 'Removed', value: `${n} warning${n === 1 ? '' : 's'}` },
        { name: 'Moderator', value: moderatorDisplayName(req) }
      )
      .setTimestamp(Date.now());
    await postModLog(guild, embed);
    await recordAudit(guild.id, {
      actor: moderatorDisplayName(req),
      action: 'moderation:warn-clear',
      detail: `${n} for ${userId}`,
    });
    res.json({ ok: true, removed: n });
  })
);

staffRouter.post(
  '/moderation/cases/:n/reason',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const n = Number(req.params.n);
    const reason = String(req.body.reason ?? '')
      .trim()
      .slice(0, 1000);
    if (!Number.isInteger(n) || n < 1 || reason === '' || !(await getCase(guild.id, n))) {
      return fail(res, 'Case not found, or the reason is empty.', 404);
    }
    await editCaseReason(guild.id, n, reason);
    await recordAudit(guild.id, {
      actor: moderatorDisplayName(req),
      action: 'moderation:case-reason',
      detail: `#${n}`,
    });
    res.json({ ok: true });
  })
);

// Soft-delete or restore one case.
staffRouter.post(
  '/moderation/cases/:n/:op',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    if (req.params.op !== 'delete' && req.params.op !== 'restore') return fail(res, 'Unknown action.', 404);
    const n = Number(req.params.n);
    const active = req.params.op === 'restore';
    const existing = Number.isInteger(n) ? await getCase(guild.id, n) : null;
    if (!existing) return fail(res, 'Case not found.', 404);
    await setCaseActive(guild.id, n, active);

    const target = await clientOfGuild(req.guild)
      .users.fetch(existing.user_id)
      .catch(() => null);
    const embed = new EmbedBuilder()
      .setColor(MOD_COLOR)
      .setTitle(active ? `Case #${n} restored` : `Case #${n} deleted`)
      .addFields(
        {
          name: 'User',
          value: target ? `${target.tag} (\`${existing.user_id}\`)` : `\`${existing.user_id}\``,
        },
        { name: 'Original reason', value: existing.reason || '—' },
        { name: active ? 'Restored by' : 'Deleted by', value: moderatorDisplayName(req) }
      )
      .setTimestamp(Date.now());
    await postModLog(guild, embed);
    await recordAudit(guild.id, {
      actor: moderatorDisplayName(req),
      action: `moderation:case-${req.params.op}`,
      detail: `#${n}`,
    });
    res.json({ ok: true, active });
  })
);
