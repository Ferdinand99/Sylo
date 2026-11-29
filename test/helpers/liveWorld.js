// A fake Discord server for the Live role and "Online members" tests: roles with a member list taken from
// the member cache, members whose role changes are recorded, presences, one text channel that records its
// posts, and Sylo's own member with chosen permissions and rank. Import after tmpDb.js.
import { ActivityType } from 'discord.js';
import { runtime } from '../../src/runtime.js';

export const BOT = '100000000000000999';
let seq = 0;

/** A streaming activity as discord.js reports it. */
export const streaming = (over = {}) => ({
  type: ActivityType.Streaming,
  name: 'Twitch',
  url: 'https://www.twitch.tv/someone',
  details: 'Ranked grind',
  ...over,
});
export const playing = () => ({ type: ActivityType.Playing, name: 'Minecraft' });

/**
 * @param {{ platform?: 'discord' | 'fluxer', manageRoles?: boolean, botRank?: number }} [opts]
 */
export function liveWorld({ platform = 'discord', manageRoles = true, botRank = 10 } = {}) {
  seq += 1;
  const rawId = String(900000000000070000n + BigInt(seq));
  const key = platform === 'fluxer' ? `fluxer:${rawId}` : rawId;
  const changes = []; // { userId, roleId, op, reason }
  const posts = []; // { channelId, payload }
  const fetches = { all: 0, one: 0 };

  const client = { isReady: () => true, user: { id: BOT }, guilds: { cache: new Map() } };
  runtime.clients.discord = platform === 'fluxer' ? null : client;
  runtime.clients.fluxer = platform === 'fluxer' ? client : null;

  const memberCache = new Map();
  const roleCache = new Map();
  const presenceCache = new Map();
  const channelCache = new Map();

  const guild = {
    id: rawId,
    name: 'Stream Club',
    client,
    roles: { cache: roleCache },
    presences: { cache: presenceCache },
    channels: { cache: channelCache },
    members: {
      cache: memberCache,
      me: null,
      fetch: async (id) => {
        if (typeof id === 'string') {
          fetches.one += 1;
          const m = memberCache.get(id);
          if (!m) throw new Error('Unknown Member');
          return m;
        }
        fetches.all += 1;
        return memberCache;
      },
    },
  };

  client.guilds.cache.set(rawId, guild);

  let roleSeq = 0;
  const addRole = (name, { position = 1, managed = false } = {}) => {
    roleSeq += 1;
    const id = String(100000000000070000n + BigInt(seq * 100 + roleSeq));
    const role = {
      id,
      name,
      position,
      managed,
      guild,
      get members() {
        return new Map([...memberCache].filter(([, m]) => m.roles.cache.has(id)));
      },
    };
    roleCache.set(id, role);
    return role;
  };

  let memberSeq = 0;
  const addMember = (name, { roles = [], bot = false, presence = null, cached = true } = {}) => {
    memberSeq += 1;
    const id = String(100000000000080000n + BigInt(seq * 1000 + memberSeq));
    const held = new Set(roles.map((r) => r.id ?? r));
    const member = {
      id,
      displayName: name,
      user: { id, bot, username: name.toLowerCase() },
      guild,
      roles: {
        cache: held,
        add: async (role, reason) => {
          if (member.failRoleChanges) throw new Error('Missing Permissions');
          held.add(role.id ?? role);
          changes.push({ userId: id, roleId: role.id ?? role, op: 'add', reason });
        },
        remove: async (role, reason) => {
          if (member.failRoleChanges) throw new Error('Missing Permissions');
          held.delete(role.id ?? role);
          changes.push({ userId: id, roleId: role.id ?? role, op: 'remove', reason });
        },
      },
      failRoleChanges: false,
    };
    if (cached) memberCache.set(id, member);
    if (presence) setPresence(member, presence);
    return member;
  };

  /** Give a member a presence in the cache; returns it. `activities` and `status` as discord.js has them. */
  const setPresence = (member, { activities = [], status = 'online' } = {}) => {
    const presence = {
      guild,
      userId: member.id,
      get member() {
        return memberCache.get(member.id) ?? null;
      },
      status,
      activities,
    };
    presenceCache.set(member.id, presence);
    return presence;
  };

  const channel = {
    id: String(100000000000090000n + BigInt(seq)),
    name: 'live-now',
    isTextBased: () => true,
    send: async (payload) => {
      if (channel.fail) throw new Error('Missing Access');
      posts.push({ channelId: channel.id, payload });
      return { id: `msg-${posts.length}` };
    },
    fail: false,
  };
  channelCache.set(channel.id, channel);

  const perms = new Set(manageRoles ? ['ManageRoles'] : []);
  const botRole = addRole('Sylo', { position: botRank });
  guild.members.me = {
    id: BOT,
    permissions: { has: (p) => perms.has(p) },
    roles: { highest: { comparePositionTo: (other) => botRole.position - other.position } },
  };

  return {
    key,
    guild,
    client,
    channel,
    changes,
    posts,
    fetches,
    perms,
    addRole,
    addMember,
    setPresence,
  };
}
