// Server statistics: keeps chosen voice channels named with a live count
// (e.g. "Members: 1,234"). Not event-driven — a slow refresh loop, because
// Discord rate-limits channel renames hard (~2 per 10 minutes per channel).
import { allGuilds, allClientsReady, guildKey, guildSupports } from '../platform/platformOf.js';
import { getGuildModule } from '../db/modules.js';
import { config as appConfig } from '../config.js';
import { log } from '../lib/log.js';
import { every } from './schedule.js';

/** [type, label] — {count} in the template is replaced with this number. */
export const STAT_TYPES = [
  ['members', 'Members (total)'],
  ['humans', 'Humans (non-bots)'],
  ['bots', 'Bots'],
  ['roles', 'Roles'],
  ['channels', 'Channels'],
  ['boosts', 'Server boosts'],
  ['online', 'Online members'],
];

const VALID = new Set(STAT_TYPES.map(([t]) => t));
const NEEDS_MEMBERS = new Set(['humans', 'bots']);
/**
 * Stats that need members' presence (the Presence intent, Discord only). On a server or a Sylo without it
 * the channel is left as it is rather than renamed to a wrong 0.
 */
export const NEEDS_PRESENCE = new Set(['online']);

/** Whether a stat type can be counted on this server now (see NEEDS_PRESENCE). */
export function statAvailable(guild, type) {
  return !NEEDS_PRESENCE.has(type) || (appConfig.intentGuildPresences && guildSupports(guild, 'presences'));
}

/** The stat types the dashboard offers for this server: no "Online members" on Fluxer. */
export function statTypesFor(guild) {
  return STAT_TYPES.filter(([t]) => !NEEDS_PRESENCE.has(t) || guildSupports(guild, 'presences'));
}

/**
 * Members whose status is not offline (online, idle or do not disturb), from the presences Discord sends
 * with the Presence intent. Counted from the cache at refresh time; nothing is stored.
 */
export function onlineCount(guild) {
  let n = 0;
  for (const p of guild.presences?.cache?.values?.() ?? []) {
    if (p?.status && p.status !== 'offline' && p.status !== 'invisible') n += 1;
  }
  return n;
}

// Discord rate-limits channel renames to ~2 per 10 minutes per channel, so a
// sustained refresh faster than every 5 minutes just builds a 429 backlog.
/** Setting limits, served to the dashboard (modules/limits.js). */
export const LIMITS = {
  refreshMinutes: { min: 5, max: 60 },
  channels: { maxItems: 10 },
  'channels[].template': { maxLength: 80 },
};
export const REFRESH_MIN_MINUTES = LIMITS.refreshMinutes.min;
export const REFRESH_MAX_MINUTES = LIMITS.refreshMinutes.max;
export const REFRESH_DEFAULT_MINUTES = 10;
const BASE_TICK_MS = 60 * 1000; // check which guilds are due once a minute

const clampInt = (v, min, max, dflt) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : dflt;
};

export function normaliseServerStats(raw = {}) {
  return {
    refreshMinutes: clampInt(
      raw.refreshMinutes,
      REFRESH_MIN_MINUTES,
      REFRESH_MAX_MINUTES,
      REFRESH_DEFAULT_MINUTES
    ),
    channels: (Array.isArray(raw.channels) ? raw.channels : [])
      .map((c) => ({
        channelId: /^\d{17,20}$/.test(c.channelId ?? '') ? c.channelId : '',
        type: VALID.has(c.type) ? c.type : 'members',
        template: String(c.template ?? '').slice(0, LIMITS['channels[].template'].maxLength) || '{count}',
      }))
      .filter((c) => c.channelId && c.template.includes('{count}'))
      .slice(0, LIMITS.channels.maxItems),
  };
}

export function computeCount(guild, type, members) {
  switch (type) {
    case 'members':
      return guild.memberCount ?? 0;
    case 'roles':
      return Math.max(0, guild.roles.cache.size - 1); // exclude @everyone
    case 'channels':
      return guild.channels.cache.size;
    case 'boosts':
      return guild.premiumSubscriptionCount ?? 0;
    case 'humans':
      return members ? members.filter((m) => !m.user.bot).size : (guild.memberCount ?? 0);
    case 'bots':
      return members ? members.filter((m) => m.user.bot).size : 0;
    case 'online':
      return onlineCount(guild);
    default:
      return 0;
  }
}

export async function refreshGuild(guild, cfg) {
  let members = null;
  if (cfg.channels.some((c) => NEEDS_MEMBERS.has(c.type))) {
    members = await guild.members.fetch().catch(() => null);
  }

  for (const stat of cfg.channels) {
    if (!statAvailable(guild, stat.type)) continue;
    const channel = guild.channels.cache.get(stat.channelId);
    if (!channel?.manageable) continue;
    const count = computeCount(guild, stat.type, members).toLocaleString('en');
    const desired = stat.template.replaceAll('{count}', count).slice(0, 100);
    if (channel.name !== desired) {
      await channel.setName(desired, 'Server stats refresh').catch(() => {});
    }
  }
}

const lastRefresh = new Map(); // guildId -> timestamp of the last rename pass

async function tick() {
  if (!allClientsReady()) return;
  const now = Date.now();
  for (const guild of allGuilds()) {
    const { enabled, config } = await getGuildModule(guildKey(guild), 'server-stats');
    if (!enabled) continue;
    const cfg = normaliseServerStats(config);
    if (cfg.channels.length === 0) continue;

    // Respect this guild's chosen interval.
    if (now - (lastRefresh.get(guildKey(guild)) ?? 0) < cfg.refreshMinutes * 60_000) continue;
    lastRefresh.set(guildKey(guild), now);

    await refreshGuild(guild, cfg).catch((err) =>
      log.error('server-stats', `refresh failed for ${guildKey(guild)}:`, err.message)
    );
  }
}

// First pass a minute after boot.
every(
  'server-stats',
  BASE_TICK_MS,
  () => {
    tick().catch((err) => log.error('server-stats', 'tick failed:', err.message));
  },
  { firstDelayMs: 60_000 }
);
