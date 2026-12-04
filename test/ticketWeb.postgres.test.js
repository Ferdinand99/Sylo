// db/ticketWeb.js against a real Postgres: SERIAL ids read back through RETURNING id, BIGINT timestamps as numbers,
// the unique token and the compare-and-set style writes. Same cases as ticketWeb.test.js (helpers/ticketCases.js).
import './helpers/isolateSqlite.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { closePostgres } from '../src/db/driver.js';
import { ticketCases } from './helpers/ticketCases.js';

const url = process.env.DATABASE_URL;

test(
  'ticketWeb against a real Postgres connection',
  { skip: !url && 'DATABASE_URL not set (sqlite-only run)' },
  async (t) => {
    const tk = await import('../src/db/tickets.js');
    const tw = await import('../src/db/ticketWeb.js');
    t.after(async () => {
      await closePostgres();
    });

    for (const c of ticketCases(`pg${Date.now()}`, 'web')) {
      await t.test(c.name, () => c.run({ tk, tw }, c.guild));
    }

    await t.test('the four tables exist with the columns the SQLite migration makes', async () => {
      const { default: postgres } = await import('postgres');
      const raw = postgres(url);
      try {
        const cols = async (table) =>
          (
            await raw`SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ${table}`
          )
            .map((r) => r.column_name)
            .sort();
        assert.deepEqual(await cols('ticket_notes'), [
          'author_id',
          'content',
          'created_at',
          'guild_id',
          'id',
          'ticket_id',
        ]);
        assert.deepEqual(
          await cols('ticket_files'),
          [
            'bytes',
            'created_at',
            'guild_id',
            'height',
            'id',
            'message_id',
            'mime',
            'ticket_id',
            'uploader_id',
            'uploader_kind',
            'width',
          ].sort()
        );
        assert.deepEqual(await cols('ticket_saved_replies'), [
          'body',
          'created_at',
          'created_by',
          'guild_id',
          'id',
          'title',
          'updated_at',
        ]);
        assert.deepEqual(await cols('ticket_web_tokens'), ['created_at', 'guild_id', 'token']);
        assert.deepEqual(
          (await cols('tickets')).filter((c) =>
            [
              'source',
              'category_id',
              'category_label',
              'assignee_id',
              'waiting_on',
              'last_staff_at',
              'member_seen_at',
            ].includes(c)
          ),
          [
            'assignee_id',
            'category_id',
            'category_label',
            'last_staff_at',
            'member_seen_at',
            'source',
            'waiting_on',
          ]
        );
      } finally {
        await raw.end({ timeout: 1 });
      }
    });
  }
);
