// The logging settings routes: the "attach a copy of deleted images" option is off by default, is saved when the
// form sends it, and keeps its stored value when a client that does not know it (the iOS app) saves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { D_GUILD, startOAuthApp } from './helpers/oauthApp.js';
import { adminApi } from './helpers/v2Admin.js';

await startOAuthApp();
const { getGuildModule } = await import('../src/db/modules.js');
const { b, api } = await adminApi();

const CH = '100000000000000001';
const read = async () =>
  (await (await b.get(`/api/v2/guilds/${D_GUILD}/modules/logging/config`)).json()).config;
const save = async (body) => {
  const res = await api('/modules/logging/config', body);
  assert.equal(res.status, 200);
  return (await getGuildModule(D_GUILD, 'logging')).config;
};

test('off by default', async () => {
  assert.equal((await read()).attachDeletedImages, false);
});

test('saved when the form sends it, and kept when a client leaves it out', async () => {
  assert.equal(
    (await save({ channel: CH, attachDeletedImages: true, events: { messageDelete: true } }))
      .attachDeletedImages,
    true
  );
  assert.equal((await read()).attachDeletedImages, true);

  // The iOS app sends only channel and events.
  const kept = await save({ channel: CH, events: { messageDelete: true, messageEdit: true } });
  assert.equal(kept.attachDeletedImages, true);
  assert.equal(kept.events.messageEdit, true);

  assert.equal(
    (await save({ channel: CH, attachDeletedImages: false, events: {} })).attachDeletedImages,
    false
  );
});
