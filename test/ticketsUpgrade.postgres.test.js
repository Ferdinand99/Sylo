// An upgrade of a Postgres database from 5.3 (schema version 85), with open DM tickets and the old unique index:
// the new code boots on it, nothing is lost, the old index goes, a member can have web tickets beside the DM ticket
// and a second open DM ticket is still refused. It runs in a database of its own (created here, dropped after) so
// the old index never meets the other test files, which share the main test database.
import './helpers/isolateSqlite.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const url = process.env.DATABASE_URL;

test(
  'Postgres upgrade from schema version 85 with open DM tickets',
  { skip: !url && 'DATABASE_URL not set (sqlite-only run)' },
  async (t) => {
    const { default: postgres } = await import('postgres');
    const admin = postgres(url);
    const name = `sylo_upgrade_${Date.now()}`;
    const target = new URL(url);
    target.pathname = `/${name}`;
    await admin.unsafe(`CREATE DATABASE ${name}`);
    t.after(async () => {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.end({ timeout: 1 });
    });

    const old = postgres(target.toString());
    try {
      // The ticket tables as 5.3 made them, the old one-open-ticket index, and a migration record at 85.
      await old.unsafe(`
        CREATE TABLE tickets (
          id SERIAL PRIMARY KEY, guild_id TEXT NOT NULL, user_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
          created_at BIGINT NOT NULL, last_at BIGINT NOT NULL, closed_at BIGINT, closed_by TEXT,
          staff_seen_at BIGINT NOT NULL DEFAULT 0
        );
        CREATE INDEX idx_tickets_guild_status ON tickets (guild_id, status, last_at DESC);
        CREATE UNIQUE INDEX idx_tickets_open_user ON tickets (guild_id, user_id) WHERE status = 'open';
        CREATE INDEX idx_tickets_user_open ON tickets (user_id) WHERE status = 'open';
        CREATE TABLE ticket_messages (
          id SERIAL PRIMARY KEY, ticket_id INTEGER NOT NULL, author_id TEXT NOT NULL, author_kind TEXT NOT NULL,
          content TEXT NOT NULL DEFAULT '', attachments TEXT NOT NULL DEFAULT '[]', delivered INTEGER NOT NULL DEFAULT 1,
          created_at BIGINT NOT NULL
        );
        CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now());
        INSERT INTO schema_migrations (version) VALUES (85);
        INSERT INTO tickets (guild_id, user_id, status, created_at, last_at) VALUES
          ('810000000000000001', 'u1', 'open', 100, 200),
          ('810000000000000002', 'u1', 'open', 100, 200);
        INSERT INTO tickets (guild_id, user_id, status, created_at, last_at, closed_at, closed_by) VALUES
          ('810000000000000001', 'u1', 'closed', 10, 20, 30, 'mod');
        INSERT INTO ticket_messages (ticket_id, author_id, author_kind, content, created_at) VALUES (1, 'u1', 'user', 'hello', 150);
      `);
    } finally {
      await old.end({ timeout: 1 });
    }

    const child = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./helpers/pgUpgradeChild.mjs', import.meta.url))],
      {
        env: {
          ...process.env,
          DATABASE_URL: target.toString(),
          DATABASE_PATH: join(mkdtempSync(join(tmpdir(), 'sylo-upgrade-')), 'x.db'),
        },
        encoding: 'utf8',
      }
    );
    const line = child.stdout.split('\n').find((l) => l.startsWith('RESULT '));
    assert.ok(
      line,
      ['the upgrade run printed no result:', child.stdout.slice(-1500), child.stderr.slice(-1500)].join(
        String.fromCharCode(10)
      )
    );
    const r = JSON.parse(line.slice('RESULT '.length));

    assert.deepEqual(
      r.openDm,
      { id: 1, source: 'dm', waitingOn: 'staff', category: '' },
      'the open DM ticket survived as a DM ticket'
    );
    assert.deepEqual(r.messages, ['hello']);
    assert.deepEqual(
      r.keys,
      ['810000000000000001', '810000000000000002'],
      'both servers still have the member\u2019s open DM ticket'
    );
    assert.deepEqual(r.web, ['web', 'web'], 'two web tickets beside the open DM ticket');
    assert.equal(r.joined, false, 'a DM joins the old DM ticket, not a web ticket');
    assert.equal(r.secondDm, '23505', 'a second open DM ticket is still refused');
    assert.deepEqual(r.closed, ['closed:mod']);
    assert.ok(!r.indexes.includes('idx_tickets_open_user'), 'the old index is gone');
    assert.ok(r.indexes.includes('idx_tickets_open_dm_user'));
    assert.ok(
      r.versions.includes(85) && r.versions.some((v) => v >= 86),
      `migrations recorded: ${r.versions}`
    );
  }
);
