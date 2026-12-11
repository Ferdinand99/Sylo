// The 5.4 upgrade path for Applications, in the order the 5.4 branches land: a database at migration 85 (what
// 5.3 ran), then 86 (the Live role opt-outs), then 87 (the panels table and the move of the one panel of older
// versions into panel 1) and 88 (the discussion thread id on a submission). Booted as the bot boots
// (helpers/bootDb.mjs), on SQLite and on Postgres, from 85 and from 86: the panel is moved once, a server
// without a panel gets none, the submissions are kept, and the schema ends up as a fresh install's.
import './helpers/isolateSqlite.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { MIGRATIONS } from '../src/db/index.js';

const BOOT = fileURLToPath(new URL('./helpers/bootDb.mjs', import.meta.url));
const RELEASE_5_3 = 85;
const LIVE_ROLE = 86;
const PANELS = 87;
const CHAT_THREAD = 88;
const url = process.env.DATABASE_URL;
const ID = (n) => String(400000000000000000n + BigInt(n));

function boot(env) {
  const run = spawnSync(process.execPath, [BOOT], {
    env: { ...process.env, DATABASE_URL: '', ...env },
    encoding: 'utf8',
    timeout: 120_000,
  });
  assert.equal(run.status, 0, `the database did not boot:\n${run.stderr}\n${run.stdout}`.slice(0, 4000));
}

test('the migrations are numbered as the 5.4 branches land: 86 live role, 87 panels, 88 discussion thread', () => {
  assert.ok(MIGRATIONS.length >= CHAT_THREAD);
  assert.match(String(MIGRATIONS[LIVE_ROLE - 1]), /live_role_optouts/);
  assert.match(String(MIGRATIONS[PANELS - 1]), /CREATE TABLE IF NOT EXISTS applications_panels/);
  assert.match(String(MIGRATIONS[CHAT_THREAD - 1]), /chat_thread_id/);
});

// --- SQLite ---------------------------------------------------------------------------------------------------

function seedSqlite(db) {
  const put = db.prepare(
    'INSERT INTO guild_modules (guild_id, module_id, enabled, config, updated_at) VALUES (?, ?, 1, ?, ?)'
  );
  put.run(
    'g-panel',
    'applications',
    JSON.stringify({ retentionDays: 90, panelChannelId: ID(1), panelMessageId: ID(2), panelText: 'Apply!' }),
    111
  );
  put.run('g-none', 'applications', JSON.stringify({ retentionDays: 90 }), 222);
  db.prepare(
    `INSERT INTO applications_submissions (guild_id, form_id, form_name, user_id, status, source, questions, answers, history, created_at, updated_at)
     VALUES ('g-panel', 1, 'Staff', 'u1', 'pending', 'dm', '[]', '{"q":"a"}', '[]', 5, 5)`
  ).run();
}

function sqliteSchema(file) {
  const db = new Database(file, { readonly: true });
  const shape = {};
  for (const o of db
    .prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()) {
    shape[`${o.type} ${o.name}`] =
      o.type === 'table'
        ? db
            .prepare(`PRAGMA table_info(${o.name})`)
            .all()
            .map((c) => `${c.name} ${c.type} ${c.notnull} ${c.dflt_value} ${c.pk}`)
            .sort()
        : true;
  }
  const version = db.pragma('user_version', { simple: true });
  db.close();
  return { shape, version };
}

for (const from of [RELEASE_5_3, LIVE_ROLE]) {
  test(`SQLite: a database at migration ${from} boots, moves the one panel into panel 1 and adds the thread column`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'sylo-apps-upgrade-'));
    try {
      const old = join(dir, 'old.db');
      const db = new Database(old);
      for (let v = 0; v < from; v += 1) db.transaction(() => MIGRATIONS[v](db))();
      db.pragma(`user_version = ${from}`);
      assert.equal(
        db.prepare("SELECT name FROM sqlite_master WHERE name = 'applications_panels'").get(),
        undefined,
        'no panels table yet'
      );
      seedSqlite(db);
      db.close();

      boot({ DATABASE_PATH: old });
      const fresh = join(dir, 'fresh.db');
      boot({ DATABASE_PATH: fresh });

      const after = new Database(old, { readonly: true });
      const panels = after
        .prepare(
          'SELECT guild_id, title, description, channel_id, message_id, message_channel_id, form_ids FROM applications_panels'
        )
        .all();
      const sub = after
        .prepare('SELECT form_name, answers, chat_thread_id FROM applications_submissions')
        .get();
      const optouts = after.prepare("SELECT name FROM sqlite_master WHERE name = 'live_role_optouts'").get();
      after.close();
      assert.deepEqual(
        panels.map((p) => ({ ...p })),
        [
          {
            guild_id: 'g-panel',
            title: '',
            description: 'Apply!',
            channel_id: ID(1),
            message_id: ID(2),
            message_channel_id: ID(1),
            form_ids: '[]',
          },
        ],
        'panel 1 for the server that had a panel, none for the server that had none'
      );
      assert.deepEqual({ ...sub }, { form_name: 'Staff', answers: '{"q":"a"}', chat_thread_id: null });
      assert.ok(optouts, 'the live role table of 86 is there');
      const upgraded = sqliteSchema(old);
      assert.equal(upgraded.version, MIGRATIONS.length);
      assert.deepEqual(upgraded.shape, sqliteSchema(fresh).shape, 'the schema of a fresh install');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

// --- Postgres -------------------------------------------------------------------------------------------------

test(
  'Postgres: a database at migration 85, and one at 86, boot and run 87 (the panel move) and 88',
  { skip: !url && 'DATABASE_URL not set (sqlite-only run)' },
  async (t) => {
    const postgres = (await import('postgres')).default;
    const admin = postgres(url);
    const urlFor = (db) => {
      const u = new URL(url);
      u.pathname = `/${db}`;
      return u.toString();
    };
    const made = [];
    const create = async (suffix) => {
      const db = `sylo_apps_upgrade_${suffix}_${process.pid}_${Date.now()}`;
      await admin.unsafe(`CREATE DATABASE "${db}"`);
      made.push(db);
      return db;
    };
    t.after(async () => {
      for (const db of made) await admin.unsafe(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`);
      await admin.end({ timeout: 1 });
    });
    const sqliteFile = join(mkdtempSync(join(tmpdir(), 'sylo-apps-upgrade-pg-')), 'x.db');
    const pgBoot = (db) => boot({ DATABASE_URL: urlFor(db), DATABASE_PATH: sqliteFile });

    const freshDb = await create('fresh');
    pgBoot(freshDb);
    const fresh = postgres(urlFor(freshDb));
    const [{ stamp }] = await fresh`SELECT MAX(version) AS stamp FROM schema_migrations`;
    assert.equal(Number(stamp), MIGRATIONS.length, 'a new database is stamped at the newest migration');
    const freshColumns = Array.from(
      await fresh`SELECT table_name, column_name, data_type FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name IN ('applications_panels', 'applications_submissions', 'live_role_optouts')
        ORDER BY table_name, column_name`
    );
    await fresh.end({ timeout: 1 });

    for (const from of [RELEASE_5_3, LIVE_ROLE]) {
      const oldDb = await create(`from${from}`);
      pgBoot(oldDb);
      const old = postgres(urlFor(oldDb));
      try {
        // Back to the shape at `from`: the panels table and the thread column gone (and the live role table
        // too, at 85), the panel in the module's settings, and the record of migrations at `from`.
        await old.unsafe(`
          DROP TABLE IF EXISTS applications_panels;
          ALTER TABLE applications_submissions DROP COLUMN IF EXISTS chat_thread_id;
          ${from < LIVE_ROLE ? 'DROP TABLE IF EXISTS live_role_optouts;' : ''}
          DELETE FROM schema_migrations;
          INSERT INTO schema_migrations (version) VALUES (${from});
          INSERT INTO guild_modules (guild_id, module_id, enabled, config, updated_at) VALUES
            ('g-panel', 'applications', 1, '{"retentionDays":90,"panelChannelId":"${ID(1)}","panelMessageId":"${ID(2)}","panelText":" Apply! "}', 111),
            ('g-none', 'applications', 1, '{"retentionDays":90}', 222);
          INSERT INTO applications_submissions (guild_id, form_id, form_name, user_id, created_at, updated_at)
            VALUES ('g-panel', 1, 'Staff', 'u1', 5, 5);
        `);
        pgBoot(oldDb);
        const panels =
          await old`SELECT guild_id, description, channel_id, message_id, message_channel_id, form_ids
          FROM applications_panels ORDER BY guild_id`;
        assert.deepEqual(
          Array.from(panels, (p) => ({ ...p })),
          [
            {
              guild_id: 'g-panel',
              description: 'Apply!',
              channel_id: ID(1),
              message_id: ID(2),
              message_channel_id: ID(1),
              form_ids: '[]',
            },
          ],
          `from ${from}: panel 1 for the server that had one, none for the other`
        );
        const subs = await old`SELECT form_name, chat_thread_id FROM applications_submissions`;
        assert.deepEqual(
          Array.from(subs, (s) => ({ ...s })),
          [{ form_name: 'Staff', chat_thread_id: null }]
        );
        const versions = Array.from(
          await old`SELECT version FROM schema_migrations WHERE version > ${from} ORDER BY version`,
          (r) => Number(r.version)
        );
        assert.ok(versions.includes(PANELS), `from ${from}: the panel move (87) ran and was recorded`);
        const columns = Array.from(
          await old`SELECT table_name, column_name, data_type FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name IN ('applications_panels', 'applications_submissions', 'live_role_optouts')
            ORDER BY table_name, column_name`
        );
        assert.deepEqual(columns, freshColumns, `from ${from}: the columns of a fresh install`);

        // A second boot changes nothing.
        pgBoot(oldDb);
        const [{ n }] = await old`SELECT COUNT(*) AS n FROM applications_panels`;
        assert.equal(Number(n), 1);
      } finally {
        await old.end({ timeout: 1 });
      }
    }
  }
);
