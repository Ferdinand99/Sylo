// A server on a platform this instance has no login for has no support page: the visitor could not sign in, so the
// address answers with the same not-found page as every other address that has no page. (The Discord login only.)
import './helpers/trustLoopbackProxy.js';
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SYLO_TEST_NO_FLUXER_LOGIN = '1';
const { D_GUILD, F_GUILD, browser, startOAuthApp } = await import('./helpers/oauthApp.js');

await startOAuthApp();

const { setGuildModule } = await import('../src/db/modules.js');
const { normaliseTicketsConfig } = await import('../src/modules/tickets.js');
const { tokenFor } = await import('../src/db/ticketWeb.js');

test('a Fluxer server on an instance with no Fluxer login has no page, a Discord server does', async () => {
  for (const key of [D_GUILD, `fluxer:${F_GUILD}`]) {
    await setGuildModule(key, 'tickets', {
      enabled: true,
      config: normaliseTicketsConfig({ web: { enabled: true, categories: [{ name: 'Help' }] } }),
    });
  }
  const b = browser();
  const ok = await b.get(`/support/${await tokenFor(D_GUILD)}`);
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /Sign in with Discord/);
  const f = await b.get(`/support/${await tokenFor(`fluxer:${F_GUILD}`)}`);
  assert.equal(f.status, 404);
  assert.match(await f.text(), /No support page here/);
});
