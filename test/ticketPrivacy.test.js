// Purge, /forget, /mydata and retention for web tickets, on SQLite, with real files in a temporary folder.
// The cases are in helpers/ticketPrivacyCases.js (the Postgres twin runs the same).
import './helpers/tmpDb.js';
import test from 'node:test';
import { ticketPrivacyCases } from './helpers/ticketPrivacyCases.js';

const tk = await import('../src/db/tickets.js');
const tw = await import('../src/db/ticketWeb.js');
const files = await import('../src/lib/ticketFiles.js');
const purge = await import('../src/db/purge.js');
const retention = await import('../src/db/retention.js');
const modules = await import('../src/db/modules.js');

for (const c of ticketPrivacyCases(
  { tk, tw, files, purge, retention, modules },
  { A: '910000000000000000', prefix: 'sqlite' }
)) {
  test(c.name, () => c.run());
}
