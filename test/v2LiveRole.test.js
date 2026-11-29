// The Live role page of the dashboard through /api/v2: the stored settings with the channel and role lists,
// the normalising and the audit row, refusing a role other members already have, the switch (on reconciles,
// off takes the role off everyone), and Fluxer (no card, no switch, no saving). Who may call these routes is
// in v2.permissions*.test.js.
import './helpers/presenceIntentOn.js';
import { startWebApp } from './helpers/webApp.js';
import { v2Open, auditRows } from './helpers/v2Open.js';
import { GID, CH, ROLE, fakeGuild } from './helpers/fakeGuild.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { runtime } from '../src/runtime.js';
import { getGuildModule, setGuildModule } from '../src/db/modules.js';
import { _setChangeGapMs, queueReconcile, resetLiveRole } from '../src/modules/liveRole.js';
import { buildOverview } from '../src/web/lib/overviewSummary.js';

const LIVE = '100000000000000710';
const FKEY = `fluxer:${GID}`;
let app;
let api;
let fluxer;
let fluxerGuild;
const removed = [];
let holders = 0;

/** A role and a member who has it, so the role's member list is not empty. */
function holder(roleId) {
  const member = {
    id: String(900000000000020000n + BigInt((holders += 1))),
    user: { id: 'x', bot: false },
    roles: {
      cache: new Set([roleId]),
      remove: async (role) => {
        removed.push(role.id);
        member.roles.cache.delete(role.id);
        app.guild.roles.cache.get(role.id).members.delete(member.id);
      },
      add: async () => {},
    },
  };
  app.guild.roles.cache.get(roleId).members.set(member.id, member);
  return member;
}

test.before(async () => {
  _setChangeGapMs(0);
  app = await startWebApp();
  api = v2Open(app, GID);
  app.guild.roles.cache.set(LIVE, {
    id: LIVE,
    name: 'Live now',
    position: 2,
    managed: false,
    comparePositionTo: (o) => 2 - (o?.position ?? 0),
    members: new Map(),
  });
  const f = fakeGuild();
  f.guild.client = f.client;
  fluxerGuild = f.guild;
  runtime.clients.fluxer = f.client;
  fluxer = v2Open(app, FKEY);
});
test.after(() => {
  runtime.clients.fluxer = null;
  resetLiveRole();
  app.close();
});

test('GET config: empty settings, text channels and the roles Sylo can give', async () => {
  const res = await api.get('/modules/live-role/config');
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.deepEqual(data.config, { roleId: '', requiredRoleId: '', announceChannelId: '' });
  assert.equal(data.available, true);
  assert.ok(data.channels.some((c) => c.id === CH.general));
  assert.ok(!data.channels.some((c) => c.id === CH.voice));
  const roleIds = data.roles.map((r) => r.id);
  assert.ok(roleIds.includes(LIVE));
  assert.ok(!roleIds.includes(ROLE.bot), 'a managed role cannot be given');
  assert.ok(!roleIds.includes(GID), 'not @everyone');
});

test('POST config stores the normalised settings and writes an audit row', async () => {
  const res = await api.post('/modules/live-role/config', {
    roleId: LIVE,
    requiredRoleId: ROLE.admin,
    announceChannelId: CH.voice, // not a text channel: dropped
    junk: 'ignored',
  });
  assert.equal(res.status, 200);
  const expected = { roleId: LIVE, requiredRoleId: ROLE.admin, announceChannelId: '' };
  assert.deepEqual((await res.json()).config, expected);
  assert.deepEqual((await getGuildModule(GID, 'live-role')).config, expected);
  assert.equal((await auditRows(GID, 'module:live-role'))[0].detail, 'settings saved');

  const again = await api.post('/modules/live-role/config', { roleId: LIVE, announceChannelId: CH.general });
  assert.equal((await again.json()).config.announceChannelId, CH.general);
});

test('a role other members already have is refused; a managed role or @everyone too', async () => {
  holder(ROLE.member);
  const res = await api.post('/modules/live-role/config', { roleId: ROLE.member });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /1 member has @Member now/);
  assert.equal((await getGuildModule(GID, 'live-role')).config.roleId, LIVE, 'unchanged');

  for (const roleId of [ROLE.bot, GID]) {
    const r = await api.post('/modules/live-role/config', { roleId });
    assert.equal(r.status, 400, roleId);
  }
});

test('the switch: on is allowed, off takes the live role off everyone who has it', async () => {
  await setGuildModule(GID, 'live-role', { enabled: false });
  const on = await api.post('/modules/live-role', { enabled: true });
  assert.equal(on.status, 200);
  await queueReconcile(app.guild); // let the background pass finish
  holder(LIVE);
  holder(LIVE);
  removed.length = 0;
  const off = await api.post('/modules/live-role', { enabled: false });
  assert.equal(off.status, 200);
  for (let i = 0; i < 20 && removed.length < 2; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(removed, [LIVE, LIVE]);
});

test('the overview card (the Presence warning without the intent: presenceIntentOff.test.js)', async () => {
  await setGuildModule(GID, 'live-role', { enabled: true });
  const card = (await buildOverview(app.guild)).groups
    .flatMap((g) => g.cards)
    .find((c) => c.id === 'live-role');
  assert.equal(card.status, 'on');
  assert.deepEqual(card.missingIntents, []);
  assert.ok(card.lines.some((l) => l.label === 'Live role' && l.value === '@Live now'));
  assert.equal((await buildOverview(app.guild)).health.intents.presencesBlocking, false);
});

test('Fluxer: no card, the switch and the save are refused, the page says it is Discord only', async () => {
  const cards = (await buildOverview(fluxerGuild)).groups.flatMap((g) => g.cards);
  assert.ok(!cards.some((c) => c.id === 'live-role'));
  assert.ok(
    cards.some((c) => c.id === 'temp-roles'),
    'other modules are there'
  );

  const on = await fluxer.post('/modules/live-role', { enabled: true });
  assert.equal(on.status, 400);
  assert.equal((await getGuildModule(FKEY, 'live-role')).enabled, false);
  const offRes = await fluxer.post('/modules/live-role', { enabled: false });
  assert.equal(offRes.status, 200, 'switching off is always allowed');

  const bulk = await fluxer.post('/modules/bulk', { ids: ['live-role', 'afk'], enabled: true });
  assert.equal(bulk.status, 200);
  assert.equal((await getGuildModule(FKEY, 'live-role')).enabled, false);
  assert.equal((await getGuildModule(FKEY, 'afk')).enabled, true);

  const page = await (await fluxer.get('/modules/live-role/config')).json();
  assert.equal(page.available, false);
  const save = await fluxer.post('/modules/live-role/config', { roleId: LIVE });
  assert.equal(save.status, 400);

  const stats = await (await fluxer.get('/modules/server-stats/config')).json();
  assert.ok(!stats.statTypes.some(([t]) => t === 'online'));
  const dStats = await (await api.get('/modules/server-stats/config')).json();
  assert.ok(dStats.statTypes.some(([t]) => t === 'online'));
});
