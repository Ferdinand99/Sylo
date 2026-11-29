// The Live role page of the dashboard through /api/v2: "Create live role" (a plain role just below Sylo, kept as
// one Sylo made), the settings (only a role Sylo made is taken; the bot-kept fields never come from the body), the
// audit rows, the switch (refused without the intents, off takes the role off everyone), import and undo running
// the same clean-up, the overview card, and Fluxer (no card, no switch, no saving). Who may call these routes is in
// v2LiveRole.auth.test.js; the intents switched off in v2LiveRole.intentOff.test.js.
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
import { UNDOABLE } from '../src/web/lib/configUndo.js';

const FKEY = `fluxer:${GID}`;
const FOREIGN = '100000000000000799';
let app;
let api;
let fluxer;
let fluxerGuild;
const removed = [];
const created = [];
let seq = 0;

function makeRole(name, position) {
  seq += 1;
  const id = String(100000000000000900n + BigInt(seq));
  const role = {
    id,
    name,
    position,
    managed: false,
    permissions: { bitfield: 0n },
    comparePositionTo: (o) => position - (o?.position ?? 0),
    members: new Map(),
  };
  app.guild.roles.cache.set(id, role);
  return role;
}

/** A member who has the role, so the role's member list is not empty. */
function holder(role) {
  const member = {
    id: String(900000000000020000n + BigInt((seq += 1))),
    user: { id: 'x', bot: false },
    roles: {
      cache: new Set([role.id]),
      remove: async (r) => {
        removed.push(r.id);
        member.roles.cache.delete(r.id);
        role.members.delete(member.id);
      },
      add: async () => {},
    },
  };
  role.members.set(member.id, member);
  return member;
}

const settle = async (until) => {
  for (let i = 0; i < 50 && !until(); i += 1) await new Promise((r) => setTimeout(r, 10));
};

test.before(async () => {
  _setChangeGapMs(0);
  app = await startWebApp();
  api = v2Open(app, GID);
  app.guild.roles.create = async (opts) => {
    created.push(opts);
    return makeRole(opts.name, 1);
  };
  app.guild.roles.fetchMemberCounts = async () =>
    new Map([...app.guild.roles.cache.values()].map((r) => [r.id, r.members?.size ?? 0]));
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

test('GET config: no role yet, text channels and the roles for the requirement', async () => {
  const res = await api.get('/modules/live-role/config');
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.deepEqual(data.config, {
    roleId: '',
    requiredRoleId: '',
    announceChannelId: '',
    createdRoleIds: [],
    paused: '',
    pausedCount: 0,
    pausedDetail: '',
  });
  assert.equal(data.role, null);
  assert.equal(data.available, true);
  assert.deepEqual(data.missingIntents, []);
  assert.ok(data.channels.some((c) => c.id === CH.general));
  assert.ok(!data.channels.some((c) => c.id === CH.voice));
  assert.ok(!data.roles.some((r) => r.id === ROLE.bot), 'a managed role is not offered');
});

test('an existing role cannot be picked: only "Create live role" sets one', async () => {
  const res = await api.post('/modules/live-role/config', { roleId: ROLE.member });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /Create the live role with the button/);
  const forged = await api.post('/modules/live-role/config', {
    roleId: ROLE.member,
    createdRoleIds: [ROLE.member],
  });
  assert.equal(forged.status, 400, 'the list of created roles never comes from the body');
  assert.equal((await getGuildModule(GID, 'live-role')).config.roleId, undefined, 'nothing stored');
});

let first;
test('Create live role: a role at the bottom of the list, stored as one Sylo made, with an audit row', async () => {
  const res = await api.post('/modules/live-role/create-role', {});
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(created.length, 1);
  assert.deepEqual(created[0], {
    name: '🔴 Live',
    colors: { primaryColor: 0xe91e63 },
    permissions: [],
    mentionable: false,
    hoist: true,
    reason: 'Live role module',
  });
  first = data.config.roleId;
  assert.ok(first);
  assert.deepEqual(data.config.createdRoleIds, [first]);
  assert.deepEqual(data.role, { id: first, name: '🔴 Live', deleted: false });
  assert.match((await auditRows(GID, 'module:live-role'))[0].detail, /^created the live role @🔴 Live$/);
});

test('POST config keeps the made role, normalises the rest and writes an audit row', async () => {
  const res = await api.post('/modules/live-role/config', {
    roleId: first,
    requiredRoleId: ROLE.admin,
    announceChannelId: CH.voice, // not a text channel: dropped
    paused: 'mass-removal', // bot-kept: ignored
  });
  assert.equal(res.status, 200);
  const { config } = await res.json();
  assert.equal(config.roleId, first);
  assert.equal(config.requiredRoleId, ROLE.admin);
  assert.equal(config.announceChannelId, '');
  assert.equal(config.paused, '');
  assert.equal((await auditRows(GID, 'module:live-role'))[0].detail, 'settings saved');
});

test('the switch: refused for nothing here, off takes the role off everyone, a save resumes a pause', async () => {
  await setGuildModule(GID, 'live-role', { enabled: false });
  const on = await api.post('/modules/live-role', { enabled: true });
  assert.equal(on.status, 200);
  await queueReconcile(app.guild);
  const role = app.guild.roles.cache.get(first);
  holder(role);
  holder(role);
  removed.length = 0;
  assert.equal((await api.post('/modules/live-role', { enabled: false })).status, 200);
  await settle(() => removed.length >= 2);
  assert.deepEqual(removed, [first, first]);

  const cfg = (await getGuildModule(GID, 'live-role')).config;
  await setGuildModule(GID, 'live-role', {
    enabled: true,
    config: { ...cfg, paused: 'mass-removal', pausedCount: 40 },
  });
  const saved = await (await api.post('/modules/live-role/config', { roleId: first })).json();
  assert.equal(saved.config.paused, '');
});

test('a new live role replaces the old one: kept with a note while members have it, deleted when empty', async () => {
  await setGuildModule(GID, 'live-role', { enabled: true });
  const old = app.guild.roles.cache.get(first);
  holder(old);
  removed.length = 0;
  const data = await (await api.post('/modules/live-role/create-role', {})).json();
  assert.notEqual(data.config.roleId, first);
  assert.deepEqual(data.config.createdRoleIds, [data.config.roleId], "only the new role is Sylo's now");
  assert.match(data.note, /kept because 1 member still has it/);
  await settle(() => removed.length >= 1);
  assert.deepEqual(removed, [first], 'and it comes off everyone');
  const back = await api.post('/modules/live-role/config', { roleId: first });
  assert.equal(back.status, 400, 'a replaced role can never be picked again');

  // The next replacement finds the current role empty and deletes it.
  const second = data.config.roleId;
  app.guild.roles.cache.get(second).delete = async () => app.guild.roles.cache.delete(second);
  const third = await (await api.post('/modules/live-role/create-role', {})).json();
  assert.match(third.note, /was deleted/);
  assert.equal(app.guild.roles.cache.has(second), false);
  first = third.config.roleId;
});

test('a deleted live role is shown as deleted, and the overview says the module is paused', async () => {
  const gone = makeRole('🔴 Live', 2);
  const cfg = (await getGuildModule(GID, 'live-role')).config;
  await setGuildModule(GID, 'live-role', {
    enabled: true,
    config: { ...cfg, roleId: gone.id, createdRoleIds: [gone.id] },
  });
  app.guild.roles.cache.delete(gone.id);
  const page = await (await api.get('/modules/live-role/config')).json();
  assert.deepEqual(page.role, { id: gone.id, name: '', deleted: true });
  const card = (await buildOverview(app.guild)).groups
    .flatMap((g) => g.cards)
    .find((c) => c.id === 'live-role');
  assert.ok(card.lines.some((l) => l.label === 'Live role' && l.value === 'deleted'));
});

test('undo keeps only a role Sylo made for this server, and runs the same clean-up', async () => {
  const prev = { ...(await getGuildModule(GID, 'live-role')).config, createdRoleIds: [first] };
  const kept = await UNDOABLE['live-role'].normalise({ ...prev, roleId: first }, { guild: app.guild, prev });
  assert.equal(kept.roleId, first);
  const dropped = await UNDOABLE['live-role'].normalise(
    { ...prev, roleId: FOREIGN },
    { guild: app.guild, prev }
  );
  assert.equal(dropped.roleId, '');
  assert.equal(typeof UNDOABLE['live-role'].after, 'function');
});

test('import: only a role Sylo made here is kept, and the module switched off by the import clears its role', async () => {
  await setGuildModule(GID, 'live-role', {
    enabled: true,
    config: { ...(await getGuildModule(GID, 'live-role')).config, roleId: first, createdRoleIds: [first] },
  });
  const role = app.guild.roles.cache.get(first);
  holder(role);
  removed.length = 0;
  const doc = {
    sylo: 'guild-config-export',
    version: 1,
    exportedAt: '2026-11-01T00:00:00.000Z',
    guildId: '700000000000000099',
    settings: null,
    modules: [
      { moduleId: 'live-role', enabled: false, config: { roleId: FOREIGN, createdRoleIds: [FOREIGN] } },
    ],
    commandOverrides: [],
    scheduledMessages: [],
    counting: null,
  };
  const plan = await (await api.post('/import/preview', { export: doc })).json();
  const keys = plan.items.filter((i) => i.status === 'change').map((i) => i.key);
  assert.ok(keys.includes('module:live-role'), JSON.stringify(plan.items.map((i) => i.key)));
  const res = await api.post('/import/apply', { export: doc, items: keys, confirm: 'IMPORT' });
  assert.equal(res.status, 200);
  const stored = await getGuildModule(GID, 'live-role');
  assert.equal(stored.enabled, false);
  assert.equal(stored.config.roleId, '', 'a role from the file is never taken');
  assert.ok(stored.config.createdRoleIds.includes(first), 'the list stays what Sylo made');
  await settle(() => removed.length >= 1);
  assert.deepEqual(removed, [first], 'the old role came off, as after the switch');
});

test('the overview card', async () => {
  const cfg = (await getGuildModule(GID, 'live-role')).config;
  await setGuildModule(GID, 'live-role', { enabled: true, config: { ...cfg, roleId: first } });
  const card = (await buildOverview(app.guild)).groups
    .flatMap((g) => g.cards)
    .find((c) => c.id === 'live-role');
  assert.equal(card.status, 'on');
  assert.deepEqual(card.missingIntents, []);
  assert.ok(card.lines.some((l) => l.label === 'Live role' && l.value === '@🔴 Live'));
  assert.ok(card.lines.some((l) => l.label === 'Live now' && l.value === '0'));
  assert.equal((await buildOverview(app.guild)).health.intents.presencesBlocking, false);
});

test('Fluxer: no card, the switch, the save and the create are refused, the page says it is Discord only', async () => {
  const cards = (await buildOverview(fluxerGuild)).groups.flatMap((g) => g.cards);
  assert.ok(!cards.some((c) => c.id === 'live-role'));
  assert.ok(
    cards.some((c) => c.id === 'temp-roles'),
    'other modules are there'
  );

  const on = await fluxer.post('/modules/live-role', { enabled: true });
  assert.equal(on.status, 400);
  assert.equal((await getGuildModule(FKEY, 'live-role')).enabled, false);
  assert.equal((await fluxer.post('/modules/live-role', { enabled: false })).status, 200, 'off is allowed');

  const bulk = await fluxer.post('/modules/bulk', { ids: ['live-role', 'afk'], enabled: true });
  assert.equal(bulk.status, 200);
  assert.equal((await getGuildModule(FKEY, 'live-role')).enabled, false);
  assert.equal((await getGuildModule(FKEY, 'afk')).enabled, true);

  const page = await (await fluxer.get('/modules/live-role/config')).json();
  assert.equal(page.available, false);
  assert.equal((await fluxer.post('/modules/live-role/config', {})).status, 400);
  assert.equal((await fluxer.post('/modules/live-role/create-role', {})).status, 400);

  const stats = await (await fluxer.get('/modules/server-stats/config')).json();
  assert.ok(!stats.statTypes.some(([t]) => t === 'online'));
  const dStats = await (await api.get('/modules/server-stats/config')).json();
  assert.ok(dStats.statTypes.some(([t]) => t === 'online'));
});
