// Web tickets on an instance with no public dashboard address (DASHBOARD_URL is not set): the settings page says so,
// web tickets cannot be switched on, no panel can be published, and what is saved before keeps working (a save that
// does not switch them on is not refused). The default test app has no address, which is this case.
import './helpers/trustLoopbackProxy.js';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { D_GUILD, browser, profiles, setProfiles, signIn, startOAuthApp } from './helpers/oauthApp.js';

await startOAuthApp();

const { runtime } = await import('../src/runtime.js');
const { setBotMasterRoles } = await import('../src/db/guildSettings.js');
const { getGuildModule, setGuildModule } = await import('../src/db/modules.js');
const { normaliseTicketsConfig } = await import('../src/modules/tickets.js');
const { purgeGuild } = await import('../src/db/purge.js');
const { fakeChannel } = await import('./helpers/fakeIntro.js');

const dGuild = runtime.clients.discord.guilds.cache.get(D_GUILD);
const MASTER = '700000000000000713';
const PANEL_CH = '100000000000000604';

async function edit() {
  setProfiles();
  profiles.discord.guilds = [{ id: D_GUILD, owner: false, permissions: '0' }];
  const b = browser();
  await signIn(b, 'discord');
  const id = profiles.discord.id;
  const cache = new Map([[MASTER, { id: MASTER }]]);
  cache.hasAny = (...ids) => ids.some((r) => cache.has(r));
  cache.some = (fn) => [...cache.values()].some(fn);
  dGuild.members.cache.set(id, {
    id,
    displayName: id,
    user: { id, bot: false, username: id, tag: `${id}#1`, globalName: null },
    permissions: { has: () => false },
    roles: { highest: { position: 5 }, cache },
    displayAvatarURL: () => null,
  });
  const csrf = (await (await b.get('/api/v2/csrf')).json()).token;
  const json = { accept: 'application/json', 'content-type': 'application/json' };
  return {
    get: (path) => b.get(path, { headers: { accept: 'application/json' } }),
    post: (path, body = {}) =>
      b.get(path, { method: 'POST', headers: { ...json, 'x-csrf-token': csrf }, body: JSON.stringify(body) }),
  };
}

const cfgPath = `/api/v2/guilds/${D_GUILD}/modules/tickets/config`;
const stored = async () => (await getGuildModule(D_GUILD, 'tickets')).config;

beforeEach(async () => {
  await purgeGuild(D_GUILD);
  await setBotMasterRoles(D_GUILD, [MASTER]);
  dGuild.members.cache.clear();
  dGuild.ownerId = 'x';
  const channel = fakeChannel(PANEL_CH, 'help');
  dGuild.channels.cache.set(PANEL_CH, channel);
  await setGuildModule(D_GUILD, 'tickets', {
    enabled: true,
    config: normaliseTicketsConfig({ greeting: 'Hi' }),
  });
});

test('the settings page says that the instance has no public address, and gives no link', async () => {
  const me = await edit();
  const body = await (await me.get(cfgPath)).json();
  assert.equal(body.webInfo.canEnable, false);
  assert.equal(body.webInfo.link, null);
  const w = body.webInfo.warnings.find((x) => x.code === 'no_dashboard_url');
  assert.match(w.message, /DASHBOARD_URL is not set/);
});

test('web tickets cannot be switched on, and the refusal says why; nothing is saved', async () => {
  const me = await edit();
  const res = await me.post(cfgPath, {
    greeting: 'New',
    web: { enabled: true, categories: [{ name: 'Help' }] },
  });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /DASHBOARD_URL is not set/);
  const saved = await stored();
  assert.equal(saved.greeting, 'Hi', 'the whole save is refused, not half of it');
  assert.equal(saved.web.enabled, false);
});

test('a save that does not switch web tickets on is fine, and so is one when they were already on', async () => {
  const me = await edit();
  assert.equal((await me.post(cfgPath, { greeting: 'Plain' })).status, 200);
  assert.equal((await me.post(cfgPath, { greeting: 'With web off', web: { enabled: false } })).status, 200);
  // settings that were saved when the instance had an address
  await setGuildModule(D_GUILD, 'tickets', {
    enabled: true,
    config: normaliseTicketsConfig({ web: { enabled: true, categories: [{ name: 'Help' }] } }),
  });
  assert.equal((await me.post(cfgPath, { greeting: 'Still on', web: { enabled: true } })).status, 200);
  assert.equal((await stored()).web.enabled, true);
});

test('no panel can be published, and nothing is posted', async () => {
  await setGuildModule(D_GUILD, 'tickets', {
    enabled: true,
    config: normaliseTicketsConfig({ web: { enabled: true, categories: [{ name: 'Help' }] } }),
  });
  const me = await edit();
  const res = await me.post(`/api/v2/guilds/${D_GUILD}/tickets-web/panels/publish`, { channelId: PANEL_CH });
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /DASHBOARD_URL is not set/);
  assert.equal(dGuild.channels.cache.get(PANEL_CH).log.sent.length, 0);
});

test('import: a file cannot switch web tickets on either', async () => {
  const { applyImport } = await import('../src/web/lib/configImport.js');
  const doc = {
    sylo: 'guild-config-export',
    version: 1,
    exportedAt: '2026-11-01T00:00:00.000Z',
    guildId: '700000000000000099',
    settings: null,
    modules: [
      {
        moduleId: 'tickets',
        enabled: true,
        config: { greeting: 'File', web: { enabled: true, categories: [{ name: 'Help' }] } },
      },
    ],
    commandOverrides: [],
    scheduledMessages: [],
    counting: null,
  };
  await applyImport(dGuild, doc, ['module:tickets'], { actor: 'Test' });
  const saved = await stored();
  assert.equal(saved.greeting, 'File');
  assert.equal(saved.web.enabled, false, 'web tickets stay off where this instance cannot run them');
});
