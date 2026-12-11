// Names and avatars of the people a dashboard list shows (the author of a suggestion, the applicant, the
// member of a temporary role, a shop inventory row). The member cache only holds members Sylo has seen since it
// started, so a list that looks only there shows a raw id for everyone else. This looks in the guild's member
// cache first, then asks the platform for the member (their display name), and only for someone who is not in
// the server (any more) falls back to the plain account, and then to the id.
//
// One call per response: pass every id of the response at once, so the cap and the deadline below apply to the
// whole response and the same person is asked for only once.
import { guildKey, clientOfGuild } from '../../platform/platformOf.js';
import { isNotFound } from '../../platform/messageErrors.js';

/** The most lookups of one call that go to the platform; the ids beyond it keep the raw id this time. */
const MAX_FETCH = 40;
/** Lookups running at the same time. */
const CONCURRENCY = 8;
/** One call stops waiting after this long and returns what it has; later lookups finish in the background. */
const DEADLINE_MS = 2500;
/** A definite "no such member / account" is remembered for this long, so it is not asked again on every load. */
const NOT_FOUND_TTL_MS = 10 * 60_000;
const NOT_FOUND_MAX = 2000;

// Discord: Unknown Member / Unknown User; Fluxer: a 404 (also inside `cause`) or the SDK's own *_NOT_FOUND code.
const NOT_FOUND_CODES = [
  10007,
  10013,
  'MEMBER_NOT_FOUND',
  'UNKNOWN_MEMBER',
  'USER_NOT_FOUND',
  'UNKNOWN_USER',
];

/** A set of keys that expire. When full, expired keys go first, then the oldest; fresh keys are never dropped in bulk. */
class ExpiringSet {
  #until = new Map(); // key -> expiry (ms); a Map keeps insertion order, so the first keys are the oldest

  has(key, now = Date.now()) {
    const until = this.#until.get(key);
    if (until === undefined) return false;
    if (until > now) return true;
    this.#until.delete(key);
    return false;
  }

  add(key, ttlMs, now = Date.now()) {
    this.#until.delete(key);
    if (this.#until.size >= NOT_FOUND_MAX) {
      for (const [k, until] of this.#until) if (until <= now) this.#until.delete(k);
      while (this.#until.size >= NOT_FOUND_MAX) this.#until.delete(this.#until.keys().next().value);
    }
    this.#until.set(key, now + ttlMs);
  }

  delete(key) {
    this.#until.delete(key);
  }

  clear() {
    this.#until.clear();
  }

  get size() {
    return this.#until.size;
  }
}

const notMember = new ExpiringSet(); // `${guildKey}:${id}`: the platform said this person is not in the server
const noAccount = new ExpiringSet(); // `${guildKey}:${id}`: the platform said this account does not exist
const inflight = new Map(); // `${guildKey}:${id}` -> the lookup running for it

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
 * One person: the member (display name), else the account the platform already knows, else the account.
 * @returns {Promise<{ profile: object|null, state: 'found' | 'missing' | 'error' }>}
 *   `missing` is a definite "nobody by that id"; `error` is anything temporary (never remembered).
 */
async function lookUp(guild, client, id, cachedUser) {
  const key = `${guildKey(guild)}:${id}`;

  if (!notMember.has(key)) {
    try {
      const profile = profileOfMember(await guild.members.fetch(id));
      if (profile) {
        notMember.delete(key);
        return { profile, state: 'found' };
      }
    } catch (err) {
      if (isNotFound(err, NOT_FOUND_CODES)) notMember.add(key, NOT_FOUND_TTL_MS);
      // any other error is temporary: nothing is remembered, the next load asks again
    }
  }
  // Not in the server (or the platform is struggling): the account Sylo already knows, with no new request.
  if (cachedUser) return { profile: cachedUser, state: 'found' };

  if (noAccount.has(key)) return { profile: null, state: 'missing' };
  try {
    const profile = profileOfUser(await client.users.fetch(id));
    if (profile) return { profile, state: 'found' };
    noAccount.add(key, NOT_FOUND_TTL_MS); // an account without any name: nothing more to find
    return { profile: null, state: 'missing' };
  } catch (err) {
    if (!isNotFound(err, NOT_FOUND_CODES)) return { profile: null, state: 'error' };
    noAccount.add(key, NOT_FOUND_TTL_MS);
    return { profile: null, state: 'missing' };
  }
}

/** The same lookup is shared by whoever asks for it while it runs. */
function lookUpOnce(guild, client, id, cachedUser) {
  const key = `${guildKey(guild)}:${id}`;
  let running = inflight.get(key);
  if (!running) {
    running = lookUp(guild, client, id, cachedUser)
      .catch(() => ({ profile: null, state: 'error' }))
      .finally(() => inflight.delete(key));
    inflight.set(key, running);
  }
  return running;
}

/**
 * Names and avatars for the given user ids, as one Map (id -> { name, avatar }).
 * An id that nobody can name is left out, so the caller falls back to the id (see `nameIn`). The map also
 * carries `missing`: the ids the platform definitely does not know (a deleted account). An id that is in
 * neither (over the cap, past the deadline, a temporary platform error) is only unresolved for now.
 * @param {object} guild  the platform guild
 * @param {Iterable<string|null|undefined>} ids
 * @param {{ maxFetch?: number, deadlineMs?: number }} [opts]
 * @returns {Promise<Map<string, { name: string, avatar: string|null }> & { missing: Set<string> }>}
 */
export async function resolveProfiles(guild, ids, { maxFetch = MAX_FETCH, deadlineMs = DEADLINE_MS } = {}) {
  const out = Object.assign(new Map(), { missing: new Set() });
  const client = clientOfGuild(guild);
  const todo = [];
  const cachedUsers = new Map();
  for (const id of new Set([...ids].filter(Boolean).map(String))) {
    const hit = profileOfMember(guild.members?.cache?.get?.(id));
    if (hit) {
      out.set(id, hit);
      continue;
    }
    const cachedUser = profileOfUser(client?.users?.cache?.get?.(id));
    if (cachedUser) cachedUsers.set(id, cachedUser);
    todo.push(id);
  }

  const queue = todo.slice(0, Math.max(0, maxFetch));
  // Beyond the cap the account Sylo already knows is the best there is; the member comes on a later load.
  for (const id of todo.slice(queue.length)) if (cachedUsers.has(id)) out.set(id, cachedUsers.get(id));

  let open = true; // false once the call returns: the response is built, the map is not touched any more
  let next = 0;
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(resolve, deadlineMs);
    timer.unref?.();
  });
  const worker = async () => {
    while (open && next < queue.length) {
      const id = queue[next++];
      const { profile, state } = await lookUpOnce(guild, client, id, cachedUsers.get(id) ?? null);
      if (!open) return;
      if (profile) out.set(id, profile);
      else if (state === 'missing') out.missing.add(id);
    }
  };
  const pool = Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  await Promise.race([pool, deadline]);
  clearTimeout(timer);
  open = false;
  // A lookup that did not finish in time still falls back to the cached account, if there is one.
  for (const id of queue)
    if (!out.has(id) && !out.missing.has(id) && cachedUsers.has(id)) out.set(id, cachedUsers.get(id));
  return out;
}

/** The name for an id, or the id itself when nobody could be found (null stays null). */
export const nameIn = (profiles, id) => (id ? (profiles.get(String(id))?.name ?? String(id)) : null);

/**
 * What a caller that shows the raw id can say about it: 'missing' (the platform has no such account) or
 * 'unavailable' (not looked up this time: a temporary error, the cap or the deadline). null when it has a name.
 */
export const lookupState = (profiles, id) =>
  !id || profiles.has(String(id)) ? null : profiles.missing?.has(String(id)) ? 'missing' : 'unavailable';

/** For tests: forget what is remembered. */
export const _resetUnknownProfiles = () => {
  notMember.clear();
  noAccount.clear();
  inflight.clear();
};

/** For tests: the "not found" memories, so expiry and eviction can be checked with a given clock. */
export const _notFoundMemory = { notMember, noAccount };
