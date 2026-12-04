// A Fluxer server on an instance with no Fluxer sign-in: web tickets cannot be switched on for it, the settings page says
// why, and a Discord server of the same instance is not affected. (Nobody can open the settings page of a Fluxer server
// without a Fluxer sign-in, so the Fluxer half is tested on the functions behind it.)
import './helpers/trustLoopbackProxy.js';
import './helpers/withDashboardUrl.js';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.SYLO_TEST_NO_FLUXER_LOGIN = '1';
const { D_GUILD, F_GUILD, browser, profiles, signIn, startOAuthApp } = await import('./helpers/oauthApp.js');

await startOAuthApp();

const { setGuildModule } = await import('../src/db/modules.js');
const { normaliseTicketsConfig } = await import('../src/modules/tickets.js');
const { purgeGuild } = await import('../src/db/purge.js');

const FKEY = `fluxer:${F_GUILD}`;

async function operator() {
  profiles.discord.id = '111111111111111111';
  const b = browser();
  await signIn(b, 'discord');
  const csrf = (await (await b.get('/api/v2/csrf')).json()).token;
  const json = { accept: 'application/json', 'content-type': 'application/json' };
  return {
    get: (path) => b.get(path, { headers: { accept: 'application/json' } }),
    post: (path, body = {}) =>
      b.get(path, { method: 'POST', headers: { ...json, 'x-csrf-token': csrf }, body: JSON.stringify(body) }),
  };
}

beforeEach(async () => {
  for (const key of [D_GUILD, FKEY]) {
    await purgeGuild(key);
    await setGuildModule(key, 'tickets', {
      enabled: true,
      config: normaliseTicketsConfig({ greeting: 'Hi' }),
    });
  }
});

test('a Fluxer server cannot get web tickets without the instance having Fluxer sign-in, and the page says so', async () => {
  const { runtime } = await import('../src/runtime.js');
  const { publishPanel, webInfo } = await import('../src/modules/ticketsWeb.js');
  const fGuild = runtime.clients.fluxer.guilds.cache.get(F_GUILD);
  const info = await webInfo(fGuild, { editor: true });
  assert.equal(info.canEnable, false);
  assert.equal(info.link, null);
  assert.match(info.warnings.find((x) => x.code === 'no_login').message, /no Fluxer sign-in/);
  // Even with web tickets saved as on (an older save, an import), no panel can be published for it.
  await setGuildModule(FKEY, 'tickets', {
    enabled: true,
    config: normaliseTicketsConfig({ web: { enabled: true, categories: [{ name: 'Help' }] } }),
  });
  const res = await publishPanel(fGuild, { channelId: '100000000000000604' });
  assert.deepEqual([res.ok, res.status], [false, 409]);
  assert.match(res.error, /no Fluxer sign-in/);
});

test('a Discord server of the same instance is not affected', async () => {
  const me = await operator();
  const path = `/api/v2/guilds/${D_GUILD}/modules/tickets/config`;
  const info = await (await me.get(path)).json();
  assert.equal(info.webInfo.canEnable, true);
  assert.equal(
    info.webInfo.warnings.some((x) => x.code === 'no_login'),
    false
  );
  const res = await me.post(path, { web: { enabled: true, categories: [{ name: 'Help' }] } });
  assert.equal(res.status, 200);
});
