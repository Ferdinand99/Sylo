// The same cases as ticketPrivacy.test.js against a real Postgres: the purge, /forget, /mydata and retention of
// web-ticket data, with real files in a temporary folder.
import './helpers/isolateSqlite.js';
import test from 'node:test';
import { closePostgres } from '../src/db/driver.js';
import { ticketPrivacyCases } from './helpers/ticketPrivacyCases.js';

const url = process.env.DATABASE_URL;

test(
  'web-ticket privacy against a real Postgres connection',
  { skip: !url && 'DATABASE_URL not set (sqlite-only run)' },
  async (t) => {
    const tk = await import('../src/db/tickets.js');
    const tw = await import('../src/db/ticketWeb.js');
    const files = await import('../src/lib/ticketFiles.js');
    const purge = await import('../src/db/purge.js');
    const retention = await import('../src/db/retention.js');
    const modules = await import('../src/db/modules.js');
    t.after(async () => {
      await closePostgres();
    });

    // Numeric server keys that no other run uses (the image folder is named after them).
    const base = 920_000_000_000_000_000n + BigInt(Date.now() % 1_000_000_000) * 100n; // 18 digits
    const ids = { A: String(base), prefix: `pg${Date.now()}` };
    for (const c of ticketPrivacyCases({ tk, tw, files, purge, retention, modules }, ids)) {
      await t.test(c.name, () => c.run());
    }
  }
);
