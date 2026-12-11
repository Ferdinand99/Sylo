// A panel cannot be published while the Applications module is off: its buttons would answer "module is off".
// In a file of its own because the routes that call the platform are held to 10 a minute per server.
import { startWebApp } from './helpers/webApp.js';
import { v2Open } from './helpers/v2Open.js';
import { GID, CH, ROLE } from './helpers/fakeGuild.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setGuildModule } from '../src/db/modules.js';
import { getPanel, listPanels } from '../src/db/applications.js';

let app;
let api;
test.before(async () => {
  app = await startWebApp();
  api = v2Open(app, GID);
  await setGuildModule(GID, 'applications', { enabled: true, config: {} });
  const channel = app.guild.channels.cache.get(CH.general);
  channel.send = async (payload) => {
    app.sink.messages.push({ channel: channel.id, payload });
    return { id: '820000000000000001', edit: async () => {}, delete: async () => {} };
  };
  const form = await api.post('/applications/forms', {
    name: 'Staff',
    enabled: true,
    fillMode: 'both',
    pendingChannelId: CH.general,
    managerRoleIds: [ROLE.admin],
    questions: [{ label: 'Why?', type: 'text', required: true }],
  });
  assert.equal(form.status, 200);
});
test.after(() => app.close());

test('publishing a panel is refused with a clear message while the module is off, and works when it is on', async () => {
  const made = await api.post('/applications/panels', { channelId: CH.general, allForms: true });
  assert.equal(made.status, 200);
  const { panel } = await made.json();

  await setGuildModule(GID, 'applications', { enabled: false, config: {} });
  const before = app.sink.messages.length;
  const refused = await api.post(`/applications/panels/${panel.id}/publish`, {});
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).error, /Turn the Applications module on first/);
  const legacy = await api.post('/applications/panel/publish', { channelId: CH.general });
  assert.equal(legacy.status, 400);
  assert.match((await legacy.json()).error, /Turn the Applications module on first/);
  assert.equal(app.sink.messages.length, before, 'nothing was sent');
  assert.ok(!(await getPanel(GID, panel.id)).messageId, 'and nothing is marked as published');
  assert.equal((await listPanels(GID)).length, 1, 'the older route left no panel behind');

  await setGuildModule(GID, 'applications', { enabled: true, config: {} });
  const ok = await api.post(`/applications/panels/${panel.id}/publish`, {});
  assert.equal(ok.status, 200);
  assert.equal(app.sink.messages.length, before + 1);
});
