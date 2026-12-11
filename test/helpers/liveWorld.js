// A fake Discord server for the Live role and "Online members" tests, close to how discord.js keeps it:
// - Each member has the roles Discord knows (`w.has(member, role)`) and a cached copy (`member._roles`). As in
//   discord.js, `roles.add` and `roles.remove` change the roles on Discord and return a changed copy of the
//   member; the cached member stays as it was until something writes the copy back.
// - A member can be left out of the cache (`cached: false`, an offline member Sylo has not loaded) or cached
//   without roles (`placeholder: true`, how a member arrives with a presence update). `members.fetch()` loads
//   everyone with their real roles, as a full member list does.
// - Roles take their member list from the cache, like discord.js `role.members`.
// Also: presences, one text channel that records its posts, `roles.create`, and Sylo's own member with chosen
// permissions and rank. Import after tmpDb.js.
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
 * @param {{ platform?: 'discord' | 'fluxer', manageRoles?: boolean, botRank?: number, rest?: object[], salt?: number }} [opts]
 *   `salt`: makes the ids unique to a test file (a Postgres database is shared by the files that run together).
 *   `rest`: every call the bot makes to the platform is also written here, in order (see helpers/simDiscord.js).
 */
export function liveWorld({
  platform = 'discord',
  manageRoles = true,
  botRank = 10,
  rest = [],
  salt = 0,
} = {}) {
  seq += 1;
  const SALT = BigInt(salt);
  const rawId = String(900000000000070000n + SALT * 10_000_000n + BigInt(seq));
  const key = platform === 'fluxer' ? `fluxer:${rawId}` : rawId;
  const changes = []; // { userId, roleId, op, reason }
  const posts = []; // { channelId, payload }
  const fetches = { all: 0, one: 0 };
  const created = []; // roles.create options
  const deleted = []; // ids of deleted roles

  const client = { isReady: () => true, user: { id: BOT }, guilds: { cache: new Map() } };
  runtime.clients.discord = platform === 'fluxer' ? null : client;
  runtime.clients.fluxer = platform === 'fluxer' ? client : null;

  const everyone = new Map(); // id -> member (all members on Discord)
  const truth = new Map(); // id -> Set of role ids on Discord
  const memberCache = new Map();
  const roleCache = new Map();
  const presenceCache = new Map();
  const channelCache = new Map();

  const load = (id) => {
    const m = everyone.get(id);
    if (!m) return null;
    m._roles = [...truth.get(id)];
    memberCache.set(id, m);
    return m;
  };

  let roleSeq = 0;
  let guild;
  function addRole(name, { position = 1, managed = false, permissions = 0n } = {}) {
    roleSeq += 1;
    const id = String(100000000000070000n + SALT * 10_000_000n + BigInt(seq * 100 + roleSeq));
    const role = {
      id,
      name,
      position,
      managed,
      permissions: { bitfield: permissions },
      get members() {
        return new Map([...memberCache].filter(([, m]) => m._roles.includes(id)));
      },
      delete: async () => {
        deleted.push(id);
        rest.push({ at: Date.now(), op: 'role.delete', roleId: id });
        roleCache.delete(id);
      },
    };
    roleCache.set(id, role);
    return role;
  }

  guild = {
    id: rawId,
    name: 'Stream Club',
    client,
    roles: {
      cache: roleCache,
      // GET /guilds/:id/roles/member-counts: how many members have each role on Discord.
      fetchMemberCounts: async () => {
        if (guild.failCounts) throw new Error('Service Unavailable');
        const counts = new Map();
        for (const set of truth.values()) for (const rid of set) counts.set(rid, (counts.get(rid) ?? 0) + 1);
        return counts;
      },
      create: async (opts) => {
        if (guild.failCreate) throw new Error('Missing Permissions');
        created.push(opts);
        rest.push({ at: Date.now(), op: 'role.create', name: opts.name });
        return addRole(opts.name, { position: opts.position ?? 1 });
      },
    },
    presences: { cache: presenceCache },
    channels: { cache: channelCache },
    failCreate: false,
    failFetch: false,
    failCounts: false,
    members: {
      cache: memberCache,
      me: null,
      fetch: async (arg) => {
        const id = typeof arg === 'string' ? arg : arg?.user;
        if (id) {
          fetches.one += 1;
          const m = load(id);
          if (!m) throw new Error('Unknown Member');
          return m;
        }
        fetches.all += 1;
        if (guild.failFetch) throw new Error('Members did not arrive in time.');
        for (const mid of everyone.keys()) load(mid);
        return memberCache;
      },
    },
  };
  client.guilds.cache.set(rawId, guild);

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

  let memberSeq = 0;
  const addMember = (
    name,
    { roles = [], bot = false, presence = null, cached = true, placeholder = false } = {}
  ) => {
    memberSeq += 1;
    const id = String(100000000000080000n + SALT * 10_000_000n + BigInt(seq * 1000 + memberSeq));
    truth.set(id, new Set(roles.map((r) => r.id ?? r)));
    const clone = (roleIds) => ({ id, _roles: roleIds });
    const member = {
      id,
      displayName: name,
      user: { id, bot, username: name.toLowerCase() },
      guild,
      _roles: [],
      roles: {
        get cache() {
          return new Set(member._roles);
        },
        add: async (role, reason) => {
          if (member.failRoleChanges) throw new Error('Missing Permissions');
          const rid = role.id ?? role;
          truth.get(id).add(rid);
          changes.push({ userId: id, roleId: rid, op: 'add', reason });
          rest.push({ at: Date.now(), op: 'role.add', userId: id, roleId: rid, reason });
          return clone([...new Set([...member._roles, rid])]);
        },
        remove: async (role, reason) => {
          if (member.failRoleChanges) throw new Error('Missing Permissions');
          const rid = role.id ?? role;
          truth.get(id).delete(rid);
          changes.push({ userId: id, roleId: rid, op: 'remove', reason });
          rest.push({ at: Date.now(), op: 'role.remove', userId: id, roleId: rid, reason });
          return clone(member._roles.filter((r) => r !== rid));
        },
      },
      failRoleChanges: false,
    };
    everyone.set(id, member);
    if (cached) {
      member._roles = placeholder ? [] : [...truth.get(id)];
      memberCache.set(id, member);
    }
    if (presence) setPresence(member, presence);
    return member;
  };

  const channel = {
    id: String(100000000000090000n + SALT * 10_000_000n + BigInt(seq)),
    name: 'live-now',
    isTextBased: () => true,
    send: async (payload) => {
      if (channel.fail) throw new Error('Missing Access');
      posts.push({ channelId: channel.id, payload });
      rest.push({ at: Date.now(), op: 'message.send', channelId: channel.id, payload });
      return { id: `msg-${posts.length}` };
    },
    fail: false,
  };
  channelCache.set(channel.id, channel);

  let voiceSeq = 0;
  /** A voice channel Sylo may rename (a server statistic); every rename is written to `rest`. */
  const addVoiceChannel = (name) => {
    voiceSeq += 1;
    const voice = {
      id: String(100000000000095000n + SALT * 10_000_000n + BigInt(seq * 10 + voiceSeq)),
      name,
      manageable: true,
      setName: async (next, reason) => {
        rest.push({
          at: Date.now(),
          op: 'channel.rename',
          channelId: voice.id,
          from: voice.name,
          to: next,
          reason,
        });
        voice.name = next;
      },
    };
    channelCache.set(voice.id, voice);
    return voice;
  };

  /** A channel overwrite for a role that allows these permission bits. */
  const addOverwrite = (role, allow) => {
    const overwrites = new Map([
      [role.id, { id: role.id, allow: { bitfield: allow }, deny: { bitfield: 0n } }],
    ]);
    channelCache.set(`ow-${role.id}`, {
      id: `ow-${role.id}`,
      name: 'staff',
      permissionOverwrites: { cache: overwrites },
    });
  };

  const perms = new Set(manageRoles ? ['ManageRoles'] : []);
  const botRole = addRole('Sylo', { position: botRank });
  guild.members.me = {
    id: BOT,
    permissions: { has: (p) => perms.has(p) },
    roles: {
      highest: { position: botRank, comparePositionTo: (other) => botRole.position - other.position },
    },
  };

  /** Whether the member has the role on Discord (not the cache). */
  const has = (member, role) => truth.get(member.id).has(role.id ?? role);

  return {
    key,
    guild,
    client,
    channel,
    changes,
    rest,
    posts,
    fetches,
    created,
    deleted,
    addOverwrite,
    addVoiceChannel,
    perms,
    addRole,
    addMember,
    setPresence,
    has,
  };
}
