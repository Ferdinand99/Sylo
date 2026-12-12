// The Applications panels against a real Postgres: the table from the bootstrap, the panel rows (numbers come
// back as numbers, the message pointer, the order), and the move of the one panel of older versions out of the
// module's settings (PANELS_FROM_SETTINGS_SQL, what migration 87 runs on an existing database): panel 1 for a
// server that had one, nothing for a server without one, a config that is not an object passed over, and a
// second run changes nothing. The guild purge removes the panels.
import './helpers/isolateSqlite.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { closePostgres } from '../src/db/driver.js';

const url = process.env.DATABASE_URL;

// Odd stored values, read the same way by the SQLite and the Postgres migration (none can come from a real save:
// those always wrote trimmed text and ids as strings). [server, config text, the description it moves as, or null]
const ODD_CONFIGS = [
  ['g-bad', '{bad', null], // not JSON: passed over, never stops the boot
  ['g-null', 'null', null],
  ['g-blank', JSON.stringify({ panelText: '\n\t \r' }), null], // only white space: no text
  ['g-tabs', JSON.stringify({ panelText: '\tApply!\n' }), 'Apply!'],
  ['g-numbers', '{"panelChannelId": 400000000000000001, "panelMessageId": 400000000000000002}', null],
  ['g-object', JSON.stringify({ panelText: { a: 1 } }), null],
  ['g-long', JSON.stringify({ panelText: '🎮'.repeat(600) }), '🎮'.repeat(500)], // 500 characters, not units
];

test(
  'applications panels against a real Postgres connection',
  { skip: !url && 'DATABASE_URL not set (sqlite-only run)' },
  async (t) => {
    const { prepare } = await import('../src/db/driver.js');
    const apps = await import('../src/db/applications.js');
    const purge = await import('../src/db/purge.js');
    t.after(async () => {
      await closePostgres();
    });
    const G = `pgtest-panels-${Date.now()}`;
    const ID = (n) => String(400000000000000000n + BigInt(n));

    await t.test('panel rows round-trip with numbers as numbers and keep their order', async () => {
      const a = await apps.insertPanel({
        guildId: G,
        title: 'A',
        description: 'one',
        channelId: ID(1),
        formIds: [],
      });
      const b = await apps.insertPanel({
        guildId: G,
        title: 'B',
        description: '',
        channelId: '',
        formIds: [4, 2],
      });
      assert.equal(typeof a, 'number');
      assert.equal(await apps.panelCount(G), 2);
      const rows = await apps.listPanels(G);
      assert.deepEqual(
        rows.map((r) => [r.id, r.title, r.sortOrder, r.formIds]),
        [
          [a, 'A', 0, []],
          [b, 'B', 1, [4, 2]],
        ]
      );
      assert.equal(typeof rows[0].createdAt, 'number');
      await apps.updatePanel(G, b, { title: 'B2', description: 'two', channelId: ID(2), formIds: [2] });
      await apps.setPanelMessage(G, b, ID(2), ID(3));
      const got = await apps.getPanel(G, b);
      assert.deepEqual(
        [got.title, got.description, got.channelId, got.messageId, got.messageChannelId, got.formIds],
        ['B2', 'two', ID(2), ID(3), ID(2), [2]]
      );
      assert.equal((await apps.panelByMessage(G, ID(3))).id, b);
      assert.equal(await apps.clearPanelMessage(G, b, ID(99)), 0);
      assert.equal(await apps.clearPanelMessage(G, b, ID(3)), 1);
      assert.equal(await apps.deletePanel(G, a), 1);
      await purge.purgeGuild(G);
      assert.deepEqual(await apps.listPanels(G), []);
    });

    await t.test(
      'the move from the settings: panel 1 for a server that had one, nothing for one that had none',
      async () => {
        const put = prepare(
          `INSERT INTO guild_modules (guild_id, module_id, enabled, config, updated_at) VALUES (?, ?, 1, ?, ?)
         ON CONFLICT (guild_id, module_id) DO UPDATE SET config = excluded.config, updated_at = excluded.updated_at`
        );
        const cfg = (o) => JSON.stringify({ retentionDays: 90, ...o });
        const g = (name) => `${G}-${name}`;
        await put.run(
          g('full'),
          'applications',
          cfg({ panelChannelId: ID(1), panelMessageId: ID(2), panelText: ' Apply! ' }),
          111
        );
        await put.run(
          g('channel'),
          'applications',
          cfg({ panelChannelId: ID(3), panelMessageId: '', panelText: '' }),
          222
        );
        await put.run(g('text'), 'applications', cfg({ panelText: 'Only words' }), 333);
        await put.run(
          g('none'),
          'applications',
          cfg({ panelChannelId: '', panelMessageId: '', panelText: '' }),
          444
        );
        await put.run(g('empty'), 'applications', '{}', 555);
        await put.run(g('array'), 'applications', '[1,2]', 777);
        await put.run(g('junk'), 'applications', cfg({ panelChannelId: 'abc', panelMessageId: 5 }), 888);
        await put.run(g('other'), 'welcome', cfg({ panelChannelId: ID(9), panelMessageId: ID(9) }), 999);
        // A server that already has panels (a second run, or one made since) is not touched.
        await apps.insertPanel({
          guildId: g('has'),
          title: 'Mine',
          description: '',
          channelId: '',
          formIds: [],
        });
        await put.run(g('has'), 'applications', cfg({ panelChannelId: ID(5), panelText: 'old' }), 1000);

        await prepare(apps.PANELS_FROM_SETTINGS_SQL).run();
        await prepare(apps.PANELS_FROM_SETTINGS_SQL).run(); // twice: nothing doubles

        const rows = await prepare(
          `SELECT guild_id, title, description, channel_id, message_id, message_channel_id, form_ids, sort_order, created_at
         FROM applications_panels WHERE guild_id LIKE ? ORDER BY guild_id`
        ).all(`${G}-%`);
        assert.deepEqual(
          rows.map((r) => [
            r.guild_id,
            r.title,
            r.description,
            r.channel_id,
            r.message_id,
            r.message_channel_id,
            r.form_ids,
            Number(r.sort_order),
            Number(r.created_at),
          ]),
          [
            [g('channel'), '', '', ID(3), '', '', '[]', 0, 222],
            [g('full'), '', 'Apply!', ID(1), ID(2), ID(1), '[]', 0, 111],
            [
              g('has'),
              'Mine',
              '',
              '',
              '',
              '',
              '[]',
              0,
              Number(rows.find((r) => r.guild_id === g('has'))?.created_at),
            ],
            [g('text'), '', 'Only words', '', '', '', '[]', 0, 333],
          ]
        );
        for (const name of ['full', 'channel', 'text', 'none', 'empty', 'array', 'junk', 'other', 'has']) {
          await purge.purgeGuild(g(name));
        }
        assert.equal(
          (await prepare('SELECT COUNT(*) AS n FROM applications_panels WHERE guild_id LIKE ?').get(`${G}-%`))
            .n,
          0
        );
      }
    );

    await t.test(
      'odd stored values move as on SQLite, and a config that is not JSON never stops the move',
      async () => {
        const put = prepare(
          `INSERT INTO guild_modules (guild_id, module_id, enabled, config, updated_at) VALUES (?, 'applications', 1, ?, 1)
         ON CONFLICT (guild_id, module_id) DO UPDATE SET config = excluded.config`
        );
        const g = (name) => `${G}-odd-${name}`;
        for (const [guild, config] of ODD_CONFIGS) await put.run(g(guild), config);
        await prepare(apps.PANELS_FROM_SETTINGS_SQL).run();
        const rows = await prepare(
          'SELECT guild_id, description, channel_id, message_id FROM applications_panels WHERE guild_id LIKE ?'
        ).all(`${G}-odd-%`);
        assert.deepEqual(
          Object.fromEntries(rows.map((r) => [r.guild_id, r.description])),
          Object.fromEntries(
            ODD_CONFIGS.filter(([, , moved]) => moved !== null).map(([name, , moved]) => [g(name), moved])
          )
        );
        assert.ok(rows.every((r) => r.channel_id === '' && r.message_id === ''));
        for (const [name] of ODD_CONFIGS) await purge.purgeGuild(g(name));
      }
    );
  }
);
