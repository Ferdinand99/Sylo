// Web tickets against a real Postgres: the same cases as ticketsWeb.test.js (helpers/ticketsWebCases.js), so the new
// statements (a staff reply that is written only when no newer one exists, the "joined" lookup) and the parallel
// cases (two staff answering together, the open-ticket limit under load) run on both databases.
import './helpers/isolateSqlite.js';
import './helpers/dashboardUrl.js';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closePostgres } from '../src/db/driver.js';
import { webCases } from './helpers/ticketsWebCases.js';

test(
  'web tickets against a real Postgres connection',
  { skip: !process.env.DATABASE_URL && 'DATABASE_URL not set (sqlite-only run)' },
  async (t) => {
    t.after(async () => {
      await closePostgres();
    });
    const root = mkdtempSync(join(tmpdir(), 'sylo-ticket-files-'));
    const files = await import('../src/lib/ticketFiles.js');
    files._setRootForTests(root);
    const ctx = {
      root,
      files,
      runtime: (await import('../src/runtime.js')).runtime,
      setGuildModule: (await import('../src/db/modules.js')).setGuildModule,
      normaliseTicketsConfig: (await import('../src/modules/tickets.js')).normaliseTicketsConfig,
      tickets: await import('../src/modules/tickets.js'),
      web: await import('../src/modules/ticketsWeb.js'),
      hub: await import('../src/web/lib/ticketHub.js'),
      purge: await import('../src/db/purge.js'),
      tk: await import('../src/db/tickets.js'),
      tw: await import('../src/db/ticketWeb.js'),
      processTicketImage: (await import('../src/lib/ticketImages.js')).processTicketImage,
    };
    for (const c of webCases(`pg${Date.now()}`)) {
      await t.test(c.name, (sub) => c.run(ctx, c.guild, sub));
    }
  }
);
