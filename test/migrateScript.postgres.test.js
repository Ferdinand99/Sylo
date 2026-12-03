// End to end: a SQLite file with rows in every table is moved to an empty Postgres database by
// scripts/migrate-sqlite-to-postgres.js (the real script, in its own process), and every table must arrive
// with the same number of rows. This is what a self-hoster runs when they switch to Postgres, so a table the
// script cannot move (a TEXT id, a db file it never loaded) fails here instead of on their server.
//
// The target is a database of its own: the script refuses a target that already has rows, and the CI
// database is shared with every other test file.
import './helpers/isolateSqlite.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const url = process.env.DATABASE_URL;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROWS = 2; // two rows per table: a sequence reset has to land past the second one

/** Tables in the order their foreign keys need them (parents first). */
function tablesInOrder(db) {
  const names = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((r) => r.name)
    .sort();
  const out = [];
  const visit = (t, seen = []) => {
    if (out.includes(t) || seen.includes(t)) return;
    for (const fk of db.prepare(`PRAGMA foreign_key_list(${t})`).all()) {
      if (fk.table !== t && names.includes(fk.table)) visit(fk.table, [...seen, t]);
    }
    out.push(t);
  };
  names.forEach((t) => visit(t));
  return out;
}

/** Insert ROWS rows into every table, from the declared column types. Returns the table names. */
function seedEveryTable(db) {
  const tables = tablesInOrder(db);
  for (const table of tables) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    const fks = db.prepare(`PRAGMA foreign_key_list(${table})`).all();
    const inUnique = new Set(cols.filter((c) => c.pk > 0).map((c) => c.name));
    for (const idx of db.prepare(`PRAGMA index_list(${table})`).all()) {
      if (!idx.unique) continue;
      for (const c of db.prepare(`PRAGMA index_info(${idx.name})`).all()) inUnique.add(c.name);
    }
    for (let i = 0; i < ROWS; i += 1) {
      const names = [];
      const values = [];
      for (const c of cols) {
        const fk = fks.find((f) => f.from === c.name);
        if (fk) {
          // point at a row the parent table really has
          const parent = db.prepare(`SELECT ${fk.to} AS v FROM ${fk.table} ORDER BY rowid LIMIT 1 OFFSET ?`);
          names.push(c.name);
          values.push(parent.get(i)?.v ?? parent.get(0).v);
          continue;
        }
        if (c.dflt_value !== null && !inUnique.has(c.name)) continue; // let the default fill it in
        const type = c.type.toUpperCase();
        names.push(c.name);
        if (/INT|BOOL/.test(type)) values.push(i + 1);
        else if (/REAL|FLOA|DOUB/.test(type)) values.push(i + 0.5);
        else if (/BLOB/.test(type)) values.push(Buffer.from([i + 1, 2, 3]));
        else values.push(`${table}-${c.name}-${i}`);
      }
      const sql = names.length
        ? `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`
        : `INSERT INTO ${table} DEFAULT VALUES`;
      try {
        db.prepare(sql).run(...values);
      } catch (err) {
        throw new Error(`could not seed ${table}: ${err.message}`, { cause: err });
      }
    }
  }
  return tables;
}

test(
  'the migration script moves every table of a SQLite database into Postgres',
  { skip: !url && 'DATABASE_URL not set (sqlite-only run)' },
  async (t) => {
    // the schema of a fresh install, in a file of its own
    const dir = mkdtempSync(join(tmpdir(), 'sylo-migrate-'));
    const sqliteFile = join(dir, 'source.db');
    process.env.DATABASE_PATH = sqliteFile;
    const { db, closeDb } = await import('../src/db/index.js');
    const tables = seedEveryTable(db);
    const serialTables = tables.filter((tb) => {
      const pk = db
        .prepare(`PRAGMA table_info(${tb})`)
        .all()
        .filter((c) => c.pk > 0);
      return pk.length === 1 && pk[0].name === 'id' && /^INT/i.test(pk[0].type);
    });
    const textIdTables = tables.filter((tb) => {
      const pk = db
        .prepare(`PRAGMA table_info(${tb})`)
        .all()
        .filter((c) => c.pk > 0);
      return pk.length === 1 && pk[0].name === 'id' && !/^INT/i.test(pk[0].type);
    });
    const sourceCounts = Object.fromEntries(
      tables.map((tb) => [tb, db.prepare(`SELECT COUNT(*) AS n FROM ${tb}`).get().n])
    );
    closeDb();
    assert.ok(tables.length > 50, `expected dozens of tables, found ${tables.length}`);
    assert.deepEqual(
      tables.filter((tb) => sourceCounts[tb] === 0),
      [],
      'the seeding left a table empty'
    );
    // the two shapes the script used to trip over must be in the data set
    assert.ok(textIdTables.includes('accounts') && textIdTables.includes('sessions'));
    assert.ok(serialTables.includes('tickets'));

    const postgres = (await import('postgres')).default;
    const admin = postgres(url);
    const dbName = `sylo_migrate_${process.pid}_${Date.now()}`;
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    const target = new URL(url);
    target.pathname = `/${dbName}`;
    const targetUrl = target.toString();
    const pg = postgres(targetUrl);
    t.after(async () => {
      await pg.end({ timeout: 1 });
      await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
      await admin.end({ timeout: 1 });
      rmSync(dir, { recursive: true, force: true });
    });

    const run = (...args) =>
      spawnSync(process.execPath, ['scripts/migrate-sqlite-to-postgres.js', ...args], {
        cwd: ROOT,
        encoding: 'utf8',
        env: {
          ...process.env,
          DATABASE_PATH: sqliteFile,
          DATABASE_URL: targetUrl,
          DISCORD_TOKEN: process.env.DISCORD_TOKEN || 'test-placeholder',
          DISCORD_CLIENT_ID: process.env.DISCORD_CLIENT_ID || '000000000000000000',
        },
      });

    await t.test('a dry run copies nothing and says so', async () => {
      const r = run('--dry-run');
      assert.equal(r.status, 0, r.stdout + r.stderr);
      const [{ n }] = await pg`SELECT COUNT(*) AS n FROM guild_settings`;
      assert.equal(Number(n), 0);
    });

    await t.test('the real run exits clean and every table has the rows of its source', async () => {
      const r = run();
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.doesNotMatch(r.stdout, /✖/);
      const wrong = [];
      for (const tb of tables) {
        const [{ n }] = await pg`SELECT COUNT(*) AS n FROM ${pg(tb)}`;
        if (Number(n) !== sourceCounts[tb]) wrong.push(`${tb}: sqlite ${sourceCounts[tb]} / postgres ${n}`);
      }
      assert.deepEqual(wrong, []);
    });

    await t.test('the id sequences continue after the copied rows', async () => {
      for (const tb of serialTables) {
        const [{ max }] = await pg`SELECT MAX(id) AS max FROM ${pg(tb)}`;
        const [{ seq }] = await pg`SELECT pg_get_serial_sequence(${tb}, 'id') AS seq`;
        assert.ok(seq, `${tb} has an id sequence`);
        const [{ last }] = await pg`SELECT last_value AS last FROM ${pg(seq)}`;
        assert.ok(Number(last) >= Number(max), `${tb}: sequence at ${last}, highest id ${max}`);
      }
    });

    await t.test('a second run onto the filled database is refused', () => {
      const r = run();
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /refusing to continue without --force/);
    });
  }
);
