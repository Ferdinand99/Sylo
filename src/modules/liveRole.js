// Live role: members get a role while Discord shows them streaming (a "Streaming" activity, which
// Discord sets when someone goes live on Twitch or YouTube with the account linked), and lose it when
// they stop. Optionally Sylo posts "X is live" with the stream link in a channel.
//
// config shape (see normaliseLiveRoleConfig):
//   { roleId,               // the role to give while streaming
//     requiredRoleId,       // optional: only members who already have this role are eligible
//     announceChannelId }   // optional: post "X is live" with the link here ('' = no posts)
//
// No presence data is stored. The role itself is the state: a presence update that starts or ends a
// stream adds or removes it, and a reconcile pass (shortly after start, when a server becomes
// available again, every 30 minutes, and after the settings change) compares the role's holders with
// the presences in Discord's cache. The only stored data is the list of members who opted out with
// /live optout (src/db/liveRole.js).
//
// Sylo manages the chosen role completely: anyone who has it and is not streaming loses it. That is why
// the dashboard only takes a role nobody holds yet (see liveRoleInUse), and why switching the module
// off, or picking another role, takes the old role off everyone.
//
// Discord only: Fluxer sends bots no presence, so the module is hidden there (registry `platforms`).
import { ActivityType, escapeMarkdown } from 'discord.js';
import { on } from './dispatch.js';
import { every } from './schedule.js';
import { log } from '../lib/log.js';
import { config } from '../config.js';
import { getGuildModule, listEnabledModuleConfigs } from '../db/modules.js';
import { isLiveOptedOut, liveOptOutIds } from '../db/liveRole.js';
import { allClientsReady, guildByKey, guildKey, guildSupports } from '../platform/platformOf.js';

const MODULE = 'live-role';
const isId = (v) => /^\d{17,20}$/.test(String(v ?? ''));

/** Coerce stored or submitted config into the canonical shape. */
export function normaliseLiveRoleConfig(raw = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const roleId = isId(r.roleId) ? String(r.roleId) : '';
  const requiredRoleId =
    isId(r.requiredRoleId) && r.requiredRoleId !== roleId ? String(r.requiredRoleId) : '';
  return {
    roleId,
    requiredRoleId,
    announceChannelId: isId(r.announceChannelId) ? String(r.announceChannelId) : '',
  };
}

// --- presence -----------------------------------------------------------------------------------

/** The member's streaming activity in a presence, or null. */
export function streamingActivity(presence) {
  const list = presence?.activities;
  if (!Array.isArray(list)) return null;
  return list.find((a) => a?.type === ActivityType.Streaming) ?? null;
}

/**
 * Whether a presence update can change the live role, so the gateway listener only hands those to the
 * module (src/bot/events/moduleEvents.js): presence updates are by far the most frequent event, and the
 * module dispatch reads the database. A stream starting or ending counts, and so does the first update
 * Sylo sees for a member (no earlier presence in the cache), which may carry a role left from before.
 */
export function streamingChanged(oldPresence, newPresence) {
  const now = Boolean(streamingActivity(newPresence));
  if (!oldPresence) return true;
  return Boolean(streamingActivity(oldPresence)) !== now;
}

/** Whether the member meets the module's requirement (the optional required role). */
export function meetsRequirement(member, cfg) {
  return !cfg.requiredRoleId || Boolean(member?.roles?.cache?.has(cfg.requiredRoleId));
}

// --- safety: logs at most once an hour per server and problem ------------------------------------

export const WARN_EVERY_MS = 60 * 60 * 1000;
const warnedAt = new Map(); // `${guildKey}:${problem}` -> timestamp

function warnOnce(key, problem, text) {
  const id = `${key}:${problem}`;
  const now = Date.now();
  const last = warnedAt.get(id);
  if (last !== undefined && now - last < WARN_EVERY_MS) return false;
  warnedAt.set(id, now);
  log.warn(MODULE, text);
  return true;
}

const hasManageRoles = (me) => {
  try {
    return Boolean(me.permissions?.has?.('ManageRoles'));
  } catch {
    return false;
  }
};

/**
 * Why Sylo cannot give or take this role, or null when it can. The same rules as on Discord: Manage
 * Roles, and Sylo's highest role above the role. A managed role (a bot's or an integration's) cannot be
 * given by anyone.
 * @returns {null | 'no-manage-roles' | 'hierarchy' | 'managed' | 'not-member'}
 */
export function liveRoleProblem(guild, role) {
  const me = guild?.members?.me;
  if (!me) return 'not-member';
  if (role.managed) return 'managed';
  if (!hasManageRoles(me)) return 'no-manage-roles';
  const highest = me.roles?.highest;
  if (!highest || highest.comparePositionTo(role) <= 0) return 'hierarchy';
  return null;
}

const PROBLEM_TEXT = {
  'not-member': 'Sylo is not in the server',
  managed: 'the role is managed by an integration, so nobody can give it',
  'no-manage-roles': 'Sylo needs Manage Roles',
  hierarchy: "Sylo's highest role must be above the live role",
};

/** The live role when Sylo can use it, or null (and a warning in the log at most once an hour). */
function usableRole(guild, cfg) {
  const key = guildKey(guild);
  if (!cfg.roleId) return null;
  const role = guild.roles?.cache?.get(cfg.roleId);
  if (!role) {
    warnOnce(key, 'missing-role', `the live role ${cfg.roleId} no longer exists in ${key}`);
    return null;
  }
  const problem = liveRoleProblem(guild, role);
  if (problem) {
    warnOnce(key, problem, `cannot manage the live role @${role.name} in ${key}: ${PROBLEM_TEXT[problem]}`);
    return null;
  }
  return role;
}

// --- one member -----------------------------------------------------------------------------------

/**
 * Give or take the live role so it matches what the member is doing now.
 * @returns {Promise<'added' | 'removed' | null>}  what changed, if anything
 */
export async function syncMember(guild, member, cfg, { activity, optedOut }) {
  if (!member || !cfg.roleId) return null;
  const want = Boolean(activity) && !optedOut && !member.user?.bot && meetsRequirement(member, cfg);
  const has = Boolean(member.roles?.cache?.has(cfg.roleId));
  if (want === has) return null;
  const role = usableRole(guild, cfg);
  if (!role) return null;
  try {
    if (want) await member.roles.add(role, 'Live role: streaming');
    else await member.roles.remove(role, 'Live role: not streaming');
  } catch (err) {
    warnOnce(
      guildKey(guild),
      'role-change',
      `could not ${want ? 'give' : 'take'} the live role in ${guildKey(guild)}: ${err?.message}`
    );
    return null;
  }
  return want ? 'added' : 'removed';
}

// --- the announcement -----------------------------------------------------------------------------

/** One post per member per half hour at most, so a stream that drops and comes back is not posted twice. */
export const ANNOUNCE_COOLDOWN_MS = 30 * 60 * 1000;
const announcedAt = new Map(); // `${guildKey}:${userId}` -> timestamp (memory only)

const safeUrl = (url) => {
  try {
    const u = new URL(String(url ?? ''));
    return u.protocol === 'https:' ? u.toString() : '';
  } catch {
    return '';
  }
};

const cut = (text, max) => {
  const s = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

/** The text of the "is live" post. Nothing in it pings anyone (sent with allowedMentions: none). */
export function liveMessage(member, activity) {
  const name = escapeMarkdown(cut(member.displayName ?? member.user?.username ?? 'Someone', 80));
  const title = activity?.details ? escapeMarkdown(cut(activity.details, 200)) : '';
  const url = safeUrl(activity?.url);
  return [`🔴 **${name}** is live${title ? `: ${title}` : ''}`, url].filter(Boolean).join('\n');
}

async function announce(guild, member, activity, channelId) {
  const key = `${guildKey(guild)}:${member.id}`;
  const now = Date.now();
  const last = announcedAt.get(key);
  if (last !== undefined && now - last < ANNOUNCE_COOLDOWN_MS) return;
  announcedAt.set(key, now);
  const channel = guild.channels?.cache?.get(channelId);
  if (!channel?.isTextBased?.()) {
    warnOnce(guildKey(guild), 'announce-channel', `the live announcement channel ${channelId} is gone`);
    return;
  }
  try {
    await channel.send({ content: liveMessage(member, activity), allowedMentions: { parse: [] } });
  } catch (err) {
    warnOnce(
      guildKey(guild),
      'announce',
      `could not post in the live announcement channel of ${guildKey(guild)}: ${err?.message}`
    );
  }
}

// --- presence updates -----------------------------------------------------------------------------

async function onPresence({ new: presence }, rawConfig, guildId) {
  const guild = presence?.guild;
  if (!guild || !guildSupports(guild, 'presences')) return;
  const cfg = normaliseLiveRoleConfig(rawConfig);
  if (!cfg.roleId) return;
  let member = presence.member ?? guild.members?.cache?.get(presence.userId) ?? null;
  if (!member && presence.userId) member = await guild.members.fetch(presence.userId).catch(() => null);
  if (!member) return;
  const activity = streamingActivity(presence);
  const optedOut = activity ? await isLiveOptedOut(guildId, member.id) : false;
  const changed = await syncMember(guild, member, cfg, { activity, optedOut });
  if (changed === 'added' && cfg.announceChannelId)
    await announce(guild, member, activity, cfg.announceChannelId);
}

on(MODULE, 'presenceUpdate', onPresence);

// --- reconcile ------------------------------------------------------------------------------------

/** At most this many role changes in one pass for one server; the rest wait for the next pass. */
export const MAX_CHANGES_PER_PASS = 100;
/** A pass for the same server at most this often, unless it is forced (settings saved, server back). */
export const RECONCILE_MIN_MS = 5 * 60 * 1000;
let gapMs = 500; // between two role changes, to stay well inside Discord's rate limit

/** Tests: no wait between role changes. */
export function _setChangeGapMs(ms) {
  gapMs = ms;
}

const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms).unref?.()) : Promise.resolve());

/**
 * Bring one server's live role in line with the presences in the cache: give it to eligible members who
 * stream, take it from everyone else who has it.
 * `fetchMembers`: load the whole member list first (needs the Server Members intent), so a role left on a
 * member who is offline, and so not in the cache, is found too.
 * @returns {Promise<{ added: number, removed: number, skipped: number }>}
 */
export async function reconcileGuild(guild, rawConfig, { fetchMembers = false } = {}) {
  const out = { added: 0, removed: 0, skipped: 0 };
  if (!guild || !guildSupports(guild, 'presences')) return out;
  const cfg = normaliseLiveRoleConfig(rawConfig);
  const role = usableRole(guild, cfg);
  if (!role) return out;
  if (fetchMembers && config.intentGuildMembers) await guild.members.fetch().catch(() => null);

  const optOuts = await liveOptOutIds(guildKey(guild));
  const streaming = new Map(); // userId -> activity
  for (const presence of guild.presences?.cache?.values?.() ?? []) {
    const activity = streamingActivity(presence);
    if (activity) streaming.set(presence.userId ?? presence.user?.id, activity);
  }
  const candidates = new Set([...(role.members?.keys?.() ?? []), ...streaming.keys()]);

  let changes = 0;
  for (const id of candidates) {
    if (!id) continue;
    if (changes >= MAX_CHANGES_PER_PASS) {
      out.skipped += 1;
      continue;
    }
    const member = guild.members?.cache?.get(id) ?? (await guild.members.fetch(id).catch(() => null));
    if (!member) continue;
    const result = await syncMember(guild, member, cfg, {
      activity: streaming.get(id) ?? null,
      optedOut: optOuts.has(id),
    });
    if (!result) continue;
    out[result === 'added' ? 'added' : 'removed'] += 1;
    changes += 1;
    await sleep(gapMs);
  }
  if (out.added || out.removed || out.skipped) {
    log.debug(
      MODULE,
      `reconciled ${guildKey(guild)}: +${out.added} -${out.removed}${out.skipped ? `, ${out.skipped} left for the next pass` : ''}`
    );
  }
  return out;
}

/**
 * Take a role off everyone who has it (the module was switched off, or another role was picked). Members
 * not in the cache keep it; with the Server Members intent the list is loaded first.
 * @returns {Promise<number>} how many lost the role
 */
export async function clearLiveRole(guild, roleId) {
  if (!guild || !isId(roleId) || !guildSupports(guild, 'presences')) return 0;
  const role = usableRole(guild, { roleId });
  if (!role) return 0;
  if (config.intentGuildMembers) await guild.members.fetch().catch(() => null);
  let removed = 0;
  for (const member of [...(role.members?.values?.() ?? [])]) {
    try {
      await member.roles.remove(role, 'Live role: module switched off or role changed');
      removed += 1;
    } catch (err) {
      warnOnce(guildKey(guild), 'clear', `could not take the old live role off a member: ${err?.message}`);
    }
    await sleep(gapMs);
  }
  return removed;
}

/**
 * The members who have this role now but are not streaming (from the cache), for the dashboard: Sylo
 * would take the role off them, so a role in use for something else is refused.
 */
export function liveRoleInUse(guild, roleId) {
  const role = guild?.roles?.cache?.get(roleId);
  if (!role) return 0;
  let count = 0;
  for (const member of role.members?.values?.() ?? []) {
    const presence = guild.presences?.cache?.get(member.id) ?? member.presence;
    if (!streamingActivity(presence)) count += 1;
  }
  return count;
}

// One server at a time, in the order asked, so a restart with many servers does not flood Discord.
const pending = new Map(); // guildKey -> { force, fetchMembers }
const lastPass = new Map(); // guildKey -> timestamp
let draining = null;

async function drain() {
  while (pending.size) {
    const [key, opts] = pending.entries().next().value;
    pending.delete(key);
    try {
      const guild = guildByKey(key);
      if (!guild) continue;
      const { enabled, config: cfg } = await getGuildModule(key, MODULE);
      if (!enabled) continue;
      const now = Date.now();
      if (!opts.force && now - (lastPass.get(key) ?? 0) < RECONCILE_MIN_MS) continue;
      lastPass.set(key, now);
      const result = await reconcileGuild(guild, cfg, opts);
      // More to do than one pass may change: go again soon, behind the other servers in the queue.
      if (result.skipped) queueReconcile(guild, { force: true });
    } catch (err) {
      log.error(MODULE, `reconcile failed for ${key}:`, err);
    }
  }
}

/** Ask for a reconcile pass of one server (see reconcileGuild). Returns the queue's promise. */
export function queueReconcile(guild, { force = false, fetchMembers = false } = {}) {
  if (!guild || !guildSupports(guild, 'presences')) return draining ?? Promise.resolve();
  const key = guildKey(guild);
  const prev = pending.get(key);
  pending.set(key, {
    force: force || Boolean(prev?.force),
    fetchMembers: fetchMembers || Boolean(prev?.fetchMembers),
  });
  if (!draining) draining = drain().finally(() => (draining = null));
  return draining;
}

/** Tests: forget the queue, the throttles and the post cooldowns. */
export function resetLiveRole() {
  pending.clear();
  lastPass.clear();
  warnedAt.clear();
  announcedAt.clear();
}

// A server that comes back after an outage: what changed meanwhile is unknown.
on(MODULE, 'guildAvailable', (guild) => {
  queueReconcile(guild, { force: true, fetchMembers: true }).catch(() => {});
});

let firstSweep = true;

/** Every server with the module on gets a pass; the first one after start also loads the member lists. */
export async function sweepLiveRoles() {
  if (!config.intentGuildPresences || !allClientsReady()) return;
  const fetchMembers = firstSweep;
  firstSweep = false;
  for (const { guildId } of await listEnabledModuleConfigs(MODULE)) {
    const guild = guildByKey(guildId);
    if (guild) queueReconcile(guild, { force: fetchMembers, fetchMembers });
  }
}

every(MODULE, 30 * 60 * 1000, sweepLiveRoles, { firstDelayMs: 45_000 });
