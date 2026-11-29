// Live role end to end with fake Discord objects: the presence filter in front of the dispatch, the role
// given and taken on presence updates (required role, opt-outs, bots), the "is live" post with its
// cooldown, the reconcile pass and its cap, clearing the role, Sylo lacking Manage Roles or rank, and
// Fluxer. Nothing about a presence may end up in the database.
import './helpers/tmpDb.js';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ActivityType } from 'discord.js';
import { runtime } from '../src/runtime.js';
import { db } from '../src/db/index.js';
import { setGuildModule } from '../src/db/modules.js';
import { addLiveOptOut } from '../src/db/liveRole.js';
import { dispatch } from '../src/modules/dispatch.js';
import { getModule, missingIntents } from '../src/modules/registry.js';
import {
  MAX_CHANGES_PER_PASS,
  _setChangeGapMs,
  clearLiveRole,
  liveMessage,
  liveRoleInUse,
  normaliseLiveRoleConfig,
  queueReconcile,
  reconcileGuild,
  resetLiveRole,
  liveRoleProblem,
  streamingActivity,
  streamingChanged,
} from '../src/modules/liveRole.js';
import { liveWorld, playing, streaming } from './helpers/liveWorld.js';

_setChangeGapMs(0);
beforeEach(() => resetLiveRole());
afterEach(() => {
  runtime.clients.discord = null;
  runtime.clients.fluxer = null;
});

/** A world with the module on and a live role. */
async function setup({ requiredRole = false, announce = false, ...opts } = {}) {
  const w = liveWorld(opts);
  const live = w.addRole('Live now', { position: 2 });
  const streamer = requiredRole ? w.addRole('Streamer', { position: 3 }) : null;
  const cfg = {
    roleId: live.id,
    requiredRoleId: streamer?.id ?? '',
    announceChannelId: announce ? w.channel.id : '',
  };
  await setGuildModule(w.key, 'live-role', { enabled: true, config: cfg });
  return { ...w, live, streamer, cfg };
}

/** Send a presence update the way the gateway listener does (only the ones that pass the filter). */
async function presenceUpdate(w, member, activities, { old } = {}) {
  const before = old === undefined ? w.guild.presences.cache.get(member.id) : old;
  const prev = before ? { ...before, activities: [...before.activities] } : null;
  const next = w.setPresence(member, { activities });
  if (!streamingChanged(prev, next)) return false;
  await dispatch('presenceUpdate', w.key, { old: prev, new: next });
  return true;
}

test('the module: Presence intent, Discord only, normalised config', () => {
  const def = getModule('live-role');
  assert.deepEqual(def.requiredIntents, ['GuildPresences']);
  assert.deepEqual(def.platforms, ['discord']);
  assert.equal(def.defaultEnabled, false);
  assert.deepEqual(normaliseLiveRoleConfig({ roleId: 'x', requiredRoleId: 5, announceChannelId: null }), {
    roleId: '',
    requiredRoleId: '',
    announceChannelId: '',
  });
  const id = '100000000000000777';
  assert.deepEqual(
    normaliseLiveRoleConfig({ roleId: id, requiredRoleId: id }).requiredRoleId,
    '',
    'not itself'
  );
  // Off by default, so an upgrade never asks Discord for an intent the bot was not given.
  assert.deepEqual(missingIntents(def), ['GuildPresences'], 'the intent is off by default');
});

test('streamingActivity and the filter in front of the dispatch', () => {
  const on = { activities: [playing(), streaming()] };
  const off = { activities: [playing()] };
  assert.equal(streamingActivity(on).type, ActivityType.Streaming);
  assert.equal(streamingActivity(off), null);
  assert.equal(streamingActivity(null), null);
  assert.equal(streamingChanged(off, on), true, 'a stream starts');
  assert.equal(streamingChanged(on, off), true, 'a stream ends');
  assert.equal(streamingChanged(off, { activities: [] }), false, 'a game change is not passed on');
  assert.equal(streamingChanged(on, { activities: [streaming({ details: 'new title' })] }), false);
  assert.equal(streamingChanged(null, off), true, 'the first presence of a member may carry an old role');
});

test('a member who starts streaming gets the role, and loses it when they stop', async () => {
  const w = await setup();
  const m = w.addMember('Ada', { presence: { activities: [playing()] } });
  assert.equal(await presenceUpdate(w, m, [playing(), streaming()]), true);
  assert.ok(m.roles.cache.has(w.live.id));
  assert.deepEqual(w.changes.at(-1), {
    userId: m.id,
    roleId: w.live.id,
    op: 'add',
    reason: 'Live role: streaming',
  });
  assert.equal(await presenceUpdate(w, m, [playing()]), true);
  assert.ok(!m.roles.cache.has(w.live.id));
  assert.equal(w.changes.at(-1).op, 'remove');
  assert.equal(w.posts.length, 0, 'no channel picked: no post');
});

test('nothing about the presence is written to the database', async () => {
  const w = await setup({ announce: true });
  const m = w.addMember('Ada', { presence: { activities: [] } });
  await presenceUpdate(w, m, [
    streaming({ url: 'https://www.twitch.tv/secret-stream', details: 'Top secret' }),
  ]);
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((r) => r.name);
  for (const t of tables) {
    const rows = JSON.stringify(db.prepare(`SELECT * FROM ${t}`).all());
    assert.ok(!rows.includes('secret-stream'), `${t} holds the stream link`);
    assert.ok(!rows.includes('Top secret'), `${t} holds the stream title`);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM live_role_optouts').get().n, 0);
});

test('the required role, opt-outs and bots', async () => {
  const w = await setup({ requiredRole: true });
  const outsider = w.addMember('Bob', { presence: { activities: [] } });
  const member = w.addMember('Cy', { roles: [w.streamer], presence: { activities: [] } });
  const optedOut = w.addMember('Di', { roles: [w.streamer], presence: { activities: [] } });
  const bot = w.addMember('Botty', { roles: [w.streamer], bot: true, presence: { activities: [] } });
  await addLiveOptOut(w.key, optedOut.id);
  for (const m of [outsider, member, optedOut, bot]) await presenceUpdate(w, m, [streaming()]);
  assert.deepEqual(
    w.changes.map((c) => c.userId),
    [member.id],
    'only the member with the required role who did not opt out'
  );
});

test('the "is live" post: plain text with the link, no pings, once per half hour', async () => {
  const w = await setup({ announce: true });
  const m = w.addMember('Ada *bold*', { presence: { activities: [] } });
  await presenceUpdate(w, m, [streaming({ details: 'Speedrun @everyone' })]);
  assert.equal(w.posts.length, 1);
  const { payload } = w.posts[0];
  assert.deepEqual(payload.allowedMentions, { parse: [] });
  assert.match(
    payload.content,
    /^🔴 \*\*Ada \\\*bold\\\*\*\* is live: Speedrun @everyone\nhttps:\/\/www\.twitch\.tv\/someone$/
  );
  // The stream drops and comes back: the role follows, the post does not repeat.
  await presenceUpdate(w, m, []);
  await presenceUpdate(w, m, [streaming()]);
  assert.ok(m.roles.cache.has(w.live.id));
  assert.equal(w.posts.length, 1);
});

test('liveMessage drops a link that is not https and works without a title', () => {
  const member = { displayName: 'Eve' };
  assert.equal(liveMessage(member, { url: 'javascript:alert(1)' }), '🔴 **Eve** is live');
  assert.equal(liveMessage(member, { url: 'http://example.com' }), '🔴 **Eve** is live');
  assert.equal(
    liveMessage(member, { url: 'https://youtube.com/watch?v=1', details: 'x'.repeat(300) }).split('\n')[0]
      .length,
    '🔴 **Eve** is live: '.length + 200
  );
});

test('a failing post or role change is logged, never thrown', async () => {
  const w = await setup({ announce: true });
  w.channel.fail = true;
  const m = w.addMember('Ada', { presence: { activities: [] } });
  await presenceUpdate(w, m, [streaming()]);
  assert.ok(m.roles.cache.has(w.live.id), 'the role is given even if the post fails');
  const n = w.addMember('Ned', { presence: { activities: [] } });
  n.failRoleChanges = true;
  await presenceUpdate(w, n, [streaming()]);
  assert.ok(!n.roles.cache.has(w.live.id));
});

test('without Manage Roles, or with the role above Sylo, nothing is changed', async () => {
  const noPerm = await setup({ manageRoles: false });
  const a = noPerm.addMember('Ada', { presence: { activities: [] } });
  await presenceUpdate(noPerm, a, [streaming()]);
  assert.equal(noPerm.changes.length, 0);
  assert.equal(liveRoleProblem(noPerm.guild, noPerm.live), 'no-manage-roles');

  const low = await setup({ botRank: 1 });
  const b = low.addMember('Bea', { presence: { activities: [] } });
  await presenceUpdate(low, b, [streaming()]);
  assert.equal(low.changes.length, 0);
  assert.equal(liveRoleProblem(low.guild, low.live), 'hierarchy');
  assert.equal(liveRoleProblem(low.guild, { ...low.live, managed: true }), 'managed');
});

test('the module switched off: no role changes', async () => {
  const w = await setup();
  await setGuildModule(w.key, 'live-role', { enabled: false });
  const m = w.addMember('Ada', { presence: { activities: [] } });
  await presenceUpdate(w, m, [streaming()]);
  assert.equal(w.changes.length, 0);
});

test('reconcile: gives the role to streamers and takes it from everyone else who has it', async () => {
  const w = await setup();
  const streamer = w.addMember('Ada', { presence: { activities: [streaming()] } });
  const stale = w.addMember('Bob', { roles: [w.live], presence: { activities: [playing()] } });
  const offline = w.addMember('Cy', { roles: [w.live] }); // no presence: offline
  const optedOut = w.addMember('Di', { roles: [w.live], presence: { activities: [streaming()] } });
  const keeps = w.addMember('Ed', { roles: [w.live], presence: { activities: [streaming()] } });
  await addLiveOptOut(w.key, optedOut.id);

  const result = await reconcileGuild(w.guild, w.cfg);
  assert.deepEqual(result, { added: 1, removed: 3, skipped: 0 });
  assert.ok(streamer.roles.cache.has(w.live.id));
  for (const m of [stale, offline, optedOut]) assert.ok(!m.roles.cache.has(w.live.id), m.displayName);
  assert.ok(keeps.roles.cache.has(w.live.id));
  assert.equal(w.fetches.all, 0, 'no member list fetch unless asked');
});

test('reconcile loads the member list when asked (the Server Members intent is on)', async () => {
  const w = await setup();
  await reconcileGuild(w.guild, w.cfg, { fetchMembers: true });
  assert.equal(w.fetches.all, 1);
});

test('reconcile changes at most MAX_CHANGES_PER_PASS roles and leaves the rest for the next pass', async () => {
  const w = await setup();
  for (let i = 0; i < MAX_CHANGES_PER_PASS + 3; i += 1) {
    w.addMember(`M${i}`, { presence: { activities: [streaming()] } });
  }
  const first = await reconcileGuild(w.guild, w.cfg);
  assert.equal(first.added, MAX_CHANGES_PER_PASS);
  assert.equal(first.skipped, 3);
  const second = await reconcileGuild(w.guild, w.cfg);
  assert.deepEqual(second, { added: 3, removed: 0, skipped: 0 });
});

test('the reconcile queue: one pass per server, throttled unless forced, only while the module is on', async () => {
  const w = await setup();
  w.addMember('Ada', { presence: { activities: [streaming()] } });
  await queueReconcile(w.guild);
  assert.equal(w.changes.length, 1);
  const later = w.addMember('Bob', { presence: { activities: [streaming()] } });
  await queueReconcile(w.guild);
  assert.ok(!later.roles.cache.has(w.live.id), 'a second pass within minutes is skipped');
  await queueReconcile(w.guild, { force: true });
  assert.ok(later.roles.cache.has(w.live.id), 'a forced pass runs');
  await setGuildModule(w.key, 'live-role', { enabled: false });
  w.addMember('Cy', { presence: { activities: [streaming()] } });
  await queueReconcile(w.guild, { force: true });
  assert.equal(w.changes.length, 2, 'off: no pass');
});

test('clearLiveRole takes the role off everyone; liveRoleInUse counts holders who are not streaming', async () => {
  const w = await setup();
  w.addMember('Ada', { roles: [w.live], presence: { activities: [streaming()] } });
  w.addMember('Bob', { roles: [w.live] });
  assert.equal(liveRoleInUse(w.guild, w.live.id), 1);
  const other = w.addRole('Members');
  w.addMember('Cy', { roles: [other] });
  assert.equal(liveRoleInUse(w.guild, other.id), 1);
  assert.equal(liveRoleInUse(w.guild, '100000000000000001'), 0, 'an unknown role');
  assert.equal(await clearLiveRole(w.guild, w.live.id), 2);
  assert.equal(w.live.members.size, 0);
});

test('on Fluxer nothing happens', async () => {
  const w = await setup({ platform: 'fluxer' });
  const m = w.addMember('Ada', { presence: { activities: [] } });
  await presenceUpdate(w, m, [streaming()]);
  assert.equal(w.changes.length, 0);
  assert.deepEqual(await reconcileGuild(w.guild, w.cfg), { added: 0, removed: 0, skipped: 0 });
  assert.equal(await clearLiveRole(w.guild, w.live.id), 0);
});

test('a member Sylo does not have yet is fetched on their presence update', async () => {
  const w = await setup();
  const m = w.addMember('Ada', { cached: false });
  const presence = {
    guild: w.guild,
    userId: m.id,
    member: null,
    status: 'online',
    activities: [streaming()],
  };
  // The fetch finds them (the fake fetch only knows cached members, so add them now as Discord would).
  w.guild.members.cache.set(m.id, m);
  await dispatch('presenceUpdate', w.key, { old: null, new: presence });
  assert.ok(m.roles.cache.has(w.live.id));
});
