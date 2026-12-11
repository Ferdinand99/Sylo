// The web-ticket schema changes (SQLite migrations that add the tickets columns and the four ticket tables), proven
// on a database that was at the version before them and holds an open DM ticket.
import './helpers/tmpDb.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { MIGRATIONS } from '../src/db/index.js';

const columns = (d, table) =>
  d
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((c) => c.name);
const hasTable = (d, t) =>
  d.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t) != null;
const indexes = (d) =>
  Object.fromEntries(
    d
      .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'tickets'")
      .all()
      .map((r) => [r.name, r.sql])
  );

/** The 0-based position of the migration that adds tickets.source (found by replaying, so renumbering is harmless). */
function sourceMigrationIndex() {
  const d = new Database(':memory:');
  for (let i = 0; i < MIGRATIONS.length; i += 1) {
    MIGRATIONS[i](d);
    if (columns(d, 'tickets').includes('source')) return i;
  }
  throw new Error('no migration adds tickets.source');
}

/** A database brought to just before the web-ticket migrations, with an open DM ticket and a closed one. */
function seededBefore(index) {
  const d = new Database(':memory:');
  for (let i = 0; i < index; i += 1) MIGRATIONS[i](d);
  assert.equal(columns(d, 'tickets').includes('source'), false);
  const t = d
    .prepare('INSERT INTO tickets (guild_id, user_id, status, created_at, last_at) VALUES (?,?,?,?,?)')
    .run('g1', 'u1', 'open', 100, 200);
  d.prepare(
    'INSERT INTO ticket_messages (ticket_id, author_id, author_kind, content, created_at) VALUES (?,?,?,?,?)'
  ).run(t.lastInsertRowid, 'u1', 'user', 'hello', 150);
  d.prepare(
    'INSERT INTO tickets (guild_id, user_id, status, created_at, last_at, closed_at, closed_by) VALUES (?,?,?,?,?,?,?)'
  ).run('g1', 'u1', 'closed', 10, 20, 30, 'mod');
  return { d, openId: Number(t.lastInsertRowid) };
}

test('an upgraded database keeps its DM tickets, now marked as DM and waiting on staff', () => {
  const at = sourceMigrationIndex();
  const { d, openId } = seededBefore(at);
  for (let i = at; i < MIGRATIONS.length; i += 1) MIGRATIONS[i](d);

  const open = d.prepare('SELECT * FROM tickets WHERE id = ?').get(openId);
  assert.equal(open.status, 'open');
  assert.equal(open.user_id, 'u1');
  assert.equal(open.last_at, 200);
  assert.equal(open.source, 'dm');
  assert.equal(open.category_id, '');
  assert.equal(open.category_label, '');
  assert.equal(open.assignee_id, null);
  assert.equal(open.waiting_on, 'staff');
  assert.equal(open.last_staff_at, 0);
  assert.equal(open.member_seen_at, 0);
  assert.equal(d.prepare('SELECT COUNT(*) AS n FROM tickets').get().n, 2);
  assert.equal(d.prepare('SELECT COUNT(*) AS n FROM ticket_messages WHERE ticket_id = ?').get(openId).n, 1);
  const closed = d.prepare("SELECT * FROM tickets WHERE status = 'closed'").get();
  assert.equal(closed.closed_by, 'mod');
  assert.equal(closed.source, 'dm');
});

test('the one-open-ticket index now covers DM tickets only', () => {
  const at = sourceMigrationIndex();
  const { d } = seededBefore(at);
  for (let i = at; i < MIGRATIONS.length; i += 1) MIGRATIONS[i](d);

  const idx = indexes(d);
  assert.equal('idx_tickets_open_user' in idx, false, 'the old index is gone');
  assert.match(idx.idx_tickets_open_dm_user, /UNIQUE/);
  assert.match(idx.idx_tickets_open_dm_user, /source\s*=\s*'dm'/);
  assert.ok(idx.idx_tickets_member, 'member index');
  assert.ok(idx.idx_tickets_assignee, 'assignee index');

  const ins = d.prepare(
    "INSERT INTO tickets (guild_id, user_id, status, created_at, last_at, source) VALUES ('g1', 'u1', 'open', 1, 1, ?)"
  );
  assert.throws(() => ins.run('dm'), /unique/i, 'the member already has an open DM ticket');
  ins.run('web');
  ins.run('web');
  assert.equal(d.prepare("SELECT COUNT(*) AS n FROM tickets WHERE source = 'web'").get().n, 2);
  assert.equal(
    d.prepare("SELECT COUNT(*) AS n FROM tickets WHERE status = 'open' AND source = 'dm'").get().n,
    1
  );
});

test('the four new tables exist, with what they key on', () => {
  const d = new Database(':memory:');
  for (const m of MIGRATIONS) m(d);
  for (const t of ['ticket_notes', 'ticket_files', 'ticket_saved_replies', 'ticket_web_tokens']) {
    assert.ok(hasTable(d, t), t);
    assert.ok(columns(d, t).includes('guild_id'), `${t} has guild_id (GUILD_TABLES)`);
  }
  assert.deepEqual(columns(d, 'ticket_notes'), [
    'id',
    'ticket_id',
    'guild_id',
    'author_id',
    'content',
    'created_at',
  ]);
  assert.deepEqual(columns(d, 'ticket_files'), [
    'id',
    'ticket_id',
    'message_id',
    'guild_id',
    'uploader_id',
    'uploader_kind',
    'mime',
    'bytes',
    'width',
    'height',
    'created_at',
  ]);
  assert.deepEqual(columns(d, 'ticket_saved_replies'), [
    'id',
    'guild_id',
    'title',
    'body',
    'created_by',
    'created_at',
    'updated_at',
  ]);
  assert.deepEqual(columns(d, 'ticket_web_tokens'), ['guild_id', 'token', 'created_at']);

  // The token is unique on its own, not only per server.
  d.prepare('INSERT INTO ticket_web_tokens (guild_id, token, created_at) VALUES (?,?,?)').run('g1', 't1', 1);
  assert.throws(
    () =>
      d
        .prepare('INSERT INTO ticket_web_tokens (guild_id, token, created_at) VALUES (?,?,?)')
        .run('g2', 't1', 1),
    /unique/i
  );
  assert.throws(
    () =>
      d
        .prepare('INSERT INTO ticket_web_tokens (guild_id, token, created_at) VALUES (?,?,?)')
        .run('g1', 't2', 1),
    /unique|primary/i
  );
});

// The route a deployed 5.3 takes: schema version 85, then every migration of 5.4 in the order they are listed
// (other 5.4 features add theirs between 85 and the ticket ones).
test('an upgrade from schema version 85 keeps an open DM ticket and its messages through every later migration', () => {
  assert.ok(MIGRATIONS.length > 85);
  const d = new Database(':memory:');
  for (const m of MIGRATIONS.slice(0, 85)) m(d);
  assert.equal(columns(d, 'tickets').includes('source'), false, 'version 85 has no web tickets');
  const t = d
    .prepare('INSERT INTO tickets (guild_id, user_id, status, created_at, last_at) VALUES (?,?,?,?,?)')
    .run('g1', 'u1', 'open', 100, 200);
  d.prepare(
    'INSERT INTO ticket_messages (ticket_id, author_id, author_kind, content, created_at) VALUES (?,?,?,?,?)'
  ).run(t.lastInsertRowid, 'u1', 'user', 'hello', 150);

  for (const m of MIGRATIONS.slice(85)) m(d);

  const row = d.prepare('SELECT * FROM tickets WHERE id = ?').get(t.lastInsertRowid);
  assert.equal(row.status, 'open');
  assert.equal(row.source, 'dm');
  assert.equal(row.waiting_on, 'staff');
  assert.equal(
    d.prepare('SELECT content FROM ticket_messages WHERE ticket_id = ?').get(row.id).content,
    'hello'
  );
  // Still one open DM ticket per member, and room for web tickets beside it.
  const ins = d.prepare(
    "INSERT INTO tickets (guild_id, user_id, status, created_at, last_at, source) VALUES ('g1', 'u1', 'open', 1, 1, ?)"
  );
  assert.throws(() => ins.run('dm'), /unique/i);
  ins.run('web');
  for (const table of ['ticket_notes', 'ticket_files', 'ticket_saved_replies', 'ticket_web_tokens']) {
    assert.ok(hasTable(d, table), table);
  }
});
