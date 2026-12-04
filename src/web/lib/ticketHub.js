// The live-update hub of web tickets: a publish/subscribe in the memory of this process (Sylo runs as one process),
// and the Server-Sent Events plumbing around it.
//
// Two kinds of topic, and one stream per page (a browser allows only six connections per origin on HTTP/1.1):
//   member:<guildKey>:<userId>   every web ticket of one member in one server (the member page)
//   staff:<guildKey>             the inbox of one server (the staff pages)
//
// What the hub does and does not do:
//   - It only ever says "something changed": an event carries ids (and a status, a name for "is typing"), never the
//     text of a message or a note. The page then fetches what it needs from the normal REST endpoints, which do the
//     access check. So a bug in who gets an event can show somebody that a ticket moved, never what was said.
//     This is enforced here and not left to the callers: each event has a fixed list of fields, and publish() builds
//     the payload from that list, so an extra `content` field is dropped.
//   - Events never cross a topic: a member's events go to that member's streams in that server only, and staff
//     events to that server's staff streams, filtered by access level (a note or "is typing" only reaches Inbox
//     and higher, never View).
//   - It is bounded: at most MAX_STREAMS streams in the whole process (a subscribe past that returns null, and the
//     route answers 429) and MAX_STREAMS_PER_OWNER per account (the oldest stream of the account is closed with
//     `bye { reason: 'replaced' }` to make room, so a connection that died without a word cannot lock the account
//     out), and a client that does not read (its socket buffer grows past MAX_BUFFERED_BYTES) is dropped.
//   - It cleans up: a stream that closes, errors, fails a write or fails its access check is removed from every
//     table, its timer is cleared, and the shared heartbeat stops when no stream is left. All timers are unref()ed.
//   - It checks access while a stream is open: `recheck()` runs every `everyMs` (members every 60 seconds, staff
//     every 5 minutes) and a stream that no longer has access gets `bye` and is closed. It fails closed: only an
//     explicit allow keeps a stream (true, { ok: true } or a level name), anything else ends it, and so does a check
//     that throws or does not answer within RECHECK_TIMEOUT_MS.
//   - There is no replay: the page knows which ids it has and asks for the rest when it (re)connects.
import { log } from '../../lib/log.js';

/** A comment line as a heartbeat, so a proxy keeps the connection and a dead one is noticed. */
export const HEARTBEAT_MS = 25_000;
/** The page waits this long before it reconnects (the SSE `retry:` field). */
export const RETRY_MS = 3000;
/** Streams in the whole process. */
export const MAX_STREAMS = 1000;
/** Streams one account may have open of each kind (a few tabs): member pages and inbox pages. */
export const MAX_STREAMS_PER_KIND = Object.freeze({ member: 2, staff: 3 });
/**
 * What one account can hold of both kinds together: 5, because a browser allows six connections per origin on HTTP/1.1
 * and one has to stay free for the page's own requests. (Each kind has its own cap, so a person's member tabs and their
 * inbox tabs do not push each other out, and the two caps add up to this.)
 */
export const MAX_STREAMS_PER_OWNER = MAX_STREAMS_PER_KIND.member + MAX_STREAMS_PER_KIND.staff;
/** A stream whose socket holds more unsent bytes than this is not reading: it is closed. */
export const MAX_BUFFERED_BYTES = 64 * 1024;
/** A recheck that has not answered after this long counts as "no access" and the stream is closed. */
export const RECHECK_TIMEOUT_MS = 10_000;
/** TCP keep-alive on a stream's socket: a peer that vanished is found by the operating system sooner. */
export const KEEPALIVE_MS = 30_000;

const LEVEL_RANK = Object.freeze({ view: 1, inbox: 2, edit: 3 });

const MEMBER_TOPIC_RE = /^member:(?:fluxer:)?\d{1,25}:\d{1,25}$/;
const STAFF_TOPIC_RE = /^staff:(?:fluxer:)?\d{1,25}$/;

/** The topic of one member's web tickets in one server. */
export const memberTopic = (guildKey, userId) => `member:${guildKey}:${userId}`;
/** The topic of one server's inbox. */
export const staffTopic = (guildKey) => `staff:${guildKey}`;

// --- what an event may carry ---------------------------------------------------------------------------------------

const int = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : undefined);
const oneOf =
  (...allowed) =>
  (v) =>
    allowed.includes(v) ? v : undefined;
// A name for "is typing": one line, no control characters, at most 80 characters. Never message text.
const name = (v) => {
  if (typeof v !== 'string') return undefined;
  const clean = [...v]
    .map((c) => (c.codePointAt(0) < 32 || c.codePointAt(0) === 127 ? ' ' : c))
    .join('')
    .trim();
  const cut = [...clean].slice(0, 80).join('');
  return cut || undefined;
};
// The id of the staff member who is typing, for the other staff's pages (so a page can tell its own typing from a
// colleague's with the same name). '' when there is none (a member typing); never anything but digits.
const userId = (v) => (typeof v === 'string' && /^\d{1,25}$/.test(v) ? v : '');
const reason = (v) => (typeof v === 'string' && /^[a-z_]{1,40}$/.test(v) ? v : undefined);

/** For each kind and event: the fields it carries (each one cleaned by its function), and the level it needs. */
const EVENTS = Object.freeze({
  member: {
    message: { fields: { ticketId: int, id: int } },
    ticket: {
      fields: { ticketId: int, status: oneOf('open', 'closed'), waitingOn: oneOf('staff', 'member') },
    },
    typing: { fields: { ticketId: int, name } },
    bye: { fields: { reason } },
  },
  staff: {
    ticket: {
      fields: { ticketId: int, change: oneOf('created', 'message', 'assigned', 'status', 'category') },
    },
    message: { fields: { ticketId: int, id: int } },
    note: { fields: { ticketId: int, id: int }, minLevel: 'inbox' },
    typing: {
      fields: { ticketId: int, side: oneOf('member', 'staff'), name, staffId: userId },
      minLevel: 'inbox',
    },
    bye: { fields: { reason } },
  },
});

/** The payload of an event, built only from its own fields; null when the event is unknown or a field is missing. */
function shape(kind, event, data) {
  const spec = Object.hasOwn(EVENTS[kind], event) ? EVENTS[kind][event] : null;
  if (!spec || !data || typeof data !== 'object') return null;
  const payload = {};
  for (const [field, clean] of Object.entries(spec.fields)) {
    const value = clean(data[field]);
    if (value === undefined) return null;
    payload[field] = value;
  }
  return { payload, minLevel: spec.minLevel ?? 'view' };
}

// --- the streams ---------------------------------------------------------------------------------------------------

/**
 * @typedef {object} Sub
 * @property {import('node:http').ServerResponse} res
 * @property {string} topic
 * @property {'member' | 'staff'} kind
 * @property {string} owner
 * @property {string} level  'view' | 'inbox' | 'edit' (staff streams; the level of the account when it was last checked)
 * @property {() => Promise<unknown>} [recheck]
 * @property {number} everyMs
 * @property {number} recheckTimeoutMs
 * @property {NodeJS.Timeout | null} timer
 * @property {boolean} closed
 * @property {() => void} onClose
 */

/** @type {Set<Sub>} */
const subs = new Set();
/** @type {Map<string, Set<Sub>>} */
const byTopic = new Map();
/** The streams of each account, the oldest first. @type {Map<string, Set<Sub>>} */
const ownerSubs = new Map();
/** @type {NodeJS.Timeout | null} */
let heartbeat = null;

function write(sub, chunk) {
  const { res } = sub;
  if (sub.closed) return false;
  if (res.destroyed || res.writableEnded) {
    drop(sub);
    return false;
  }
  try {
    res.write(chunk);
  } catch {
    drop(sub);
    return false;
  }
  // The client is not reading: do not let its socket buffer grow without end.
  if ((res.writableLength ?? 0) > MAX_BUFFERED_BYTES) {
    drop(sub, { destroy: true });
    return false;
  }
  return true;
}

function startHeartbeat() {
  if (heartbeat) return;
  heartbeat = setInterval(() => {
    for (const sub of [...subs]) write(sub, ': hb\n\n');
  }, HEARTBEAT_MS);
  heartbeat.unref?.();
}

function stopHeartbeatIfIdle() {
  if (subs.size === 0 && heartbeat) {
    clearInterval(heartbeat);
    heartbeat = null;
  }
}

/** Remove a stream from every table, clear its timer and stop listening to its response. Idempotent. */
function forget(sub) {
  if (!subs.delete(sub)) return false;
  sub.closed = true;
  if (sub.timer) clearTimeout(sub.timer);
  sub.timer = null;
  sub.res.off?.('close', sub.onClose);
  sub.res.off?.('error', sub.onClose);
  const set = byTopic.get(sub.topic);
  if (set) {
    set.delete(sub);
    if (set.size === 0) byTopic.delete(sub.topic);
  }
  const mine = ownerSubs.get(sub.owner);
  if (mine) {
    mine.delete(sub);
    if (mine.size === 0) ownerSubs.delete(sub.owner);
  }
  stopHeartbeatIfIdle();
  return true;
}

/** Forget a stream and end (or, when it is not reading, destroy) its response. */
function drop(sub, { destroy = false } = {}) {
  forget(sub);
  try {
    if (destroy) sub.res.destroy?.();
    else if (!sub.res.writableEnded) sub.res.end?.();
  } catch {
    /* the socket is gone already */
  }
}

/** Tell a stream why it ends, then close it. */
function bye(sub, why) {
  const out = shape(sub.kind, 'bye', { reason: why });
  if (out) write(sub, `event: bye\ndata: ${JSON.stringify(out.payload)}\n\n`);
  drop(sub);
}

/** What a recheck may answer to keep the stream: true, { ok: true }, or (a staff stream) a level name. */
function verdictLevel(verdict, kind) {
  if (verdict === true || (verdict && typeof verdict === 'object' && verdict.ok === true)) return true;
  if (kind === 'staff' && typeof verdict === 'string' && Object.hasOwn(LEVEL_RANK, verdict)) return verdict;
  return null;
}

/** The recheck's answer, or { ok: false, reason: 'timeout' } when it takes too long, or 'error' when it throws. */
async function askRecheck(sub) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, reason: 'timeout' }), sub.recheckTimeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([Promise.resolve().then(() => sub.recheck()), late]);
  } catch (err) {
    // Not knowing is not access. The page reconnects, and the route that accepts a stream checks again.
    log.warn('tickets', 'a live stream could not be re-checked and was closed:', err?.message ?? err);
    return { ok: false, reason: 'error' };
  } finally {
    clearTimeout(timer);
  }
}

function armRecheck(sub) {
  if (sub.closed || !sub.recheck || !(sub.everyMs > 0)) return;
  sub.timer = setTimeout(async () => {
    sub.timer = null;
    if (sub.closed) return;
    const verdict = await askRecheck(sub);
    if (sub.closed) return;
    const keep = verdictLevel(verdict, sub.kind);
    if (keep === null) {
      bye(sub, reason(verdict?.reason) ?? 'access');
      return;
    }
    // A staff stream may be told the account's new level (an Inbox member who became View only loses notes).
    if (typeof keep === 'string') sub.level = keep;
    armRecheck(sub);
  }, sub.everyMs);
  sub.timer.unref?.();
}

/**
 * Start an event stream on a response: the headers, then `retry:` so the page knows how long to wait. Safe to call
 * twice. (subscribe() calls it for you.)
 * @param {import('node:http').ServerResponse} res
 */
export function openSse(res) {
  if (res.headersSent) return;
  res.socket?.setTimeout?.(0);
  res.socket?.setNoDelay?.(true);
  res.socket?.setKeepAlive?.(true, KEEPALIVE_MS);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
  });
  res.write(`retry: ${RETRY_MS}\n\n`);
  res.flushHeaders?.();
}

/**
 * Subscribe a response to a topic. Returns the function that unsubscribes, or null when the process is full
 * (MAX_STREAMS): the caller answers 429 and has not sent anything. When the account (`owner`) already has
 * its cap of that kind (MAX_STREAMS_PER_KIND), its oldest one of that kind is closed (`bye { reason: 'replaced' }`) and this one takes its place.
 * On success the response is already an event stream (openSse has run), so nothing can be written to it before its
 * headers.
 *
 * The stream is removed by itself when the response closes or errors, when a write fails, or when `recheck` says
 * access is gone. It never needs an explicit unsubscribe for that.
 *
 * @param {string} topic  memberTopic(...) or staffTopic(...)
 * @param {import('node:http').ServerResponse} res
 * @param {{ owner: string, level?: 'view' | 'inbox' | 'edit', recheck?: () => Promise<unknown>, everyMs?: number,
 *   maxPerOwner?: number, recheckTimeoutMs?: number }} o
 *   `owner` (required): whose connection it is (the account id), for the per-account limit. Without one the limit
 *   would be shared by everybody on the topic, so a missing owner is a TypeError.
 *   `level`: for a staff stream, the level of the account (a note or "is typing" needs Inbox).
 *   `recheck`: called every `everyMs`; it returns true, { ok: true } or (for a staff stream) the account's level
 *   name to keep the stream. Anything else ends it with `bye` (false, { ok: false, reason }, 'login', null, ...), and
 *   so does a recheck that throws or takes longer than `recheckTimeoutMs` (RECHECK_TIMEOUT_MS).
 * @returns {(() => void) | null}
 * @throws {TypeError}  for a topic that is not one of the two shapes
 */
export function subscribe(
  topic,
  res,
  { owner, level = 'view', recheck, everyMs = 0, maxPerOwner, recheckTimeoutMs = RECHECK_TIMEOUT_MS } = {}
) {
  const kind = MEMBER_TOPIC_RE.test(topic) ? 'member' : STAFF_TOPIC_RE.test(topic) ? 'staff' : null;
  if (!kind) throw new TypeError(`ticketHub: not a topic: ${String(topic).slice(0, 60)}`);
  if (typeof owner !== 'string' || !owner)
    throw new TypeError('ticketHub: subscribe needs the owner (the account id)');
  const who = owner;
  // The cap is per account and per kind of stream: a person's member tabs and their inbox tabs do not push each other
  // out. A bad value is a bug in the caller, not "no cap" (NaN would turn the cap off).
  if (maxPerOwner !== undefined && !(Number.isInteger(maxPerOwner) && maxPerOwner >= 1)) {
    throw new TypeError('ticketHub: maxPerOwner must be a whole number of at least 1');
  }
  const limit = maxPerOwner ?? MAX_STREAMS_PER_KIND[kind];
  // The oldest streams of that kind make room first; a full process is the only refusal.
  const mine = [...(ownerSubs.get(who) ?? [])].filter((x) => x.kind === kind);
  const toClose = mine.slice(0, Math.max(0, mine.length - limit + 1));
  if (subs.size - toClose.length >= MAX_STREAMS) return null;
  for (const old of toClose) bye(old, 'replaced');

  /** @type {Sub} */
  const sub = {
    res,
    topic,
    kind,
    owner: who,
    level: Object.hasOwn(LEVEL_RANK, level) ? level : 'view',
    recheck,
    everyMs,
    recheckTimeoutMs,
    timer: null,
    closed: false,
    onClose: () => drop(sub),
  };
  subs.add(sub);
  let set = byTopic.get(topic);
  if (!set) byTopic.set(topic, (set = new Set()));
  set.add(sub);
  if (!ownerSubs.has(who)) ownerSubs.set(who, new Set());
  ownerSubs.get(who).add(sub);
  res.on?.('close', sub.onClose);
  res.on?.('error', sub.onClose);
  startHeartbeat();
  try {
    openSse(res);
  } catch {
    drop(sub, { destroy: true });
    return null;
  }
  armRecheck(sub);
  return () => drop(sub);
}

function deliver(topic, kind, event, data, minLevelArg) {
  const set = byTopic.get(topic);
  if (!set || set.size === 0) return 0;
  const out = shape(kind, event, data);
  if (!out) {
    log.warn('tickets', `a live event was dropped: ${kind}/${event} has the wrong fields`);
    return 0;
  }
  const need = Math.max(LEVEL_RANK[out.minLevel], LEVEL_RANK[minLevelArg] ?? 1);
  const chunk = `event: ${event}\ndata: ${JSON.stringify(out.payload)}\n\n`;
  let sent = 0;
  for (const sub of [...set]) {
    if (kind === 'staff' && LEVEL_RANK[sub.level] < need) continue;
    if (write(sub, chunk)) sent++;
  }
  return sent;
}

/**
 * Tell one member's streams that something changed in one of their web tickets: `message` { ticketId, id },
 * `ticket` { ticketId, status, waitingOn }, `typing` { ticketId, name }. Only those fields are sent.
 * @returns {number} how many streams got it
 */
export function publishMember(guildKey, userId, event, data) {
  const topic = memberTopic(guildKey, userId);
  if (!MEMBER_TOPIC_RE.test(topic)) return 0;
  return deliver(topic, 'member', event, data);
}

/**
 * Tell a server's staff streams that something changed: `ticket` { ticketId, change }, `message` { ticketId, id },
 * `note` { ticketId, id } and `typing` { ticketId, side, name } (those two only to Inbox and higher). `minLevel`
 * can raise the level an event needs, never lower it.
 * @returns {number} how many streams got it
 */
export function publishStaff(guildKey, event, data, { minLevel } = {}) {
  const topic = staffTopic(guildKey);
  if (!STAFF_TOPIC_RE.test(topic)) return 0;
  return deliver(topic, 'staff', event, data, minLevel);
}

/** Does this member have a stream open for this server (the member page is open)? */
export function hasMemberStream(guildKey, userId) {
  return (byTopic.get(memberTopic(guildKey, userId))?.size ?? 0) > 0;
}

/**
 * Close every stream of a topic with `bye` (for example the member was removed). Returns how many were closed.
 */
export function closeTopic(topic, why = 'closed') {
  let n = 0;
  for (const sub of [...(byTopic.get(topic) ?? [])]) {
    bye(sub, why);
    n++;
  }
  return n;
}

/**
 * Close every member stream of one person with `bye` (they used /forget): in one server when `guildKey` is given,
 * else in all.
 * @returns {number} how many were closed
 */
export function closeUserStreams(userId, guildKey, why = 'forgotten') {
  let n = 0;
  const suffix = `:${userId}`;
  for (const sub of [...subs]) {
    if (sub.kind !== 'member' || !sub.topic.endsWith(suffix)) continue;
    if (guildKey && sub.topic !== memberTopic(guildKey, userId)) continue;
    bye(sub, why);
    n++;
  }
  return n;
}

/**
 * Close the open member streams of a server with `bye`, and leave the staff inbox streams alone (the link to the
 * member page was replaced, or web tickets were switched off: staff still work from the inbox).
 * @returns {number} how many were closed
 */
export function closeMemberStreams(guildKey, why = 'closed') {
  let n = 0;
  const prefix = `member:${guildKey}:`;
  for (const sub of [...subs]) {
    if (sub.kind !== 'member' || !sub.topic.startsWith(prefix)) continue;
    bye(sub, why);
    n++;
  }
  return n;
}

/** Close every stream of a server, members' and staff's, with `bye` (web tickets were switched off). */
export function closeGuild(guildKey, why = 'closed') {
  let n = 0;
  for (const sub of [...subs]) {
    const gk =
      sub.kind === 'staff'
        ? sub.topic.slice('staff:'.length)
        : sub.topic.slice('member:'.length).replace(/:\d+$/, '');
    if (gk === guildKey) {
      bye(sub, why);
      n++;
    }
  }
  return n;
}

// --- for tests -----------------------------------------------------------------------------------------------------

/** Drop every stream without touching its response, and stop the heartbeat. */
export function _resetHub() {
  for (const sub of [...subs]) forget(sub);
  subs.clear();
  byTopic.clear();
  ownerSubs.clear();
  if (heartbeat) clearInterval(heartbeat);
  heartbeat = null;
}

/** What the hub holds, to show that nothing is left behind. */
export function _hubStats() {
  let timers = 0;
  for (const sub of subs) if (sub.timer) timers++;
  return {
    streams: subs.size,
    topics: byTopic.size,
    owners: ownerSubs.size,
    heartbeat: heartbeat !== null,
    timers,
  };
}

/** The shared heartbeat timer (or null when no stream is open), to check that it does not keep the process alive. */
export const _heartbeatTimer = () => heartbeat;
