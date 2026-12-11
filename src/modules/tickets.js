// Ticket / modmail helpers. Users DM the bot; staff reply from the dashboard.
// The bot relays messages both ways. Staff replies are anonymous ("Staff").
import { allGuilds, clientOfGuild, guildByKey, guildKey, platformOfClient } from '../platform/platformOf.js';
import { EmbedBuilder, AttachmentBuilder } from 'discord.js';
import { config } from '../config.js';
import { idList } from '../web/lib/idList.js';
import { clampRetentionDays } from './lib/retentionDays.js';
import { isModuleEnabled, getGuildModule } from '../db/modules.js';
import { notifyTicketActivity } from '../lib/push.js';
import { sweepMap } from '../lib/sweepMap.js';
import { log } from '../lib/log.js';
import {
  getOpenTicket,
  openTicketGuildKeys,
  openOrCreateTicket,
  getTicket,
  addTicketMessage,
  closeTicket,
  markMessageUndelivered,
  postStaffReply,
  setWaitingOn,
  ticketMessages,
} from '../db/tickets.js';
import { publishStaff } from '../web/lib/ticketHub.js';
import { WEB_LIMITS, normaliseWebConfig, systemMessageText } from './lib/ticketsWebConfig.js';

/** Setting limits, served to the dashboard (modules/limits.js). */
export const LIMITS = {
  greeting: { maxLength: 1500 },
  closeMessage: { maxLength: 1500 },
  transcriptRetentionDays: { min: 0, max: 3650 },
  // The web tickets settings (categories, panels, open tickets per member), in the same dotted form.
  ...WEB_LIMITS,
};

/**
 * Coerce a submitted tickets config into the canonical shape. `staffRoles` is cleaned by the
 * caller (it needs the guild, to drop @everyone) and comes back as the plain id list.
 *
 * `dmEnabled` (default on) lets members open new DM tickets; `web` holds the settings of web tickets
 * (modules/lib/ticketsWebConfig.js). A config without them is read as "DM on, web off", so what was saved before web
 * tickets existed keeps working. A caller that saves only some fields must pass the stored `web` along, or the
 * web settings are reset.
 * @param {object} [raw]
 * @param {object} [guild]  to resolve emoji :shortcodes in the web categories
 */
export function normaliseTicketsConfig(raw = {}, guild) {
  return {
    dmEnabled: raw.dmEnabled === undefined ? true : Boolean(raw.dmEnabled),
    web: normaliseWebConfig(raw.web, guild),
    greeting: String(raw.greeting ?? '').slice(0, LIMITS.greeting.maxLength),
    closeMessage: String(raw.closeMessage ?? '').slice(0, LIMITS.closeMessage.maxLength),
    notifyChannel: /^\d{17,20}$/.test(raw.notifyChannel ?? '') ? raw.notifyChannel : '',
    staffRoles: idList(raw.staffRoles),
    transcriptRetentionDays: clampRetentionDays(
      raw.transcriptRetentionDays,
      LIMITS.transcriptRetentionDays.max
    ),
    showMessageInAlert: Boolean(raw.showMessageInAlert),
  };
}

/**
 * Like normaliseTicketsConfig, for a save that does not come from this server's own settings form (the older route, a
 * file import, an undo, a copy from another server): what is stored for web tickets is kept, not reset, and the
 * message ids of the panels never come from `raw`.
 *
 *   - `web.panels` is always the stored list. Panels are made, updated and removed by publishing (ticketsWeb.js),
 *     which is what knows which message each one is; a client, a file from another server or a snapshot cannot say.
 *   - Fields of `web` that `raw` leaves out keep their stored value. A `raw` with no `web` at all keeps all of it
 *     (an older client, an older file); `absent: 'default'` reads it as "back to the defaults" instead (the undo of
 *     the change that first set it).
 *   - `dmEnabled` follows the same rule.
 *   - `enableWeb: false` keeps this save from switching web tickets on (this instance cannot run them).
 * @param {object} raw
 * @param {object} stored  the config stored now
 * @param {object} [guild]
 * @param {{ enableWeb?: boolean, absent?: 'stored' | 'default' }} [opts]
 */
export function normaliseTicketsConfigKeeping(
  raw = {},
  stored = {},
  guild,
  { enableWeb = true, absent = 'stored' } = {}
) {
  const out = normaliseTicketsConfig(raw, guild);
  const kept = normaliseWebConfig(stored?.web, guild);
  const given =
    raw.web && typeof raw.web === 'object' && !Array.isArray(raw.web)
      ? Object.fromEntries(Object.entries(raw.web).filter(([, v]) => v !== undefined))
      : {};
  const base = absent === 'stored' ? kept : normaliseWebConfig({}, guild);
  out.web = normaliseWebConfig({ ...base, ...given, panels: kept.panels }, guild);
  if (raw.dmEnabled === undefined) out.dmEnabled = absent === 'stored' ? stored?.dmEnabled !== false : true;
  if (!enableWeb && out.web.enabled && !kept.enabled) out.web.enabled = false;
  return out;
}

const TICKET_COLOR = 0x4aa3df;
export const DEFAULT_GREETING =
  'Thanks for contacting the staff of {server}. Your message has been received — a moderator will reply here shortly.';
export const DEFAULT_CLOSE = 'This ticket has been closed. Send another message any time to open a new one.';

const fill = (t, guild) => String(t || '').replaceAll('{server}', guild?.name ?? 'the server');

const escHtml = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// Format timestamps in the host timezone (honours the TZ env var; falls back to
// UTC in a bare container). "sv-SE" gives an unambiguous YYYY-MM-DD HH:MM:SS.
const HOST_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const tsFmt = new Intl.DateTimeFormat('sv-SE', {
  timeZone: HOST_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
  timeZoneName: 'short',
});
const fmtTs = (ts) => tsFmt.format(new Date(ts));

/**
 * Plain-text transcript — readable when Discord previews the attachment inline.
 * @param {object} ticket
 * @returns {Promise<{ filename: string, text: string }>}
 */
export async function buildTextTranscript(ticket) {
  const guild = guildByKey(ticket.guild_id);
  const user = await clientOfGuild(guild)
    ?.users.fetch(ticket.user_id)
    .catch(() => null);
  const userLabel = user ? user.tag : ticket.user_id;
  const rows = await ticketMessages(ticket.id);

  const header = [
    `Ticket #${ticket.id} — ${guild?.name ?? ticket.guild_id}`,
    `Member:  ${userLabel} (${ticket.user_id})`,
    `Opened:  ${fmtTs(ticket.created_at)}`,
    ticket.closed_at ? `Closed:  ${fmtTs(ticket.closed_at)}` : null,
    `Messages: ${rows.length}`,
    '─'.repeat(48),
    '',
  ].filter((l) => l != null);

  const body = rows.map((m) => {
    const who = m.author_kind === 'user' ? userLabel : m.author_kind === 'staff' ? 'Staff' : 'System';
    const lines = [`[${fmtTs(m.created_at)}] ${who}:`];
    const shown = m.author_kind === 'system' ? systemMessageText(m.content) : m.content;
    if (shown) lines.push(...shown.split('\n').map((l) => `    ${l}`));
    for (const a of m.attachments) lines.push(`    [attachment] ${a}`);
    return lines.join('\n');
  });

  return {
    filename: `ticket-${ticket.id}-transcript.txt`,
    text: header.join('\n') + body.join('\n\n') + '\n',
  };
}

/**
 * Render a self-contained HTML transcript of a ticket. Staff messages are shown
 * as "Staff" (matching what the member saw).
 * @param {object} ticket
 * @returns {Promise<{ filename: string, html: string }>}
 */
export async function buildTranscript(ticket) {
  const guild = guildByKey(ticket.guild_id);
  const user = await clientOfGuild(guild)
    ?.users.fetch(ticket.user_id)
    .catch(() => null);
  const userLabel = user ? user.tag : ticket.user_id;
  const rows = await ticketMessages(ticket.id);

  const bubbles = rows
    .map((m) => {
      const who =
        m.author_kind === 'user' ? escHtml(userLabel) : m.author_kind === 'staff' ? 'Staff' : 'System';
      const atts = m.attachments.length
        ? `<div class="atts">${m.attachments.map((a) => `<a href="${escHtml(a)}">${escHtml(a)}</a>`).join('<br>')}</div>`
        : '';
      const shown = m.author_kind === 'system' ? systemMessageText(m.content) : m.content;
      const content = escHtml(shown).replace(/\n/g, '<br>');
      return `<div class="msg ${m.author_kind}"><div class="meta">${who} · ${fmtTs(m.created_at)}</div><div class="content">${content}${atts}</div></div>`;
    })
    .join('\n');

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Ticket #${ticket.id} — ${escHtml(guild?.name ?? '')}</title>
<style>
 body{font:14px/1.55 system-ui,-apple-system,Segoe UI,sans-serif;background:#0f1216;color:#e6e9ed;max-width:820px;margin:24px auto;padding:0 16px}
 h1{font-size:18px;margin:0 0 4px}
 .hdr{color:#8b95a1;border-bottom:1px solid #262d36;padding-bottom:12px;margin-bottom:16px;font-size:13px}
 .msg{margin:10px 0}.meta{font-size:12px;color:#8b95a1;margin-bottom:2px}
 .content{background:#171c22;border:1px solid #262d36;border-radius:8px;padding:8px 12px;white-space:pre-wrap;word-break:break-word}
 .msg.staff .content{background:rgba(74,163,223,.12);border-color:rgba(74,163,223,.3)}
 .msg.system{text-align:center;color:#8b95a1;font-size:12px}.msg.system .content{background:none;border:0;padding:2px}
 .atts{margin-top:6px;font-size:12px}a{color:#4aa3df}
</style></head><body>
<h1>Ticket #${ticket.id}</h1>
<div class="hdr">Server: ${escHtml(guild?.name ?? ticket.guild_id)}<br>
Member: ${escHtml(userLabel)} (${ticket.user_id})<br>
Opened: ${fmtTs(ticket.created_at)}${ticket.closed_at ? `<br>Closed: ${fmtTs(ticket.closed_at)}` : ''}<br>
Messages: ${rows.length}</div>
${bubbles}
</body></html>`;

  return { filename: `ticket-${ticket.id}-transcript.html`, html };
}

// --- Which ticket servers is a DM sender in? --------------------------------------------------
// Any account can DM the bot, so the lookup must cost little however many servers the instance
// has. Order of work:
//  1. The servers where the user has an open ticket come from the database (they survive a
//     restart) and are checked first. They are not counted against the caps below: a user has few,
//     and a follow-up must reach the server it belongs to.
//  2. Members already in the cache cost nothing. When the member cache of a server is known to be
//     complete (GuildMembers intent on and every member cached) a miss means "not a member".
//  3. Only the rest need a REST member fetch. Those are capped per DM, per user per minute and per
//     minute for the whole bot, remembered when the member does not exist (or the fetch is
//     refused), and tried first where the user was found before, then where asked longest ago.
// Without the GuildMembers intent the member caches are sparse, so step 3 is the only way to find
// a member who has no open ticket: it still works, a few servers per message. A lookup that the
// caps cut short is `incomplete`; the DM handler then never opens a new ticket from it, it asks the
// member to send again, and the retry continues with the servers not yet checked.

/** Most REST member fetches one DM may cause. */
export const MEMBER_PROBES_PER_DM = 8;
/** Most REST member fetches one user may cause per minute. */
export const MEMBER_PROBES_PER_USER_PER_MINUTE = 16;
/** Most REST member fetches all users together may cause per minute (open tickets are not counted). */
export const MEMBER_PROBES_PER_MINUTE = 120;
/**
 * The last part of the shared minute is kept for users who have used little of it, so a few users
 * cannot leave everyone else with "send again": above SHARED_OPEN_LIMIT a user may only take
 * fetches while they have used fewer than STARTER_PROBES of their own.
 */
export const SHARED_OPEN_LIMIT = 90;
export const STARTER_PROBES = 4;
/** Most fetches for the servers where the member has an open ticket: per DM, and per user per minute. */
export const OPEN_PROBES_PER_DM = 5;
export const OPEN_PROBES_PER_USER_PER_MINUTE = 10;
/** A "not a member" answer is remembered this long (a join event clears it where Sylo gets one). */
export const NOT_MEMBER_TTL_MS = 3 * 60_000;
/**
 * A refused fetch (403 / 50001: the bot may not look in that server) and a member who left a
 * server where they had an open ticket are remembered this long.
 */
export const LONG_MEMORY_TTL_MS = 10 * 60_000;
/** A complete answer for one sender is reused this long (a per-user cooldown on the lookup). */
export const LOOKUP_REUSE_MS = 10_000;
const HINT_TTL_MS = 24 * 60 * 60_000;

/** `${userId}|${guildKey}` -> expiry of a "not a member" answer. @type {Map<string, number>} */
const notMember = new Map();
/** `${userId}|${guildKey}` -> when the user was last looked up there, so that unchecked servers go first. */
const checkedAt = new Map();
/** userId -> servers the user was found in lately; only decides the order of the fetches. */
const foundBefore = new Map();
/** `${platform}|${userId}` -> { at, result } (result is a promise while the lookup runs). */
const lookups = new Map();
/** userId -> { start, count }: the user's fetches in the current minute (shared budget). */
const userWindows = new Map();
/** userId -> { start, count }: the user's fetches for open tickets and menu picks in the current minute. */
const openWindows = new Map();
let probeWindow = { start: 0, count: 0 };
sweepMap(notMember, (until, now) => until <= now);
sweepMap(checkedAt, (at, now) => now - at > HINT_TTL_MS);
sweepMap(foundBefore, (h, now) => now - h.at > HINT_TTL_MS);
sweepMap(lookups, (l, now) => now - l.at > LOOKUP_REUSE_MS);
sweepMap(userWindows, (w, now) => now - w.start >= 60_000, 60_000);
sweepMap(openWindows, (w, now) => now - w.start >= 60_000, 60_000);

/** Test hook: forget every remembered answer and the probe budgets. */
export function _resetTicketLookup() {
  notMember.clear();
  foundBefore.clear();
  checkedAt.clear();
  lookups.clear();
  userWindows.clear();
  openWindows.clear();
  probeWindow = { start: 0, count: 0 };
}

const cachedMember = (guild, userId) => {
  const m = guild.members.cache?.get(userId);
  return m && !m.partial ? m : null;
};

/** Is every member of the server in the cache, so that a miss means "not a member"? */
function memberCacheComplete(guild) {
  if (platformOfClient(guild.client) !== 'discord' || !config.intentGuildMembers) return false;
  return Number.isFinite(guild.memberCount) && (guild.members.cache?.size ?? 0) >= guild.memberCount;
}

/** Count one more in a user's minute window; false (and no count) when `limit` is reached. */
function takeWindow(map, userId, limit) {
  const now = Date.now();
  let w = map.get(userId);
  if (!w || now - w.start >= 60_000) {
    w = { start: now, count: 0 };
    map.set(userId, w);
  }
  if (w.count >= limit) return false;
  w.count++;
  return true;
}

/** A member of a server joined: forget that they were found not to be one (Discord, intent on). */
export function forgetNotMember(userId, key) {
  notMember.delete(`${userId}|${key}`);
}

/**
 * Take one REST member fetch from the user's and the bot's per-minute budgets; false when either
 * is used up, or when the shared minute is nearly used and this user already had their share.
 */
function takeProbe(userId) {
  const now = Date.now();
  if (now - probeWindow.start >= 60_000) probeWindow = { start: now, count: 0 };
  const used = userWindows.get(userId);
  const mine = used && now - used.start < 60_000 ? used.count : 0;
  if (probeWindow.count >= MEMBER_PROBES_PER_MINUTE) return false;
  if (probeWindow.count >= SHARED_OPEN_LIMIT && mine >= STARTER_PROBES) return false;
  if (!takeWindow(userWindows, userId, MEMBER_PROBES_PER_USER_PER_MINUTE)) return false;
  probeWindow.count++;
  return true;
}

/**
 * One REST member fetch.
 * @param {{ ttl?: number }} [o]  how long "not a member" is remembered (a refusal is always
 *   remembered for LONG_MEMORY_TTL_MS)
 * @returns {Promise<boolean | null>} true member; false not a member, or the platform refuses to
 *   say (remembered, so it is not asked again at once); null unknown (a rate limit or a network
 *   error: not remembered)
 */
async function probeMember(guild, userId, { ttl = NOT_MEMBER_TTL_MS } = {}) {
  const remember = (ms) => {
    const key = `${userId}|${guildKey(guild)}`;
    notMember.set(key, Math.max(notMember.get(key) ?? 0, Date.now() + ms));
  };
  checkedAt.set(`${userId}|${guildKey(guild)}`, Date.now());
  try {
    // A platform may answer "no such member" with null instead of an error.
    if (await guild.members.fetch(userId)) {
      notMember.delete(`${userId}|${guildKey(guild)}`); // they are a member after all
      return true;
    }
    remember(ttl);
    return false;
  } catch (err) {
    // 403 / 50001: the bot may not look in this server: skip it for a long while.
    if (err?.code === 50001 || err?.status === 403) {
      remember(LONG_MEMORY_TTL_MS);
      return false;
    }
    // 10007 / 10013: unknown member / user.
    if ([10007, 10013].includes(err?.code) || err?.status === 404) {
      remember(ttl);
      return false;
    }
    return null;
  }
}

/**
 * What the tickets module of a server takes: `on` (the module is on), `dm` (members may open new DM tickets: on
 * unless "DM tickets" is switched off) and `web` (web tickets are on). An open DM ticket continues whatever `dm` says.
 */
export async function ticketIntake(key) {
  const { enabled, config: cfg } = await getGuildModule(key, 'tickets');
  return { on: enabled, dm: enabled && cfg.dmEnabled !== false, web: enabled && Boolean(cfg.web?.enabled) };
}

async function findTicketGuilds(user, client) {
  const found = [];
  // Servers where this member is, tickets are on and new DM tickets are off, but web tickets are on: a DM there is
  // answered with the web link instead of opening a ticket.
  const webOnly = [];
  const openGuilds = [];
  const byKey = new Map();
  for (const guild of client ? [...client.guilds.cache.values()] : allGuilds())
    byKey.set(guildKey(guild), guild);

  // 1. Open tickets, from the database: complete, and kept across restarts.
  let openComplete = true;
  let openRemembered = false;
  const rememberedGuilds = [];
  let openProbes = 0;
  const handled = new Set();
  for (const key of await openTicketGuildKeys(user.id)) {
    const guild = byKey.get(key);
    if (!guild) continue; // another platform, or Sylo left the server
    handled.add(key);
    if (!(await isModuleEnabled(key, 'tickets'))) continue;
    let isMember = cachedMember(guild, user.id) ? true : null;
    if (isMember === null) {
      if ((notMember.get(`${user.id}|${key}`) ?? 0) > Date.now()) {
        isMember = false; // left, or refused: remembered
        openRemembered = true; // not a fresh answer: the member may have come back
        rememberedGuilds.push(guild);
      } else if (
        openProbes >= OPEN_PROBES_PER_DM ||
        !takeWindow(openWindows, user.id, OPEN_PROBES_PER_USER_PER_MINUTE)
      ) {
        openComplete = false; // not checked this time: the DM handler asks again or shows the picker
      } else {
        openProbes++;
        // A member with an open ticket who is gone has most likely left: remember it for long.
        isMember = await probeMember(guild, user.id, { ttl: LONG_MEMORY_TTL_MS });
      }
    }
    if (isMember) {
      found.push(guild);
      openGuilds.push(guild);
    } else if (isMember === null) openComplete = false;
  }

  // 2. The cache.
  const toProbe = [];
  const now = Date.now();
  for (const [key, guild] of byKey) {
    if (handled.has(key)) continue;
    if (cachedMember(guild, user.id)) {
      const intake = await ticketIntake(key);
      if (intake.dm) found.push(guild);
      else if (intake.web) webOnly.push(guild);
      continue;
    }
    if (memberCacheComplete(guild)) continue;
    if ((notMember.get(`${user.id}|${key}`) ?? 0) > now) continue;
    toProbe.push(guild);
  }

  // 3. REST fetches, servers where this user was found before first.
  // Then the ones not asked about yet, the longest ago first: with more servers than one minute's
  // budget covers, the answers of the first minute may have expired before the last are reached.
  const hint = foundBefore.get(user.id)?.guilds;
  const asked = (g) => checkedAt.get(`${user.id}|${guildKey(g)}`) ?? 0;
  toProbe.sort(
    (a, b) =>
      Number(hint?.has(guildKey(b)) ?? false) - Number(hint?.has(guildKey(a)) ?? false) || asked(a) - asked(b)
  );
  let probes = 0;
  let incomplete = !openComplete;
  for (const guild of toProbe) {
    // A server that takes neither DM tickets nor web tickets is not worth a lookup.
    const intake = await ticketIntake(guildKey(guild));
    if (!intake.dm && !intake.web) continue;
    if (probes >= MEMBER_PROBES_PER_DM || !takeProbe(user.id)) {
      incomplete = true;
      break;
    }
    probes++;
    const isMember = await probeMember(guild, user.id);
    if (isMember) (intake.dm ? found : webOnly).push(guild);
    else if (isMember === null) incomplete = true;
  }

  if (found.length) {
    foundBefore.set(user.id, { guilds: new Set(found.map(guildKey)), at: Date.now() });
  }
  return {
    guilds: found,
    webGuilds: webOnly,
    openGuilds,
    openComplete,
    openRemembered,
    rememberedGuilds,
    incomplete,
  };
}

/**
 * Where can this sender open or continue a ticket? `guilds`: servers with tickets on and new DM tickets allowed that
 * the user is a member of; `webGuilds`: servers they are a member of that take web tickets but no new DM tickets; `openGuilds`: those where the user has an open ticket, and `openComplete`: that
 * list is certain; `openRemembered`: an open ticket server was skipped on the strength of an
 * earlier answer ("left"), not a fresh one, and `rememberedGuilds` are those servers; `incomplete`: some servers could not be checked yet (the caps), so `guilds` may
 * be missing some. Pass the client the DM arrived on to look only at that platform's servers.
 * A complete answer for one user is reused for a few seconds, so a burst of DMs does the work
 * once; an incomplete one is not reused, so a retry makes progress.
 * @returns {Promise<{ guilds: import('discord.js').Guild[], webGuilds: import('discord.js').Guild[], openGuilds: import('discord.js').Guild[], openComplete: boolean, openRemembered: boolean, rememberedGuilds: import('discord.js').Guild[], incomplete: boolean }>}
 */
export function lookupTicketGuilds(user, client) {
  const key = `${client ? platformOfClient(client) : 'all'}|${user.id}`;
  const recent = lookups.get(key);
  if (recent && Date.now() - recent.at < LOOKUP_REUSE_MS) return recent.result;
  const result = findTicketGuilds(user, client);
  const entry = { at: Date.now(), result };
  lookups.set(key, entry);
  result.then(
    (r) => {
      if (r.incomplete && lookups.get(key) === entry) lookups.delete(key);
    },
    () => {
      if (lookups.get(key) === entry) lookups.delete(key);
    }
  );
  return result;
}

/**
 * Can this user open a ticket in this one server (tickets on, user a member)? Cheap: the member
 * cache, or the DM lookup that just ran, or one fetch. The server was one the bot offered in a
 * menu a moment ago, so that one fetch is not counted against the shared budget.
 * `forWeb`: the question is whether the member may be pointed to the server's web tickets (they are a member and web
 * tickets are on), not whether a DM ticket may be opened there.
 */
export async function canOpenTicketIn(user, guild, { forWeb = false } = {}) {
  const intake = await ticketIntake(guildKey(guild));
  if (!intake.on) return false;
  if (forWeb) {
    if (!intake.web) return false;
  } else if (!intake.dm && !(await getOpenTicket(guildKey(guild), user.id))) {
    // With DM tickets off a new one is not opened; an open DM ticket goes on.
    return false;
  }
  if (cachedMember(guild, user.id)) return true;
  const recent = lookups.get(`${platformOfClient(guild.client)}|${user.id}`);
  if (recent && Date.now() - recent.at < LOOKUP_REUSE_MS) {
    const { guilds } = await recent.result.catch(() => ({ guilds: [] }));
    if (guilds.some((g) => guildKey(g) === guildKey(guild))) return true;
  }
  if (memberCacheComplete(guild)) return false;
  // A server the member left (or that refuses lookups) stays refused for a while, and a pick costs
  // at most one fetch from the user's own small allowance: clicking the menu again and again is
  // bounded.
  // The one exception is a server where the member has an open ticket: it was offered in the menu
  // because they may have come back, and the pick asks Discord once to find out.
  if ((notMember.get(`${user.id}|${guildKey(guild)}`) ?? 0) > Date.now()) {
    if (!(await getOpenTicket(guildKey(guild), user.id))) return false;
  }
  if (!takeWindow(openWindows, user.id, OPEN_PROBES_PER_USER_PER_MINUTE)) return false;
  return (await probeMember(guild, user.id)) === true;
}

const ALERT_MESSAGE_MAX = 1000;

/** Post a line (and perhaps an embed) in the tickets notification channel of a server, if one is set. */
export async function notifyStaff(guild, text, embed) {
  const cfg = (await getGuildModule(guildKey(guild), 'tickets')).config;
  if (!cfg.notifyChannel) return;
  const ch =
    guild.channels.cache.get(cfg.notifyChannel) ??
    (await guild.channels.fetch(cfg.notifyChannel).catch(() => null));
  if (!ch?.isTextBased()) return;
  const me = guild.members.me;
  if (me && !ch.permissionsFor(me)?.has(['ViewChannel', 'SendMessages'])) return;
  const payload = { content: text, allowedMentions: { parse: [] } };
  if (embed) payload.embeds = [embed];
  await ch.send(payload).catch(() => {});
}

/**
 * Record an inbound DM into the user's open ticket for `guild`, creating the
 * ticket (and sending the greeting + staff notification) if it's new.
 * @param {import('discord.js').Guild} guild
 * @param {import('discord.js').User} user
 * @param {{ content: string, attachments: string[] }} payload
 */
export async function ingestUserDM(guild, user, payload) {
  const cfg = (await getGuildModule(guildKey(guild), 'tickets')).config;
  const { ticket, created: isNew } = await openOrCreateTicket(guildKey(guild), user.id);

  const { id: messageId } = await addTicketMessage(ticket.id, {
    authorId: user.id,
    authorKind: 'user',
    content: payload.content ?? '',
    attachments: payload.attachments ?? [],
  });
  // The member's message puts the ball with staff, and the open inbox hears about it.
  await setWaitingOn(ticket.id, 'staff');
  publishStaff(guildKey(guild), 'message', { ticketId: ticket.id, id: messageId });
  publishStaff(guildKey(guild), 'ticket', { ticketId: ticket.id, change: isNew ? 'created' : 'message' });
  // Staff devices with the Sylo app. Not awaited, and it never throws: a slow or failing push
  // must not hold up the member's DM.
  notifyTicketActivity({
    guild,
    ticketId: ticket.id,
    member: user.tag ?? user.username,
    content: payload.content ?? '',
    isNew,
  });

  const link = config.dashboardUrl
    ? `\n<${config.dashboardUrl}/v2/guilds/${guildKey(guild)}/tickets/${ticket.id}>`
    : '';
  if (isNew) {
    await user
      .send({
        embeds: [
          new EmbedBuilder()
            .setColor(TICKET_COLOR)
            .setTitle(`Ticket #${ticket.id} — ${guild.name}`)
            .setDescription(fill(cfg.greeting || DEFAULT_GREETING, guild)),
        ],
      })
      .catch(() => {});
    // Opt-in (issue #218) — staff otherwise only learn a ticket exists, not
    // what it's about, until someone opens the dashboard.
    const alertEmbed =
      cfg.showMessageInAlert && payload.content
        ? new EmbedBuilder()
            .setColor(TICKET_COLOR)
            .setDescription(
              payload.content.length > ALERT_MESSAGE_MAX
                ? `${payload.content.slice(0, ALERT_MESSAGE_MAX)}…`
                : payload.content
            )
        : null;
    await notifyStaff(
      guild,
      `🎫 New ticket #${ticket.id} from **${user.tag}** (\`${user.id}\`)${link}`,
      alertEmbed
    );
  } else {
    await notifyStaff(guild, `💬 New reply on ticket #${ticket.id} from **${user.tag}**${link}`);
  }
  return ticket;
}

/**
 * DM an anonymous staff reply to the ticket user and record it. The reply is written first, in the ticket's lock and
 * with the check that no other staff reply came in after `seenUpTo` (the last message the writer saw; null skips it), so
 * two staff answering at once cannot both pass; the DM is sent after that, and a DM that fails marks the row as not
 * delivered.
 * @param {object} ticket
 * @param {string} staffUserId
 * @param {string} content
 * @param {{ seenUpTo?: number | string | null }} [opts]
 * @returns {Promise<{ delivered: boolean, conflict?: true, gone?: true }>}
 */
export async function relayStaffReply(ticket, staffUserId, content, { seenUpTo = null } = {}) {
  // A web ticket has no DM with the text in it: the reply is on the member's page (modules/ticketsWeb.js).
  if (ticket.source === 'web') {
    const { addStaffWebReply } = await import('./ticketsWeb.js');
    const reply = await addStaffWebReply({ guildId: ticket.guild_id, ticket, staffId: staffUserId, content });
    return { delivered: reply.ok };
  }
  const guild = guildByKey(ticket.guild_id);
  const written = await postStaffReply(ticket.id, {
    authorId: staffUserId,
    content,
    seenUpTo,
    requireOpen: false,
  });
  if (written.conflict) return { delivered: false, conflict: true };
  if (written.gone) return { delivered: false, gone: true };
  const { id } = written;
  const user = await clientOfGuild(guild)
    .users.fetch(ticket.user_id)
    .catch(() => null);
  let delivered = Boolean(user);
  if (user) {
    try {
      await user.send({
        embeds: [
          new EmbedBuilder()
            .setColor(TICKET_COLOR)
            .setAuthor({ name: `Staff reply · ${guild?.name ?? 'server'}` })
            .setDescription(content),
        ],
      });
    } catch {
      delivered = false;
    }
  }
  if (!delivered) await markMessageUndelivered(id);
  publishStaff(ticket.guild_id, 'message', { ticketId: ticket.id, id });
  publishStaff(ticket.guild_id, 'ticket', { ticketId: ticket.id, change: 'message' });
  return { delivered };
}

/**
 * Close a ticket. If `closingMessage` is given it is DMed as the final staff
 * message; otherwise the configured close notice is sent.
 * @param {object} ticket
 * @param {string} staffUserId
 * @param {string} [closingMessage]
 */
export async function closeTicketWithNotice(ticket, staffUserId, closingMessage) {
  // A web ticket is closed on the member's page, not by a DM with a transcript (modules/ticketsWeb.js).
  if (ticket.source === 'web') {
    const { closeWebTicket } = await import('./ticketsWeb.js');
    return closeWebTicket(ticket, staffUserId, closingMessage);
  }
  const guild = guildByKey(ticket.guild_id);
  const cfg = (await getGuildModule(ticket.guild_id, 'tickets')).config;
  const user = await clientOfGuild(guild)
    ?.users.fetch(ticket.user_id)
    .catch(() => null);

  const text = (closingMessage ?? '').trim();

  // The close decides, once: when somebody closed the ticket first there is nothing more to write or send. The closing
  // message and the line that says so are written right after it, so the transcript includes them.
  if (!(await closeTicket(ticket.id, staffUserId))) return;
  if (text) {
    await addTicketMessage(ticket.id, {
      authorId: staffUserId,
      authorKind: 'staff',
      content: text,
      delivered: true,
    });
  }
  await addTicketMessage(ticket.id, {
    authorId: staffUserId,
    authorKind: 'system',
    content: 'Ticket closed by staff.',
  });
  publishStaff(ticket.guild_id, 'ticket', { ticketId: ticket.id, change: 'status' });

  if (user) {
    // What the DM says about the transcript must be true: the sentence is there only when the file went with it.
    const closingEmbed = (withTranscript) => {
      const embed = new EmbedBuilder().setColor(0x8b95a1);
      if (text) {
        embed.setAuthor({ name: `Staff reply · ${guild?.name ?? 'server'}` }).setDescription(text);
        embed.setFooter({
          text: `This ticket is now closed. Message again to open a new one.${withTranscript ? ' A transcript is attached.' : ''}`,
        });
      } else {
        embed.setDescription(
          `${fill(cfg.closeMessage || DEFAULT_CLOSE, guild)}${withTranscript ? '\n\nA transcript of this conversation is attached.' : ''}`
        );
      }
      return embed;
    };
    const transcript = await buildTextTranscript((await getTicket(ticket.id)) ?? ticket);
    try {
      await user.send({
        embeds: [closingEmbed(true)],
        files: [new AttachmentBuilder(Buffer.from(transcript.text, 'utf8'), { name: transcript.filename })],
      });
    } catch (err) {
      // Retry without the file, and without the sentence about it. The reason is logged: it was swallowed
      // before, so a member who got no file left nothing to find out why.
      log.warn(
        'tickets',
        `could not DM the transcript of ticket #${ticket.id}, sending the closing message without it: ${err?.message ?? err}`
      );
      await user.send({ embeds: [closingEmbed(false)] }).catch(() => {});
    }
  }
}
