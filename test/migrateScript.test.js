// Guards scripts/migrate-sqlite-to-postgres.js, which moves a self-hosted SQLite database to Postgres. The
// script finds the tables to copy in the SQLite file, and the db files that create them on the Postgres
// side by reading src/db. These tests fail when a new db file or table would slip past it: the end-to-end
// run is in migrateScript.postgres.test.js.
import './helpers/tmpDb.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../src/db/index.js';
import { registeredPostgresDdl } from '../src/db/driver.js';
import { DB_DIR, tableOwningModules, importTableOwningModules } from '../scripts/lib/dbModules.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const dbFiles = readdirSync(DB_DIR).filter((f) => f.endsWith('.js') && !f.endsWith('.test.js'));

// A line that is not a comment and calls (not declares) one of the registration functions.
function callsRegister(source) {
  return source
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .some((line) => /registerPostgres(?:Bootstrap|Migration)\s*\(/.test(line) && !/function\s/.test(line));
}

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.js') ? [p] : [];
  });
}

test('the script imports every db file that registers Postgres DDL', () => {
  const found = tableOwningModules();
  const callers = dbFiles.filter((f) => callsRegister(readFileSync(join(DB_DIR, f), 'utf8')));
  assert.deepEqual(
    callers.filter((f) => !found.includes(f)),
    [],
    'these db files register Postgres DDL in a form scripts/lib/dbModules.js does not recognise, so the migration script would not load them'
  );
  assert.ok(found.length > 40, `expected dozens of table-owning db files, found ${found.length}`);
});

test('only src/db registers Postgres DDL', () => {
  const outside = walk(join(ROOT, 'src'))
    .filter((p) => !p.startsWith(DB_DIR))
    .filter((p) => callsRegister(readFileSync(p, 'utf8')));
  assert.deepEqual(outside, [], 'the migration script only looks for table-owning files in src/db');
});

test('the script loads db files by discovery, not from a list', () => {
  const script = readFileSync(join(ROOT, 'scripts', 'migrate-sqlite-to-postgres.js'), 'utf8');
  assert.match(script, /importTableOwningModules\(\)/);
  assert.doesNotMatch(
    script,
    /^import\s+'\.\.\/src\/db\//m,
    'a hand-kept list of db imports drifts: remove it, importTableOwningModules() covers every file'
  );
});

test('every table in a fresh SQLite database is created by the Postgres DDL too', async () => {
  await importTableOwningModules();
  const sqliteTables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((r) => r.name);
  const pgTables = new Set();
  for (const ddl of registeredPostgresDdl()) {
    for (const m of ddl.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?(\w+)"?/gi)) pgTables.add(m[1]);
  }
  assert.ok(sqliteTables.length > 50, `expected dozens of tables, found ${sqliteTables.length}`);
  const missing = sqliteTables.filter((t) => !pgTables.has(t));
  assert.deepEqual(
    missing,
    [],
    `these SQLite tables have no CREATE TABLE in a registerPostgresBootstrap() call, so the migration script would abort on them: ${missing.join(', ')}`
  );
});
