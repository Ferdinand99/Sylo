// The ticket lock on Postgres, shown without any timing luck: a test holds the lock of one ticket in its own
// transaction, and every write that must not interleave with another write to that ticket has to wait for it. Without
// the lock the write goes straight through (READ COMMITTED lets two of them both pass a check made before the other's
// insert), and these tests fail. Writes to another ticket are not held up.
import './helpers/isolateSqlite.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { closePostgres } from '../src/db/driver.js';

const url = process.env.DATABASE_URL;
const HOLD_MS = 700;

test(
  'writes to a ticket wait for its lock',
  { skip: !url && 'DATABASE_URL not set (sqlite-only run)' },
  async (t) => {
    const tk = await import('../src/db/tickets.js');
    const { transaction } = await import('../src/db/driver.js');
    t.after(async () => {
      await closePostgres();
    });
    const G = `lock${Date.now()}`;

    /** Hold the lock of a ticket for HOLD_MS and start `write` while it is held. */
    async function whileLocked(ticketId, write) {
      let acquired;
      const gotLock = new Promise((resolve) => (acquired = resolve));
      const holder = transaction(function* (tx) {
        yield tx.get('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', tk.ticketLockKey(ticketId));
        acquired();
        yield tx.get('SELECT pg_sleep(?)', HOLD_MS / 1000);
      });
      await gotLock;
      const started = Date.now();
      const op = write();
      const early = await Promise.race([
        op.then(() => 'done'),
        new Promise((resolve) => setTimeout(() => resolve('waiting'), HOLD_MS / 2)),
      ]);
      await holder;
      const result = await op;
      return { early, waited: Date.now() - started, result };
    }

    const fresh = async (user) => {
      const ticket = await tk.createWebTicket(G, user, { categoryId: 'c', categoryLabel: 'C' });
      await tk.addTicketMessage(ticket.id, { authorId: user, authorKind: 'user', content: 'hi' });
      return ticket;
    };

    await t.test('a staff reply (and its collision check) waits', async () => {
      const ticket = await fresh('u-reply');
      const { early, waited, result } = await whileLocked(ticket.id, () =>
        tk.postStaffReply(ticket.id, { authorId: 'nova', content: 'hello', seenUpTo: 0, announceJoin: true })
      );
      assert.equal(early, 'waiting', 'the write did not go through while the lock was held');
      assert.ok(waited >= HOLD_MS * 0.8, `it waited ${waited} ms`);
      assert.ok(result.conflict || result.id, 'and then it ran');
    });

    await t.test('a member message waits', async () => {
      const ticket = await fresh('u-member');
      const { early, waited, result } = await whileLocked(ticket.id, () =>
        tk.postMemberMessage(G, 'u-member', ticket.id, { content: 'hello' })
      );
      assert.equal(early, 'waiting');
      assert.ok(waited >= HOLD_MS * 0.8);
      assert.ok(result.id);
    });

    await t.test('a close waits, and a member message behind it is refused', async () => {
      const ticket = await fresh('u-close');
      let message;
      const { early, waited, result } = await whileLocked(ticket.id, () => {
        const close = tk.closeTicket(ticket.id, 'nova');
        message = tk.postMemberMessage(G, 'u-close', ticket.id, { content: 'too late?' });
        return close;
      });
      assert.equal(early, 'waiting');
      assert.ok(waited >= HOLD_MS * 0.8);
      assert.equal(result, true);
      const posted = await message;
      // Whichever of the two took the lock first: a message is stored only if it came in before the close, and then
      // the ticket was open; one that came after is refused. Both orders are fine, a message after the close is not.
      const row = await tk.getTicket(ticket.id);
      assert.equal(row.status, 'closed');
      if (posted.id) assert.equal((await tk.memberTicketMessages(G, 'u-close', ticket.id)).length, 1);
      else assert.deepEqual(posted, { closed: true });
      assert.deepEqual(await tk.postMemberMessage(G, 'u-close', ticket.id, { content: 'later' }), {
        closed: true,
      });
    });

    await t.test('the "joined" line waits', async () => {
      const ticket = await fresh('u-join');
      const { early, waited, result } = await whileLocked(ticket.id, () =>
        tk.addJoinedLine(ticket.id, 'nova')
      );
      assert.equal(early, 'waiting');
      assert.ok(waited >= HOLD_MS * 0.8);
      assert.ok(result > 0);
    });

    await t.test('a write to another ticket is not held up', async () => {
      const held = await fresh('u-held');
      const other = await fresh('u-other');
      const { early, result } = await whileLocked(held.id, () =>
        tk.postStaffReply(other.id, { authorId: 'nova', content: 'free', announceJoin: true })
      );
      assert.equal(early, 'done', 'the lock is per ticket');
      assert.ok(result.id);
    });

    await t.test(
      'two replies against the same view, one of them started while the lock is held: one wins',
      async () => {
        const ticket = await fresh('u-two');
        const seen = (await tk.ticketMessages(ticket.id)).at(-1).id;
        let second;
        const { result: first } = await whileLocked(ticket.id, () => {
          second = tk.postStaffReply(ticket.id, { authorId: 'bolt', content: 'second', seenUpTo: seen });
          return tk.postStaffReply(ticket.id, { authorId: 'nova', content: 'first', seenUpTo: seen });
        });
        const results = [first, await second];
        assert.equal(results.filter((r) => r.id).length, 1, JSON.stringify(results));
        assert.equal(results.filter((r) => r.conflict).length, 1);
      }
    );

    await t.test(
      'a write that waits longer than the lock timeout gives up with TicketBusyError, and frees its connection',
      async () => {
        const ticket = await fresh('u-timeout');
        const old = tk.lockSettings.timeoutMs;
        tk.lockSettings.timeoutMs = 200;
        try {
          // Many writers queue on one held lock: each gives up after the timeout instead of holding a pool connection
          // until the holder is done, so a plain read of anything else is not starved.
          let acquired;
          const got = new Promise((resolve) => (acquired = resolve));
          const holder = transaction(function* (tx) {
            yield tx.get('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', tk.ticketLockKey(ticket.id));
            acquired();
            yield tx.get('SELECT pg_sleep(?)', 1.2);
          });
          await got;
          const started = Date.now();
          const writers = Array.from({ length: 15 }, () =>
            tk.postMemberMessage(G, 'u-timeout', ticket.id, { content: 'queued' }).then(
              () => 'wrote',
              (err) => err
            )
          );
          await new Promise((r) => setTimeout(r, 450));
          const read = Date.now();
          await tk.getTicket(ticket.id);
          assert.ok(Date.now() - read < 400, 'a plain read is not starved by the queue');
          const results = await Promise.all(writers);
          assert.ok(Date.now() - started < 1000, 'every waiter gave up well before the holder finished');
          for (const r of results) {
            assert.ok(r instanceof tk.TicketBusyError, String(r));
            assert.equal(r.status, 503);
          }
          await holder;
          assert.ok(
            (await tk.postMemberMessage(G, 'u-timeout', ticket.id, { content: 'later' })).id,
            'free again'
          );
          const created = tk.createWebTicket(G, 'u-timeout-2', {
            categoryId: 'c',
            categoryLabel: 'C',
            maxOpen: 3,
          });
          assert.ok((await created).id);
        } finally {
          tk.lockSettings.timeoutMs = old;
        }
      }
    );
  }
);
