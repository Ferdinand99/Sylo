// db/ticketWeb.js on SQLite: internal notes, image rows, saved replies and the per-server link token.
// The cases are shared with the Postgres twin (ticketWeb.postgres.test.js), see helpers/ticketCases.js.
import './helpers/tmpDb.js';
import test from 'node:test';
import { ticketCases } from './helpers/ticketCases.js';

const tk = await import('../src/db/tickets.js');
const tw = await import('../src/db/ticketWeb.js');

for (const c of ticketCases('sqlite', 'web')) {
  test(c.name, () => c.run({ tk, tw }, c.guild));
}
