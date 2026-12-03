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
import { prepare, registerPostgresBootstrap } from './driver.js';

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

const addNoteStmt = prepare(
  `
  INSERT INTO ticket_notes (ticket_id, guild_id, author_id, content, created_at)
  VALUES (@ticketId, @guildId, @authorId, @content, @now)
`,
  { returningId: true }
);
const getNoteStmt = prepare('SELECT * FROM ticket_notes WHERE id = ?');
const notesStmt = prepare('SELECT * FROM ticket_notes WHERE ticket_id = ? AND id > ? ORDER BY id');

/**
 * Add an internal staff note to a ticket.
 * @param {number} ticketId
 * @param {string} guildId  the ticket's server (a note carries it so a purge finds it)
 * @param {string} authorId  the staff member's platform user id
 * @param {string} content
 * @returns {Promise<{ id: number, ticket_id: number, guild_id: string, author_id: string, content: string, created_at: number }>}
 */
export async function addNote(ticketId, guildId, authorId, content) {
  const info = await addNoteStmt.run({
    ticketId,
    guildId,
    authorId: String(authorId),
    content: String(content),
    now: Date.now(),
  });
  return toNote(await getNoteStmt.get(Number(info.lastInsertRowid)));
}

/** The notes of a ticket in order, only those after afterId when given (the polling and stream refresh). */
export async function notesFor(ticketId, afterId = 0) {
  return (await notesStmt.all(ticketId, Number(afterId) || 0)).map(toNote);
}

// --- images ---------------------------------------------------------------------------------------------------

const addFileStmt = prepare(`
  INSERT INTO ticket_files (id, ticket_id, message_id, guild_id, uploader_id, uploader_kind, mime, bytes, width, height, created_at)
  VALUES (@id, @ticketId, @messageId, @guildId, @uploaderId, @uploaderKind, @mime, @bytes, @width, @height, @now)
`);
const getFileStmt = prepare('SELECT * FROM ticket_files WHERE id = ?');
const filesForStmt = prepare('SELECT * FROM ticket_files WHERE ticket_id = ? ORDER BY created_at, id');
const allFileIdsStmt = prepare('SELECT id FROM ticket_files');
const memberFileIdsStmt = prepare(`
  SELECT id FROM ticket_files
  WHERE guild_id = ? AND ticket_id IN (SELECT id FROM tickets WHERE guild_id = ? AND user_id = ?)
`);

/**
 * Record an image that has been (or is about to be) written to disk (lib/ticketFiles.js putFile).
 * @param {{ id: string, ticketId: number, messageId?: number, guildId: string, uploaderId: string, uploaderKind: 'user'|'staff', mime: 'image/webp'|'image/gif', bytes: number, width: number, height: number }} f
 */
export async function addFileRow(f) {
  if (!FILE_ID_RE.test(String(f.id))) throw new TypeError('addFileRow: not a file id');
  if (!UPLOADER_KINDS.has(f.uploaderKind))
    throw new TypeError('addFileRow: uploader kind must be user or staff');
  if (!FILE_MIMES.has(f.mime)) throw new TypeError('addFileRow: mime must be image/webp or image/gif');
  await addFileStmt.run({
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
  return toFile(await getFileStmt.get(f.id));
}

/** One image's row, or undefined (also for anything that is not a file id: that is never looked up). */
export async function getFile(id) {
  if (!FILE_ID_RE.test(String(id))) return undefined;
  return toFile(await getFileStmt.get(id));
}

/** The images of a ticket, oldest first. */
export async function filesFor(ticketId) {
  return (await filesForStmt.all(ticketId)).map(toFile);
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

// One statement checks the limit and inserts, so two staff saving at once cannot both slip under it.
const addReplyStmt = prepare(
  `
  INSERT INTO ticket_saved_replies (guild_id, title, body, created_by, created_at, updated_at)
  SELECT CAST(@guildId AS TEXT), CAST(@title AS TEXT), CAST(@body AS TEXT), CAST(@createdBy AS TEXT),
         CAST(@now AS BIGINT), CAST(@now AS BIGINT)
  WHERE (SELECT COUNT(*) FROM ticket_saved_replies WHERE guild_id = @guildId) < @max
`,
  { returningId: true }
);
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
 * @param {string} guildId
 * @param {{ title: string, body: string, createdBy: string }} r
 * @returns {Promise<{ ok: true, reply: object } | { ok: false, error: 'limit' }>}
 */
export async function createSavedReply(guildId, { title, body, createdBy }) {
  const info = await addReplyStmt.run({
    guildId,
    title: String(title),
    body: String(body),
    createdBy: String(createdBy ?? ''),
    now: Date.now(),
    max: MAX_SAVED_REPLIES,
  });
  if (!info.changes) return { ok: false, error: 'limit' };
  return { ok: true, reply: await getSavedReply(guildId, Number(info.lastInsertRowid)) };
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
