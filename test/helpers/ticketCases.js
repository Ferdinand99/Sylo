// The cases of the ticket data layer (src/db/tickets.js and src/db/ticketWeb.js), written once and run by
// both test files of each: the SQLite one (tickets.test.js, ticketWeb.test.js) and the Postgres twin
// (*.postgres.test.js). Each case is `{ name, run }`; `run` gets the two modules and a guild id that
// no other case uses, so the cases never see each other's rows.
//
// Not a test file itself (it sits in helpers/), and it imports nothing from src/: the caller imports
// the modules after its own DB setup (tmpDb.js / isolateSqlite.js) and hands them in.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

/** A fresh file id, so cases never collide on the one primary key in a shared database. */
const newFileId = () => randomBytes(16).toString('hex');

/** Ticket numbers of a list, for readable assertions. */
const ids = (rows) => rows.map((t) => t.id);

/**
 * @param {string} prefix  makes the guild ids unique per run (a Postgres database outlives a run)
 * @param {'tickets'|'web'} only  which file's cases: 'tickets' (db/tickets.js) or 'web' (db/ticketWeb.js)
 * @returns {Array<{ name: string, run: (m: { tk: any, tw: any }, g: string) => Promise<void> }>}
 */
export function ticketCases(prefix, only) {
  let n = 0;
  let group = 'tickets';
  const cases = [];
  const add = (name, run, g = group) => {
    n += 1;
    if (g === only) cases.push({ name, run, guild: `${prefix}-tc-${n}` });
  };

  add('a DM ticket and two web tickets for one member exist side by side', async ({ tk }, G) => {
    const dm = await tk.createTicket(G, 'u1');
    const w1 = await tk.createWebTicket(G, 'u1', { categoryId: 'report', categoryLabel: '🚩 Report' });
    const w2 = await tk.createWebTicket(G, 'u1', { categoryId: 'help', categoryLabel: '❓ Help' });
    assert.equal(new Set([dm.id, w1.id, w2.id]).size, 3);
    assert.equal(dm.source, 'dm');
    assert.equal(dm.waiting_on, 'staff');
    assert.equal(dm.category_id, '');
    assert.equal(w1.source, 'web');
    assert.equal(w1.status, 'open');
    assert.equal(w1.waiting_on, 'staff');
    assert.equal(w1.category_id, 'report');
    assert.equal(w1.category_label, '🚩 Report');
    assert.equal(w1.assignee_id, null);
    assert.equal(w1.last_staff_at, 0);
    assert.equal(w1.member_seen_at, 0);
    assert.equal(w2.category_id, 'help');
    assert.equal(typeof w1.created_at, 'number');
    assert.equal(typeof w1.last_staff_at, 'number');
    assert.equal(typeof w1.member_seen_at, 'number');
  });

  add('the DM unique index still refuses a second open DM ticket', async ({ tk }, G) => {
    await tk.createTicket(G, 'u1');
    await assert.rejects(() => tk.createTicket(G, 'u1'), /unique|23505/i);
    // And a closed one does not count: the member may open a new DM ticket afterwards.
    const first = await tk.getOpenTicket(G, 'u1');
    await tk.closeTicket(first.id, 'mod');
    const second = await tk.createTicket(G, 'u1');
    assert.notEqual(second.id, first.id);
  });

  add('web tickets never block, and are never blocked by, the DM unique index', async ({ tk }, G) => {
    for (let i = 0; i < 4; i += 1) await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    const dm = await tk.createTicket(G, 'u1');
    assert.equal(dm.source, 'dm');
    assert.equal(await tk.countOpenWeb(G, 'u1'), 4);
  });

  add(
    'getOpenTicket, openTicketGuildKeys and openOrCreateTicket never see web tickets',
    async ({ tk }, G) => {
      // openTicketGuildKeys looks across servers, so this member must be one no other case uses.
      const U = `${G}-member`;
      const web = await tk.createWebTicket(G, U, { categoryId: 'c', categoryLabel: 'C' });
      assert.equal(await tk.getOpenTicket(G, U), undefined, 'a web ticket is not the DM ticket');
      assert.deepEqual(await tk.openTicketGuildKeys(U), [], 'a DM to the bot must not continue a web ticket');
      const made = await tk.openOrCreateTicket(G, U);
      assert.equal(made.created, true, 'a DM opens its own ticket next to the web one');
      assert.notEqual(made.ticket.id, web.id);
      assert.equal(made.ticket.source, 'dm');
      assert.deepEqual(await tk.openTicketGuildKeys(U), [G], 'now the DM ticket is found, once');
      const again = await tk.openOrCreateTicket(G, U);
      assert.equal(again.created, false);
      assert.equal(again.ticket.id, made.ticket.id);
    }
  );

  add('countOpenWeb counts open web tickets of one member in one guild', async ({ tk }, G) => {
    await tk.createTicket(G, 'u1'); // DM: not counted
    const a = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    await tk.createWebTicket(G, 'u2', { categoryId: 'c', categoryLabel: 'C' });
    await tk.createWebTicket(`${G}-other`, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    assert.equal(await tk.countOpenWeb(G, 'u1'), 2);
    await tk.closeTicket(a.id, 'mod');
    assert.equal(await tk.countOpenWeb(G, 'u1'), 1);
    assert.equal(await tk.countOpenWeb(G, 'nobody'), 0);
  });

  add(
    'memberTickets lists only the member’s web tickets, newest first, with preview and unread',
    async ({ tk }, G) => {
      await tk.createTicket(G, 'u1'); // DM: not in the member page
      const a = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
      await tk.addTicketMessage(a.id, { authorId: 'u1', authorKind: 'user', content: 'first' });
      const b = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
      await tk.addTicketMessage(b.id, { authorId: 'u1', authorKind: 'user', content: 'second' });
      await tk.createWebTicket(G, 'u2', { categoryId: 'c', categoryLabel: 'C' });
      await tk.createWebTicket(`${G}-other`, 'u1', { categoryId: 'c', categoryLabel: 'C' });
      // A later message in `a` puts it on top.
      await new Promise((r) => setTimeout(r, 5));
      await tk.addTicketMessage(a.id, { authorId: 'staff1', authorKind: 'staff', content: 'answer here' });

      const list = await tk.memberTickets(G, 'u1');
      assert.deepEqual(ids(list), [a.id, b.id]);
      assert.equal(list[0].preview, 'answer here');
      assert.equal(list[0].previewKind, 'staff');
      assert.equal(list[0].unread, true, 'staff replied and the member has not opened it');
      assert.equal(list[1].unread, false);
      await tk.markMemberSeen(G, 'u1', a.id);
      assert.equal((await tk.memberTickets(G, 'u1'))[0].unread, false);
      assert.deepEqual(await tk.memberTickets(G, 'nobody'), []);
    }
  );

  add(
    'addTicketMessage returns the id; a staff message sets last_staff_at, others do not',
    async ({ tk }, G) => {
      const t = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
      const m1 = await tk.addTicketMessage(t.id, { authorId: 'u1', authorKind: 'user', content: 'a' });
      assert.ok(Number.isInteger(m1.id) && m1.id > 0, 'a real message id');
      assert.equal((await tk.getTicket(t.id)).last_staff_at, 0);
      const m2 = await tk.addTicketMessage(t.id, { authorId: 'u1', authorKind: 'system', content: 'sys' });
      assert.ok(m2.id > m1.id);
      assert.equal((await tk.getTicket(t.id)).last_staff_at, 0, 'a system message is not a staff reply');
      const m3 = await tk.addTicketMessage(t.id, { authorId: 'staff', authorKind: 'staff', content: 'b' });
      assert.ok(m3.id > m2.id);
      const row = await tk.getTicket(t.id);
      assert.ok(row.last_staff_at > 0);
      assert.equal(row.last_staff_at, row.last_at);
      assert.deepEqual(
        (await tk.ticketMessages(t.id)).map((m) => m.id),
        [m1.id, m2.id, m3.id]
      );
    }
  );

  add('setAssignee is compare-and-set', async ({ tk }, G) => {
    const t = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    assert.equal(await tk.setAssignee(t.id, 'nova', null), true, 'nobody had it');
    assert.equal((await tk.getTicket(t.id)).assignee_id, 'nova');
    assert.equal(await tk.setAssignee(t.id, 'bolt', null), false, 'somebody else was first');
    assert.equal((await tk.getTicket(t.id)).assignee_id, 'nova', 'the loser changed nothing');
    assert.equal(await tk.setAssignee(t.id, 'bolt', 'wrong'), false);
    assert.equal(await tk.setAssignee(t.id, 'bolt', 'nova'), true);
    assert.equal(await tk.setAssignee(t.id, null, 'bolt'), true, 'unassign');
    assert.equal((await tk.getTicket(t.id)).assignee_id, null);
    assert.equal(await tk.setAssignee(t.id, null, null), true, 'null to null is a no-op that still holds');
    assert.equal(await tk.setAssignee(999_999_999, 'nova', null), false, 'no such ticket');
  });

  add('two assignments racing: exactly one wins', async ({ tk }, G) => {
    const t = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    const results = await Promise.all([
      tk.setAssignee(t.id, 'nova', null),
      tk.setAssignee(t.id, 'bolt', null),
      tk.setAssignee(t.id, 'pixel', null),
    ]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal((await tk.getTicket(t.id)).assignee_id, ['nova', 'bolt', 'pixel'][results.indexOf(true)]);
  });

  add('setWaitingOn, setCategory, reopenTicket and markMemberSeen', async ({ tk }, G) => {
    const web = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    const dm = await tk.createTicket(G, 'u2');

    await tk.setWaitingOn(web.id, 'member');
    assert.equal((await tk.getTicket(web.id)).waiting_on, 'member');
    await tk.setWaitingOn(web.id, 'staff');
    assert.equal((await tk.getTicket(web.id)).waiting_on, 'staff');
    await assert.rejects(() => tk.setWaitingOn(web.id, 'nobody'), /waiting_on/);

    assert.equal(await tk.setCategory(web.id, { categoryId: 'help', categoryLabel: '❓ Help' }), true);
    const moved = await tk.getTicket(web.id);
    assert.equal(moved.category_id, 'help');
    assert.equal(moved.category_label, '❓ Help');
    assert.equal(
      await tk.setCategory(dm.id, { categoryId: 'help', categoryLabel: 'x' }),
      false,
      'DM tickets have none'
    );
    assert.equal((await tk.getTicket(dm.id)).category_id, '');

    // Reopen: web tickets only, and only closed ones.
    assert.equal(await tk.reopenTicket(web.id), false, 'it is not closed');
    await tk.closeTicket(web.id, 'mod');
    await tk.closeTicket(dm.id, 'mod');
    assert.equal(await tk.reopenTicket(dm.id), false, 'a closed DM ticket stays closed');
    assert.equal((await tk.getTicket(dm.id)).status, 'closed');
    assert.equal(await tk.reopenTicket(web.id), true);
    const reopened = await tk.getTicket(web.id);
    assert.equal(reopened.status, 'open');
    assert.equal(reopened.closed_at, null);
    assert.equal(reopened.closed_by, null);
    assert.equal(reopened.waiting_on, 'staff');

    assert.equal((await tk.getTicket(web.id)).member_seen_at, 0);
    await tk.markMemberSeen(G, 'u1', web.id);
    assert.ok((await tk.getTicket(web.id)).member_seen_at > 0);
  });

  add('listInbox: DM and web tickets in one list, newest first, with the view filters', async ({ tk }, G) => {
    const dm = await tk.createTicket(G, 'u1');
    const w1 = await tk.createWebTicket(G, 'u2', { categoryId: 'report', categoryLabel: 'Report' });
    const w2 = await tk.createWebTicket(G, 'u3', { categoryId: 'help', categoryLabel: 'Help' });
    await tk.addTicketMessage(dm.id, { authorId: 'u1', authorKind: 'user', content: 'dm text' });
    await new Promise((r) => setTimeout(r, 5));
    await tk.addTicketMessage(w1.id, { authorId: 'u2', authorKind: 'user', content: 'web one' });
    await new Promise((r) => setTimeout(r, 5));
    await tk.addTicketMessage(w2.id, { authorId: 'u3', authorKind: 'user', content: 'web two' });
    await tk.setAssignee(w1.id, 'nova', null);

    const all = await tk.listInbox(G, { view: 'all', me: 'nova' });
    assert.deepEqual(ids(all), [w2.id, w1.id, dm.id]);
    assert.deepEqual(
      all.map((t) => t.source),
      ['web', 'web', 'dm']
    );
    assert.equal(all[0].preview, 'web two');
    assert.equal(all[0].previewKind, 'user');
    assert.equal(all[0].unread, true);
    assert.equal(typeof all[0].last_at, 'number');
    assert.deepEqual(ids(await tk.listInbox(G, { me: 'nova' })), ids(all), 'all is the default view');
    assert.deepEqual(ids(await tk.listInbox(G, { view: 'mine', me: 'nova' })), [w1.id]);
    assert.deepEqual(ids(await tk.listInbox(G, { view: 'mine', me: 'bolt' })), []);
    assert.deepEqual(ids(await tk.listInbox(G, { view: 'unassigned', me: 'nova' })), [w2.id, dm.id]);
    assert.deepEqual(ids(await tk.listInbox(G, { view: 'all', me: 'nova', limit: 2 })), [w2.id, w1.id]);
    assert.deepEqual(await tk.listInbox(`${G}-empty`, { view: 'all', me: 'nova' }), []);
  });

  add('listInbox: status tabs follow status and waiting_on', async ({ tk }, G) => {
    const open = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    const waiting = await tk.createWebTicket(G, 'u2', { categoryId: 'c', categoryLabel: 'C' });
    const solved = await tk.createWebTicket(G, 'u3', { categoryId: 'c', categoryLabel: 'C' });
    const dmOpen = await tk.createTicket(G, 'u4');
    await tk.setWaitingOn(waiting.id, 'member');
    await tk.closeTicket(solved.id, 'mod');
    const q = (status) => tk.listInbox(G, { view: 'all', me: 'x', status }).then(ids);
    assert.deepEqual(
      (await q('open')).sort(),
      [open.id, dmOpen.id].sort(),
      'Open: status open, waiting on staff'
    );
    assert.deepEqual(await q('waiting'), [waiting.id]);
    assert.deepEqual(await q('solved'), [solved.id]);
    assert.equal((await q(undefined)).length, 4, 'no status filter: everything');
    assert.equal((await q('')).length, 4);
    assert.equal((await q('bogus')).length, 4, 'an unknown status is no filter');
  });

  add(
    'retryBusy: tries a busy write again, throws anything else at once, and gives up after the last try',
    async ({ tk }) => {
      let calls = 0;
      const busyTwice = async () => {
        calls += 1;
        if (calls < 3) throw new tk.TicketBusyError();
        return 'done';
      };
      assert.equal(await tk.retryBusy(busyTwice, { waitMs: 1 }), 'done');
      assert.equal(calls, 3);
      let other = 0;
      await assert.rejects(
        tk.retryBusy(
          async () => {
            other += 1;
            throw new Error('disk on fire');
          },
          { waitMs: 1 }
        ),
        /disk on fire/
      );
      assert.equal(other, 1, 'not tried again');
      let always = 0;
      await assert.rejects(
        tk.retryBusy(
          async () => {
            always += 1;
            throw new tk.TicketBusyError();
          },
          { tries: 4, waitMs: 1 }
        ),
        (err) => err instanceof tk.TicketBusyError
      );
      assert.equal(always, 4);
    }
  );

  add('listInbox: "active" is open and waiting together, and never a solved ticket', async ({ tk }, G) => {
    const open = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    const waiting = await tk.createWebTicket(G, 'u2', { categoryId: 'c', categoryLabel: 'C' });
    const solved = await tk.createWebTicket(G, 'u3', { categoryId: 'c', categoryLabel: 'C' });
    const dm = await tk.createTicket(G, 'u4');
    await tk.setWaitingOn(waiting.id, 'member');
    await tk.closeTicket(solved.id, 'mod');
    const active = await tk.listInbox(G, { status: 'active' }).then(ids);
    assert.deepEqual(active.sort(), [open.id, waiting.id, dm.id].sort());
  });

  add('countEarlierTickets: the other tickets in this server, DM and web, any status', async ({ tk }, G) => {
    const a = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    const b = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    const dm = await tk.createTicket(G, 'u1');
    await tk.closeTicket(a.id, 'mod');
    await tk.createWebTicket(G, 'u2', { categoryId: 'c', categoryLabel: 'C' });
    await tk.createWebTicket(`${G}-other`, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    assert.equal(await tk.countEarlierTickets(G, 'u1', dm.id), 2);
    assert.equal(await tk.countEarlierTickets(G, 'u1', b.id), 2);
    assert.equal(await tk.countEarlierTickets(G, 'u2', 0), 1);
    assert.equal(await tk.countEarlierTickets(G, 'nobody', 1), 0);
  });

  add('listInbox: category filter, and the ticket, member and text searches', async ({ tk }, G) => {
    const a = await tk.createWebTicket(G, 'member-1', { categoryId: 'report', categoryLabel: 'Report' });
    const b = await tk.createWebTicket(G, 'member-2', { categoryId: 'help', categoryLabel: 'Help' });
    const dm = await tk.createTicket(G, 'member-3');
    await tk.addTicketMessage(a.id, {
      authorId: 'member-1',
      authorKind: 'user',
      content: 'The Quick brown fox',
    });
    await tk.addTicketMessage(b.id, { authorId: 'member-2', authorKind: 'user', content: '100% sure_thing' });
    await tk.addTicketMessage(dm.id, {
      authorId: 'member-3',
      authorKind: 'user',
      content: 'a dm about foxes',
    });
    const find = (opts) => tk.listInbox(G, { view: 'all', me: 'x', ...opts }).then(ids);

    assert.deepEqual(await find({ category: 'report' }), [a.id]);
    assert.deepEqual(await find({ category: 'nope' }), []);

    assert.deepEqual(await find({ q: String(b.id) }), [b.id], 'by ticket number');
    assert.deepEqual(await find({ q: `#${b.id}` }), [b.id], 'by #number');
    assert.deepEqual(await find({ q: 'member-3' }), [dm.id], 'by member id');

    // Text is searched only when the caller says the viewer may read content (View level may not).
    assert.deepEqual(await find({ q: 'quick' }), [], 'no content search by default');
    assert.deepEqual(
      (await find({ q: 'FOX', searchContent: true })).sort(),
      [a.id, dm.id].sort(),
      'case-insensitive'
    );
    assert.deepEqual(
      await find({ q: '100%', searchContent: true }),
      [b.id],
      'a % is a character, not a wildcard'
    );
    assert.deepEqual(await find({ q: '%', searchContent: true }), [b.id], 'a lone % matches only a real %');
    assert.deepEqual(await find({ q: 'sure_th', searchContent: true }), [b.id]);
    assert.deepEqual(await find({ q: 'sure-th', searchContent: true }), [], 'a _ is not a wildcard either');
    assert.deepEqual(await find({ q: 'x\\y', searchContent: true }), [], 'a backslash is just a character');
    assert.deepEqual(
      await find({ q: '   ', searchContent: true }).then((r) => r.length),
      3,
      'a blank q is no filter'
    );
    assert.deepEqual(await find({ q: "'; DROP TABLE tickets; --", searchContent: true }), []);
    assert.equal((await tk.listInbox(G, { view: 'all', me: 'x' })).length, 3, 'the table is still there');
  });

  add(
    'listInbox: notes are searched with the content, never otherwise',
    async ({ tk, tw }, G) => {
      const t = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
      await tw.addNote(t.id, G, 'nova', 'looks like a repeat offender');
      const find = (opts) =>
        tk.listInbox(G, { view: 'all', me: 'x', q: 'repeat offender', ...opts }).then(ids);
      assert.deepEqual(await find({}), []);
      assert.deepEqual(await find({ searchContent: true }), [t.id]);
    },
    'web'
  );

  add('inboxCounts: open tickets for mine, unassigned and all', async ({ tk }, G) => {
    const a = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    const b = await tk.createWebTicket(G, 'u2', { categoryId: 'c', categoryLabel: 'C' });
    const c = await tk.createWebTicket(G, 'u3', { categoryId: 'c', categoryLabel: 'C' });
    await tk.createTicket(G, 'u4');
    await tk.setAssignee(a.id, 'nova', null);
    await tk.setAssignee(b.id, 'bolt', null);
    await tk.setWaitingOn(c.id, 'member'); // still open, still counted
    assert.deepEqual(await tk.inboxCounts(G, 'nova'), { mine: 1, unassigned: 2, all: 4 });
    await tk.closeTicket(a.id, 'mod'); // solved tickets are not counted
    assert.deepEqual(await tk.inboxCounts(G, 'nova'), { mine: 0, unassigned: 2, all: 3 });
    assert.deepEqual(await tk.inboxCounts(`${G}-none`, 'nova'), { mine: 0, unassigned: 0, all: 0 });
  });

  add(
    'inboxListCounts: what the list holds for the view and status tab, solved tickets included',
    async ({ tk }, G) => {
      const a = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
      const b = await tk.createWebTicket(G, 'u2', { categoryId: 'c', categoryLabel: 'C' });
      await tk.setAssignee(a.id, 'nova', null);
      await tk.setWaitingOn(b.id, 'member');
      await tk.closeTicket(a.id, 'mod');
      // The default list shows the open ticket and the solved one, so All is 2 (and Mine 1: the solved one is nova's).
      assert.deepEqual(await tk.inboxListCounts(G, 'nova'), { mine: 1, unassigned: 1, all: 2 });
      assert.deepEqual(await tk.inboxListCounts(G, 'nova', 'solved'), { mine: 1, unassigned: 0, all: 1 });
      assert.deepEqual(await tk.inboxListCounts(G, 'nova', 'waiting'), { mine: 0, unassigned: 1, all: 1 });
      assert.deepEqual(await tk.inboxListCounts(G, 'nova', 'open'), { mine: 0, unassigned: 0, all: 0 });
      assert.deepEqual(await tk.inboxListCounts(`${G}-none`, 'nova'), { mine: 0, unassigned: 0, all: 0 });
    }
  );

  add('a #id or number search never finds a ticket of another server', async ({ tk }, G) => {
    const mine = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    const theirs = await tk.createWebTicket(`${G}-other`, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    await tk.addTicketMessage(theirs.id, { authorId: 'u1', authorKind: 'user', content: 'secret text' });
    for (const q of [`#${theirs.id}`, String(theirs.id), 'u1-never', 'secret']) {
      const found = await tk.listInbox(G, { view: 'all', me: 'x', q, searchContent: true }).then(ids);
      assert.equal(found.includes(theirs.id), false, q);
    }
    assert.deepEqual(await tk.listInbox(G, { view: 'all', me: 'x', q: `#${mine.id}` }).then(ids), [mine.id]);
    assert.deepEqual(
      await tk.listInbox(G, { view: 'all', me: 'x', q: 'u1' }).then(ids),
      [mine.id],
      'by member id, in this server'
    );
  });

  add('the case-insensitive search folds A to Z only, the same on both databases', async ({ tk }, G) => {
    const t = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    await tk.addTicketMessage(t.id, {
      authorId: 'u1',
      authorKind: 'user',
      content: 'Ørn and FOX and Éclair',
    });
    const find = (q) => tk.listInbox(G, { view: 'all', me: 'x', q, searchContent: true }).then(ids);
    assert.deepEqual(await find('fox'), [t.id]);
    assert.deepEqual(await find('FoX'), [t.id]);
    assert.deepEqual(await find('Ørn'), [t.id], 'a letter outside A to Z matches by exact case');
    assert.deepEqual(await find('ørn'), [], 'and not by folding it');
    assert.deepEqual(await find('éclair'), []);
    assert.deepEqual(await find('Éclair'), [t.id]);
  });

  add(
    'createWebTicket with maxOpen is atomic: parallel creates never go past the limit',
    async ({ tk }, G) => {
      const make = () => tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C', maxOpen: 3 });
      const results = await Promise.all(Array.from({ length: 12 }, make));
      assert.equal(results.filter(Boolean).length, 3, 'exactly three got a ticket');
      assert.equal(results.filter((r) => r === null).length, 9);
      assert.equal(await tk.countOpenWeb(G, 'u1'), 3);
      // Another member and another server have their own three; a closed ticket frees a place.
      assert.ok(await tk.createWebTicket(G, 'u2', { categoryId: 'c', categoryLabel: 'C', maxOpen: 3 }));
      assert.ok(
        await tk.createWebTicket(`${G}-b`, 'u1', { categoryId: 'c', categoryLabel: 'C', maxOpen: 3 })
      );
      assert.equal(
        await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C', maxOpen: 3 }),
        null
      );
      await tk.closeTicket(results.find(Boolean).id, 'mod');
      assert.ok(await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C', maxOpen: 3 }));
      // A DM ticket does not count.
      await tk.createTicket(G, 'u3');
      assert.ok(await tk.createWebTicket(G, 'u3', { categoryId: 'c', categoryLabel: 'C', maxOpen: 1 }));
      // Without a limit, no limit.
      for (let i = 0; i < 5; i += 1)
        assert.ok(await tk.createWebTicket(G, 'u4', { categoryId: 'c', categoryLabel: 'C' }));
    }
  );

  add('member reads are scoped to server, member and web tickets', async ({ tk }, G) => {
    const mine = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    const m1 = await tk.addTicketMessage(mine.id, { authorId: 'u1', authorKind: 'user', content: 'one' });
    await tk.addTicketMessage(mine.id, { authorId: 'staff', authorKind: 'staff', content: 'two' });
    const other = await tk.createWebTicket(G, 'u2', { categoryId: 'c', categoryLabel: 'C' });
    await tk.addTicketMessage(other.id, { authorId: 'u2', authorKind: 'user', content: 'not yours' });
    const elsewhere = await tk.createWebTicket(`${G}-other`, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    const dm = await tk.createTicket(G, 'u1');
    await tk.addTicketMessage(dm.id, { authorId: 'u1', authorKind: 'user', content: 'dm text' });

    assert.equal((await tk.getMemberTicket(G, 'u1', mine.id)).id, mine.id);
    for (const [g, u, id, why] of [
      [G, 'u2', mine.id, "another member's ticket"],
      [G, 'u1', other.id, "another member's ticket, asked as u1"],
      [`${G}-other`, 'u1', mine.id, 'right member, other server'],
      [G, 'u1', elsewhere.id, 'a ticket of another server, with this server\u2019s link'],
      [G, 'u1', dm.id, 'a DM ticket'],
      [G, 'u1', 999_999_999, 'no such ticket'],
      [G, 'u1', String(mine.id), 'an id that is not a number'],
      [G, 'u1', NaN, 'NaN'],
      [G, 'u1', 1.5, 'a fraction'],
      [G, 'u1', 2 ** 31, 'past int32 (Postgres would throw 22003)'],
      [G, 'u1', 3_000_000_000, 'far past int32'],
      [G, 'u1', 2 ** 53, 'past the safe integers'],
      [G, 'u1', 0, 'zero'],
      [G, 'u1', -1, 'negative'],
      [G, 'u1', undefined, 'nothing'],
    ]) {
      assert.equal(await tk.getMemberTicket(g, u, id), undefined, why);
      assert.deepEqual(await tk.memberTicketMessages(g, u, id), [], why);
      assert.equal(await tk.markMemberSeen(g, u, id), false, why);
    }
    assert.equal(
      (await tk.getTicket(other.id)).member_seen_at,
      0,
      'a refused markMemberSeen changed nothing'
    );

    const msgs = await tk.memberTicketMessages(G, 'u1', mine.id);
    assert.deepEqual(
      msgs.map((m) => m.content),
      ['one', 'two']
    );
    assert.deepEqual(
      (await tk.memberTicketMessages(G, 'u1', mine.id, m1.id)).map((m) => m.content),
      ['two']
    );
    // A cursor past int32 is a cursor past every message, not an error.
    for (const after of [2 ** 31, 3_000_000_000, 2 ** 53, Infinity]) {
      assert.deepEqual(await tk.memberTicketMessages(G, 'u1', mine.id, after), [], `after=${after}`);
    }
    for (const after of [NaN, -5, 1.5, 'abc', undefined, null]) {
      assert.equal((await tk.memberTicketMessages(G, 'u1', mine.id, after)).length, 2, `after=${after}`);
    }
    assert.equal(await tk.markMemberSeen(G, 'u1', mine.id), true);
    assert.ok((await tk.getMemberTicket(G, 'u1', mine.id)).member_seen_at > 0);
  });

  add(
    'postStaffReply: one locked write, only on an open ticket and when no newer staff reply exists',
    async ({ tk }, G) => {
      const t = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
      const first = await tk.addTicketMessage(t.id, { authorId: 'u1', authorKind: 'user', content: 'help' });
      const a = await tk.postStaffReply(t.id, { authorId: 'nova', content: 'one', seenUpTo: first.id });
      assert.ok(a.id > first.id);
      assert.equal(a.joinedId, null, 'no "joined" line unless asked for');
      const row = await tk.getTicket(t.id);
      assert.ok(row.last_staff_at > 0, 'last_staff_at is set like addTicketMessage does');
      assert.ok(row.last_at >= row.last_staff_at);
      assert.equal(row.waiting_on, 'member', 'the ticket waits on the member');
      // seen only the first message: a staff reply came in since
      assert.deepEqual(
        await tk.postStaffReply(t.id, { authorId: 'bolt', content: 'two', seenUpTo: first.id }),
        {
          conflict: true,
        }
      );
      assert.deepEqual(await tk.postStaffReply(t.id, { authorId: 'bolt', content: 'two', seenUpTo: 0 }), {
        conflict: true,
      });
      // seen up to the reply: fine, and a member message or a system line after it is not a collision
      const b = await tk.postStaffReply(t.id, { authorId: 'bolt', content: 'two', seenUpTo: a.id });
      assert.ok(b.id > a.id);
      await tk.addTicketMessage(t.id, { authorId: 'u1', authorKind: 'user', content: 'thanks' });
      await tk.addTicketMessage(t.id, { authorId: 'nova', authorKind: 'system', content: 'joined' });
      assert.ok((await tk.postStaffReply(t.id, { authorId: 'nova', content: 'three', seenUpTo: b.id })).id);
      assert.deepEqual(
        (await tk.ticketMessages(t.id)).filter((m) => m.author_kind === 'staff').map((m) => m.content),
        ['one', 'two', 'three']
      );
      // null means no check; an id past int32 reads as "after every message", junk as "after none"
      assert.ok(
        (await tk.postStaffReply(t.id, { authorId: 'nova', content: 'unchecked', seenUpTo: null })).id
      );
      assert.ok((await tk.postStaffReply(t.id, { authorId: 'nova', content: 'far', seenUpTo: 2 ** 40 })).id);
      assert.deepEqual(
        await tk.postStaffReply(t.id, { authorId: 'nova', content: 'junk', seenUpTo: 'abc' }),
        {
          conflict: true,
        }
      );
      // a ticket that does not exist, a bad id, and a closed ticket write nothing
      assert.deepEqual(await tk.postStaffReply(999_999_999, { authorId: 'nova', content: 'x' }), {
        gone: true,
      });
      assert.deepEqual(await tk.postStaffReply(2 ** 31, { authorId: 'nova', content: 'x' }), { gone: true });
      assert.deepEqual(await tk.postStaffReply('1', { authorId: 'nova', content: 'x' }), { gone: true });
      assert.equal(await tk.closeTicket(t.id, 'nova'), true);
      const count = (await tk.ticketMessages(t.id)).length;
      assert.deepEqual(await tk.postStaffReply(t.id, { authorId: 'nova', content: 'late' }), {
        closed: true,
      });
      assert.equal((await tk.ticketMessages(t.id)).length, count);
    }
  );

  add(
    'postStaffReply: the "joined" line is written with the reply that wins, once per person',
    async ({ tk }, G) => {
      const t = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
      const seen = (await tk.addTicketMessage(t.id, { authorId: 'u1', authorKind: 'user', content: 'hi' }))
        .id;
      const joined = async () =>
        (await tk.ticketMessages(t.id)).filter((m) => m.author_kind === 'system' && m.content === 'joined');
      const first = await tk.postStaffReply(t.id, {
        authorId: 'nova',
        content: 'a',
        seenUpTo: seen,
        announceJoin: true,
      });
      assert.ok(first.joinedId > 0 && first.joinedId < first.id, 'the line comes before the reply');
      const second = await tk.postStaffReply(t.id, { authorId: 'nova', content: 'b', announceJoin: true });
      assert.equal(second.joinedId, null, 'not again for the same person');
      // a reply that loses the collision leaves nothing behind, not even its "joined" line
      const lost = await tk.postStaffReply(t.id, {
        authorId: 'bolt',
        content: 'c',
        seenUpTo: seen,
        announceJoin: true,
      });
      assert.deepEqual(lost, { conflict: true });
      assert.deepEqual(
        (await joined()).map((m) => m.author_id),
        ['nova']
      );
      const bolt = await tk.postStaffReply(t.id, { authorId: 'bolt', content: 'c', announceJoin: true });
      assert.ok(bolt.joinedId > 0);
      assert.deepEqual(
        (await joined()).map((m) => m.author_id),
        ['nova', 'bolt']
      );
    }
  );

  add('addJoinedLine: once per person and ticket, also when asked in parallel', async ({ tk }, G) => {
    const t = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    const other = await tk.createWebTicket(G, 'u2', { categoryId: 'c', categoryLabel: 'C' });
    const ids = await Promise.all(Array.from({ length: 8 }, () => tk.addJoinedLine(t.id, 'nova')));
    assert.equal(ids.filter((id) => id !== null).length, 1);
    assert.equal(await tk.addJoinedLine(t.id, 'nova'), null);
    assert.ok(await tk.addJoinedLine(t.id, 'bolt'));
    assert.ok(await tk.addJoinedLine(other.id, 'nova'), 'another ticket has its own');
    assert.equal(await tk.addJoinedLine(999_999_999, 'nova'), null);
    assert.equal(await tk.addJoinedLine(2 ** 31, 'nova'), null);
    // only the system line "joined" counts, not a staff message with the same text
    const t2 = await tk.createWebTicket(G, 'u3', { categoryId: 'c', categoryLabel: 'C' });
    await tk.addTicketMessage(t2.id, { authorId: 'nova', authorKind: 'staff', content: 'joined' });
    await tk.addTicketMessage(t2.id, {
      authorId: 'nova',
      authorKind: 'system',
      content: 'Ticket closed by staff.',
    });
    assert.ok(await tk.addJoinedLine(t2.id, 'nova'));
  });

  add(
    'postStaffReply: many staff answering at the same moment, round after round, one wins each time',
    async ({ tk }, G) => {
      for (let round = 0; round < 25; round++) {
        const t = await tk.createWebTicket(G, `race-${round}`, { categoryId: 'c', categoryLabel: 'C' });
        const seen = (
          await tk.addTicketMessage(t.id, { authorId: `race-${round}`, authorKind: 'user', content: 'hi' })
        ).id;
        const authors = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
        const results = await Promise.all(
          authors.map((who) =>
            tk.postStaffReply(t.id, { authorId: who, content: who, seenUpTo: seen, announceJoin: true })
          )
        );
        const winners = results.filter((r) => r.id);
        assert.equal(winners.length, 1, `round ${round}: ${JSON.stringify(results)}`);
        assert.equal(results.filter((r) => r.conflict).length, authors.length - 1);
        const messages = await tk.ticketMessages(t.id);
        assert.equal(messages.filter((m) => m.author_kind === 'staff').length, 1, `round ${round}`);
        assert.equal(
          messages.filter((m) => m.author_kind === 'system' && m.content === 'joined').length,
          1,
          `round ${round}: only the winner's "joined" line`
        );
      }
    }
  );

  add(
    'postMemberMessage: only the member’s own open web ticket, and the ticket waits on staff',
    async ({ tk }, G) => {
      const mine = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
      await tk.setWaitingOn(mine.id, 'member');
      const other = await tk.createWebTicket(G, 'u2', { categoryId: 'c', categoryLabel: 'C' });
      const dm = await tk.createTicket(G, 'u3');
      const ok = await tk.postMemberMessage(G, 'u1', mine.id, { content: 'hello' });
      assert.ok(ok.id > 0);
      const row = await tk.getTicket(mine.id);
      assert.equal(row.waiting_on, 'staff');
      assert.ok(row.last_at >= row.created_at);
      assert.deepEqual(
        (await tk.memberTicketMessages(G, 'u1', mine.id)).map((m) => m.content),
        ['hello']
      );
      for (const [g, u, id, why] of [
        [G, 'u2', mine.id, 'another member'],
        [G, 'u1', other.id, 'the ticket of another member'],
        [`${G}-other`, 'u1', mine.id, 'another server'],
        [G, 'u3', dm.id, 'a DM ticket'],
        [G, 'u1', 999_999_999, 'no such ticket'],
        [G, 'u1', 2 ** 31, 'an id past int32'],
        [G, 'u1', String(mine.id), 'an id that is a string'],
      ]) {
        assert.deepEqual(await tk.postMemberMessage(g, u, id, { content: 'x' }), { gone: true }, why);
      }
      assert.equal((await tk.ticketMessages(other.id)).length, 0);
      assert.equal((await tk.ticketMessages(dm.id)).length, 0);
      assert.equal(await tk.closeTicket(mine.id, 'nova'), true);
      assert.deepEqual(await tk.postMemberMessage(G, 'u1', mine.id, { content: 'late' }), { closed: true });
      assert.equal((await tk.memberTicketMessages(G, 'u1', mine.id)).length, 1);
    }
  );

  add('closeTicket closes an open ticket once: the second call says it was not open', async ({ tk }, G) => {
    const t = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    const dm = await tk.createTicket(G, 'u2');
    assert.equal(await tk.closeTicket(t.id, 'nova'), true);
    const closed = await tk.getTicket(t.id);
    assert.equal(closed.status, 'closed');
    assert.equal(closed.closed_by, 'nova');
    const at = closed.closed_at;
    assert.equal(await tk.closeTicket(t.id, 'bolt'), false);
    const again = await tk.getTicket(t.id);
    assert.deepEqual([again.closed_by, again.closed_at], ['nova', at], 'the first close stands');
    assert.equal(await tk.closeTicket(999_999_999, 'nova'), false);
    // in parallel: one wins
    const results = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((who) => tk.closeTicket(dm.id, who)));
    assert.equal(results.filter(Boolean).length, 1);
  });

  add(
    'posts and a close at the same moment: what was accepted is stored, and nothing is accepted after the close',
    async ({ tk }, G) => {
      for (let round = 0; round < 25; round++) {
        const user = `closer-${round}`;
        const t = await tk.createWebTicket(G, user, { categoryId: 'c', categoryLabel: 'C' });
        const [closed, ...posts] = await Promise.all([
          tk.closeTicket(t.id, 'nova'),
          ...Array.from({ length: 6 }, (_, i) => tk.postMemberMessage(G, user, t.id, { content: `m${i}` })),
        ]);
        assert.equal(closed, true);
        assert.deepEqual(await tk.postMemberMessage(G, user, t.id, { content: 'late' }), { closed: true });
        const stored = (await tk.ticketMessages(t.id)).filter((m) => m.author_kind === 'user').length;
        assert.equal(stored, posts.filter((p) => p.id).length, 'exactly the accepted messages are stored');
      }
    }
  );

  // ---- ticketWeb.js ----
  group = 'web';

  add('notes: stored apart from the messages, in order, readable from an id on', async ({ tk, tw }, G) => {
    const t = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    await tk.addTicketMessage(t.id, { authorId: 'u1', authorKind: 'user', content: 'public' });
    const n1 = await tw.addNote(t.id, G, 'nova', 'first note');
    const n2 = await tw.addNote(t.id, G, 'bolt', 'second note');
    assert.ok(n2.id > n1.id);
    assert.equal(n1.author_id, 'nova');
    assert.equal(typeof n1.created_at, 'number');
    const notes = await tw.notesFor(t.id, G);
    assert.deepEqual(
      notes.map((x) => x.content),
      ['first note', 'second note']
    );
    assert.deepEqual(
      (await tw.notesFor(t.id, G, n1.id)).map((x) => x.id),
      [n2.id]
    );
    assert.deepEqual(await tw.notesFor(t.id, G, n2.id), []);
    assert.deepEqual(await tw.notesFor(999_999_999, G), []);
    assert.deepEqual(await tw.notesFor(2 ** 31, G), [], 'an id past int32 is just not found');
    assert.deepEqual(await tw.notesFor(t.id, G, 2 ** 31), [], 'a cursor past int32 is past every note');
    assert.deepEqual(await tw.notesFor(t.id, `${G}-other`), [], 'the server has to be the ticket’s own');
    await assert.rejects(() => tw.notesFor(t.id), TypeError, 'the server is required');
    // They can never come out of the message list.
    const msgs = await tk.ticketMessages(t.id);
    assert.deepEqual(
      msgs.map((m) => m.content),
      ['public']
    );
  });

  add('files: rows are added, read back, listed per ticket and per set of tickets', async ({ tk, tw }, G) => {
    const t1 = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    const t2 = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    const t3 = await tk.createWebTicket(G, 'u2', { categoryId: 'c', categoryLabel: 'C' });
    const m = await tk.addTicketMessage(t1.id, { authorId: 'u1', authorKind: 'user', content: '' });
    const idA = 'a'.repeat(32);
    const idB = 'b'.repeat(32);
    const idC = 'c'.repeat(32);
    const row = await tw.addFileRow({
      id: idA,
      ticketId: t1.id,
      messageId: m.id,
      guildId: G,
      uploaderId: 'u1',
      uploaderKind: 'user',
      mime: 'image/webp',
      bytes: 1234,
      width: 800,
      height: 600,
    });
    assert.equal(row.id, idA);
    assert.equal(row.message_id, m.id);
    assert.equal(typeof row.created_at, 'number');
    await tw.addFileRow({
      id: idB,
      ticketId: t1.id,
      messageId: m.id,
      guildId: G,
      uploaderId: 'staff',
      uploaderKind: 'staff',
      mime: 'image/gif',
      bytes: 10,
      width: 2,
      height: 2,
    });
    await tw.addFileRow({
      id: idC,
      ticketId: t3.id,
      messageId: 0,
      guildId: G,
      uploaderId: 'u2',
      uploaderKind: 'user',
      mime: 'image/webp',
      bytes: 5,
      width: 1,
      height: 1,
    });

    const got = await tw.getTicketFile(G, t1.id, idA);
    assert.equal(got.ticket_id, t1.id);
    assert.equal(got.guild_id, G);
    assert.equal(got.bytes, 1234);
    assert.equal(got.width, 800);
    assert.equal(await tw.getTicketFile(G, t1.id, 'f'.repeat(32)), undefined);
    assert.equal(
      await tw.getTicketFile(G, t1.id, '../etc/passwd'),
      undefined,
      'a wrong-shaped id is just not found'
    );

    assert.deepEqual((await tw.filesFor(t1.id, G)).map((f) => f.id).sort(), [idA, idB].sort());
    assert.deepEqual(await tw.filesFor(t2.id, G), []);
    assert.deepEqual((await tw.fileIdsForTickets([t1.id, t2.id, t3.id])).sort(), [idA, idB, idC].sort());
    assert.deepEqual(await tw.fileIdsForTickets([t2.id]), []);
    assert.deepEqual(await tw.fileIdsForTickets([]), []);
    assert.deepEqual(await tw.fileIdsForTickets(['x', 1.5, null]), [], 'only whole numbers are looked up');
    assert.ok((await tw.allFileIds()).includes(idA));
  });

  add('addFileRow refuses a bad id, kind or mime', async ({ tk, tw }, G) => {
    const t = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
    const ok = {
      id: 'd'.repeat(32),
      ticketId: t.id,
      messageId: 0,
      guildId: G,
      uploaderId: 'u1',
      uploaderKind: 'user',
      mime: 'image/webp',
      bytes: 1,
      width: 1,
      height: 1,
    };
    await assert.rejects(() => tw.addFileRow({ ...ok, id: 'xyz' }), /file id/);
    await assert.rejects(() => tw.addFileRow({ ...ok, uploaderKind: 'bot' }), /uploader/);
    await assert.rejects(() => tw.addFileRow({ ...ok, mime: 'text/html' }), /mime/);
    assert.deepEqual(await tw.filesFor(t.id, G), []);
  });

  add('saved replies: CRUD per server, at most 50', async ({ tw }, G) => {
    assert.equal(tw.MAX_SAVED_REPLIES, 50);
    assert.deepEqual(await tw.listSavedReplies(G), []);
    const made = await tw.createSavedReply(G, { title: 'Hello', body: 'Hi there', createdBy: 'nova' });
    assert.equal(made.ok, true);
    assert.equal(made.reply.title, 'Hello');
    assert.equal(made.reply.created_by, 'nova');
    assert.equal(typeof made.reply.created_at, 'number');
    await tw.createSavedReply(`${G}-other`, { title: 'Other', body: 'x', createdBy: 'x' });
    const list = await tw.listSavedReplies(G);
    assert.deepEqual(
      list.map((r) => r.title),
      ['Hello']
    );
    assert.equal((await tw.getSavedReply(G, made.reply.id)).body, 'Hi there');
    assert.equal(
      await tw.getSavedReply(`${G}-other`, made.reply.id),
      undefined,
      'another server cannot read it'
    );

    assert.equal(await tw.updateSavedReply(G, made.reply.id, { title: 'Hello 2', body: 'New body' }), true);
    const after = await tw.getSavedReply(G, made.reply.id);
    assert.equal(after.title, 'Hello 2');
    assert.equal(after.body, 'New body');
    assert.ok(after.updated_at >= after.created_at);
    assert.equal(await tw.updateSavedReply(`${G}-other`, made.reply.id, { title: 'x', body: 'y' }), false);
    assert.equal(
      (await tw.getSavedReply(G, made.reply.id)).title,
      'Hello 2',
      'the other server changed nothing'
    );

    assert.equal(await tw.deleteSavedReply(`${G}-other`, made.reply.id), false);
    assert.equal(await tw.deleteSavedReply(G, made.reply.id), true);
    assert.equal(await tw.deleteSavedReply(G, made.reply.id), false);
    assert.deepEqual(await tw.listSavedReplies(G), []);
    assert.equal(tw.savedReplies.list, tw.listSavedReplies, 'the namespace is the same functions');
  });

  add('saved replies stop at the limit', async ({ tw }, G) => {
    for (let i = 0; i < tw.MAX_SAVED_REPLIES; i += 1) {
      const r = await tw.createSavedReply(G, { title: `t${i}`, body: 'b', createdBy: 'nova' });
      assert.equal(r.ok, true, `number ${i + 1}`);
    }
    const over = await tw.createSavedReply(G, { title: 'one too many', body: 'b', createdBy: 'nova' });
    assert.deepEqual(over, { ok: false, error: 'limit' });
    assert.equal((await tw.listSavedReplies(G)).length, tw.MAX_SAVED_REPLIES);
    // Another server has its own 50.
    assert.equal((await tw.createSavedReply(`${G}-b`, { title: 'x', body: 'b', createdBy: 'n' })).ok, true);
    // Room again after a delete.
    const first = (await tw.listSavedReplies(G))[0];
    await tw.deleteSavedReply(G, first.id);
    assert.equal((await tw.createSavedReply(G, { title: 'fits', body: 'b', createdBy: 'nova' })).ok, true);
  });

  add('web token: made on demand, stable, 128 random bits, one per server', async ({ tw }, G) => {
    const t = await tw.tokenFor(G);
    assert.match(t, /^[0-9a-f]{32}$/);
    assert.equal(await tw.tokenFor(G), t, 'the same token every time');
    const other = await tw.tokenFor(`${G}-other`);
    assert.notEqual(other, t);
    assert.equal(await tw.guildForToken(t), G);
    assert.equal(await tw.guildForToken(other), `${G}-other`);
  });

  add('web token: two first calls at once still give one token', async ({ tw }, G) => {
    const [a, b, c] = await Promise.all([tw.tokenFor(G), tw.tokenFor(G), tw.tokenFor(G)]);
    assert.equal(a, b);
    assert.equal(b, c);
    assert.equal(await tw.guildForToken(a), G);
  });

  add('web token: a new link kills the old one', async ({ tw }, G) => {
    const old = await tw.tokenFor(G);
    const fresh = await tw.rotateToken(G);
    assert.match(fresh, /^[0-9a-f]{32}$/);
    assert.notEqual(fresh, old);
    assert.equal(await tw.guildForToken(old), null, 'the old link no longer works');
    assert.equal(await tw.guildForToken(fresh), G);
    assert.equal(await tw.tokenFor(G), fresh, 'tokenFor returns the new one');
    // Rotating a server that never had one just makes one.
    const first = await tw.rotateToken(`${G}-new`);
    assert.equal(await tw.guildForToken(first), `${G}-new`);
  });

  add('guildForToken: anything that is not a token gives null', async ({ tw }, G) => {
    await tw.tokenFor(G);
    for (const bad of [
      undefined,
      null,
      '',
      'abc',
      'A'.repeat(32),
      'g'.repeat(32),
      '0'.repeat(31),
      '0'.repeat(33),
      42,
      {},
      ['x'],
      "' OR 1=1 --",
    ]) {
      assert.equal(await tw.guildForToken(bad), null, JSON.stringify(bad));
    }
    assert.equal(await tw.guildForToken('0'.repeat(32)), null, 'right shape, unknown token');
  });

  add(
    'a note or an image row is stored under its ticket\u2019s server, and only if the ticket is there',
    async ({ tk, tw }, G) => {
      const t = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
      const note = await tw.addNote(t.id, G, 'nova', 'fine');
      assert.equal(note.guild_id, G);
      assert.equal(await tw.addNote(t.id, `${G}-other`, 'nova', 'wrong server'), null);
      assert.equal(await tw.addNote(999_999_999, G, 'nova', 'no ticket'), null);
      assert.deepEqual(
        (await tw.notesFor(t.id, G)).map((n) => n.content),
        ['fine']
      );
      const file = (id, guildId, ticketId) => ({
        id,
        ticketId,
        messageId: 0,
        guildId,
        uploaderId: 'u1',
        uploaderKind: 'user',
        mime: 'image/webp',
        bytes: 1,
        width: 1,
        height: 1,
      });
      const fileA = newFileId();
      const ok = await tw.addFileRow(file(fileA, G, t.id));
      assert.equal(ok.guild_id, G);
      assert.equal(await tw.addFileRow(file(newFileId(), `${G}-other`, t.id)), null);
      assert.equal(await tw.addFileRow(file(newFileId(), G, 999_999_999)), null);
      assert.deepEqual(
        (await tw.filesFor(t.id, G)).map((f) => f.id),
        [fileA]
      );
    }
  );

  add(
    'an image is only reachable with its own server and ticket (and, for a member, their own ticket)',
    async ({ tk, tw }, G) => {
      const mine = await tk.createWebTicket(G, 'u1', { categoryId: 'c', categoryLabel: 'C' });
      const other = await tk.createWebTicket(G, 'u2', { categoryId: 'c', categoryLabel: 'C' });
      const elsewhere = await tk.createWebTicket(`${G}-other`, 'u1', { categoryId: 'c', categoryLabel: 'C' });
      const dm = await tk.createTicket(G, 'u1');
      const make = (id, t) =>
        tw.addFileRow({
          id,
          ticketId: t.id,
          messageId: 0,
          guildId: t.guild_id,
          uploaderId: 'u1',
          uploaderKind: 'user',
          mime: 'image/webp',
          bytes: 1,
          width: 1,
          height: 1,
        });
      const mineId = newFileId();
      const otherId = newFileId();
      const elsewhereId = newFileId();
      await make(mineId, mine);
      await make(otherId, other);
      await make(elsewhereId, elsewhere);

      assert.equal((await tw.getTicketFile(G, mine.id, mineId)).id, mineId);
      assert.equal(
        await tw.getTicketFile(G, mine.id, otherId),
        undefined,
        "a file id of someone else's ticket"
      );
      assert.equal(await tw.getTicketFile(G, other.id, mineId), undefined, 'a file id with the wrong ticket');
      assert.equal(
        await tw.getTicketFile(G, elsewhere.id, elsewhereId),
        undefined,
        'right ticket, wrong server'
      );
      assert.equal(
        await tw.getTicketFile(`${G}-other`, mine.id, mineId),
        undefined,
        'right file, other server'
      );
      assert.equal(await tw.getTicketFile(G, '1', mineId), undefined);
      assert.equal(await tw.getTicketFile(G, mine.id, '../1'), undefined);
      assert.equal(tw.getFile, undefined, 'there is no lookup by file id alone');

      assert.deepEqual(
        (await tw.memberTicketFiles(G, 'u1', mine.id)).map((f) => f.id),
        [mineId]
      );
      for (const [g, u, id] of [
        [G, 'u2', mine.id],
        [G, 'u1', other.id],
        [G, 'u1', elsewhere.id],
        [`${G}-other`, 'u1', mine.id],
        [G, 'u1', dm.id],
        [G, 'u1', 'x'],
      ]) {
        assert.deepEqual(await tw.memberTicketFiles(g, u, id), [], `${g} ${u} ${id}`);
      }
      await assert.rejects(() => tw.filesFor(mine.id), /server is required/);
      assert.deepEqual(await tw.filesFor(mine.id, `${G}-other`), []);
    }
  );

  add('saved replies stop at exactly the limit when created in parallel', async ({ tw }, G) => {
    const results = await Promise.all(
      Array.from({ length: tw.MAX_SAVED_REPLIES + 15 }, (_, i) =>
        tw.createSavedReply(G, { title: `t${i}`, body: 'b', createdBy: 'nova' })
      )
    );
    assert.equal(results.filter((r) => r.ok).length, tw.MAX_SAVED_REPLIES);
    assert.equal(results.filter((r) => !r.ok).length, 15);
    assert.equal((await tw.listSavedReplies(G)).length, tw.MAX_SAVED_REPLIES);
  });

  return cases;
}
