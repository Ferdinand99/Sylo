// Web tickets on SQLite: settings, a member starting and writing in a conversation, staff replies, notes, assigning,
// status, category, the DM to the member, and what the live hub is (never) told. The cases are shared with the
// Postgres twin (ticketsWeb.postgres.test.js), see helpers/ticketsWebCases.js.
import './helpers/tmpDb.js';
import './helpers/dashboardUrl.js';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webCases } from './helpers/ticketsWebCases.js';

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

for (const c of webCases('sqlite')) {
  test(c.name, (t) => c.run(ctx, c.guild, t));
}
