// What happens to web-ticket data when a server is purged, a member is forgotten (both sides: as the member and as
// staff), the member asks for a copy (/mydata) and the retention sweep runs, with real image files in a temporary
// folder. Written once, run by test/ticketPrivacy.test.js (SQLite) and test/ticketPrivacy.postgres.test.js.
//
// The caller imports the modules after its own DB setup and passes them in. Guild ids are given by the caller
// (numeric strings: the image folder is named after them).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, utimesSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DAY = 86_400_000;
let fileSeq = 0;
/** A fresh 32-hex file id. */
const fileId = () => (++fileSeq).toString(16).padStart(32, '0');
const PNGISH = Buffer.from('not really an image, only bytes');

/**
 * @param {{ tk: any, tw: any, files: any, purge: any, retention: any, modules: any }} m
 * @param {{ A: string, prefix: string }} ids  a numeric server key to count up from (every case gets two servers and
 *   four people of its own, so the cases never see each other's rows), and a prefix for user ids
 */
export function ticketPrivacyCases(m, { A: firstGuild, prefix }) {
  const { tk, tw, files, purge, retention, modules } = m;
  const cases = [];
  let n = 0;
  const add = (name, run) => {
    const i = (n += 1);
    const ctx = {
      A: String(BigInt(firstGuild) + BigInt(i * 2)),
      B: String(BigInt(firstGuild) + BigInt(i * 2 + 1)),
      MEMBER: `${prefix}-${i}-member`,
      OTHER: `${prefix}-${i}-other-member`,
      NOVA: `${prefix}-${i}-nova`, // staff
      BOLT: `${prefix}-${i}-bolt`, // staff
    };
    cases.push({ name, run: () => run(ctx) });
  };

  let root;
  const setup = () => {
    root = mkdtempSync(join(tmpdir(), 'sylo-ticket-privacy-'));
    files._setRootForTests(root);
  };
  const teardown = () => {
    files._setRootForTests(null);
    rmSync(root, { recursive: true, force: true });
  };

  /** A web ticket with one message, one note and one image (row and file on disk). */
  async function webTicket(
    guild,
    user,
    { staff = 'a-staff-member', uploader = user, uploaderKind = 'user' } = {}
  ) {
    const t = await tk.createWebTicket(guild, user, { categoryId: 'c', categoryLabel: 'C' });
    const msg = await tk.addTicketMessage(t.id, {
      authorId: user,
      authorKind: 'user',
      content: 'hello there',
    });
    const note = await tw.addNote(t.id, guild, staff, 'internal: watch this one');
    const id = fileId();
    await files.putFile(guild, id, PNGISH, 'webp');
    await tw.addFileRow({
      id,
      ticketId: t.id,
      messageId: msg.id,
      guildId: guild,
      uploaderId: uploader,
      uploaderKind,
      mime: 'image/webp',
      bytes: PNGISH.length,
      width: 10,
      height: 10,
    });
    return { t, msg, note, fileId: id };
  }
  const rows = async (sql, ...args) => {
    const { prepare } = await import('../../src/db/driver.js');
    return prepare(sql).all(...args);
  };
  const count = async (table, guild) =>
    Number((await rows(`SELECT COUNT(*) AS n FROM ${table} WHERE guild_id = ?`, guild))[0].n);

  add(
    'purgeGuild removes the four new tables and the image folder of that server only',
    async ({ A, B, MEMBER, NOVA }) => {
      setup();
      try {
        const a = await webTicket(A, MEMBER);
        const b = await webTicket(B, MEMBER);
        await tw.createSavedReply(A, { title: 't', body: 'b', createdBy: NOVA });
        await tw.createSavedReply(B, { title: 't', body: 'b', createdBy: NOVA });
        const tokenB = await tw.tokenFor(B);
        const tokenA = await tw.tokenFor(A);

        await purge.purgeGuild(A);

        for (const table of [
          'tickets',
          'ticket_notes',
          'ticket_files',
          'ticket_saved_replies',
          'ticket_web_tokens',
        ]) {
          assert.equal(await count(table, A), 0, `${table} of the purged server`);
          assert.equal(await count(table, B), 1, `${table} of the other server stays`);
        }
        assert.equal(await tw.guildForToken(tokenA), null, 'the purged link is dead');
        assert.equal(await tw.guildForToken(tokenB), B);
        assert.equal(await files.readFile(A, a.fileId), null, 'the file is gone');
        assert.ok(await files.readFile(B, b.fileId), 'the other server keeps its file');
        assert.equal(existsSync(join(root, A)), false, 'the folder is gone');
        assert.equal((await tk.ticketMessages(a.t.id)).length, 0);
        assert.equal((await tk.ticketMessages(b.t.id)).length, 1);
        assert.ok(purge.GUILD_TABLES.includes('ticket_notes'));
        assert.ok(purge.GUILD_TABLES.includes('ticket_files'));
        assert.ok(purge.GUILD_TABLES.includes('ticket_saved_replies'));
        assert.ok(purge.GUILD_TABLES.includes('ticket_web_tokens'));
      } finally {
        teardown();
      }
    }
  );

  add(
    'forgetUser as the member: their web tickets, messages, notes, image rows and image files go',
    async ({ A, B, MEMBER, OTHER, NOVA }) => {
      setup();
      try {
        const mine = await webTicket(A, MEMBER);
        const mine2 = await webTicket(A, MEMBER, { uploader: NOVA, uploaderKind: 'staff' }); // a staff-sent image
        const theirs = await webTicket(A, OTHER);
        const elsewhere = await webTicket(B, MEMBER);
        const dm = await tk.createTicket(A, MEMBER);
        await tk.addTicketMessage(dm.id, { authorId: MEMBER, authorKind: 'user', content: 'dm text' });

        const r = await purge.forgetUser(A, MEMBER);

        assert.equal(r.tickets, 3, 'two web tickets and the DM ticket');
        assert.equal(r.ticketMessages, 3);
        assert.equal(r.ticketNotes, 2);
        assert.equal(r.ticketFiles, 2);
        assert.equal(await tk.getTicket(mine.t.id), undefined);
        assert.equal(await tk.getTicket(mine2.t.id), undefined);
        assert.equal(await tk.getTicket(dm.id), undefined);
        assert.deepEqual(await tw.notesFor(mine.t.id, A), []);
        assert.deepEqual(await tw.filesFor(mine.t.id, A), []);
        assert.equal(await tw.getTicketFile(A, mine2.t.id, mine2.fileId), undefined);
        assert.equal(await files.readFile(A, mine.fileId), null, 'the bytes are deleted, not only the row');
        assert.equal(await files.readFile(A, mine2.fileId), null, 'also an image staff sent in their ticket');

        // Nobody else is touched.
        assert.ok(await tk.getTicket(theirs.t.id));
        assert.equal((await tw.notesFor(theirs.t.id, A)).length, 1);
        assert.equal((await tw.filesFor(theirs.t.id, A)).length, 1);
        assert.ok(await files.readFile(A, theirs.fileId));
        assert.ok(await tk.getTicket(elsewhere.t.id), 'the same person in another server is another forget');
        assert.ok(await files.readFile(B, elsewhere.fileId));

        const left = await purge.describeUserData(A, MEMBER);
        assert.equal(left.erasable, 0, 'nothing erasable is left');
      } finally {
        teardown();
      }
    }
  );

  add(
    'forgetUser as staff: their name comes off notes, assignments, saved replies and uploads; the content stays',
    async ({ A, OTHER, NOVA, BOLT }) => {
      setup();
      try {
        const t = await webTicket(A, OTHER, { staff: NOVA });
        const other = await webTicket(A, OTHER, { staff: BOLT });
        await tk.setAssignee(t.t.id, NOVA, null);
        await tk.setAssignee(other.t.id, BOLT, null);
        await tw.addNote(t.t.id, A, NOVA, 'a second note by nova');
        const reply = (await tw.createSavedReply(A, { title: 'Greeting', body: 'Hi!', createdBy: NOVA }))
          .reply;
        const boltReply = (await tw.createSavedReply(A, { title: 'Bye', body: 'Bye!', createdBy: BOLT }))
          .reply;
        // An image nova sent in the other member's ticket.
        const id = fileId();
        await files.putFile(A, id, PNGISH, 'webp');
        await tw.addFileRow({
          id,
          ticketId: t.t.id,
          messageId: 0,
          guildId: A,
          uploaderId: NOVA,
          uploaderKind: 'staff',
          mime: 'image/webp',
          bytes: 3,
          width: 1,
          height: 1,
        });

        const before = Object.fromEntries(
          (await purge.describeUserData(A, NOVA)).items.map((i) => [i.key, i.count])
        );
        assert.equal(before.ticketNotesAuthored, 2);
        assert.equal(before.ticketsAssigned, 1);
        assert.equal(before.savedRepliesCreated, 1);
        assert.equal(before.ticketFilesUploaded, 1);

        const r = await purge.forgetUser(A, NOVA);
        assert.equal(r.ticketNotesAuthored, 2);
        assert.equal(r.ticketsAssigned, 1);
        assert.equal(r.savedRepliesCreated, 1);
        assert.equal(r.ticketFilesUploaded, 1);

        const notes = await tw.notesFor(t.t.id, A);
        assert.equal(notes.length, 2, 'the notes stay with the ticket');
        assert.deepEqual(
          notes.map((n) => n.author_id),
          ['', ''],
          'without the name'
        );
        assert.equal(notes[0].content, 'internal: watch this one');
        assert.equal((await tk.getTicket(t.t.id)).assignee_id, null);
        assert.equal((await tk.getTicket(other.t.id)).assignee_id, BOLT, "bolt's assignment stays");
        assert.equal((await tw.notesFor(other.t.id, A))[0].author_id, BOLT);
        assert.equal((await tw.getSavedReply(A, reply.id)).created_by, '');
        assert.equal((await tw.getSavedReply(A, reply.id)).title, 'Greeting', 'the saved reply itself stays');
        assert.equal((await tw.getSavedReply(A, boltReply.id)).created_by, BOLT);
        assert.equal((await tw.getTicketFile(A, t.t.id, id)).uploader_id, '');
        assert.ok(await files.readFile(A, id), 'the image stays: it belongs to the member’s ticket');

        assert.equal((await purge.describeUserData(A, NOVA)).erasable, 0);
      } finally {
        teardown();
      }
    }
  );

  add(
    '/mydata: tickets (DM and web), images as metadata, notes as when-not-what',
    async ({ A, MEMBER, NOVA, BOLT }) => {
      setup();
      try {
        const a = await webTicket(A, MEMBER, { staff: NOVA });
        await tw.addNote(a.t.id, A, BOLT, 'second internal note');
        await tk.setAssignee(a.t.id, NOVA, null);
        await tk.createTicket(A, MEMBER);

        const desc = await purge.describeUserData(A, MEMBER);
        const item = (key) => desc.items.find((i) => i.key === key);
        assert.equal(item('tickets').label, 'Tickets they opened (DM and web)');
        assert.equal(item('tickets').count, 2);
        assert.equal(item('ticketFiles').label, 'Images in their tickets');
        assert.equal(item('ticketFiles').count, 1);
        assert.equal(item('ticketNotes').label, 'Internal staff notes on their tickets');
        assert.equal(item('ticketNotes').count, 2);

        const dump = await purge.exportUserData(A, MEMBER);
        const text = JSON.stringify(dump);
        assert.equal(dump.data.ticketFiles.length, 1);
        assert.deepEqual(Object.keys(dump.data.ticketFiles[0]).sort(), [
          'bytes',
          'created_at',
          'height',
          'id',
          'message_id',
          'mime',
          'ticket_id',
          'width',
        ]);
        assert.equal(dump.data.ticketNotes.length, 2);
        assert.deepEqual(Object.keys(dump.data.ticketNotes[0]).sort(), ['created_at', 'id', 'ticket_id']);
        assert.ok(!text.includes('internal'), 'no note text in the export');
        assert.ok(!text.includes(BOLT) && !text.includes(NOVA), 'no staff id in the export');
        assert.ok(!text.includes('a-staff-member'));
        const web = dump.data.tickets.find((t) => t.source === 'web');
        assert.equal(web.category_label, 'C');
        assert.equal('assignee_id' in web, false, 'who took it is the staff member’s data');
        assert.equal(dump.data.tickets.find((t) => t.source === 'dm').source, 'dm');
        assert.deepEqual(
          Object.keys(dump.data).sort(),
          desc.items.map((i) => i.key).sort(),
          'export and describe list the same sources'
        );
      } finally {
        teardown();
      }
    }
  );

  add(
    'retention: an old closed web ticket goes with its notes, image rows and image files',
    async ({ A, MEMBER, OTHER }) => {
      setup();
      try {
        const now = Date.now();
        const old = await webTicket(A, MEMBER);
        const fresh = await webTicket(A, OTHER);
        const openOld = await webTicket(A, `${prefix}-third`);
        const { prepare } = await import('../../src/db/driver.js');
        await prepare('UPDATE tickets SET status = ?, closed_at = ?, last_at = ? WHERE id = ?').run(
          'closed',
          now - 60 * DAY,
          now - 60 * DAY,
          old.t.id
        );
        await prepare('UPDATE tickets SET status = ?, closed_at = ?, last_at = ? WHERE id = ?').run(
          'closed',
          now - 5 * DAY,
          now - 5 * DAY,
          fresh.t.id
        );
        await prepare('UPDATE tickets SET last_at = ? WHERE id = ?').run(now - 90 * DAY, openOld.t.id);

        // The window is switched on only now and off again right after: on Postgres the other test files share this
        // database, and their sweeps must not meet these backdated tickets.
        let r;
        await modules.setGuildModule(A, 'tickets', {
          enabled: true,
          config: { transcriptRetentionDays: 30 },
        });
        try {
          r = await retention.sweepRetention(now);
        } finally {
          await modules.setGuildModule(A, 'tickets', {
            enabled: true,
            config: { transcriptRetentionDays: 0 },
          });
        }

        assert.ok(r.closedTickets >= 1);
        assert.ok(r.ticketNotes >= 1);
        assert.ok(r.ticketFiles >= 1);
        assert.equal(await tk.getTicket(old.t.id), undefined);
        assert.deepEqual(await tw.notesFor(old.t.id, A), []);
        assert.deepEqual(await tw.filesFor(old.t.id, A), []);
        assert.equal(await files.readFile(A, old.fileId), null, 'the image file is deleted');
        for (const kept of [fresh, openOld]) {
          assert.ok(await tk.getTicket(kept.t.id));
          assert.equal((await tw.notesFor(kept.t.id, A)).length, 1);
          assert.ok(await files.readFile(A, kept.fileId), 'files of kept tickets stay');
        }
      } finally {
        teardown();
      }
    }
  );

  add(
    'retention: leftovers are swept (rows without a ticket, files without a row) but never a row whose file is gone',
    async ({ A, MEMBER, NOVA }) => {
      setup();
      try {
        const keep = await webTicket(A, MEMBER);
        // A row whose file is missing (a restored database, a volume that is not mounted): kept as it is.
        await files.deleteFiles(A, [keep.fileId]);
        // Rows of a ticket that no longer exists.
        const { prepare } = await import('../../src/db/driver.js');
        await prepare(
          'INSERT INTO ticket_notes (ticket_id, guild_id, author_id, content, created_at) VALUES (?,?,?,?,?)'
        ).run(987654321, A, NOVA, 'orphan', Date.now());
        const orphanFile = fileId();
        // (addFileRow itself refuses a ticket that does not exist, so the row is written directly.)
        await prepare(
          'INSERT INTO ticket_files (id, ticket_id, message_id, guild_id, uploader_id, uploader_kind, mime, bytes, width, height, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)'
        ).run(orphanFile, 987654321, 0, A, '', 'user', 'image/webp', 1, 1, 1, Date.now());
        // A file on disk with no row at all, old enough to be swept; and one that is brand new.
        const stray = fileId();
        const fresh = fileId();
        await files.putFile(A, stray, PNGISH, 'webp');
        await files.putFile(A, fresh, PNGISH, 'webp');
        const old = new Date(Date.now() - 3 * 3_600_000);
        utimesSync(join(root, A, `${stray}.webp`), old, old);

        const r = await retention.sweepRetention(Date.now());

        assert.ok(r.orphanedTicketData >= 2, 'the note and the image row of the missing ticket');
        assert.ok(r.orphanFiles >= 1, 'the stray file');
        assert.equal((await tw.filesFor(keep.t.id, A)).length, 1, 'the row whose file is gone stays');
        assert.equal((await tw.notesFor(keep.t.id, A)).length, 1);
        assert.equal((await tw.allFileIds()).includes(orphanFile), false);
        assert.equal(await files.readFile(A, stray), null);
        assert.ok(
          await files.readFile(A, fresh),
          'a new file may belong to an upload that is still being stored'
        );
        assert.deepEqual(readdirSync(join(root, A)), [`${fresh}.webp`]);
      } finally {
        teardown();
      }
    }
  );

  return cases;
}
