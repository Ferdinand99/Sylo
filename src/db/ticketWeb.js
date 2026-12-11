// What belongs to web tickets beyond the ticket and its messages (those are in tickets.js):
//
//   ticket_notes          internal staff notes on a ticket: id, ticket_id, guild_id, author_id, content, created_at.
//                         A table of its own, not a kind of ticket_messages, so a note can never come out in the
//                         member's view, a DM transcript, /mydata's text or the iOS app by mistake.
//   ticket_files          the metadata of an image sent in a ticket (the bytes are on disk, lib/ticketFiles.js):
//                         id (32 hex characters), ticket_id, message_id, guild_id, uploader_id, uploader_kind
//                         ('user' | 'staff'), mime, bytes, width, height, created_at
//   ticket_saved_replies  a server's saved replies: id, guild_id, title, body, created_by, created_at, updated_at
//   ticket_web_tokens     the secret in the member page link: one per server (guild_id), 128 random bits (token)
//
// Every table has a guild_id, so purge.js finds them; /forget, /mydata and the retention sweep are there too.
// Schema: SQLite migration 90; on Postgres the bootstrap below makes them (no separate migration is needed, it is
// all CREATE ... IF NOT EXISTS).
import { randomBytes } from 'node:crypto';
import { prepare, registerPostgresBootstrap, transaction } from './driver.js';
import { config } from '../config.js';

registerPostgresBootstrap(`
  CREATE TABLE IF NOT EXISTS ticket_notes (
    id         SERIAL PRIMARY KEY,
    ticket_id  INTEGER NOT NULL,
    guild_id   TEXT NOT NULL,
    author_id  TEXT NOT NULL,
    content    TEXT NOT NULL,
    created_at BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ticket_notes_ticket ON ticket_notes (ticket_id, id);

  CREATE TABLE IF NOT EXISTS ticket_files (
    id            TEXT PRIMARY KEY,
    ticket_id     INTEGER NOT NULL,
    message_id    INTEGER NOT NULL DEFAULT 0,
    guild_id      TEXT NOT NULL,
    uploader_id   TEXT NOT NULL DEFAULT '',
    uploader_kind TEXT NOT NULL,
    mime          TEXT NOT NULL,
    bytes         INTEGER NOT NULL,
    width         INTEGER NOT NULL,
    height        INTEGER NOT NULL,
    created_at    BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ticket_files_ticket ON ticket_files (ticket_id);
  CREATE INDEX IF NOT EXISTS idx_ticket_files_guild ON ticket_files (guild_id);

  CREATE TABLE IF NOT EXISTS ticket_saved_replies (
    id         SERIAL PRIMARY KEY,
    guild_id   TEXT NOT NULL,
    title      TEXT NOT NULL,
    body       TEXT NOT NULL,
    created_by TEXT NOT NULL DEFAULT '',
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ticket_saved_replies_guild ON ticket_saved_replies (guild_id, id);

  CREATE TABLE IF NOT EXISTS ticket_web_tokens (
    guild_id   TEXT PRIMARY KEY,
    token      TEXT NOT NULL UNIQUE,
    created_at BIGINT NOT NULL
  );
`);

const FILE_ID_RE = /^[0-9a-f]{32}$/;

/** The largest value of an INTEGER column on Postgres, so the largest id a ticket, message or note gets. */
export const ROW_ID_MAX = 2_147_483_647;
/**
 * Is this a row id: a whole number from 1 to 2147483647? Anything else (a string, NaN, a fraction, or a number past
 * int32 that Postgres would answer with error 22003) is "no such row", on SQLite and on Postgres alike.
 */
export const isRowId = (n) => Number.isInteger(n) && n >= 1 && n <= ROW_ID_MAX;
/** A `?after=` value as a number a query can take: 0 for anything that is not a positive whole number, never past int32. */
export const afterCursor = (n) => {
  const v = Number(n);
  if (v === Infinity) return ROW_ID_MAX;
  return Number.isInteger(v) && v > 0 ? Math.min(v, ROW_ID_MAX) : 0;
};

/** The shape of a link token (128 random bits as hex). Anything else is not looked up. */
export const TOKEN_RE = /^[0-9a-f]{32}$/;
const FILE_MIMES = new Set(['image/webp', 'image/gif']);
const UPLOADER_KINDS = new Set(['user', 'staff']);
/** Most saved replies a server may keep. */
export const MAX_SAVED_REPLIES = 50;

const toNote = (row) => (row ? { ...row, created_at: Number(row.created_at) } : row);
const toFile = (row) => (row ? { ...row, created_at: Number(row.created_at) } : row);
const toReply = (row) =>
  row ? { ...row, created_at: Number(row.created_at), updated_at: Number(row.updated_at) } : row;

// --- internal notes -------------------------------------------------------------------------------------------

// The note's server comes from the ticket row itself, and the caller's server has to be the same one: a note can
// never be stored under a different server than its ticket (purge and /mydata find notes through both).
const addNoteStmt = prepare(
  `
  INSERT INTO ticket_notes (ticket_id, guild_id, author_id, content, created_at)
  SELECT t.id, t.guild_id, CAST(@authorId AS TEXT), CAST(@content AS TEXT), CAST(@now AS BIGINT)
  FROM tickets t WHERE t.id = @ticketId AND t.guild_id = @guildId
`,
  { returningId: true }
);
const getNoteStmt = prepare('SELECT * FROM ticket_notes WHERE id = ?');
const notesStmt = prepare(
  'SELECT * FROM ticket_notes WHERE ticket_id = ? AND guild_id = ? AND id > ? ORDER BY id'
);

/**
 * Add an internal staff note to a ticket.
 * @param {number} ticketId
 * @param {string} guildId  the server the caller found the ticket in; it has to be the ticket's own server
 * @param {string} authorId  the staff member's platform user id
 * @param {string} content
 * @returns {Promise<{ id: number, ticket_id: number, guild_id: string, author_id: string, content: string, created_at: number } | null>}
 *   null when there is no such ticket in that server
 */
export async function addNote(ticketId, guildId, authorId, content) {
  const info = await addNoteStmt.run({
    ticketId,
    guildId,
    authorId: String(authorId),
    content: String(content),
    now: Date.now(),
  });
  if (!info.changes) return null;
  return toNote(await getNoteStmt.get(Number(info.lastInsertRowid)));
}

/**
 * The notes of a ticket in a server, in order, only those after afterId when given (the polling and stream refresh).
 * Staff and internal code only. The server is required, like in filesFor: notes are the one thing that must never
 * come out for a ticket of another server.
 */
export async function notesFor(ticketId, guildId, afterId = 0) {
  if (typeof guildId !== 'string') throw new TypeError('notesFor: the server is required');
  if (!isRowId(ticketId)) return [];
  return (await notesStmt.all(ticketId, guildId, afterCursor(afterId))).map(toNote);
}

// --- images ---------------------------------------------------------------------------------------------------

// Like the notes: the server is taken from the ticket row, and has to match the caller's.
const addFileStmt = prepare(`
  INSERT INTO ticket_files (id, ticket_id, message_id, guild_id, uploader_id, uploader_kind, mime, bytes, width, height, created_at)
  SELECT CAST(@id AS TEXT), t.id, CAST(@messageId AS INTEGER), t.guild_id, CAST(@uploaderId AS TEXT), CAST(@uploaderKind AS TEXT),
         CAST(@mime AS TEXT), CAST(@bytes AS INTEGER), CAST(@width AS INTEGER), CAST(@height AS INTEGER), CAST(@now AS BIGINT)
  FROM tickets t WHERE t.id = @ticketId AND t.guild_id = @guildId
`);
const getFileStmt = prepare('SELECT * FROM ticket_files WHERE id = ? AND ticket_id = ? AND guild_id = ?');
const filesForStmt = prepare(
  'SELECT * FROM ticket_files WHERE ticket_id = ? AND guild_id = ? ORDER BY created_at, id'
);
const memberFilesStmt = prepare(`
  SELECT f.* FROM ticket_files f JOIN tickets t ON t.id = f.ticket_id
  WHERE t.id = ? AND t.guild_id = ? AND t.user_id = ? AND t.source = 'web' AND f.guild_id = t.guild_id
  ORDER BY f.created_at, f.id
`);
const allFileIdsStmt = prepare('SELECT id FROM ticket_files');
const memberFileIdsStmt = prepare(`
  SELECT id FROM ticket_files
  WHERE guild_id = ? AND ticket_id IN (SELECT id FROM tickets WHERE guild_id = ? AND user_id = ?)
`);

/**
 * Record an image that has been (or is about to be) written to disk (lib/ticketFiles.js putFile). The row takes its
 * server from the ticket, and `guildId` has to be that server.
 * @param {{ id: string, ticketId: number, messageId?: number, guildId: string, uploaderId: string, uploaderKind: 'user'|'staff', mime: 'image/webp'|'image/gif', bytes: number, width: number, height: number }} f
 * @returns {Promise<object|null>} the row, or null when there is no such ticket in that server (the caller then
 *   deletes the file it wrote)
 */
export async function addFileRow(f) {
  if (!FILE_ID_RE.test(String(f.id))) throw new TypeError('addFileRow: not a file id');
  if (!UPLOADER_KINDS.has(f.uploaderKind))
    throw new TypeError('addFileRow: uploader kind must be user or staff');
  if (!FILE_MIMES.has(f.mime)) throw new TypeError('addFileRow: mime must be image/webp or image/gif');
  const info = await addFileStmt.run({
    id: f.id,
    ticketId: f.ticketId,
    messageId: f.messageId ?? 0,
    guildId: f.guildId,
    uploaderId: String(f.uploaderId ?? ''),
    uploaderKind: f.uploaderKind,
    mime: f.mime,
    bytes: Math.floor(f.bytes),
    width: Math.floor(f.width),
    height: Math.floor(f.height),
    now: Date.now(),
  });
  if (!info.changes) return null;
  return toFile(await getFileStmt.get(f.id, f.ticketId, f.guildId));
}

/**
 * One image's row, looked up by server, ticket and file id together: a file id from another ticket or another
 * server is undefined, whoever asks. (There is no lookup by file id alone.) Staff routes pass the server in the
 * address and the ticket they have checked; member routes pass the member's own ticket from getMemberTicket.
 */
export async function getTicketFile(guildId, ticketId, fileId) {
  if (!FILE_ID_RE.test(String(fileId)) || !isRowId(ticketId)) return undefined;
  return toFile(await getFileStmt.get(fileId, ticketId, guildId));
}

/** The images of a ticket in a server, oldest first. Staff and internal code; members use memberTicketFiles. */
export async function filesFor(ticketId, guildId) {
  if (typeof guildId !== 'string') throw new TypeError('filesFor: the server is required');
  return (await filesForStmt.all(ticketId, guildId)).map(toFile);
}

/** The images of one of the member's own web tickets (empty for any other ticket). */
export async function memberTicketFiles(guildId, userId, ticketId) {
  if (!isRowId(ticketId)) return [];
  return (await memberFilesStmt.all(ticketId, guildId, userId)).map(toFile);
}

const CHUNK = 500;

/** The file ids of a set of tickets (to delete the files on disk when the tickets go). */
export async function fileIdsForTickets(ticketIds) {
  const list = [...new Set((ticketIds ?? []).filter((n) => Number.isInteger(n)))];
  const out = [];
  for (let i = 0; i < list.length; i += CHUNK) {
    const part = list.slice(i, i + CHUNK);
    const rows = await prepare(
      `SELECT id FROM ticket_files WHERE ticket_id IN (${part.map(() => '?').join(', ')})`
    ).all(...part);
    for (const r of rows) out.push(r.id);
  }
  return out;
}

/** Every file id that has a row: what the sweep of orphaned files on disk compares against. */
export async function allFileIds() {
  return (await allFileIdsStmt.all()).map((r) => r.id);
}

/** The ids of the images in a member's own tickets (/forget deletes the files after the rows). */
export async function memberFileIds(guildId, userId) {
  return (await memberFileIdsStmt.all(guildId, guildId, userId)).map((r) => r.id);
}

const delNotesOfTicket = prepare('DELETE FROM ticket_notes WHERE ticket_id = ?');
const delFilesOfTicket = prepare('DELETE FROM ticket_files WHERE ticket_id = ?');
const delOrphanNotes = prepare('DELETE FROM ticket_notes WHERE ticket_id NOT IN (SELECT id FROM tickets)');
const delOrphanFiles = prepare('DELETE FROM ticket_files WHERE ticket_id NOT IN (SELECT id FROM tickets)');

/** Delete a ticket's notes and image rows (the ticket and its messages are deleted by the caller). */
export async function deleteTicketExtras(ticketId) {
  const notes = (await delNotesOfTicket.run(ticketId)).changes;
  const files = (await delFilesOfTicket.run(ticketId)).changes;
  return { notes, files };
}

/**
 * Delete notes and image rows whose ticket is gone: nothing could ever find them again. (Rows whose *file* is
 * missing are kept on purpose, see lib/ticketFiles.js.)
 */
export async function deleteOrphanRows() {
  const notes = (await delOrphanNotes.run()).changes;
  const files = (await delOrphanFiles.run()).changes;
  return { notes, files };
}

// --- saved replies --------------------------------------------------------------------------------------------

const repliesStmt = prepare('SELECT * FROM ticket_saved_replies WHERE guild_id = ? ORDER BY id');
const replyStmt = prepare('SELECT * FROM ticket_saved_replies WHERE guild_id = ? AND id = ?');
const updateReplyStmt = prepare(
  'UPDATE ticket_saved_replies SET title = ?, body = ?, updated_at = ? WHERE guild_id = ? AND id = ?'
);
const deleteReplyStmt = prepare('DELETE FROM ticket_saved_replies WHERE guild_id = ? AND id = ?');

/** A server's saved replies, oldest first. */
export async function listSavedReplies(guildId) {
  return (await repliesStmt.all(guildId)).map(toReply);
}

/** One saved reply of a server, or undefined (another server's id is not found). */
export async function getSavedReply(guildId, id) {
  return toReply(await replyStmt.get(guildId, id));
}

/**
 * Save a reply, unless the server already has MAX_SAVED_REPLIES. The count and the insert run in one transaction (on
 * Postgres after a lock per server), so parallel saves cannot go past the limit.
 * @param {string} guildId
 * @param {{ title: string, body: string, createdBy: string }} r
 * @returns {Promise<{ ok: true, reply: object } | { ok: false, error: 'limit' }>}
 */
export async function createSavedReply(guildId, { title, body, createdBy }) {
  const now = Date.now();
  const id = await transaction(function* (tx) {
    // READ COMMITTED: without the lock two transactions would both count 49 and both insert.
    if (config.databaseUrl) {
      yield tx.get('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', `ticket-replies:${guildId}`);
    }
    const have = yield tx.get('SELECT COUNT(*) AS n FROM ticket_saved_replies WHERE guild_id = ?', guildId);
    if (Number(have.n) >= MAX_SAVED_REPLIES) return null;
    return yield tx.insertId(
      `INSERT INTO ticket_saved_replies (guild_id, title, body, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      guildId,
      String(title),
      String(body),
      String(createdBy ?? ''),
      now,
      now
    );
  });
  if (id == null) return { ok: false, error: 'limit' };
  return { ok: true, reply: await getSavedReply(guildId, id) };
}

/** @returns {Promise<boolean>} false when the server has no such saved reply */
export async function updateSavedReply(guildId, id, { title, body }) {
  return (await updateReplyStmt.run(String(title), String(body), Date.now(), guildId, id)).changes > 0;
}

/** @returns {Promise<boolean>} false when the server has no such saved reply */
export async function deleteSavedReply(guildId, id) {
  return (await deleteReplyStmt.run(guildId, id)).changes > 0;
}

/** The same functions as one object, for callers that read better as savedReplies.create(...). */
export const savedReplies = {
  list: listSavedReplies,
  get: getSavedReply,
  create: createSavedReply,
  update: updateSavedReply,
  remove: deleteSavedReply,
};

// --- the link to the member page ------------------------------------------------------------------------------

const tokenOfStmt = prepare('SELECT token FROM ticket_web_tokens WHERE guild_id = ?');
const guildOfStmt = prepare('SELECT guild_id FROM ticket_web_tokens WHERE token = ?');
const insertTokenStmt = prepare(
  'INSERT INTO ticket_web_tokens (guild_id, token, created_at) VALUES (?, ?, ?) ON CONFLICT (guild_id) DO NOTHING'
);
const rotateTokenStmt = prepare(
  `INSERT INTO ticket_web_tokens (guild_id, token, created_at) VALUES (?, ?, ?)
   ON CONFLICT (guild_id) DO UPDATE SET token = excluded.token, created_at = excluded.created_at`
);

const newToken = () => randomBytes(16).toString('hex');

/**
 * The server's link token, made the first time it is asked for. Two first calls at once end up with the same one
 * (the second insert does nothing and both read what is stored).
 */
export async function tokenFor(guildId) {
  const have = await tokenOfStmt.get(guildId);
  if (have) return have.token;
  await insertTokenStmt.run(guildId, newToken(), Date.now());
  return (await tokenOfStmt.get(guildId)).token;
}

/** A new token for the server; the old link stops working at once. Returns the new token. */
export async function rotateToken(guildId) {
  const token = newToken();
  await rotateTokenStmt.run(guildId, token, Date.now());
  return token;
}

/** The server a link token belongs to, or null (unknown token, or not even the shape of one). */
export async function guildForToken(token) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
  return (await guildOfStmt.get(token))?.guild_id ?? null;
}
