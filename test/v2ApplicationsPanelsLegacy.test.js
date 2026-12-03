// The routes of clients from before 5.4 (one panel per server, the iOS app): they act on panel 1, which a
// publish makes when there is none. As before 5.4, a publish that fails changes nothing, and removing the panel
// forgets its channel too. In a file of its own: the routes that call Discord are held to 10 a minute per server.
import { startWebApp } from './helpers/webApp.js';
import { v2Open } from './helpers/v2Open.js';
import { GID, CH, ROLE } from './helpers/fakeGuild.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setGuildModule } from '../src/db/modules.js';
import { deletePanel, listPanels } from '../src/db/applications.js';

let app;
let api;
let nextId = 820000000000000001n;
test.before(async () => {
  app = await startWebApp();
  api = v2Open(app, GID);
  await setGuildModule(GID, 'applications', { enabled: true, config: {} });
  for (const channel of [app.guild.channels.cache.get(CH.general), app.guild.channels.cache.get(CH.bots)]) {
    channel.send = async (payload) => {
      app.sink.messages.push({ channel: channel.id, payload });
      return { id: String(nextId++), edit: async () => {}, delete: async () => {} };
    };
  }
  for (const name of ['Staff', 'Events', 'Builders']) {
    const res = await api.post('/applications/forms', {
      name,
      enabled: true,
      fillMode: 'both',
      pendingChannelId: CH.general,
      managerRoleIds: [ROLE.admin],
      questions: [{ label: 'Why?', type: 'text', required: true }],
    });
    assert.equal(res.status, 200);
  }
});
test.after(() => app.close());

const json = async (res) => res.json();

test('the older panel routes act on panel 1: published, republished (old deleted by id), removed', async () => {
  const first = await api.post('/applications/panel/publish', { channelId: CH.general, text: 'Apply here' });
  assert.equal(first.status, 200);
  const a = (await json(first)).config;
  assert.equal(a.panelChannelId, CH.general);
  assert.ok(a.panelMessageId);
  const sent = app.sink.messages.filter((m) => m.channel === CH.general).at(-1).payload;
  assert.equal(sent.content, 'Apply here');
  assert.ok(sent.components.length > 0);
  const again = await api.post('/applications/panel/publish', { channelId: CH.bots });
  assert.equal(again.status, 200);
  const b = (await json(again)).config;
  assert.equal(b.panelChannelId, CH.bots);
  assert.equal(b.panelText, 'Apply here', 'the text is kept');
  assert.notEqual(b.panelMessageId, a.panelMessageId);
  assert.equal((await listPanels(GID)).length, 1, 'still the one panel');

  // A publish that fails changes nothing: not the channel, not the text, not the message.
  const failed = await api.post('/applications/panel/publish', {
    channelId: '999999999999999999',
    text: 'Never shown',
  });
  assert.equal(failed.status, 400);
  const [kept] = await listPanels(GID);
  assert.deepEqual(
    [kept.channelId, kept.description, kept.messageId],
    [CH.bots, 'Apply here', b.panelMessageId]
  );

  // Removing it forgets the channel too, as before 5.4.
  const off = await api.post('/applications/panel/unpublish', {});
  assert.equal(off.status, 200);
  const offConfig = (await json(off)).config;
  assert.deepEqual([offConfig.panelMessageId, offConfig.panelChannelId], ['', '']);
  assert.equal(offConfig.panelText, 'Apply here', 'the text stays');
  assert.equal(
    (await api.post('/applications/panel/publish', { channelId: '' })).status,
    400,
    'with no channel kept, a channel is needed'
  );
  assert.equal((await listPanels(GID)).length, 1, 'the failed publish did not touch the panel');
  for (const panel of await listPanels(GID)) await deletePanel(GID, panel.id);
  assert.equal(
    (await api.post('/applications/panel/publish', { channelId: '' })).status,
    400,
    'no panel and no channel: refused'
  );
  assert.deepEqual(await listPanels(GID), [], 'a failed publish that made panel 1 removes it again');
});
