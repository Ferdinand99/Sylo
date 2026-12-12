// Proves the driver shim's Postgres branch for tickets + ticket_messages: two
// SERIAL surrogate PKs (tickets.id read back via RETURNING id; ticket_messages.id
// never read back, so no returningId there), BIGINT timestamp columns, and the
// same partial-unique-index shape as appeals.js (one open ticket per
// guild+user) — though unlike appeals.js, createTicket() doesn't catch a
// violation itself (callers are expected to check getOpenTicket() first), so
// there's no cross-dialect error-message concern here.
import './helpers/isolateSqlite.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { closePostgres } from '../src/db/driver.js';
import { ticketCases } from './helpers/ticketCases.js';

const url = process.env.DATABASE_URL;

test(
  'tickets against a real Postgres connection',
  { skip: !url && 'DATABASE_URL not set (sqlite-only run)' },
  async (t) => {
    const {
      getOpenTicket,
      getTicket,
      createTicket,
      addTicketMessage,
      closeTicket,
      markStaffSeen,
      listTickets,
      ticketMessages,
      openTicketCount,
      unreadTicketCount,
    } = await import('../src/db/tickets.js');

    t.after(async () => {
      await closePostgres();
    });

    const G = `pgtest-tickets-${Date.now()}`;

    await t.test('createTicket returns a real id via RETURNING id; getOpenTicket finds it', async () => {
      assert.equal(await getOpenTicket(G, 'u1'), undefined);
      const ticket = await createTicket(G, 'u1');
      assert.ok(Number.isInteger(ticket.id) && ticket.id > 0);
      assert.equal((await getOpenTicket(G, 'u1')).id, ticket.id);
      assert.equal((await getTicket(ticket.id)).id, ticket.id);
      // BIGINT columns come back as strings from postgres.js unless coerced —
      // new Date() on the raw string throws "Invalid time value" wherever a
      // timestamp is later formatted (modules/tickets.js's fmtTs).
      assert.equal(typeof ticket.created_at, 'number');
      assert.equal(typeof ticket.last_at, 'number');
      assert.equal(ticket.closed_at, null);
    });

    await t.test('addTicketMessage stores + orders messages; ticketMessages(after) filters', async () => {
      const ticket = await createTicket(G, 'u2');
      await addTicketMessage(ticket.id, { authorId: 'u2', authorKind: 'user', content: 'hello' });
      await addTicketMessage(ticket.id, {
        authorId: 'staff1',
        authorKind: 'staff',
        content: 'hi',
        attachments: ['http://x/y.png'],
      });
      const rows = await ticketMessages(ticket.id);
      assert.equal(rows.length, 2);
      assert.deepEqual(rows[1].attachments, ['http://x/y.png']);
      assert.equal(typeof rows[0].created_at, 'number');
      const after = await ticketMessages(ticket.id, rows[0].id);
      assert.equal(after.length, 1);
    });

    await t.test('closeTicket, markStaffSeen, openTicketCount/unreadTicketCount, listTickets', async () => {
      const guild = `${G}-count`;
      const t1 = await createTicket(guild, 'u3');
      const t2 = await createTicket(guild, 'u4');
      await addTicketMessage(t1.id, { authorId: 'u3', authorKind: 'user', content: 'a' });
      await addTicketMessage(t2.id, { authorId: 'u4', authorKind: 'user', content: 'b' });

      assert.equal(await openTicketCount(guild), 2);
      assert.equal(await unreadTicketCount(guild), 2);

      await markStaffSeen(t1.id);
      assert.equal(await unreadTicketCount(guild), 1);

      await closeTicket(t2.id, 'mod1');
      const closed = await getTicket(t2.id);
      assert.equal(closed.status, 'closed');
      assert.equal(closed.closed_by, 'mod1');
      assert.equal(typeof closed.closed_at, 'number');
      assert.equal(await openTicketCount(guild), 1);

      const openList = await listTickets(guild, 'open', 10);
      assert.ok(openList.some((r) => r.id === t1.id));
      const closedList = await listTickets(guild, 'closed', 10);
      assert.ok(closedList.some((r) => r.id === t2.id));
    });

    // The web-ticket additions (helpers/ticketCases.js; the SQLite file runs the same cases).
    const tk = await import('../src/db/tickets.js');
    const tw = await import('../src/db/ticketWeb.js');
    for (const c of ticketCases(`pg${Date.now()}`, 'tickets')) {
      await t.test(c.name, () => c.run({ tk, tw }, c.guild));
    }

    // The old "one open ticket per member" index covered web tickets too. It has to be gone, and the next
    // start-up must not make it again (the bootstrap used to create it on every boot).
    await t.test('the old unique index is dropped, and a restart does not bring it back', async () => {
      const { default: postgres } = await import('postgres');
      const raw = postgres(url);
      try {
        const indexes = async () =>
          await raw`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'tickets'`;
        const names = async () => (await indexes()).map((r) => r.indexname);

        const have = await names();
        assert.equal(have.includes('idx_tickets_open_user'), false, 'dropped by the bootstrap');
        const dm = (await indexes()).find((r) => r.indexname === 'idx_tickets_open_dm_user');
        assert.ok(dm, 'the DM-only unique index exists');
        assert.match(dm.indexdef, /UNIQUE/);
        assert.match(dm.indexdef, /source/);
        for (const name of ['idx_tickets_member', 'idx_tickets_assignee'])
          assert.ok(have.includes(name), name);

        // An old database: an index of the old name is back, then the server starts again. (Not unique here:
        // the real one would turn away the DM + web pairs other test files create in this same database.)
        await raw.unsafe(
          "CREATE INDEX idx_tickets_open_user ON tickets (guild_id, user_id) WHERE status = 'open'"
        );
        assert.ok((await names()).includes('idx_tickets_open_user'));
        await closePostgres(); // the next query runs the bootstrap again, as a restart does
        await tk.getTicket(1);
        assert.equal(
          (await names()).includes('idx_tickets_open_user'),
          false,
          'dropped again on the next boot'
        );
        await closePostgres();
        await tk.getTicket(1);
        assert.equal((await names()).includes('idx_tickets_open_user'), false, 'and it stays dropped');
      } finally {
        await raw.end({ timeout: 1 });
      }
    });
  }
);
