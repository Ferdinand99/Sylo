// Names and avatars of the people a dashboard list shows (the author of a suggestion, the applicant, the
// member of a temporary role). The member cache only holds members Sylo has seen since it started, so a list
// that looks only there shows a raw id for everyone else. This looks in the cache first, then asks the
// platform for the member, then for the plain user (someone who has left the server), and only then gives up.
import { guildKey, clientOfGuild } from '../../platform/platformOf.js';

/** The most lookups of one call that go to the platform; the ids beyond it keep the raw id this time. */
const MAX_FETCH = 40;
/** Lookups running at the same time. */
const CONCURRENCY = 8;
/** An id the platform could not resolve is not asked again for this long (an account that is gone). */
const UNKNOWN_TTL_MS = 10 * 60_000;
const UNKNOWN_MAX = 2000;

const unknown = new Map(); // `${guildKey}:${id}` -> time it may be asked again

const avatarOf = (who) => {
  try {
    return who?.displayAvatarURL?.({ size: 64, extension: 'png', forceStatic: true }) || null;
  } catch {
    return null;
  }
};

const userName = (user) => user?.globalName ?? user?.displayName ?? user?.username ?? null;

/** @returns {{ name: string, avatar: string|null } | null} */
function profileOfMember(member) {
  const name = member?.displayName ?? userName(member?.user);
  return name ? { name, avatar: avatarOf(member) ?? avatarOf(member.user) } : null;
}

/** @returns {{ name: string, avatar: string|null } | null} */
function profileOfUser(user) {
  const name = userName(user);
  return name ? { name, avatar: avatarOf(user) } : null;
}

/**
 * Names and avatars for the given user ids.
 * Order: the guild's member cache, the client's user cache, a member fetch, a user fetch. An id nobody can
 * resolve is left out of the map, so the caller falls back to the id (see `nameIn`).
 * @param {object} guild  the platform guild
 * @param {Iterable<string|null|undefined>} ids
 * @param {{ maxFetch?: number }} [opts]
 * @returns {Promise<Map<string, { name: string, avatar: string|null }>>}
 */
export async function resolveProfiles(guild, ids, { maxFetch = MAX_FETCH } = {}) {
  const out = new Map();
  const todo = [];
  const client = clientOfGuild(guild);
  for (const id of new Set([...ids].filter(Boolean).map(String))) {
    const member = guild.members?.cache?.get?.(id);
    const hit = profileOfMember(member) ?? profileOfUser(client?.users?.cache?.get?.(id));
    if (hit) out.set(id, hit);
    else todo.push(id);
  }

  const now = Date.now();
  const key = (id) => `${guildKey(guild)}:${id}`;
  const queue = todo.filter((id) => (unknown.get(key(id)) ?? 0) <= now).slice(0, maxFetch);

  async function lookUp(id) {
    let profile = null;
    try {
      profile = profileOfMember(await guild.members.fetch(id));
    } catch {
      /* not in the server (any more), or the platform refused: try the account itself */
    }
    if (!profile) {
      try {
        profile = profileOfUser(await client.users.fetch(id));
      } catch {
        /* an account that cannot be found */
      }
    }
    if (profile) {
      out.set(id, profile);
      unknown.delete(key(id));
    } else {
      if (unknown.size >= UNKNOWN_MAX) unknown.clear();
      unknown.set(key(id), Date.now() + UNKNOWN_TTL_MS);
    }
  }

  let next = 0;
  const worker = async () => {
    while (next < queue.length) await lookUp(queue[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  return out;
}

/** The name for an id, or the id itself when nobody could be found (null stays null). */
export const nameIn = (profiles, id) => (id ? (profiles.get(String(id))?.name ?? String(id)) : null);

/** For tests: forget the ids the platform could not resolve. */
export const _resetUnknownProfiles = () => unknown.clear();
