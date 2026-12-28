// Servers an operator has blocked (dashboard, Servers page): when the bot is added to one, it leaves at
// once. The id and the name are all that is kept, until the server is unblocked.
//
// The column is `server_key`, not `guild_id`, on purpose: a block has to outlive the purge of that very
// server, and every table with a `guild_id` column is purged with it (test/guildTables.test.js).
//
// The keys are also held in memory, so the join listeners can ask without waiting for the database: blocks
// only change through this process, and the set is read before the bots log in (and again once a platform
// is ready). A set that could not be read is empty, so no server is ever left by mistake.
import { prepare, registerPostgresBootstrap } from './driver.js';
import { log } from '../lib/log.js';

registerPostgresBootstrap(`
  CREATE TABLE IF NOT EXISTS blocked_servers (
    server_key TEXT PRIMARY KEY,
    name       TEXT NOT NULL DEFAULT '',
    platform   TEXT NOT NULL,
    blocked_by TEXT NOT NULL DEFAULT '',
    blocked_at BIGINT NOT NULL
  );
`);

const s = {
  add: prepare(
    `INSERT INTO blocked_servers (server_key, name, platform, blocked_by, blocked_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (server_key) DO NOTHING`
  ),
  del: prepare('DELETE FROM blocked_servers WHERE server_key = ?'),
  list: prepare('SELECT * FROM blocked_servers ORDER BY blocked_at DESC, server_key'),
};

let blocked = new Set();
let changes = 0;

/** Read the blocked keys into memory. Never throws: what was known before stays when the read fails. */
export async function loadBlockedServers() {
  try {
    const before = changes;
    const rows = await s.list.all();
    // A block or unblock while the query ran may be missing from its rows: read again.
    if (before !== changes) return loadBlockedServers();
    blocked = new Set(rows.map((r) => r.server_key));
  } catch (err) {
    log.error('blocked-servers', 'could not read the blocked servers, none are treated as new:', err);
  }
  return undefined;
}

export const isBlockedServer = (key) => blocked.has(key);

/**
 * @param {{ key: string, name: string, platform: 'discord'|'fluxer', by?: string }} server
 * @returns {Promise<boolean>} true when this call created the block, false when it was there already
 */
export async function addBlockedServer({ key, name, platform, by = '' }) {
  const created = (await s.add.run(key, name, platform, by, Date.now())).changes > 0;
  changes += 1;
  blocked.add(key);
  return created;
}

/** @returns {Promise<boolean>} true when there was a block */
export async function removeBlockedServer(key) {
  const removed = (await s.del.run(key)).changes > 0;
  changes += 1;
  blocked.delete(key);
  return removed;
}

/** Newest first. */
export async function listBlockedServers() {
  return (await s.list.all()).map((r) => ({
    id: r.server_key,
    name: r.name,
    platform: r.platform,
    blockedAt: Number(r.blocked_at),
  }));
}
