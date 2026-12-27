// The Servers page without a dashboard login: everyone would pass requireOwner there, so every route refuses
// by itself (src/web/routes/v2Servers.js).
import { startWebApp } from './helpers/webApp.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const app = await startWebApp();
test.after(() => app.close());

test('open mode: list, leave and unblock are refused with login_required', async () => {
  const id = app.guild.id;
  let leaves = 0;
  app.guild.leave = async () => (leaves += 1);
  const post = (path) =>
    fetch(`${app.base}/api/v2${path}`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ confirmName: app.guild.name, block: true }),
    });
  for (const res of [
    await fetch(`${app.base}/api/v2/servers`, { headers: { accept: 'application/json' } }),
    await post(`/servers/${id}/leave`),
    await post(`/servers/blocked/${id}/remove`),
  ]) {
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, 'login_required');
  }
  assert.equal(leaves, 0);
});

test('open mode: a blocked server cannot be opened or changed either', async () => {
  const { addBlockedServer, removeBlockedServer } = await import('../src/db/blockedServers.js');
  const url = `${app.base}/api/v2/guilds/${app.guild.id}/platform`;
  const open = () => fetch(url, { headers: { accept: 'application/json' } });
  const tickets = () =>
    fetch(url.replace(/platform$/, 'tickets'), { headers: { accept: 'application/json' } });
  assert.notEqual((await tickets()).status, 403);
  assert.equal((await open()).status, 200);
  await addBlockedServer({ key: app.guild.id, name: app.guild.name, platform: 'discord' });
  assert.equal((await open()).status, 403);
  assert.equal((await tickets()).status, 403);
  await removeBlockedServer(app.guild.id);
  assert.equal((await open()).status, 200);
});
