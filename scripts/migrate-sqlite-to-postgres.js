// One-time data migration: copies every row from the local SQLite database
// into a Postgres database, so an *existing* deployment can cut over from
// SQLite to Postgres without losing anything. See docs/roadmap.md, "Postgres
// migration line" #4 — #1-#3 (the driver, the migration runner, backup/
// restore) only ever assumed a brand-new Postgres database; this is the
// piece that makes flipping DATABASE_URL on for an existing SQLite install
// safe.
//
// Usage:
//   DATABASE_URL=postgres://user:pass@host:5432/dbname npm run migrate-to-postgres
//
// DATABASE_PATH picks the source (defaults to ./data/sylo.db, same as the
// app) — point it at a downloaded Health-page backup to try this against a
// copy of a deployment's data without ever touching the live one:
//   DATABASE_PATH=./sylo-startup-2026-09-07.db DATABASE_URL=postgres://... \
//     npm run migrate-to-postgres
//
// Run this with Sylo NOT writing to that SQLite file — either the app is
// stopped, or (per above) you're migrating a downloaded snapshot instead of
// the live file. A snapshot mid-write would copy an inconsistent picture.
//
// Flags:
//   --force    proceed even though the target database already has rows in
//              it (normally refused — this tool is a one-shot copy onto an
//              empty database, not a merge)
//   --dry-run  do everything except the actual writes: bootstrap the target
//              schema (the empty tables and the schema version are created),
//              report what would be copied, skip INSERTs and the sequence
//              reset, skip the row-count verification. No data rows are
//              written.
//
// Safety:
//  - The table list comes from sqlite_master, not a hand-maintained array,
//    so it can never silently drift from the real schema. The files that
//    create those tables on the Postgres side are found by reading src/db
//    (scripts/lib/dbModules.js), for the same reason.
//  - Every table gets a cheap column-name check against Postgres's
//    information_schema before it's trusted for a blind INSERT.
//  - The handful of tables with a SQLite surrogate `id` (SERIAL on the
//    Postgres side) get that id copied explicitly, then their sequence
//    reset afterward, so cross-table references (e.g.
//    ticket_messages.ticket_id) stay valid — see resetSerialSequences().
//  - The copy, the row-count check and the sequence reset run in one
//    transaction. If anything fails, nothing from the run stays in the
//    target and the script can be started again as it is.
//  - Verifies every table's row count matches, source vs. target, before
//    declaring success.
import { config } from '../src/config.js';
import { db, closeDb } from '../src/db/index.js';
import { prepare, closePostgres } from '../src/db/driver.js';
import { importTableOwningModules } from './lib/dbModules.js';
import { listSqliteTables, tableShape } from './lib/sqliteTables.js';

// registerPostgresBootstrap() only runs for a file that has actually been imported in this process, so every
// file that owns a table has to be loaded before the target schema is created. The list is found by reading
// src/db (scripts/lib/dbModules.js), not kept by hand here, so a new db file is picked up without anyone
// remembering to add it to this script. test/migrateScript.test.js fails if one is ever missed.
await importTableOwningModules();

const FORCE = process.argv.includes('--force');
const DRY_RUN = process.argv.includes('--dry-run');
const CHUNK = 1000;
// A table with a binary column (the pictures of collectibles, up to about a megabyte each) is copied in small
// chunks, so a chunk never holds hundreds of megabytes. The bytes are copied as they are (a Buffer is a BYTEA).
const CHUNK_OF = { collectible_images: 10, public_look_images: 10 };

function fail(msg) {
  console.error(`\n✖ ${msg}`);
  process.exitCode = 1;
  return false;
}

async function pgColumns(sql, table) {
  const rows = await sql`
    SELECT column_name FROM information_schema.columns WHERE table_name = ${table}
  `;
  return rows.map((r) => r.column_name);
}

/**
 * Copy one table, in chunks. Returns the number of rows copied. The next chunk starts after the last rowid of
 * the previous one (a LIMIT/OFFSET would re-walk everything before it, which is quadratic on a big table);
 * every table the bot creates has a rowid.
 */
async function copyTable(sql, table, columns) {
  const total = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  if (total === 0) return 0;

  let copied = 0;
  let after = -Infinity;
  const chunk = CHUNK_OF[table] ?? CHUNK;
  const next = db.prepare(`SELECT rowid AS __rowid, * FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?`);
  for (;;) {
    const rows = next.all(after, chunk);
    if (rows.length === 0) break;
    after = rows[rows.length - 1].__rowid;
    if (!DRY_RUN) {
      await sql`INSERT INTO ${sql(table)} ${sql(rows, ...columns)}`;
    }
    copied += rows.length;
    process.stdout.write(`\r  ${table}: ${copied}/${total}`);
  }
  process.stdout.write('\n');
  return copied;
}

/** Point every SERIAL-backed id sequence past the ids that were just copied in. */
async function resetSerialSequences(sql, tables) {
  for (const table of tables) {
    await sql.unsafe(`
      SELECT setval(
        pg_get_serial_sequence('${table}', 'id'),
        COALESCE((SELECT MAX(id) FROM ${table}), 1),
        (SELECT MAX(id) FROM ${table}) IS NOT NULL
      )
    `);
  }
}

async function main() {
  console.log('Sylo: SQLite -> Postgres data migration');
  console.log('========================================');
  console.log(`Source (SQLite):  ${db.name}`);
  console.log(
    `Target (Postgres): ${config.databaseUrl ? config.databaseUrl.replace(/:[^:@]*@/, ':****@') : '(not set)'}`
  );
  console.log(DRY_RUN ? 'Mode: DRY RUN — no writes will happen\n' : '\n');

  if (!config.databaseUrl) {
    return fail("DATABASE_URL is not set — nothing to migrate into. See this script's header comment.");
  }

  console.log('Before you continue:');
  console.log('  - Sylo must not be actively writing to the SQLite file this is reading —');
  console.log('    either stop it first, or point DATABASE_PATH at a downloaded backup instead.');
  console.log('  - This is a one-shot copy onto an empty Postgres database, not a merge.\n');

  // Force the Postgres schema to bootstrap now (driver.js's getSql() runs it
  // lazily on the first real query) — every side-effect import above has
  // already registered its table's DDL by the time this file's module body
  // finished loading.
  await prepare('SELECT 1 AS x').get();

  const { default: postgres } = await import('postgres');
  const sql = postgres(config.databaseUrl);

  try {
    const tables = listSqliteTables(db);
    console.log(`${tables.length} table(s) in the source database.\n`);

    if (!FORCE) {
      for (const table of tables) {
        const pgCount = await sql`SELECT COUNT(*) AS n FROM ${sql(table)}`.catch(() => null);
        if (pgCount && Number(pgCount[0].n) > 0) {
          return fail(
            `target already has ${pgCount[0].n} row(s) in "${table}" — refusing to continue without --force`
          );
        }
      }
    }

    // Every table is checked before anything is written, so a schema mismatch stops the run with the target
    // untouched.
    const shapes = {};
    for (const table of tables) {
      const shape = tableShape(db, table);
      const pgCols = await pgColumns(sql, table);
      const missing = shape.columns.filter((c) => !pgCols.includes(c));
      if (missing.length) {
        return fail(
          `"${table}": Postgres is missing column(s) ${missing.join(', ')} — schema drift, aborting`
        );
      }
      shapes[table] = shape;
    }
    const serialTables = tables.filter((table) => shapes[table].hasSerialId);

    // The copy, the row-count check and the sequence reset are ONE transaction: if any step fails, Postgres
    // rolls all of it back and the target is as empty as before, so the run can simply be started again.
    // (The sequences are reset last for that reason: setval is not rolled back.)
    const copyAndCheck = async (tx) => {
      const sourceCounts = {};
      for (const table of tables) sourceCounts[table] = await copyTable(tx, table, shapes[table].columns);
      if (DRY_RUN) return;

      console.log('\nVerifying row counts...');
      let allGood = true;
      for (const table of tables) {
        const [{ n }] = await tx`SELECT COUNT(*) AS n FROM ${tx(table)}`;
        const ok = Number(n) === sourceCounts[table];
        if (!ok) allGood = false;
        console.log(`  ${ok ? '✔' : '✖'} ${table}: sqlite ${sourceCounts[table]} / postgres ${n}`);
      }
      if (!allGood) throw new Error('row counts do not match for one or more tables — see above.');

      console.log('\nResetting id sequences for tables with a surrogate key...');
      await resetSerialSequences(tx, serialTables);
    };

    if (DRY_RUN) {
      await copyAndCheck(sql);
      console.log('\nDry run — skipping verification (nothing was written).');
    } else {
      try {
        await sql.begin(copyAndCheck);
      } catch (err) {
        console.error(
          '\n✖ The copy failed and was rolled back: no rows from this run are in the target. Fix the cause (below) and start the script again; the target does not need to be recreated.'
        );
        throw err;
      }
    }

    console.log(
      DRY_RUN
        ? '\n✔ Dry run complete — looks safe to run for real (drop --dry-run).'
        : '\n✔ Migration complete. Every table matched. Sylo can now start with DATABASE_URL set.'
    );
  } finally {
    await sql.end({ timeout: 1 });
  }
}

try {
  await main();
} catch (err) {
  fail(err.stack || err.message);
} finally {
  await closePostgres();
  closeDb();
}
