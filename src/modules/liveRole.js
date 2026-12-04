// Live role: members get a role while Discord shows them streaming (a "Streaming" activity, which
// Discord sets when someone goes live on Twitch or YouTube with the account linked), and lose it when
// they stop. Optionally Sylo posts "X is live" with the stream link in a channel.
//
// config shape (see normaliseLiveRoleConfig):
//   { roleId,               // the role to give while streaming; always one Sylo created (createLiveRole)
//     requiredRoleId,       // optional: only members who already have this role are eligible
//     announceChannelId,    // optional: post "X is live" with the link here ('' = no posts)
//     createdRoleIds,       // kept by the bot: the roles Sylo created for this server (never from a form or a file)
//     paused,               // kept by the bot: why the module stopped itself: 'mass-removal' (see MAX_REMOVALS)
//                           //   or 'unsafe-role' (see liveRoleUnsafe)
//     pausedCount,          // 'mass-removal': how many members that check would have taken the role from;
//                           //   'unsafe-role': how many still have it (too many to take it off safely)
//     pausedDetail }        // 'unsafe-role': 'permissions' | 'rank' | 'overwrites'
//
// No presence data is stored. The role itself is the state: a presence update that starts or ends a
// stream adds or removes it, and a reconcile pass (shortly after start, every 30 minutes, and after the
// settings change) compares the role's holders with the presences in Discord's cache. The only stored
// member data is the list of members who opted out with /live optout (src/db/liveRole.js).
//
// Sylo manages the role completely: anyone who has it and is not streaming loses it. That is why the role
// is one Sylo creates itself (no existing role can be picked, so no role used for something else is ever
// stripped), why a check that would take it from many members at once stops and pauses the module instead,
// and why switching the module off, or creating another role, takes the old role off everyone.
//
// Anyone who goes live gets the role, so it must never carry power: Sylo creates it at the bottom of the role
// list (it raises nobody's rank) with no permissions, and before every add it checks that the role still has no
// powerful permissions, has no channel overwrite that allows one, and ranks below every role that has one
// (liveRoleUnsafe). Otherwise it gives nothing and pauses the module.
//
// Needs the Presence and the Server Members intents (without the member list Discord's role data in the cache
// is stale); with either off, nothing here touches a role. Discord only: Fluxer sends bots no presence, so the
// module is hidden there (registry `platforms`).
import { ActivityType, PermissionFlagsBits, escapeMarkdown } from 'discord.js';
import { on } from './dispatch.js';
import { every } from './schedule.js';
import { log } from '../lib/log.js';
import { config } from '../config.js';
import { getGuildModule, getGuildModules, listEnabledModuleConfigs, setGuildModule } from '../db/modules.js';
import { getModule } from './registry.js';
import { isLiveOptedOut, liveOptOutIds } from '../db/liveRole.js';
import { allClientsReady, guildByKey, guildKey, guildSupports, rawGuildId } from '../platform/platformOf.js';

const MODULE = 'live-role';
const isId = (v) => /^\d{17,20}$/.test(String(v ?? ''));
/** The name of the role Sylo creates. */
export const LIVE_ROLE_NAME = '🔴 Live';
/** How many created role ids are remembered (an admin who deletes and recreates the role a few times). */
const CREATED_KEPT = 10;

const PAUSES = ['mass-removal', 'unsafe-role'];
const UNSAFE = ['permissions', 'rank', 'overwrites'];

/** Coerce stored config into the canonical shape. */
export function normaliseLiveRoleConfig(raw = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const roleId = isId(r.roleId) ? String(r.roleId) : '';
  const requiredRoleId =
    isId(r.requiredRoleId) && r.requiredRoleId !== roleId ? String(r.requiredRoleId) : '';
  const createdRoleIds = [...new Set((Array.isArray(r.createdRoleIds) ? r.createdRoleIds : []).map(String))]
    .filter(isId)
    .slice(-CREATED_KEPT);
  const paused = PAUSES.includes(r.paused) ? r.paused : '';
  return {
    roleId,
    requiredRoleId,
    announceChannelId: isId(r.announceChannelId) ? String(r.announceChannelId) : '',
    createdRoleIds,
    paused,
    pausedCount: paused ? Math.max(0, Math.floor(Number(r.pausedCount) || 0)) : 0,
    pausedDetail: paused === 'unsafe-role' && UNSAFE.includes(r.pausedDetail) ? r.pausedDetail : '',
  };
}

/**
 * Settings from a form, an import file or an undo, laid over what is stored (`prev`). The bot-kept fields come
 * from `prev`, never the input, and a role id is kept only when Sylo created that role for this server.
 * Saving resumes a paused module.
 * @returns {{ config: ReturnType<typeof normaliseLiveRoleConfig>, droppedRole: boolean }}
 */
export function liveRoleInput(input, prev) {
  const before = normaliseLiveRoleConfig(prev);
  const raw = input && typeof input === 'object' ? input : {};
  const next = normaliseLiveRoleConfig({
    roleId: raw.roleId,
    requiredRoleId: raw.requiredRoleId,
    announceChannelId: raw.announceChannelId,
    createdRoleIds: before.createdRoleIds,
  });
  const droppedRole = Boolean(next.roleId) && !before.createdRoleIds.includes(next.roleId);
  if (droppedRole) next.roleId = '';
  return { config: next, droppedRole };
}

/** Both intents the module needs are switched on (it does nothing at all otherwise). */
export function liveRoleReady() {
  return Boolean(config.intentGuildPresences && config.intentGuildMembers);
}

const runsIn = (guild) => Boolean(guild) && liveRoleReady() && guildSupports(guild, 'presences');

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
 * module dispatch reads the database. Only a stream that starts or ends counts; no earlier presence counts as
 * not streaming (a role left from before Sylo started is the sweep's job).
 */
export function streamingChanged(oldPresence, newPresence) {
  return Boolean(streamingActivity(oldPresence)) !== Boolean(streamingActivity(newPresence));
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
function usableRole(guild, roleId) {
  const key = guildKey(guild);
  if (!roleId) return null;
  const role = guild.roles?.cache?.get(roleId);
  if (!role) {
    warnOnce(key, 'missing-role', `the live role ${roleId} no longer exists in ${key}: the module is paused`);
    return null;
  }
  const problem = liveRoleProblem(guild, role);
  if (problem) {
    warnOnce(key, problem, `cannot manage the live role @${role.name} in ${key}: ${PROBLEM_TEXT[problem]}`);
    return null;
  }
  return role;
}

/**
 * The permissions that make a role a source of power over other members. One list for all three checks of
 * liveRoleUnsafe: on the live role itself, on the roles it must rank below, and in channel overwrites.
 */
export const POWERFUL = Object.freeze([
  'Administrator',
  'ManageRoles',
  'ManageGuild',
  'ManageChannels',
  'ManageWebhooks',
  'KickMembers',
  'BanMembers',
  'ModerateMembers',
  'ManageMessages',
  'MentionEveryone',
]);
const POWERFUL_MASK = POWERFUL.reduce((m, p) => m | PermissionFlagsBits[p], 0n);
const bitsOf = (v) => {
  try {
    return BigInt(v?.bitfield ?? v ?? 0);
  } catch {
    return 0n;
  }
};
const powerful = (v) => (bitsOf(v) & POWERFUL_MASK) !== 0n;
const ranksAbove = (a, b) =>
  typeof a.comparePositionTo === 'function'
    ? a.comparePositionTo(b) > 0
    : (a.position ?? 0) > (b.position ?? 0);

/**
 * Why the live role is not safe to hand to whoever streams, or null when it is:
 * - 'permissions': the role itself has a powerful permission;
 * - 'rank': it ranks above a role with a powerful permission, so a streamer would outrank that role's members
 *   (and a member with a moderation permission from a low role would gain power over them). Only roles with
 *   one of the listed permissions count: a low role without them never pauses the module;
 * - 'overwrites': a channel overwrite on the role allows a powerful permission.
 * @returns {null | 'permissions' | 'rank' | 'overwrites'}
 */
export function liveRoleUnsafe(guild, role) {
  if (powerful(role.permissions)) return 'permissions';
  const everyone = rawGuildId(guild);
  for (const other of guild.roles?.cache?.values?.() ?? []) {
    if (other.id === role.id || other.id === everyone) continue;
    if (powerful(other.permissions) && ranksAbove(role, other)) return 'rank';
  }
  for (const channel of guild.channels?.cache?.values?.() ?? []) {
    const overwrite = channel.permissionOverwrites?.cache?.get?.(role.id);
    if (overwrite && powerful(overwrite.allow)) return 'overwrites';
  }
  return null;
}

const UNSAFE_TEXT = {
  permissions: 'the live role has a powerful permission',
  rank: 'the live role ranks above a role with a powerful permission',
  overwrites: 'a channel overwrite gives the live role a powerful permission',
};

// --- one member -----------------------------------------------------------------------------------

/**
 * Put the roles a role change returned on the cached member. discord.js returns a changed copy and leaves the
 * cached member as it was until a member update arrives, so without this the next check reads stale roles.
 */
function keepRoles(member, updated) {
  if (Array.isArray(updated?._roles)) member._roles = [...updated._roles];
}

/**
 * Give or take the live role so it matches what the member is doing now.
 * @returns {Promise<'added' | 'removed' | null>}  what changed, if anything
 */
export async function syncMember(guild, member, cfg, { activity, optedOut }) {
  if (!member || !cfg.roleId) return null;
  const want = Boolean(activity) && !optedOut && !member.user?.bot && meetsRequirement(member, cfg);
  const has = Boolean(member.roles?.cache?.has(cfg.roleId));
  if (want === has) return null;
  const role = usableRole(guild, cfg.roleId);
  if (!role) return null;
  const key = guildKey(guild);
  if (want) {
    // A role someone gave power to after Sylo made it (permissions, rank, overwrites) is not handed out.
    const unsafe = liveRoleUnsafe(guild, role);
    if (unsafe) {
      await pauseUnsafe(guild, cfg, role, unsafe);
      return null;
    }
    // An opt-out made while a long pass was running wins over the list read at its start.
    if (await isLiveOptedOut(key, member.id)) return null;
  }
  try {
    const updated = want
      ? await member.roles.add(role, 'Live role: streaming')
      : await member.roles.remove(role, 'Live role: not streaming');
    keepRoles(member, updated);
  } catch (err) {
    warnOnce(
      key,
      'role-change',
      `could not ${want ? 'give' : 'take'} the live role in ${key}: ${err?.message}`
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
  if (!runsIn(guild)) return;
  const cfg = normaliseLiveRoleConfig(rawConfig);
  if (!cfg.roleId || cfg.paused) return;
  const id = presence.userId ?? presence.member?.id;
  if (!id) return;
  // A member Discord sent with the presence carries no roles yet: read the member fresh (only streams that start
  // or end get here, so this is rare). The cached one is the fallback.
  const member =
    (await guild.members.fetch({ user: id, force: true }).catch(() => null)) ??
    presence.member ??
    guild.members?.cache?.get(id) ??
    null;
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
/**
 * A pass that would take the role from more members than this does nothing and pauses the module: something is
 * wrong (the role was handed out by hand, Discord sent no presences), and taking it from all of them is not
 * what anyone wants. Saving the settings, or switching the module off and on, resumes it.
 */
export const MAX_REMOVALS = 25;
/** A pass for the same server at most this often, unless it is forced (settings saved, an opt-in). */
export const RECONCILE_MIN_MS = 5 * 60 * 1000;
/** The member list is loaded at most this often per server, so a sweep loads it once. */
export const FETCH_EVERY_MS = 25 * 60 * 1000;
let gapMs = 500; // between two role changes, to stay well inside Discord's rate limit
let guildGapMs = 2000; // between two servers

/** Tests: no waits between role changes and servers. */
export function _setChangeGapMs(ms, guildMs = ms) {
  gapMs = ms;
  guildGapMs = guildMs;
}

const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms).unref?.()) : Promise.resolve());

const lastFetch = new Map(); // guildKey -> timestamp of the last full member list

/**
 * Load the server's member list unless that was done in the last FETCH_EVERY_MS. True when the list is
 * current; false when loading it failed (then it is tried again at the next pass).
 */
async function freshMembers(guild) {
  const key = guildKey(guild);
  if (Date.now() - (lastFetch.get(key) ?? 0) < FETCH_EVERY_MS) return true;
  try {
    await guild.members.fetch();
  } catch (err) {
    log.warn(
      MODULE,
      `member list of ${key} not loaded, so no live role is taken off in this pass:`,
      err?.message
    );
    return false;
  }
  lastFetch.set(key, Date.now());
  return true;
}

/**
 * Pause the module for this server, with the reason the overview shows. It reads what is stored now and only
 * marks it paused when the role is still the one this check looked at, so a newer save is never overwritten.
 */
async function pause(guild, cfg, patch) {
  const key = guildKey(guild);
  const stored = await getGuildModule(key, MODULE);
  const now = normaliseLiveRoleConfig(stored.config);
  if (now.roleId !== cfg.roleId) return;
  const why =
    patch.paused === 'mass-removal'
      ? `one check would have taken the live role from ${patch.pausedCount} members (more than ${MAX_REMOVALS})`
      : UNSAFE_TEXT[patch.pausedDetail];
  if (now.paused !== patch.paused || now.pausedDetail !== (patch.pausedDetail ?? '')) {
    log.warn(MODULE, `paused in ${key}: ${why}; nothing was changed`);
  }
  await setGuildModule(key, MODULE, { config: { ...now, pausedCount: 0, pausedDetail: '', ...patch } });
}

/**
 * The live role gained power: nobody gets it any more, the module pauses, and the members who have it lose it
 * (taking an unsafe role away only lowers the risk). That removal follows the same cap as a pass: with more than
 * MAX_REMOVALS holders, or without a current member list, nobody's role is touched and the pause asks the admin
 * to take the power off the role instead (pausedCount says how many still have it).
 */
async function pauseUnsafe(guild, cfg, role, detail) {
  const complete = await freshMembers(guild);
  const holders = [...(role.members?.values?.() ?? [])];
  if (!complete || holders.length > MAX_REMOVALS) {
    await pause(guild, cfg, { paused: 'unsafe-role', pausedDetail: detail, pausedCount: holders.length });
    return;
  }
  await pause(guild, cfg, { paused: 'unsafe-role', pausedDetail: detail, pausedCount: 0 });
  for (const member of holders) {
    try {
      keepRoles(member, await member.roles.remove(role, 'Live role: the role gained power'));
    } catch (err) {
      warnOnce(
        guildKey(guild),
        'unsafe-remove',
        `could not take the unsafe live role off a member: ${err?.message}`
      );
    }
    await sleep(gapMs);
  }
}

/**
 * Bring one server's live role in line with the presences in the cache: give it to eligible members who
 * stream, take it from everyone else who has it. The member list is loaded first (at most every
 * FETCH_EVERY_MS), so holders who are offline are found too.
 * @returns {Promise<{ added: number, removed: number, skipped: number, paused?: boolean }>}
 */
export async function reconcileGuild(guild, rawConfig) {
  const out = { added: 0, removed: 0, skipped: 0 };
  if (!runsIn(guild)) return out;
  const cfg = normaliseLiveRoleConfig(rawConfig);
  if (cfg.paused) return out;
  const role = usableRole(guild, cfg.roleId);
  if (!role) return out;
  // Without the full member list a holder may be missing from the count below, so nothing is taken off.
  const complete = await freshMembers(guild);

  const optOuts = await liveOptOutIds(guildKey(guild));
  const streaming = new Map(); // userId -> activity
  for (const presence of guild.presences?.cache?.values?.() ?? []) {
    const activity = streamingActivity(presence);
    if (activity) streaming.set(presence.userId ?? presence.user?.id, activity);
  }

  // First what would change, so a pass that would strip the role from many members can stop before it starts.
  const plan = [];
  let removals = 0;
  for (const id of new Set([...(role.members?.keys?.() ?? []), ...streaming.keys()])) {
    const member = id ? guild.members?.cache?.get(id) : null;
    if (!member) continue;
    const activity = streaming.get(id) ?? null;
    const optedOut = optOuts.has(id);
    const want = Boolean(activity) && !optedOut && !member.user?.bot && meetsRequirement(member, cfg);
    const has = Boolean(member.roles?.cache?.has(role.id));
    if (want === has) continue;
    if (!want && !complete) continue;
    if (!want) removals += 1;
    plan.push({ member, activity, optedOut, want });
  }
  if (removals > MAX_REMOVALS) {
    await pause(guild, cfg, { paused: 'mass-removal', pausedCount: removals });
    return { ...out, paused: true };
  }
  const unsafe = plan.some((p) => p.want) ? liveRoleUnsafe(guild, role) : null;
  if (unsafe) {
    await pauseUnsafe(guild, cfg, role, unsafe);
    return { ...out, paused: true };
  }

  let changes = 0;
  for (const { member, activity, optedOut } of plan) {
    if (changes >= MAX_CHANGES_PER_PASS) {
      out.skipped += 1;
      continue;
    }
    const result = await syncMember(guild, member, cfg, { activity, optedOut });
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
 * Take a role off everyone who has it (the module was switched off, or another role was created). Only ever a
 * role Sylo created for the module. The member list is loaded first.
 * @returns {Promise<number>} how many lost the role
 */
export async function clearLiveRole(guild, roleId) {
  if (!runsIn(guild) || !isId(roleId)) return 0;
  const role = usableRole(guild, roleId);
  if (!role) return 0;
  await freshMembers(guild);
  let removed = 0;
  for (const member of [...(role.members?.values?.() ?? [])]) {
    try {
      keepRoles(member, await member.roles.remove(role, 'Live role: module switched off or role replaced'));
      removed += 1;
    } catch (err) {
      warnOnce(guildKey(guild), 'clear', `could not take the old live role off a member: ${err?.message}`);
    }
    await sleep(gapMs);
  }
  return removed;
}

/**
 * The members who have the role and are streaming now, from the cache: the "Live now" number of the overview.
 */
export function liveNowCount(guild, roleId) {
  if (!roleId) return 0;
  let count = 0;
  for (const presence of guild?.presences?.cache?.values?.() ?? []) {
    if (!streamingActivity(presence)) continue;
    const id = presence.userId ?? presence.user?.id;
    if (guild.members?.cache?.get(id)?.roles?.cache?.has(roleId)) count += 1;
  }
  return count;
}

// One task at a time, in the order asked, with a pause between servers, so a restart with many servers does not
// flood Discord. A task is a reconcile of a server or the clearing of an old role.
const pending = new Map(); // task id -> { kind, key, force?, roleId? }
const lastPass = new Map(); // guildKey -> timestamp
let draining = null;

async function runTask(task) {
  const guild = guildByKey(task.key);
  if (!guild) return;
  if (task.kind === 'clear') {
    await clearLiveRole(guild, task.roleId);
    return;
  }
  const { enabled, config: cfg } = await getGuildModule(task.key, MODULE);
  if (!enabled) return;
  const now = Date.now();
  if (!task.force && now - (lastPass.get(task.key) ?? 0) < RECONCILE_MIN_MS) return;
  lastPass.set(task.key, now);
  const result = await reconcileGuild(guild, cfg);
  // More to do than one pass may change: go again, behind the other servers in the queue.
  if (result.skipped) queueReconcile(guild, { force: true });
}

async function drain() {
  while (pending.size) {
    // With an intent off nothing is done; a platform still connecting leaves the queue for the next call.
    if (!liveRoleReady()) {
      pending.clear();
      return;
    }
    if (!allClientsReady()) return;
    const [id, task] = pending.entries().next().value;
    pending.delete(id);
    try {
      await runTask(task);
    } catch (err) {
      log.error(MODULE, `${task.kind} failed for ${task.key}:`, err);
    }
    if (pending.size) await sleep(guildGapMs);
  }
}

function enqueue(id, task) {
  const prev = pending.get(id);
  pending.set(id, { ...task, force: Boolean(task.force || prev?.force) });
  if (!draining) draining = drain().finally(() => (draining = null));
  return draining;
}

/** Ask for a reconcile pass of one server (see reconcileGuild). Returns the queue's promise. */
export function queueReconcile(guild, { force = false } = {}) {
  if (!runsIn(guild)) return draining ?? Promise.resolve();
  const key = guildKey(guild);
  return enqueue(`reconcile:${key}`, { kind: 'reconcile', key, force });
}

/** Ask for an old live role to be taken off everyone (one task per server and role). */
export function queueClear(guild, roleId) {
  if (!runsIn(guild) || !isId(roleId)) return draining ?? Promise.resolve();
  const key = guildKey(guild);
  return enqueue(`clear:${key}:${roleId}`, { kind: 'clear', key, roleId });
}

/**
 * The work after the module's settings or switch changed, from anywhere (the dashboard, a config import, an
 * undo): an old role comes off everyone when the module went off or the role was replaced, a module switched on
 * is resumed if it was paused, and a pass runs for the module as it is now. Nothing with an intent off.
 * @param {any} guild
 * @param {{ prevConfig?: object, prevEnabled?: boolean }} before  the stored state before the change
 */
export async function afterLiveRoleChange(guild, { prevConfig = {}, prevEnabled = false } = {}) {
  if (!runsIn(guild)) return;
  const key = guildKey(guild);
  const { enabled, config: stored } = await getGuildModule(key, MODULE);
  const before = normaliseLiveRoleConfig(prevConfig);
  const now = normaliseLiveRoleConfig(stored);
  if (prevEnabled && before.roleId && (!enabled || before.roleId !== now.roleId)) {
    queueClear(guild, before.roleId).catch(() => {});
  }
  if (enabled && !prevEnabled && now.paused) {
    await setGuildModule(key, MODULE, { config: { ...now, paused: '', pausedCount: 0, pausedDetail: '' } });
  }
  if (enabled && now.roleId) queueReconcile(guild, { force: true }).catch(() => {});
}

/** The colour of the role Sylo creates (a live red). */
export const LIVE_ROLE_COLOR = 0xe91e63;

/**
 * Create the live role: at the bottom of the role list (just above @everyone, so it raises nobody's rank), with
 * no permissions, shown separately in the member list. Its id is remembered as one Sylo created, which is the
 * only kind of role the module takes.
 * @returns {Promise<{ role: any } | { error: string }>}
 */
export async function createLiveRole(guild) {
  const me = guild?.members?.me;
  if (!me || !hasManageRoles(me))
    return { error: 'Sylo needs the Manage Roles permission to create the role.' };
  try {
    // No position: Discord puts a new role at the bottom of the list (just above @everyone), and asking for one
    // would make discord.js send a second request that, if it failed, left a role nobody recorded.
    const role = await guild.roles.create({
      name: LIVE_ROLE_NAME,
      colors: { primaryColor: LIVE_ROLE_COLOR },
      permissions: [],
      mentionable: false,
      hoist: true,
      reason: 'Live role module',
    });
    return { role };
  } catch (err) {
    log.warn(MODULE, `could not create the live role in ${guildKey(guild)}:`, err?.message);
    return { error: 'Sylo could not create the role. Check that it has Manage Roles, then try again.' };
  }
}

/**
 * The live role a new one replaces: deleted when nobody has it, no channel has an overwrite for it and no other
 * module's settings name it; otherwise left in place (Sylo takes it off everyone, when the module is on) with a
 * note for the admin. Who has it comes from the cache and Discord's per-role member count (one request), never a
 * full member list, so this is quick enough to run while the dashboard waits.
 * @returns {Promise<{ deleted: boolean, note: string }>}
 */
export async function retireLiveRole(guild, roleId) {
  const role = roleId ? guild?.roles?.cache?.get(roleId) : null;
  if (!role) return { deleted: false, note: '' };
  let holders = role.members?.size ?? 0;
  let counted = true;
  try {
    const counts = await guild.roles.fetchMemberCounts();
    holders = Math.max(holders, Number(counts?.get?.(role.id) ?? 0));
  } catch {
    counted = false;
  }
  const overwrites = [...(guild.channels?.cache?.values?.() ?? [])].some((c) =>
    c.permissionOverwrites?.cache?.has?.(role.id)
  );
  const usedBy = (await getGuildModules(guildKey(guild)))
    .filter((m) => m.id !== MODULE && JSON.stringify(m.config ?? {}).includes(role.id))
    .map((m) => getModule(m.id)?.name ?? m.id);
  if (counted && holders === 0 && !overwrites && !usedBy.length && !liveRoleProblem(guild, role)) {
    try {
      await role.delete('Replaced by a new live role');
      return { deleted: true, note: `The old live role @${role.name} was deleted.` };
    } catch (err) {
      log.warn(MODULE, `could not delete the old live role in ${guildKey(guild)}:`, err?.message);
    }
  }
  const why = usedBy.length
    ? `${usedBy.join(', ')} ${usedBy.length === 1 ? 'uses' : 'use'} it`
    : !counted
      ? 'Sylo could not check who has it'
      : holders
        ? `${holders} member${holders === 1 ? ' still has' : 's still have'} it`
        : overwrites
          ? 'it has channel overrides'
          : 'Sylo could not delete it';
  return {
    deleted: false,
    note: `The old live role @${role.name} was kept because ${why}. Delete it in Discord when you no longer need it.`,
  };
}

/** Tests: forget the queue, the throttles and the post cooldowns. */
export function resetLiveRole() {
  pending.clear();
  lastPass.clear();
  lastFetch.clear();
  warnedAt.clear();
  announcedAt.clear();
}

/** Drop the in-memory entries that no longer matter, so the maps do not grow for the life of the process. */
function prune(now = Date.now()) {
  for (const [k, t] of announcedAt) if (now - t >= ANNOUNCE_COOLDOWN_MS) announcedAt.delete(k);
  for (const [k, t] of warnedAt) if (now - t >= WARN_EVERY_MS) warnedAt.delete(k);
  for (const [k, t] of lastPass) if (now - t >= RECONCILE_MIN_MS) lastPass.delete(k);
  for (const [k, t] of lastFetch) if (now - t >= FETCH_EVERY_MS) lastFetch.delete(k);
}

// A server that comes back after an outage. At start every server is "available" once; the first sweep covers
// those, so nothing is queued before every platform is connected, and the pass is not forced.
on(MODULE, 'guildAvailable', (guild) => {
  if (allClientsReady()) queueReconcile(guild).catch(() => {});
});

/** Every server with the module on gets a pass (throttled), one at a time. */
export async function sweepLiveRoles() {
  if (!liveRoleReady() || !allClientsReady()) return;
  prune();
  for (const { guildId } of await listEnabledModuleConfigs(MODULE)) {
    const guild = guildByKey(guildId);
    if (guild) queueReconcile(guild).catch(() => {});
  }
}

every(MODULE, 30 * 60 * 1000, sweepLiveRoles, { firstDelayMs: 45_000 });
