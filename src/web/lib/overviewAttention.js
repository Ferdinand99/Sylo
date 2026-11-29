// What needs a server admin's attention on the dashboard overview: modules that are switched on but
// cannot do their job yet (a channel or role that is missing or was deleted), the permissions Sylo is
// missing, the permission and role-hierarchy problems of the modules that are on (see
// permissionHealth.js), the modules that wait for API keys only the bot operator can add
// (information for the operator alone: nothing an admin can fix), and the work that is waiting for a
// person (open tickets, appeals, applications and suggestions). Every module item carries the dashboard
// address of the page where it is fixed.
import { MODULES, getModule, moduleOnPlatform } from '../../modules/registry.js';
import { config as appConfig } from '../../config.js';
import { NEEDS_PRESENCE } from '../../modules/serverStats.js';
import { normaliseLiveRoleConfig } from '../../modules/liveRole.js';
import { getGuildModules } from '../../db/modules.js';
import { countOpenAppeals } from '../../db/appeals.js';
import { openTicketCount } from '../../db/tickets.js';
import { pendingCount } from '../../db/applications.js';
import { openSuggestionCount } from '../../db/suggestions.js';
import { missingOwnerKeys, missingPermissions, v2CardHref } from './overviewSummary.js';
import { platformOfGuild } from '../../platform/platformOf.js';
import { validTriggerRoleIds, welcomeTrigger } from '../../modules/welcome.js';
import { getHealthReport, reportFor } from './permissionHealth.js';
import { log } from '../../lib/log.js';

const CHANNEL = 'channel';
const ROLE = 'role';
const LIST = 'list';

// What a module must have before it does anything: [kind, config key, what it is called].
// Only settings without which the module does nothing at all are listed; the optional ones
// (a log channel for tickets, a ping role, the default channel of Events, ...) are not problems.
// Why a live role is not safe to give to whoever streams (modules/liveRole.js, liveRoleUnsafe).
const UNSAFE_WHY = {
  permissions:
    'the live role has a powerful permission (such as Administrator, Manage Roles, Ban Members or Mention Everyone)',
  rank: 'the live role was moved above a role with a powerful permission; move it back to the bottom of the role list',
  overwrites: 'a channel override gives the live role a powerful permission (such as Manage Messages)',
};

export const REQUIRED = {
  logging: [[CHANNEL, 'channel', 'The log channel']],
  verification: [
    [ROLE, 'verifiedRoleId', 'The verified role'],
    [CHANNEL, 'channelId', 'The verification channel'],
  ],
  'welcome-channel': [[CHANNEL, 'channelId', 'The channel']],
  introductions: [[CHANNEL, 'channelId', 'The introductions channel']],
  counting: [[CHANNEL, 'channelId', 'The counting channel']],
  birthdays: [[CHANNEL, 'channel', 'The birthday channel']],
  suggestions: [[CHANNEL, 'channel', 'The suggestions channel']],
  'free-games': [[CHANNEL, 'channelId', 'The channel for free games']],
  starboard: [[LIST, 'boards', 'Starboards']],
  sticky: [[LIST, 'stickies', 'Sticky messages']],
  autoresponder: [[LIST, 'responders', 'Responders']],
  'auto-threads': [[LIST, 'rules', 'Auto-thread rules']],
  'auto-react': [[LIST, 'rules', 'Auto-react rules']],
  'custom-commands': [[LIST, 'commands', 'Commands']],
  'temp-voice': [[LIST, 'hubs', 'Hub channels']],
  'live-role': [[ROLE, 'roleId', 'The live role']],
  'server-stats': [[LIST, 'channels', 'Statistics channels']],
  honeypot: [[LIST, 'channels', 'Honeypot channels']],
  'apple-connect': [[CHANNEL, 'channelId', 'The channel']],
  'twitch-alerts': [[LIST, 'alerts', 'Streamers']],
  'kick-alerts': [[LIST, 'alerts', 'Streamers']],
  'youtube-alerts': [[LIST, 'alerts', 'YouTube channels']],
  rss: [[LIST, 'feeds', 'Feeds']],
};

const hasChannel = (guild, id) => Boolean(guild.channels?.cache?.get(id));
// A stub or partial guild without a role cache cannot tell, so it never reports a role as deleted.
const hasRole = (guild, id) => (guild.roles?.cache ? Boolean(guild.roles.cache.get(id)) : true);

/**
 * What is missing from one module's settings, as short sentences for a person (empty when it is fine).
 * Pure: the module's stored config and the guild's channel and role caches are the only inputs.
 * @param {string} id  module id
 * @param {object} cfg  the stored config of the module (may be empty)
 * @param {any} guild
 * @returns {string[]}
 */
export function moduleProblems(id, cfg, guild) {
  const config = cfg && typeof cfg === 'object' ? cfg : {};
  const out = [];
  for (const [kind, key, label] of REQUIRED[id] ?? []) {
    const value = config[key];
    if (kind === LIST) {
      if (!Array.isArray(value) || value.length === 0) out.push(`${label}: none added yet`);
    } else if (!value) {
      out.push(`${label} is not set`);
    } else if (kind === CHANNEL ? !hasChannel(guild, value) : !hasRole(guild, value)) {
      out.push(`${label} no longer exists`);
    }
  }
  if (id === 'welcome') {
    const { trigger, roleIds } = welcomeTrigger(config);
    if (trigger === 'role' && validTriggerRoleIds(guild, roleIds).length === 0) {
      out.push('No role is picked to start the welcome');
    }
    if (config.joinEnabled && !config.joinChannel) out.push('The welcome message has no channel');
    if (config.leaveEnabled && !config.leaveChannel) out.push('The leave message has no channel');
  }
  if (id === 'live-role') {
    const lr = normaliseLiveRoleConfig(config);
    if (lr.paused === 'mass-removal') {
      out.push(
        `Paused: one check would have taken the live role from ${lr.pausedCount} members at once. Check who has the role, then save the settings to resume (switching the module off takes the role off everyone)`
      );
    }
    if (lr.paused === 'unsafe-role') {
      const still = lr.pausedCount
        ? ` ${lr.pausedCount} members still have it, too many for Sylo to take it off at once: remove the role's powerful permissions first.`
        : ' Sylo took it off the members who had it.';
      out.push(
        `Paused: ${UNSAFE_WHY[lr.pausedDetail] ?? UNSAFE_WHY.permissions}.${still} Fix the role in Discord, then save the settings to resume`
      );
    }
    if (lr.roleId && hasRole(guild, lr.roleId) === false) {
      // REQUIRED already says the role no longer exists; this says what that means.
      out.push('The module is paused until you create a new live role');
    }
  }
  if (id === 'server-stats') {
    const online = (Array.isArray(config.channels) ? config.channels : []).some((c) =>
      NEEDS_PRESENCE.has(c?.type)
    );
    if (online && platformOfGuild(guild) !== 'discord') {
      out.push('Online members is not available on Fluxer, so that channel is not updated');
    } else if (online && !appConfig.intentGuildPresences) {
      out.push(
        'Online members needs the Presence intent, which this Sylo does not request, so that channel is not updated'
      );
    }
  }
  return out;
}

/**
 * The overview's "needs attention" data for a server.
 * Waiting work is only counted for modules that are switched on, so a module that was turned off does not
 * leave a count behind that nobody can clear.
 * @param {any} guild
 * @param {{ owner?: boolean, modules?: Array<any>, openTickets?: number, openAppeals?: number }} [opts]
 *   `owner` is whether the viewer is a bot operator: only an operator sees an owner-only module and the
 *   modules that wait for the operator's API keys (an admin keeps the amber card status on the module);
 *   `modules` and the two counts are passed by a caller that has them already, so they are not queried again
 */
export async function buildAttention(guild, { owner = true, modules, openTickets, openAppeals } = {}) {
  const rows = new Map((modules ?? (await getGuildModules(guild.id))).map((m) => [m.id, m]));
  const enabled = (id) => rows.get(id)?.enabled ?? getModule(id)?.defaultEnabled ?? false;
  const [tickets, appeals, applications, suggestions] = await Promise.all([
    enabled('tickets') ? (openTickets ?? openTicketCount(guild.id)) : 0,
    enabled('appeals') ? (openAppeals ?? countOpenAppeals(guild.id)) : 0,
    enabled('applications') ? pendingCount(guild.id) : 0,
    enabled('suggestions') ? openSuggestionCount(guild.id) : 0,
  ]);
  const problems = [];
  const waitingForOwner = [];
  const platform = platformOfGuild(guild);
  for (const def of MODULES) {
    if (!owner && def.ownerOnly) continue;
    if (!moduleOnPlatform(def, platform)) continue;
    const row = rows.get(def.id);
    if (!(row?.enabled ?? def.defaultEnabled)) continue;
    const keys = owner ? missingOwnerKeys(def.id) : null;
    if (keys) waitingForOwner.push({ id: def.id, name: getModule(def.id).name, keys });
    const issues = moduleProblems(def.id, row?.config ?? {}, guild);
    if (issues.length) {
      problems.push({ id: def.id, name: getModule(def.id).name, href: v2CardHref(def.id, guild.id), issues });
    }
  }
  return {
    problems,
    waitingForOwner,
    platform,
    missingPermissions: missingPermissions(guild),
    waiting: { tickets, appeals, applications, suggestions },
    health: await healthOf(guild, { owner, modules: [...rows.values()] }),
  };
}

/**
 * The permission and role-hierarchy problems for the overview: the checks without the picker data.
 * A failing check must never take the overview down, so it answers "unavailable" instead.
 */
async function healthOf(guild, { owner, modules }) {
  try {
    const { available, summary, checks } = reportFor(await getHealthReport(guild, { modules }), { owner });
    return { available, summary, checks };
  } catch (err) {
    log.warn('health', `the permission check of ${guild.id} failed`, err);
    return { available: false, summary: { errors: 0, warnings: 0 }, checks: [] };
  }
}
