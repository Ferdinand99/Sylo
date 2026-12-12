// Run by test/ticketsUpgrade.postgres.test.js in its own process, against a database that holds the 5.3 shape of the
// ticket tables. It boots the current code on it (the bootstrap and the registered migration run on the first query)
// and prints what it finds as one JSON line.
import './isolateSqlite.js';

const tk = await import('../../src/db/tickets.js');
const { closePostgres, prepare } = await import('../../src/db/driver.js');

const out = {};
const openA = await tk.getOpenTicket('810000000000000001', 'u1');
out.openDm = openA && {
  id: openA.id,
  source: openA.source,
  waitingOn: openA.waiting_on,
  category: openA.category_id,
};
out.keys = (await tk.openTicketGuildKeys('u1')).sort();
const web1 = await tk.createWebTicket('810000000000000001', 'u1', { categoryId: 'c', categoryLabel: 'C' });
const web2 = await tk.createWebTicket('810000000000000001', 'u1', { categoryId: 'c', categoryLabel: 'C' });
out.web = [web1.source, web2.source];
out.joined = (await tk.openOrCreateTicket('810000000000000001', 'u1')).created;
try {
  await tk.createTicket('810000000000000001', 'u1');
  out.secondDm = 'allowed';
} catch (err) {
  out.secondDm = err.code ?? String(err.message);
}
const closed = await prepare(
  "SELECT status, closed_by FROM tickets WHERE guild_id = ? AND status = 'closed'"
).all('810000000000000001');
out.closed = closed.map((r) => `${r.status}:${r.closed_by}`);
out.indexes = (
  await prepare(
    "SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'tickets' ORDER BY indexname"
  ).all()
).map((r) => r.indexname);
out.versions = (await prepare('SELECT version FROM schema_migrations ORDER BY version').all()).map((r) =>
  Number(r.version)
);
out.messages = (await tk.ticketMessages(openA.id)).map((m) => m.content);
await closePostgres();
console.log(`RESULT ${JSON.stringify(out)}`);
