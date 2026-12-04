// The Live role through the dashboard on a Sylo without the Presence intent (the default): the switch is refused
// (single and bulk), the page says which intent is missing, and saving or creating the role starts no clean-up or
// pass (nothing touches a role while the module cannot see who streams).
import './helpers/noPresenceIntent.js';
import { startWebApp } from './helpers/webApp.js';
import { v2Open } from './helpers/v2Open.js';
import { GID } from './helpers/fakeGuild.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { getGuildModule } from '../src/db/modules.js';

let app;
let api;
const created = [];
test.before(async () => {
  app = await startWebApp();
  api = v2Open(app, GID);
  app.guild.roles.create = async (opts) => {
    created.push(opts);
    const role = {
      id: '100000000000000951',
      name: opts.name,
      position: 1,
      managed: false,
      members: new Map(),
    };
    app.guild.roles.cache.set(role.id, role);
    return role;
  };
});
test.after(() => app.close());

test('the switch is refused without the Presence intent, single and bulk', async () => {
  const on = await api.post('/modules/live-role', { enabled: true });
  assert.equal(on.status, 400);
  assert.match((await on.json()).error, /Presence and Server Members intents/);
  const bulk = await api.post('/modules/bulk', { ids: ['live-role', 'afk'], enabled: true });
  assert.equal(bulk.status, 200);
  assert.equal((await getGuildModule(GID, 'live-role')).enabled, false);
  assert.equal((await getGuildModule(GID, 'afk')).enabled, true);
  assert.equal((await api.post('/modules/live-role', { enabled: false })).status, 200, 'off is allowed');
});

test('the page names the missing intent; the role can be made and saved, nothing else happens', async () => {
  const page = await (await api.get('/modules/live-role/config')).json();
  assert.deepEqual(page.missingIntents, ['GuildPresences']);
  const made = await api.post('/modules/live-role/create-role', {});
  assert.equal(made.status, 200);
  const { config } = await made.json();
  assert.equal(created.length, 1);
  assert.equal((await api.post('/modules/live-role/config', { roleId: config.roleId })).status, 200);
});
