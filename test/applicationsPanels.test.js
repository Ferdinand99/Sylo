// Several Applications panels (5.4): the migration that moves the one panel of older versions out of the
// module's settings into panel 1 (a server without a panel gets none, a broken config is passed over, and it
// can run twice), the panel rows (order, settings, the message pointer), publishing only the forms a panel
// offers, a panel message deleted by hand, and the guild purge.
import './helpers/tmpDb.js';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { MIGRATIONS } from '../src/db/index.js';
import {
  clearPanelMessage,
  deletePanel,
  getPanel,
  insertPanel,
  listPanels,
  panelByMessage,
  panelCount,
  setPanelMessage,
  updatePanel,
} from '../src/db/applications.js';
import { purgeGuild } from '../src/db/purge.js';
import { dispatch } from '../src/modules/dispatch.js';
import { formsOfPanel, normalisePanel } from '../src/modules/lib/applicationsForm.js';
import {
  _resetApplications,
  panelContent,
  publishPanel,
  unpublishPanel,
} from '../src/modules/applications.js';
import { CH, GID, dropFakeClient, fakeAppsGuild } from './helpers/fakeApps.js';
import { enableApplications, makeForm } from './helpers/appsSetup.js';

const ID = (n) => String(400000000000000000n + BigInt(n));

// --- the migration ----------------------------------------------------------------------------------------------

test('the migration moves the one panel of the settings into panel 1, and leaves a server without one alone', () => {
  const at = MIGRATIONS.findIndex((m) =>
    String(m).includes('CREATE TABLE IF NOT EXISTS applications_panels')
  );
  assert.ok(at > 0, 'the panels migration is in the list');
  const d = new Database(':memory:');
  for (let i = 0; i < at; i += 1) MIGRATIONS[i](d);

  const put = d.prepare(
    'INSERT INTO guild_modules (guild_id, module_id, enabled, config, updated_at) VALUES (?, ?, 1, ?, ?)'
  );
  const cfg = (o) => JSON.stringify({ retentionDays: 90, ...o });
  // published, with a text
  put.run(
    'g-full',
    'applications',
    cfg({ panelChannelId: ID(1), panelMessageId: ID(2), panelText: ' Apply! ' }),
    111
  );
  // set up but never published
  put.run(
    'g-channel',
    'applications',
    cfg({ panelChannelId: ID(3), panelMessageId: '', panelText: '' }),
    222
  );
  // only a text
  put.run('g-text', 'applications', cfg({ panelText: 'Only words' }), 333);
  // no panel at all (the module is used, the panel never set up)
  put.run('g-none', 'applications', cfg({ panelChannelId: '', panelMessageId: '', panelText: '' }), 444);
  put.run('g-empty', 'applications', '{}', 555);
  // a config that cannot be read, a wrong shape, and ids that are not ids
  put.run('g-broken', 'applications', '{not json', 666);
  put.run('g-array', 'applications', '[1,2]', 777);
  put.run('g-junk', 'applications', cfg({ panelChannelId: 'abc', panelMessageId: 5 }), 888);
  // another module's panel-like keys are not touched
  put.run('g-other', 'welcome', cfg({ panelChannelId: ID(9), panelMessageId: ID(9) }), 999);

  MIGRATIONS[at](d);
  MIGRATIONS[at](d); // twice: nothing doubles

  const rows = d.prepare('SELECT * FROM applications_panels ORDER BY guild_id').all();
  assert.deepEqual(
    rows.map((r) => [
      r.guild_id,
      r.title,
      r.description,
      r.channel_id,
      r.message_id,
      r.message_channel_id,
      r.form_ids,
      r.sort_order,
      r.created_at,
    ]),
    [
      ['g-channel', '', '', ID(3), '', '', '[]', 0, 222],
      ['g-full', '', 'Apply!', ID(1), ID(2), ID(1), '[]', 0, 111],
      ['g-text', '', 'Only words', '', '', '', '[]', 0, 333],
    ]
  );
  d.close();
});

// --- rows and publishing --------------------------------------------------------------------------------------

let env;
beforeEach(async () => {
  _resetApplications();
  await purgeGuild(GID);
  env = fakeAppsGuild();
  await enableApplications();
});
afterEach(() => dropFakeClient());

test('panel rows keep their order, settings and message, and a moved pointer is not cleared by an old id', async () => {
  const a = await insertPanel({
    guildId: GID,
    title: 'A',
    description: 'one',
    channelId: CH.panel,
    formIds: [],
  });
  const b = await insertPanel({ guildId: GID, title: 'B', description: '', channelId: '', formIds: [3, 1] });
  assert.equal(await panelCount(GID), 2);
  assert.deepEqual(
    (await listPanels(GID)).map((x) => [x.id, x.title, x.sortOrder, x.formIds]),
    [
      [a, 'A', 0, []],
      [b, 'B', 1, [3, 1]],
    ]
  );
  await updatePanel(GID, b, { title: 'B2', description: 'two', channelId: CH.pending, formIds: [2] });
  assert.deepEqual(
    (({ title, description, channelId, formIds }) => ({ title, description, channelId, formIds }))(
      await getPanel(GID, b)
    ),
    { title: 'B2', description: 'two', channelId: CH.pending, formIds: [2] }
  );
  await setPanelMessage(GID, a, CH.panel, ID(20));
  assert.equal((await panelByMessage(GID, ID(20))).id, a);
  assert.equal(await clearPanelMessage(GID, a, ID(21)), 0, 'not the message it points at now');
  assert.equal(await clearPanelMessage(GID, a, ID(20)), 1);
  const cleared = await getPanel(GID, a);
  assert.deepEqual([cleared.messageId, cleared.messageChannelId, cleared.channelId], ['', '', CH.panel]);
  assert.equal(await deletePanel(GID, b), 1);
  assert.equal(await getPanel(GID, b), null);
  await purgeGuild(GID);
  assert.deepEqual(await listPanels(GID), [], 'removing the server data removes its panels');
});

test('a panel body is normalised: title and text cut, a channel id, unique form ids', () => {
  assert.deepEqual(
    normalisePanel({
      title: `  ${'t'.repeat(150)} `,
      description: ' hi ',
      channelId: 'x',
      formIds: [2, '2', 0, -1, 'a', 3],
    }),
    { title: 't'.repeat(100), description: 'hi', channelId: '', formIds: [2, 3] }
  );
  const forms = [{ id: 1 }, { id: 2 }, { id: 3 }];
  assert.deepEqual(formsOfPanel(forms, { formIds: [] }), forms, 'no choice: every form');
  assert.deepEqual(
    formsOfPanel(forms, { formIds: [3, 1, 9] }),
    [{ id: 1 }, { id: 3 }],
    'in the forms’ order'
  );
  assert.equal(panelContent({ title: '', text: '' }).startsWith('Apply here!'), true);
  assert.equal(panelContent({ title: 'Jobs', text: 'Pick one' }), '**Jobs**\nPick one');
});

test('a panel offers only its forms; one whose forms are all closed is refused; each panel is removed on its own', async () => {
  const staff = await makeForm({ name: 'Staff', fillMode: 'discord' });
  const events = await makeForm({ name: 'Events', fillMode: 'discord' });
  const closed = await makeForm({ name: 'Closed', enabled: false });

  const first = await publishPanel(env.guild, {
    channelId: CH.panel,
    title: 'Jobs',
    text: 'Pick',
    formIds: [events],
  });
  assert.equal(first.ok, true);
  const sent = env.channels.panel.log.sent.at(-1);
  assert.equal(sent.content, '**Jobs**\nPick');
  assert.deepEqual(
    sent.components[0].toJSON().components.map((c) => c.custom_id),
    [`appp:f:${events}`]
  );

  const second = await publishPanel(env.guild, { channelId: CH.pending, formIds: [] });
  assert.deepEqual(
    env.channels.pending.log.sent
      .at(-1)
      .components[0].toJSON()
      .components.map((c) => c.custom_id),
    [`appp:f:${staff}`, `appp:f:${events}`],
    'every open form'
  );

  const none = await publishPanel(env.guild, { channelId: CH.panel, formIds: [closed] });
  assert.equal(none.ok, false);
  assert.match(none.error, /None of the forms on this panel is open/);

  // Removing one panel's message leaves the other.
  assert.deepEqual(
    await unpublishPanel(env.guild, {
      channelId: CH.panel,
      messageChannelId: CH.panel,
      messageId: first.messageId,
    }),
    { ok: true }
  );
  assert.ok(!env.channels.panel.store.has(first.messageId));
  assert.ok(env.channels.pending.store.has(second.messageId));
});

test('republishing after the channel was changed deletes the old message in the channel it was published in', async () => {
  await makeForm({ name: 'Staff', fillMode: 'discord' });
  const id = await insertPanel({
    guildId: GID,
    title: '',
    description: '',
    channelId: CH.panel,
    formIds: [],
  });
  const first = await publishPanel(env.guild, { channelId: CH.panel }, {});
  await setPanelMessage(GID, id, first.channelId, first.messageId);
  await updatePanel(GID, id, { title: '', description: '', channelId: CH.pending, formIds: [] });
  const stored = await getPanel(GID, id);
  const again = await publishPanel(env.guild, { channelId: stored.channelId }, stored);
  assert.equal(again.ok, true);
  assert.equal(again.warning, undefined);
  assert.ok(!env.channels.panel.store.has(first.messageId), 'deleted where it was, not in the new channel');
});

test('a panel message deleted by hand marks the panel as not published', async () => {
  const id = await insertPanel({
    guildId: GID,
    title: '',
    description: '',
    channelId: CH.panel,
    formIds: [],
  });
  await setPanelMessage(GID, id, CH.panel, ID(30));
  await dispatch('messageDelete', GID, { id: ID(30) });
  assert.equal((await getPanel(GID, id)).messageId, '');
});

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

test('the migration reads odd stored values as the Postgres one does: only strings, trimmed, 500 characters', () => {
  const at = MIGRATIONS.findIndex((m) =>
    String(m).includes('CREATE TABLE IF NOT EXISTS applications_panels')
  );
  const d = new Database(':memory:');
  for (let i = 0; i < at; i += 1) MIGRATIONS[i](d);
  const put = d.prepare(
    "INSERT INTO guild_modules (guild_id, module_id, enabled, config, updated_at) VALUES (?, 'applications', 1, ?, 1)"
  );
  for (const [guild, config] of ODD_CONFIGS) put.run(guild, config);
  MIGRATIONS[at](d);
  const rows = d
    .prepare('SELECT guild_id, description, channel_id, message_id FROM applications_panels')
    .all();
  assert.deepEqual(
    Object.fromEntries(rows.map((r) => [r.guild_id, r.description])),
    Object.fromEntries(ODD_CONFIGS.filter(([, , moved]) => moved !== null).map(([g, , moved]) => [g, moved]))
  );
  assert.ok(rows.every((r) => r.channel_id === '' && r.message_id === ''));
  d.close();
});
