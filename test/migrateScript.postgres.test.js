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
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { listSqliteTables, tableShape } from '../scripts/lib/sqliteTables.js';

const url = process.env.DATABASE_URL;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROWS = 2; // two rows per table: a sequence reset has to land past the second one
// More rows in two tables, so the copy has to go through several chunks (1000 rows, and 10 for the image tables).
const MORE = { tickets: 2500, collectible_images: 25 };

/** Insert ROWS rows into every table, from the declared column types. Returns the table names, parents first. */
function seedEveryTable(db) {
  const tables = listSqliteTables(db); // the script's own order, parents first
  for (const table of tables) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    const fks = db.prepare(`PRAGMA foreign_key_list(${table})`).all();
    const inUnique = new Set(cols.filter((c) => c.pk > 0).map((c) => c.name));
    for (const idx of db.prepare(`PRAGMA index_list(${table})`).all()) {
      if (!idx.unique) continue;
      for (const c of db.prepare(`PRAGMA index_info(${idx.name})`).all()) inUnique.add(c.name);
    }
    for (let i = 0; i < (MORE[table] ?? ROWS); i += 1) {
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
    const shapes = Object.fromEntries(tables.map((tb) => [tb, tableShape(db, tb)]));
    const serialTables = tables.filter((tb) => shapes[tb].hasSerialId);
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
    const made = [];
    const clients = [];
    t.after(async () => {
      try {
        for (const c of clients) await c.end({ timeout: 1 });
        for (const name of made) await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      } finally {
        await admin.end({ timeout: 1 });
        rmSync(dir, { recursive: true, force: true });
      }
    });
    /** A new, empty database on the test server. Returns its URL and a client for it. */
    const freshDatabase = async (suffix) => {
      const name = `sylo_migrate_${suffix}_${process.pid}_${Date.now()}`;
      await admin.unsafe(`CREATE DATABASE "${name}"`);
      made.push(name);
      const target = new URL(url);
      target.pathname = `/${name}`;
      const client = postgres(target.toString());
      clients.push(client);
      return { url: target.toString(), pg: client };
    };

    const run = (targetUrl, file, ...args) =>
      spawnSync(process.execPath, ['scripts/migrate-sqlite-to-postgres.js', ...args], {
        cwd: ROOT,
        encoding: 'utf8',
        env: {
          ...process.env,
          DATABASE_PATH: file,
          DATABASE_URL: targetUrl,
          DISCORD_TOKEN: process.env.DISCORD_TOKEN || 'test-placeholder',
          DISCORD_CLIENT_ID: process.env.DISCORD_CLIENT_ID || '000000000000000000',
        },
      });
    const rowsInTarget = async (pg) => {
      const counts = {};
      for (const tb of tables) counts[tb] = Number((await pg`SELECT COUNT(*) AS n FROM ${pg(tb)}`)[0].n);
      return counts;
    };

    const main = await freshDatabase('ok');

    await t.test('a dry run creates the empty tables and copies no data', async () => {
      const r = run(main.url, sqliteFile, '--dry-run');
      assert.equal(r.status, 0, r.stdout + r.stderr);
      const counts = await rowsInTarget(main.pg);
      assert.deepEqual(
        tables.filter((tb) => counts[tb] !== 0),
        []
      );
    });

    await t.test('the real run exits clean and every table has the rows of its source', async () => {
      const r = run(main.url, sqliteFile);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.doesNotMatch(r.stdout, /\u2716/);
      const counts = await rowsInTarget(main.pg);
      const wrong = tables
        .filter((tb) => counts[tb] !== sourceCounts[tb])
        .map((tb) => `${tb}: sqlite ${sourceCounts[tb]} / postgres ${counts[tb]}`);
      assert.deepEqual(wrong, []);
    });

    await t.test('the id sequences continue after the copied rows', async () => {
      for (const tb of serialTables) {
        const [{ max }] = await main.pg`SELECT MAX(id) AS max FROM ${main.pg(tb)}`;
        const [{ seq }] = await main.pg`SELECT pg_get_serial_sequence(${tb}, 'id') AS seq`;
        assert.ok(seq, `${tb} has an id sequence`);
        const [{ last }] = await main.pg`SELECT last_value AS last FROM ${main.pg(seq)}`;
        assert.ok(Number(last) >= Number(max), `${tb}: sequence at ${last}, highest id ${max}`);
      }
    });

    await t.test('a second run onto the filled database is refused', () => {
      const r = run(main.url, sqliteFile);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /refusing to continue without --force/);
    });

    await t.test('a run that fails halfway leaves the target empty, and the next run works', async () => {
      // Postgres text cannot hold a NUL character, SQLite can: put one in the last table the script
      // copies, so every table before it has already been written when the run fails.
      const broken = join(dir, 'broken.db');
      copyFileSync(sqliteFile, broken);
      const bd = new Database(broken);
      const plainTextColumn = (tb) => {
        const refs = bd.prepare(`PRAGMA foreign_key_list(${tb})`).all();
        return bd
          .prepare(`PRAGMA table_info(${tb})`)
          .all()
          .find((c) => /TEXT|CHAR/i.test(c.type) && c.pk === 0 && !refs.some((f) => f.from === c.name))?.name;
      };
      const victim = [...tables].reverse().find((tb) => plainTextColumn(tb));
      assert.ok(victim, 'a table with a plain TEXT column to break');
      const textColumn = plainTextColumn(victim);
      bd.prepare(`UPDATE ${victim} SET ${textColumn} = ${textColumn} || char(0)`).run();
      bd.close();

      const target = await freshDatabase('rollback');
      const failed = run(target.url, broken);
      assert.notEqual(failed.status, 0, 'the run must fail');
      assert.match(failed.stderr, /rolled back/);
      const counts = await rowsInTarget(target.pg);
      assert.deepEqual(
        tables.filter((tb) => counts[tb] !== 0),
        [],
        `these tables kept rows from the failed run (${victim} was the one that broke it)`
      );

      const again = run(target.url, sqliteFile);
      assert.equal(again.status, 0, again.stdout + again.stderr);
      assert.deepEqual(await rowsInTarget(target.pg), sourceCounts);
    });
  }
);
