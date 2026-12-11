// Ticket storage: DM tickets (modmail) and web tickets (the chat on the member page), one row each in `tickets`.
//
//   source           'dm' | 'web'. The DM side (getOpenTicket, openTicketGuildKeys, openOrCreateTicket) only ever
//                    sees 'dm', and the "one open ticket per member" unique index only covers 'dm': a member can
//                    have one open DM ticket and several open web tickets at the same time.
//   category_id /    the category a web ticket was opened in, and a snapshot of its emoji and name, so a deleted
//   category_label   category still shows. Empty for DM tickets.
//   assignee_id      the staff member (platform user id) who took it, NULL when nobody did
//   waiting_on       'staff' | 'member': who the next move is up to. With status it gives the three states of the
//                    inbox: Open (open, staff), Waiting on member (open, member), Solved (closed).
//   last_staff_at    when staff last wrote to the member (the member page shows "New reply" while it is newer than
//                    member_seen_at)
//   member_seen_at   when the member last opened the ticket
//
// The notes, images, saved replies and link tokens that belong to web tickets are in ticketWeb.js. Schema: SQLite
// migration 89 (the columns and the index swap); on Postgres it is the bootstrap below plus migration 89.
import { prepare, registerPostgresBootstrap, registerPostgresMigration, transaction } from './driver.js';
import { config } from '../config.js';
// The inbox search looks into the internal notes, so their table has to exist wherever this file is loaded.
import { isRowId, afterCursor } from './ticketWeb.js';

registerPostgresBootstrap(`
  CREATE TABLE IF NOT EXISTS tickets (
    id            SERIAL PRIMARY KEY,
    guild_id      TEXT NOT NULL,
    user_id       TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'open',
    created_at    BIGINT NOT NULL,
    last_at       BIGINT NOT NULL,
    closed_at     BIGINT,
    closed_by     TEXT,
    staff_seen_at BIGINT NOT NULL DEFAULT 0,
    source         TEXT NOT NULL DEFAULT 'dm',
    category_id    TEXT NOT NULL DEFAULT '',
    category_label TEXT NOT NULL DEFAULT '',
    assignee_id    TEXT,
    waiting_on     TEXT NOT NULL DEFAULT 'staff',
    last_staff_at  BIGINT NOT NULL DEFAULT 0,
    member_seen_at BIGINT NOT NULL DEFAULT 0
  );
  ALTER TABLE tickets ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'dm';
  ALTER TABLE tickets ADD COLUMN IF NOT EXISTS category_id TEXT NOT NULL DEFAULT '';
  ALTER TABLE tickets ADD COLUMN IF NOT EXISTS category_label TEXT NOT NULL DEFAULT '';
  ALTER TABLE tickets ADD COLUMN IF NOT EXISTS assignee_id TEXT;
  ALTER TABLE tickets ADD COLUMN IF NOT EXISTS waiting_on TEXT NOT NULL DEFAULT 'staff';
  ALTER TABLE tickets ADD COLUMN IF NOT EXISTS last_staff_at BIGINT NOT NULL DEFAULT 0;
  ALTER TABLE tickets ADD COLUMN IF NOT EXISTS member_seen_at BIGINT NOT NULL DEFAULT 0;
  CREATE INDEX IF NOT EXISTS idx_tickets_guild_status ON tickets (guild_id, status, last_at DESC);
  -- The old one-open-ticket index also covered web tickets. It is dropped here and no longer created, or it
  -- would come back at the next start-up.
  DROP INDEX IF EXISTS idx_tickets_open_user;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_open_dm_user ON tickets (guild_id, user_id) WHERE status = 'open' AND source = 'dm';
  CREATE INDEX IF NOT EXISTS idx_tickets_member ON tickets (guild_id, user_id, source, last_at DESC);
  CREATE INDEX IF NOT EXISTS idx_tickets_assignee ON tickets (guild_id, assignee_id, status);
  CREATE INDEX IF NOT EXISTS idx_tickets_user_open ON tickets (user_id) WHERE status = 'open';

  CREATE TABLE IF NOT EXISTS ticket_messages (
    id          SERIAL PRIMARY KEY,
    ticket_id   INTEGER NOT NULL,
    author_id   TEXT NOT NULL,
    author_kind TEXT NOT NULL,
    content     TEXT NOT NULL DEFAULT '',
    attachments TEXT NOT NULL DEFAULT '[]',
    delivered   INTEGER NOT NULL DEFAULT 1,
    created_at  BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ticket_messages_ticket ON ticket_messages (ticket_id, created_at);
`);

// Migration 89 on Postgres: the same drop as the bootstrap above, for a database that has already run the old
// bootstrap. (SQLite does it in migration 89 itself; the new tables of migration 90 are made by ticketWeb.js.)
registerPostgresMigration(89, 'DROP INDEX IF EXISTS idx_tickets_open_user');

const openByUserStmt = prepare(
  "SELECT * FROM tickets WHERE guild_id = ? AND user_id = ? AND status = 'open' AND source = 'dm'"
);
const getStmt = prepare('SELECT * FROM tickets WHERE id = ?');
const openGuildsStmt = prepare(
  "SELECT guild_id FROM tickets WHERE user_id = ? AND status = 'open' AND source = 'dm'"
);
const createStmt = prepare(
  `
  INSERT INTO tickets (guild_id, user_id, status, created_at, last_at)
  VALUES (@guildId, @userId, 'open', @now, @now)
`,
  { returningId: true }
);
const undeliveredStmt = prepare('UPDATE ticket_messages SET delivered = 0 WHERE id = ?');
const touchStmt = prepare('UPDATE tickets SET last_at = ? WHERE id = ?');
const touchStaffStmt = prepare('UPDATE tickets SET last_at = ?, last_staff_at = ? WHERE id = ?');
const seenStmt = prepare('UPDATE tickets SET staff_seen_at = ? WHERE id = ?');
const listStmt = prepare(
  'SELECT * FROM tickets WHERE guild_id = ? AND status = ? ORDER BY last_at DESC LIMIT ?'
);
const openCountStmt = prepare("SELECT COUNT(*) AS n FROM tickets WHERE guild_id = ? AND status = 'open'");
const unreadCountStmt = prepare(
  "SELECT COUNT(*) AS n FROM tickets WHERE guild_id = ? AND status = 'open' AND last_at > staff_seen_at"
);

const addMsgStmt = prepare(
  `
  INSERT INTO ticket_messages (ticket_id, author_id, author_kind, content, attachments, delivered, created_at)
  VALUES (@ticketId, @authorId, @authorKind, @content, @attachments, @delivered, @now)
`,
  { returningId: true }
);
// The writes that must not interleave with another write to the same ticket (a staff reply and its collision check, a
// member's message and a close, the "joined" line) run in one transaction that starts with a lock on the ticket: on
// Postgres an advisory lock (READ COMMITTED would otherwise let two of them both pass a check made before the other's
// insert), on SQLite BEGIN IMMEDIATE does the same. See ticketLockKey.
const INSERT_MESSAGE_SQL =
  'INSERT INTO ticket_messages (ticket_id, author_id, author_kind, content, attachments, delivered, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)';
const JOINED_SQL =
  "SELECT 1 AS one FROM ticket_messages WHERE ticket_id = ? AND author_kind = 'system' AND author_id = ? AND content = 'joined' LIMIT 1";
const NEWER_STAFF_SQL =
  "SELECT 1 AS one FROM ticket_messages WHERE ticket_id = ? AND author_kind = 'staff' AND id > ? LIMIT 1";

/** The advisory lock key of one ticket (Postgres). A test can hold it to show that a write waits for it. */
export const ticketLockKey = (ticketId) => `ticket:${ticketId}`;

/** How long a write waits for the lock of a ticket (or of a member's tickets) before it gives up. A test may shorten it. */
export const lockSettings = { timeoutMs: 5000 };

/** A write gave up waiting for a lock: the answer is "busy, try again" (503), not an error in the server. */
export class TicketBusyError extends Error {
  constructor() {
    super('This conversation is busy right now. Try again in a moment.');
    this.name = 'TicketBusyError';
    this.status = 503;
  }
}

/**
 * Run a write again when it gave up waiting for a ticket's lock (TicketBusyError): for a step that has to happen
 * after something that is already done (the closing message of a ticket that is closed). Any other error is thrown at
 * once, and the last busy error is thrown when every try was busy.
 * @template T
 * @param {() => Promise<T>} fn
 * @param {{ tries?: number, waitMs?: number }} [o]
 * @returns {Promise<T>}
 */
export async function retryBusy(fn, { tries = 3, waitMs = 250 } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof TicketBusyError) || attempt >= tries) throw err;
      await new Promise((resolve) => setTimeout(resolve, waitMs * attempt));
    }
  }
}

/**
 * The start of a locked transaction on Postgres: a bound on how long it may wait for the lock (SET LOCAL, so it ends
 * with the transaction). Every waiter holds a pool connection while it waits, so an unbounded wait for a slow holder
 * could starve the rest of the bot of connections.
 */
function* boundLockWait(tx) {
  if (config.databaseUrl) {
    yield tx.get(
      "SELECT set_config('lock_timeout', ?, true)",
      `${Math.max(1, Math.floor(lockSettings.timeoutMs))}ms`
    );
  }
}

/** transaction() with a lock timeout (55P03, lock_not_available) turned into a TicketBusyError. */
async function locked(body) {
  try {
    return await transaction(body);
  } catch (err) {
    if (err?.code === '55P03') throw new TicketBusyError();
    throw err;
  }
}

function* lockTicket(tx, ticketId) {
  if (config.databaseUrl) {
    yield* boundLockWait(tx);
    yield tx.get('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', ticketLockKey(ticketId));
  }
}

const msgsStmt = prepare('SELECT * FROM ticket_messages WHERE ticket_id = ? ORDER BY created_at, id');
const msgsAfterStmt = prepare(
  'SELECT * FROM ticket_messages WHERE ticket_id = ? AND id > ? ORDER BY created_at, id'
);
const lastPreviewStmt = prepare(
  'SELECT content, author_kind FROM ticket_messages WHERE ticket_id = ? ORDER BY created_at DESC, id DESC LIMIT 1'
);

// postgres.js returns BIGINT columns as strings, not numbers (better-sqlite3
// returns them as numbers already) — new Date("1758...") fails to parse as a
// date string (it's not ISO-8601) and throws "Invalid time value" wherever a
// timestamp is later formatted (fmtTs in modules/tickets.js). Coerce every
// BIGINT column back to a number right where rows leave this file, the same
// pattern src/db/roadmap.js uses for its own timestamp/count columns.
function toTicket(row) {
  if (!row) return row;
  return {
    ...row,
    created_at: Number(row.created_at),
    last_at: Number(row.last_at),
    closed_at: row.closed_at == null ? null : Number(row.closed_at),
    staff_seen_at: Number(row.staff_seen_at),
    last_staff_at: Number(row.last_staff_at),
    member_seen_at: Number(row.member_seen_at),
  };
}
function toMsg(row) {
  return { ...row, created_at: Number(row.created_at) };
}

/** The user's open DM ticket in a guild, or undefined. Web tickets are never returned: a DM must not join one. */
export async function getOpenTicket(guildId, userId) {
  return toTicket(await openByUserStmt.get(guildId, userId));
}

/** The servers where the user has an open DM ticket (a DM to the bot continues one of them). */
export async function openTicketGuildKeys(userId) {
  return (await openGuildsStmt.all(userId)).map((r) => r.guild_id);
}

/**
 * A ticket by its bare id, with no check of whose it is. For staff and internal code that has already
 * checked the ticket against the server in the address. Member-facing code uses getMemberTicket.
 */
export async function getTicket(id) {
  return toTicket(await getStmt.get(id));
}

/** Create an open DM ticket (caller must ensure there isn't one already: the unique index refuses a second). */
export async function createTicket(guildId, userId) {
  const now = Date.now();
  const info = await createStmt.run({ guildId, userId, now });
  return toTicket(await getStmt.get(Number(info.lastInsertRowid)));
}

// SQLite says "UNIQUE constraint failed", Postgres error code 23505 (see db/appeals.js).
const isUniqueViolation = (err) => err.code === '23505' || /unique/i.test(String(err.message));

/**
 * The member's open DM ticket in a guild, made if there is none. Two DMs arriving together both
 * find none; the partial unique index refuses the second insert, which then joins the first.
 * @returns {Promise<{ ticket: object, created: boolean }>}
 */
export async function openOrCreateTicket(guildId, userId) {
  const open = await getOpenTicket(guildId, userId);
  if (open) return { ticket: open, created: false };
  try {
    return { ticket: await createTicket(guildId, userId), created: true };
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const ticket = await getOpenTicket(guildId, userId);
    if (!ticket) throw err;
    return { ticket, created: false };
  }
}

/**
 * Add a message and move the ticket's last_at. A message from staff also sets last_staff_at (system messages and
 * the member's own do not).
 * @param {number} ticketId
 * @param {{ authorId: string, authorKind: 'user'|'staff'|'system', content?: string, attachments?: string[], delivered?: boolean }} m
 * @returns {Promise<{ id: number }>} the id of the new message (an image is linked to it)
 */
export async function addTicketMessage(ticketId, m) {
  const now = Date.now();
  const info = await addMsgStmt.run({
    ticketId,
    authorId: m.authorId,
    authorKind: m.authorKind,
    content: m.content ?? '',
    attachments: JSON.stringify(m.attachments ?? []),
    delivered: m.delivered === false ? 0 : 1,
    now,
  });
  if (m.authorKind === 'staff') await touchStaffStmt.run(now, now, ticketId);
  else await touchStmt.run(now, ticketId);
  return { id: Number(info.lastInsertRowid) };
}

/**
 * A staff reply in a web ticket, in one locked transaction: the ticket must be open, no other staff reply may have been
 * added after message `seenUpTo` (the last message the writer saw; null skips the check), the writer's "joined" line is
 * added first when asked and they have none yet, then the reply; the ticket moves to last_at and last_staff_at and
 * waits on the member. Two staff answering at the same moment: one wins, the other gets `{ conflict: true }` and
 * nothing is written for it (no reply, no "joined" line).
 * @param {number} ticketId
 * `requireOpen: false` is for a DM ticket, whose reply was never refused for a closed ticket (the same lock and the same
 * collision check, no status check).
 * @param {number} ticketId
 * @param {{ authorId: string, content?: string, seenUpTo?: number | null, announceJoin?: boolean, requireOpen?: boolean }} m
 * @returns {Promise<{ id: number, joinedId: number | null } | { conflict: true } | { closed: true } | { gone: true }>}
 */
export async function postStaffReply(
  ticketId,
  { authorId, content = '', seenUpTo = null, announceJoin = false, requireOpen = true }
) {
  if (!isRowId(ticketId)) return { gone: true };
  const now = Date.now();
  const who = String(authorId);
  return locked(function* (tx) {
    yield* lockTicket(tx, ticketId);
    const ticket = yield tx.get('SELECT status FROM tickets WHERE id = ?', ticketId);
    if (!ticket) return { gone: true };
    if (requireOpen && ticket.status !== 'open') return { closed: true };
    if (seenUpTo != null && (yield tx.get(NEWER_STAFF_SQL, ticketId, afterCursor(seenUpTo)))) {
      return { conflict: true };
    }
    let joinedId = null;
    if (announceJoin && !(yield tx.get(JOINED_SQL, ticketId, who))) {
      joinedId = yield tx.insertId(INSERT_MESSAGE_SQL, ticketId, who, 'system', 'joined', '[]', 1, now);
    }
    const id = yield tx.insertId(INSERT_MESSAGE_SQL, ticketId, who, 'staff', String(content), '[]', 1, now);
    yield tx.run(
      "UPDATE tickets SET last_at = ?, last_staff_at = ?, waiting_on = 'member' WHERE id = ?",
      now,
      now,
      ticketId
    );
    return { id, joinedId };
  });
}

/** A staff message whose DM did not reach the member: shown as not delivered (a row is written before the DM is sent). */
export async function markMessageUndelivered(messageId) {
  await undeliveredStmt.run(messageId);
}

/**
 * A member's message in their own web ticket, in one locked transaction: the ticket has to be in this server, be this
 * member's, be a web ticket and be open at that moment (a message cannot land in a ticket that was just closed). The
 * ticket then waits on staff.
 * @returns {Promise<{ id: number } | { closed: true } | { gone: true }>}
 */
export async function postMemberMessage(guildId, userId, ticketId, { content = '' } = {}) {
  if (!isRowId(ticketId)) return { gone: true };
  const now = Date.now();
  return locked(function* (tx) {
    yield* lockTicket(tx, ticketId);
    const ticket = yield tx.get(
      "SELECT status FROM tickets WHERE id = ? AND guild_id = ? AND user_id = ? AND source = 'web'",
      ticketId,
      guildId,
      userId
    );
    if (!ticket) return { gone: true };
    if (ticket.status !== 'open') return { closed: true };
    const id = yield tx.insertId(INSERT_MESSAGE_SQL, ticketId, userId, 'user', String(content), '[]', 1, now);
    yield tx.run("UPDATE tickets SET last_at = ?, waiting_on = 'staff' WHERE id = ?", now, ticketId);
    return { id };
  });
}

/**
 * Add the "joined" line for a staff member, once: a second call (or a parallel one) finds the first and adds nothing.
 * @returns {Promise<number | null>} the id of the new line, or null when the person had joined already
 */
export async function addJoinedLine(ticketId, staffId) {
  if (!isRowId(ticketId)) return null;
  const now = Date.now();
  const who = String(staffId);
  return locked(function* (tx) {
    yield* lockTicket(tx, ticketId);
    if (!(yield tx.get('SELECT 1 AS one FROM tickets WHERE id = ?', ticketId))) return null;
    if (yield tx.get(JOINED_SQL, ticketId, who)) return null;
    const id = yield tx.insertId(INSERT_MESSAGE_SQL, ticketId, who, 'system', 'joined', '[]', 1, now);
    yield tx.run('UPDATE tickets SET last_at = ? WHERE id = ?', now, ticketId);
    return id;
  });
}

/**
 * Close an open ticket (under the ticket's lock, so a member's message is either in before it or refused after it).
 * @returns {Promise<boolean>} false when it was not open (somebody closed it first): the caller does nothing more
 */
export async function closeTicket(ticketId, staffUserId) {
  const now = Date.now();
  return locked(function* (tx) {
    yield* lockTicket(tx, ticketId);
    const res = yield tx.run(
      "UPDATE tickets SET status = 'closed', closed_at = ?, closed_by = ? WHERE id = ? AND status = 'open'",
      now,
      staffUserId ?? null,
      ticketId
    );
    return res.changes > 0;
  });
}

export async function markStaffSeen(ticketId) {
  await seenStmt.run(Date.now(), ticketId);
}

export async function listTickets(guildId, status = 'open', limit = 100) {
  const rows = await listStmt.all(guildId, status, limit);
  const out = [];
  for (const t of rows) {
    const p = await lastPreviewStmt.get(t.id);
    out.push({
      ...toTicket(t),
      preview: p ? p.content.slice(0, 120) : '',
      previewKind: p?.author_kind ?? null,
    });
  }
  return out;
}

/** The messages of a ticket by its bare id, no ownership check: staff and internal code only (see memberTicketMessages). */
export async function ticketMessages(ticketId, afterId = 0) {
  const rows = afterId ? await msgsAfterStmt.all(ticketId, afterId) : await msgsStmt.all(ticketId);
  return rows.map((r) => ({ ...toMsg(r), attachments: safeArr(r.attachments) }));
}

export async function openTicketCount(guildId) {
  return Number((await openCountStmt.get(guildId))?.n) || 0;
}
export async function unreadTicketCount(guildId) {
  return Number((await unreadCountStmt.get(guildId))?.n) || 0;
}

// --- web tickets and the shared inbox ----------------------------------------------------------------------------

// The last message of a ticket (its first 120 characters and who wrote it), as two columns of the ticket's own row
// query, so a list is one round trip, not one more per row.
const PREVIEW_SQL = `
  (SELECT SUBSTR(content, 1, 120) FROM ticket_messages WHERE ticket_id = t.id ORDER BY created_at DESC, id DESC LIMIT 1) AS preview_content,
  (SELECT author_kind FROM ticket_messages WHERE ticket_id = t.id ORDER BY created_at DESC, id DESC LIMIT 1) AS preview_kind`;

/** A row from a query with PREVIEW_SQL: the ticket plus preview and previewKind. */
function withPreview(row, unread) {
  const { preview_content: content, preview_kind: kind, ...rest } = row;
  const t = toTicket(rest);
  return { ...t, preview: content ?? '', previewKind: kind ?? null, unread: unread(t) };
}

const memberWebStmt = prepare(
  `SELECT t.*, ${PREVIEW_SQL} FROM tickets t WHERE t.guild_id = ? AND t.user_id = ? AND t.source = 'web' ORDER BY t.last_at DESC, t.id DESC LIMIT ?`
);
const memberTicketStmt = prepare(
  "SELECT * FROM tickets WHERE id = ? AND guild_id = ? AND user_id = ? AND source = 'web'"
);
const memberMsgsStmt = prepare(`
  SELECT m.* FROM ticket_messages m JOIN tickets t ON t.id = m.ticket_id
  WHERE t.id = ? AND t.guild_id = ? AND t.user_id = ? AND t.source = 'web' AND m.id > ?
  ORDER BY m.created_at, m.id
`);
const openWebCountStmt = prepare(
  "SELECT COUNT(*) AS n FROM tickets WHERE guild_id = ? AND user_id = ? AND source = 'web' AND status = 'open'"
);
const earlierTicketsStmt = prepare(
  'SELECT COUNT(*) AS n FROM tickets WHERE guild_id = ? AND user_id = ? AND id <> ?'
);
const countsStmt = prepare(`
  SELECT COUNT(*) AS n_all,
         SUM(CASE WHEN assignee_id = ? THEN 1 ELSE 0 END) AS n_mine,
         SUM(CASE WHEN assignee_id IS NULL THEN 1 ELSE 0 END) AS n_unassigned
  FROM tickets WHERE guild_id = ? AND status = 'open'
`);
// Compare-and-set: the row changes only when it still holds what the caller saw.
const assignFromNoneStmt = prepare('UPDATE tickets SET assignee_id = ? WHERE id = ? AND assignee_id IS NULL');
const assignFromStmt = prepare('UPDATE tickets SET assignee_id = ? WHERE id = ? AND assignee_id = ?');
const waitingStmt = prepare('UPDATE tickets SET waiting_on = ? WHERE id = ?');
const categoryStmt = prepare(
  "UPDATE tickets SET category_id = ?, category_label = ? WHERE id = ? AND source = 'web'"
);
const reopenStmt = prepare(
  "UPDATE tickets SET status = 'open', closed_at = NULL, closed_by = NULL, waiting_on = 'staff', last_at = ? WHERE id = ? AND source = 'web' AND status = 'closed'"
);
const memberSeenStmt = prepare(
  "UPDATE tickets SET member_seen_at = ? WHERE id = ? AND guild_id = ? AND user_id = ? AND source = 'web'"
);

/**
 * Create an open web ticket, waiting on staff. With `maxOpen` the member's open-ticket limit is part of the same
 * step: the count and the insert run in one transaction (on Postgres after a lock that is per member and server),
 * so parallel requests cannot go past it. Without `maxOpen` there is no limit.
 * @param {string} guildId
 * @param {string} userId
 * @param {{ categoryId: string, categoryLabel: string, maxOpen?: number }} o  the category's id and a snapshot of
 *   "emoji name", and the most open web tickets the member may have
 * @returns {Promise<object|null>} the ticket row, or null when the member already has `maxOpen` open
 */
export async function createWebTicket(guildId, userId, { categoryId, categoryLabel, maxOpen } = {}) {
  const now = Date.now();
  const row = await locked(function* (tx) {
    // Postgres runs READ COMMITTED: two transactions would both count 2 of 3 and both insert. The lock makes the
    // second one count only after the first has committed. (SQLite has one connection and runs the body whole.)
    if (config.databaseUrl) {
      yield* boundLockWait(tx);
      yield tx.get('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', `web-ticket:${guildId}:${userId}`);
    }
    if (maxOpen != null) {
      const open = yield tx.get(
        "SELECT COUNT(*) AS n FROM tickets WHERE guild_id = ? AND user_id = ? AND source = 'web' AND status = 'open'",
        guildId,
        userId
      );
      if (Number(open.n) >= maxOpen) return null;
    }
    const id = yield tx.insertId(
      `INSERT INTO tickets (guild_id, user_id, status, created_at, last_at, source, category_id, category_label, waiting_on)
       VALUES (?, ?, 'open', ?, ?, 'web', ?, ?, 'staff')`,
      guildId,
      userId,
      now,
      now,
      String(categoryId ?? ''),
      String(categoryLabel ?? '')
    );
    return yield tx.get('SELECT * FROM tickets WHERE id = ?', id);
  });
  return row ? toTicket(row) : null;
}

/** How many web tickets the member has open in the guild (for the "open tickets per member" limit). */
export async function countOpenWeb(guildId, userId) {
  return Number((await openWebCountStmt.get(guildId, userId))?.n) || 0;
}

/**
 * The member's own web tickets in a guild, newest activity first ("Your tickets" on the member page). DM tickets
 * are not part of it. Each row has `preview`/`previewKind` (the last message) and `unread`: staff wrote after the
 * member last opened it.
 */
export async function memberTickets(guildId, userId, limit = 100) {
  const rows = await memberWebStmt.all(guildId, userId, clampLimit(limit));
  return rows.map((row) => withPreview(row, (t) => t.last_staff_at > t.member_seen_at));
}

/**
 * One of the member's own web tickets: it has to be in this server, be this member's and be a web ticket, and
 * `ticketId` has to be a whole number. Anything else is undefined (the caller answers 404 for all of them).
 * Member-facing code reads tickets only through this, memberTicketMessages, memberTicketFiles and markMemberSeen.
 */
export async function getMemberTicket(guildId, userId, ticketId) {
  if (!isRowId(ticketId)) return undefined;
  return toTicket(await memberTicketStmt.get(ticketId, guildId, userId));
}

/**
 * The messages of one of the member's own web tickets after `afterId`, oldest first. Notes are a different table and
 * never come out here. An id that is not the member's own ticket in this server gives an empty list.
 */
export async function memberTicketMessages(guildId, userId, ticketId, afterId = 0) {
  if (!isRowId(ticketId)) return [];
  const rows = await memberMsgsStmt.all(ticketId, guildId, userId, afterCursor(afterId));
  return rows.map((r) => ({ ...toMsg(r), attachments: safeArr(r.attachments) }));
}

const clampLimit = (n) => Math.min(500, Math.max(1, Math.floor(Number(n)) || 100));

// Where each status tab looks: Open = open and waiting on staff, Waiting = open and waiting on the member,
// Solved = closed. 'active' is both open states together (not a tab: the list of the older clients, which only know
// "open" and "closed"). Anything else is no filter.
const STATUS_SQL = {
  active: "t.status = 'open'",
  open: "t.status = 'open' AND t.waiting_on = 'staff'",
  waiting: "t.status = 'open' AND t.waiting_on = 'member'",
  solved: "t.status = 'closed'",
};

/** Escape the LIKE wildcards (and the escape character itself) so the search text is taken literally. */
const escapeLike = (text) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

// Case-insensitive search folds the letters A to Z and nothing else, on both databases, so a search finds the same
// tickets on SQLite and Postgres. (SQLite's LOWER() is ASCII-only; Postgres's follows the database's locale, which
// differs from server to server, so there it is spelled out.) Other letters, such as Ø or É, match by exact case.
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LOWER = UPPER.toLowerCase();
const fold = (column) =>
  config.databaseUrl ? `translate(${column}, '${UPPER}', '${LOWER}')` : `LOWER(${column})`;
const foldText = (text) => text.replace(/[A-Z]/g, (c) => c.toLowerCase());

// Built statements by SQL text: the filters make a handful of shapes, each worth preparing only once.
const inboxStmts = new Map();
function inboxStmt(text) {
  let stmt = inboxStmts.get(text);
  if (!stmt) inboxStmts.set(text, (stmt = prepare(text)));
  return stmt;
}

/**
 * The inbox: DM and web tickets of a guild in one list, newest activity first.
 * @param {string} guildId
 * @param {object} [o]
 * @param {'mine'|'unassigned'|'all'} [o.view]  'mine' needs `me`; default 'all'
 * @param {string} [o.me]  the viewer's platform user id
 * @param {'open'|'waiting'|'solved'|'active'} [o.status]  the status tabs (see STATUS_SQL); omitted: every status
 * @param {string} [o.category]  a category id (only web tickets have one)
 * @param {string} [o.q]  a ticket number (with or without #), a member id, and, with `searchContent`, text
 * @param {boolean} [o.searchContent]  also search message and note text. Default false, because the text is content:
 *   a viewer who may see the list but not the conversations (View level) must not get an oracle into it
 * @param {number} [o.limit]  1 to 500, default 100
 * @returns {Promise<object[]>} ticket rows with `preview`, `previewKind` and `unread` (newer than staff last saw)
 */
export async function listInbox(
  guildId,
  { view = 'all', me, status, category, q, searchContent = false, limit = 100 } = {}
) {
  const where = ['t.guild_id = ?'];
  const params = [guildId];
  if (view === 'mine') {
    if (!me) return [];
    where.push('t.assignee_id = ?');
    params.push(String(me));
  } else if (view === 'unassigned') {
    where.push('t.assignee_id IS NULL');
  }
  if (STATUS_SQL[status]) where.push(STATUS_SQL[status]);
  if (category) {
    where.push('t.category_id = ?');
    params.push(String(category));
  }
  const text = String(q ?? '')
    .trim()
    .slice(0, 100);
  if (text) {
    const any = [];
    const number = /^#?(\d{1,9})$/.exec(text);
    if (number) {
      any.push('t.id = ?');
      params.push(Number(number[1]));
    }
    any.push('t.user_id = ?');
    params.push(text);
    if (searchContent) {
      const pattern = `%${escapeLike(foldText(text))}%`;
      any.push(
        `EXISTS (SELECT 1 FROM ticket_messages m WHERE m.ticket_id = t.id AND ${fold('m.content')} LIKE ? ESCAPE '\\')`,
        `EXISTS (SELECT 1 FROM ticket_notes n WHERE n.ticket_id = t.id AND ${fold('n.content')} LIKE ? ESCAPE '\\')`
      );
      params.push(pattern, pattern);
    }
    where.push(`(${any.join(' OR ')})`);
  }
  params.push(clampLimit(limit));
  const rows = await inboxStmt(
    `SELECT t.*, ${PREVIEW_SQL} FROM tickets t WHERE ${where.join(' AND ')} ORDER BY t.last_at DESC, t.id DESC LIMIT ?`
  ).all(...params);
  return rows.map((row) => withPreview(row, (t) => t.last_at > t.staff_seen_at));
}

/**
 * How many other tickets (DM and web, any status) this member has in the server: the "2 earlier tickets" of the
 * member card in the inbox. Staff side, by the member's id.
 * @returns {Promise<number>}
 */
export async function countEarlierTickets(guildId, userId, exceptTicketId) {
  const r = await earlierTicketsStmt.get(String(guildId), String(userId), Number(exceptTicketId) || 0);
  return Number(r?.n) || 0;
}

/** How many solved tickets the inbox lists with the open ones when no status tab is picked. */
export const INBOX_SOLVED_LISTED = 25;

/**
 * The numbers beside Mine / Unassigned / All as the web inbox shows them: the tickets the list holds for that view
 * under the status tab picked ('' is the default list: every unsolved ticket and the latest solved ones), so a
 * view that lists a solved ticket does not say 0. (`inboxCounts` is the older count of unsolved tickets only.)
 * @param {string} guildId
 * @param {string | null | undefined} me
 * @param {'open'|'waiting'|'solved'|''} [status]
 * @returns {Promise<{ mine: number, unassigned: number, all: number }>}
 */
export async function inboxListCounts(guildId, me, status = '') {
  const count = async (fragment) => {
    const r = await inboxStmt(
      `SELECT COUNT(*) AS n_all, SUM(CASE WHEN t.assignee_id = ? THEN 1 ELSE 0 END) AS n_mine, SUM(CASE WHEN t.assignee_id IS NULL THEN 1 ELSE 0 END) AS n_unassigned FROM tickets t WHERE t.guild_id = ? AND ${fragment}`
    ).get(me == null ? null : String(me), guildId);
    return {
      mine: Number(r?.n_mine) || 0,
      unassigned: Number(r?.n_unassigned) || 0,
      all: Number(r?.n_all) || 0,
    };
  };
  if (STATUS_SQL[status] && status !== 'active') return count(STATUS_SQL[status]);
  const [active, solved] = await Promise.all([count(STATUS_SQL.active), count(STATUS_SQL.solved)]);
  const listed = (n) => Math.min(n, INBOX_SOLVED_LISTED);
  return {
    mine: active.mine + listed(solved.mine),
    unassigned: active.unassigned + listed(solved.unassigned),
    all: active.all + listed(solved.all),
  };
}

/**
 * The numbers beside Mine / Unassigned / All in the inbox: tickets that are not solved (Open and Waiting on member),
 * so they do not count the closed ones.
 * @returns {Promise<{ mine: number, unassigned: number, all: number }>}
 */
export async function inboxCounts(guildId, me) {
  const r = await countsStmt.get(me == null ? null : String(me), guildId);
  return {
    mine: Number(r?.n_mine) || 0,
    unassigned: Number(r?.n_unassigned) || 0,
    all: Number(r?.n_all) || 0,
  };
}

/**
 * Take a ticket, or hand it back, only if it still has the assignee the caller saw (`expected`, null for nobody).
 * @param {number} id
 * @param {string|null} next  the new assignee's platform user id, or null to unassign
 * @param {string|null} expected  who the caller believes has it now
 * @returns {Promise<boolean>} false when somebody else changed it first (or there is no such ticket)
 */
export async function setAssignee(id, next, expected) {
  const to = next == null ? null : String(next);
  const info =
    expected == null
      ? await assignFromNoneStmt.run(to, id)
      : await assignFromStmt.run(to, id, String(expected));
  return info.changes > 0;
}

/** Who the next move is up to ('staff' | 'member'). */
export async function setWaitingOn(id, side) {
  if (side !== 'staff' && side !== 'member') throw new TypeError("waiting_on must be 'staff' or 'member'");
  await waitingStmt.run(side, id);
}

/**
 * Move a web ticket to another category (last write wins). Not for DM tickets, which have none.
 * @param {number} id
 * @param {{ categoryId: string, categoryLabel: string }} category
 * @returns {Promise<boolean>} false for a DM ticket or no such ticket
 */
export async function setCategory(id, { categoryId, categoryLabel }) {
  const info = await categoryStmt.run(String(categoryId ?? ''), String(categoryLabel ?? ''), id);
  return info.changes > 0;
}

/**
 * Open a solved web ticket again; it goes back to waiting on staff. A closed DM ticket is never reopened (the
 * member would have to open a new one, and the unique index only allows one open DM ticket).
 * @returns {Promise<boolean>} false when it is not a closed web ticket
 */
export async function reopenTicket(id) {
  const info = await reopenStmt.run(Date.now(), id);
  return info.changes > 0;
}

/**
 * The member has opened the ticket now (clears "New reply"). Only their own web ticket in this server counts.
 * @returns {Promise<boolean>} false when it is not that member's web ticket in that server
 */
export async function markMemberSeen(guildId, userId, ticketId) {
  if (!isRowId(ticketId)) return false;
  return (await memberSeenStmt.run(Date.now(), ticketId, guildId, userId)).changes > 0;
}

function safeArr(json) {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
