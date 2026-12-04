// Reading the table list and shapes from a SQLite database for scripts/migrate-sqlite-to-postgres.js. Kept
// apart from the script (which runs the whole migration when it is imported) so tests can call it directly.
// Every function takes the better-sqlite3 handle, so a test can hand it a small schema of its own.

/**
 * Every real table, as an array of names. A table comes after the tables its foreign keys point at (the
 * Postgres side enforces them while rows are inserted), and otherwise in alphabetical order, so the output
 * is stable. A self-reference is ignored and a cycle is cut where it is first met.
 * @param {import('better-sqlite3').Database} db
 * @returns {string[]}
 */
export function listSqliteTables(db) {
  const names = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((r) => r.name)
    .sort();
  const parentsOf = (table) =>
    db
      .prepare(`PRAGMA foreign_key_list(${table})`)
      .all()
      .map((fk) => fk.table)
      .filter((parent) => parent !== table && names.includes(parent));
  const ordered = [];
  const visit = (table, path = []) => {
    if (ordered.includes(table) || path.includes(table)) return;
    for (const parent of parentsOf(table)) visit(parent, [...path, table]);
    ordered.push(table);
  };
  names.forEach((table) => visit(table));
  return ordered;
}

/**
 * SQLite's column order for a table, and whether it has a single-column integer `id` PK.
 * @param {import('better-sqlite3').Database} db
 * @param {string} table
 */
export function tableShape(db, table) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  const pk = cols.filter((c) => c.pk > 0);
  // Only an INTEGER id is a SERIAL on the Postgres side. A TEXT id (accounts, sessions, ticket_files...) has no
  // sequence, and the reset would fail on it ("COALESCE types text and integer cannot be matched").
  const hasSerialId = pk.length === 1 && pk[0].name === 'id' && /^INT/i.test(pk[0].type);
  return { columns: cols.map((c) => c.name), hasSerialId };
}
