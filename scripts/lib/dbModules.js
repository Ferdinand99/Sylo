// Finds the src/db files that own a Postgres table, so the SQLite -> Postgres migration script (and the test
// that guards it) never depend on a hand-kept list that can drift.
//
// A db file owns tables when it calls registerPostgresBootstrap() or registerPostgresMigration() at the top
// of a statement. Those calls only run when the file is imported, which is why the script has to import
// them before it asks Postgres for its schema.
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DB_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'db');

// `export function registerPostgresBootstrap(` (driver.js) and mentions in comments do not start a statement
// with the name, so they do not match.
const REGISTERS = /^\s*registerPostgres(?:Bootstrap|Migration)\s*\(/m;

/** File names (sorted) of every src/db module that registers Postgres DDL. */
export function tableOwningModules(dir = DB_DIR) {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.js') && !/\.test\.js$/.test(f))
    .filter((f) => REGISTERS.test(readFileSync(join(dir, f), 'utf8')))
    .sort();
}

/** Import every table-owning module, so all their DDL is registered with the driver. */
export async function importTableOwningModules(dir = DB_DIR) {
  const files = tableOwningModules(dir);
  for (const f of files) await import(pathToFileURL(join(dir, f)).href);
  return files;
}
