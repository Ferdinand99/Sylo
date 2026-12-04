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
import Database from 'better-sqlite3';
import { db } from '../src/db/index.js';
import { registeredPostgresDdl } from '../src/db/driver.js';
import {
  DB_DIR,
  tableOwningModules,
  importTableOwningModules,
  registersPostgresDdl,
} from '../scripts/lib/dbModules.js';
import { listSqliteTables, tableShape } from '../scripts/lib/sqliteTables.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const dbFiles = readdirSync(DB_DIR).filter((f) => f.endsWith('.js') && !f.endsWith('.test.js'));

// The code of a file with its comments, import statements and the declaration in driver.js taken out.
function codeOf(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/^\s*import\s*(?:[\w*{}\s,]+?\s*from\s*)?['"][^'"]+['"]/gm, '')
    .replace(/export function registerPostgres\w+/g, '');
}

// Any use of a registration function: a plain call, an alias, a call inside an `if`. Wider than what
// scripts/lib/dbModules.js recognises on purpose, so a form the script cannot see is caught.
function usesRegister(source) {
  return /registerPostgres(?:Bootstrap|Migration)\b/.test(codeOf(source));
}

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.js') ? [p] : [];
  });
}

test('the script imports every db file that registers Postgres DDL', () => {
  const found = tableOwningModules();
  const callers = dbFiles.filter((f) => usesRegister(readFileSync(join(DB_DIR, f), 'utf8')));
  assert.deepEqual(
    callers.filter((f) => !found.includes(f)),
    [],
    'these db files use registerPostgresBootstrap/Migration in a form scripts/lib/dbModules.js does not recognise (a call has to start a statement), so the migration script would not load them'
  );
  assert.ok(found.length > 40, `expected dozens of table-owning db files, found ${found.length}`);
});

test('only src/db registers Postgres DDL', () => {
  const outside = walk(join(ROOT, 'src'))
    .filter((p) => !p.startsWith(DB_DIR))
    .filter((p) => usesRegister(readFileSync(p, 'utf8')));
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

test('the discovery recognises a call at the start of a statement and nothing else', () => {
  // the strict rule the script itself uses, applied to snippets
  assert.equal(registersPostgresDdl('registerPostgresBootstrap(`CREATE TABLE x (a INT)`);'), true);
  assert.equal(registersPostgresDdl('  registerPostgresMigration(5, `ALTER TABLE x`);'), true);
  assert.equal(registersPostgresDdl('// registerPostgresBootstrap(`...`)'), false);
  assert.equal(registersPostgresDdl('export function registerPostgresBootstrap(ddlText) {}'), false);
  // and the wider check above sees the forms the strict rule misses
  assert.equal(usesRegister('const reg = registerPostgresBootstrap;\nreg(`x`);'), true);
  assert.equal(registersPostgresDdl('const reg = registerPostgresBootstrap;\nreg(`x`);'), false);
  assert.equal(usesRegister('if (pg) registerPostgresBootstrap(`x`);'), true);
  assert.equal(usesRegister("import { prepare, registerPostgresBootstrap } from './driver.js';"), false);
  assert.equal(usesRegister('// registerPostgresBootstrap() only runs for a file'), false);
});

// A SQLite database with the given CREATE statements, for the table-order tests.
function schema(...statements) {
  const d = new Database(':memory:');
  for (const sql of statements) d.exec(sql);
  return d;
}

test('tables come out parents first, even when the child sorts before its parent', () => {
  const d = schema(
    'CREATE TABLE a_child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES z_parent (id))',
    'CREATE TABLE z_parent (id INTEGER PRIMARY KEY)',
    'CREATE TABLE m_other (id INTEGER PRIMARY KEY)'
  );
  const order = listSqliteTables(d);
  assert.ok(order.indexOf('z_parent') < order.indexOf('a_child'), `parent before child: ${order}`);
  assert.deepEqual(
    order,
    ['z_parent', 'a_child', 'm_other'],
    'each table after its parents, the rest alphabetical'
  );
});

test('a chain and a table with two parents are ordered, a self-reference and a cycle do not loop', () => {
  const d = schema(
    'CREATE TABLE a_leaf (x INTEGER REFERENCES b_mid (id), y INTEGER REFERENCES c_top (id))',
    'CREATE TABLE b_mid (id INTEGER PRIMARY KEY, up INTEGER REFERENCES c_top (id))',
    'CREATE TABLE c_top (id INTEGER PRIMARY KEY, same INTEGER REFERENCES c_top (id))',
    'CREATE TABLE d_one (id INTEGER PRIMARY KEY, other INTEGER REFERENCES e_two (id))',
    'CREATE TABLE e_two (id INTEGER PRIMARY KEY, other INTEGER REFERENCES d_one (id))'
  );
  const order = listSqliteTables(d);
  assert.equal(order.length, 5);
  assert.equal(new Set(order).size, 5, 'every table once');
  const before = (p, c) => assert.ok(order.indexOf(p) < order.indexOf(c), `${p} before ${c}: ${order}`);
  before('c_top', 'b_mid');
  before('b_mid', 'a_leaf');
  before('c_top', 'a_leaf');
});

test('an INTEGER id is a serial and a TEXT id or a compound key is not', () => {
  const d = schema(
    'CREATE TABLE int_id (id INTEGER PRIMARY KEY, v TEXT)',
    'CREATE TABLE text_id (id TEXT PRIMARY KEY)',
    'CREATE TABLE pair (id INTEGER, other INTEGER, PRIMARY KEY (id, other))',
    'CREATE TABLE other_pk (ref TEXT PRIMARY KEY)'
  );
  const serial = (t) => tableShape(d, t).hasSerialId;
  assert.deepEqual(['int_id', 'text_id', 'pair', 'other_pk'].map(serial), [true, false, false, false]);
  assert.deepEqual(tableShape(d, 'int_id').columns, ['id', 'v']);
});
