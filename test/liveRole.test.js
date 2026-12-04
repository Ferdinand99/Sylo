// Live role end to end with fake Discord objects that behave like discord.js's cache (helpers/liveWorld.js):
// the presence filter and the real gateway listener, the role given and taken on presence updates (required
// role, opt-outs, bots, members that arrive without roles), the "is live" post with its cooldown, the reconcile
// pass with uncached holders, its caps and the safety stop, the queue, clearing an old role, creating the role,
// Sylo lacking Manage Roles or rank, and Fluxer. Nothing about a presence may end up in the database.
import './helpers/presenceIntentOn.js';
import './helpers/tmpDb.js';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ActivityType, Events, PermissionFlagsBits } from 'discord.js';
import { runtime } from '../src/runtime.js';
import { db } from '../src/db/index.js';
import { getGuildModule, setGuildModule } from '../src/db/modules.js';
import { addLiveOptOut } from '../src/db/liveRole.js';
import { dispatch } from '../src/modules/dispatch.js';
import { getModule, missingIntents } from '../src/modules/registry.js';
import { log } from '../src/lib/log.js';
import {
  LIVE_ROLE_COLOR,
  LIVE_ROLE_NAME,
  MAX_CHANGES_PER_PASS,
  MAX_REMOVALS,
  _setChangeGapMs,
  afterLiveRoleChange,
  createLiveRole,
  liveMessage,
  liveNowCount,
  liveRoleInput,
  liveRoleProblem,
  liveRoleUnsafe,
  normaliseLiveRoleConfig,
  queueClear,
  queueReconcile,
  reconcileGuild,
  resetLiveRole,
  retireLiveRole,
  streamingActivity,
  streamingChanged,
  syncMember,
} from '../src/modules/liveRole.js';
import { moduleProblems } from '../src/web/lib/overviewAttention.js';
import { register as registerModuleEvents } from '../src/bot/events/moduleEvents.js';
import { liveWorld, playing, streaming } from './helpers/liveWorld.js';

_setChangeGapMs(0);
beforeEach(() => resetLiveRole());
afterEach(() => {
  runtime.clients.discord = null;
  runtime.clients.fluxer = null;
});

/** A world with the module on and a live role Sylo created. */
async function setup({ requiredRole = false, announce = false, ...opts } = {}) {
  const w = liveWorld(opts);
  const live = w.addRole(LIVE_ROLE_NAME, { position: 2 });
  const streamer = requiredRole ? w.addRole('Streamer', { position: 3 }) : null;
  const cfg = normaliseLiveRoleConfig({
    roleId: live.id,
    requiredRoleId: streamer?.id ?? '',
    announceChannelId: announce ? w.channel.id : '',
    createdRoleIds: [live.id],
  });
  await setGuildModule(w.key, 'live-role', { enabled: true, config: cfg });
  return { ...w, live, streamer, cfg };
}

/** Send a presence update the way the gateway listener does (only the ones that pass the filter). */
async function presenceUpdate(w, member, activities) {
  const before = w.guild.presences.cache.get(member.id);
  const prev = before ? { ...before, activities: [...before.activities] } : null;
  const next = w.setPresence(member, { activities });
  if (!streamingChanged(prev, next)) return false;
  await dispatch('presenceUpdate', w.key, { old: prev, new: next });
  return true;
}

/** Capture log.warn lines while fn runs. */
async function warnings(fn) {
  const lines = [];
  const orig = log.warn;
  log.warn = (...args) => lines.push(args.join(' '));
  try {
    await fn();
  } finally {
    log.warn = orig;
  }
  return lines;
}

test('the module: Presence and Server Members, Discord only, normalised config', () => {
  const def = getModule('live-role');
  assert.deepEqual(def.requiredIntents, ['GuildPresences', 'GuildMembers']);
  assert.deepEqual(def.platforms, ['discord']);
  assert.equal(def.defaultEnabled, false);
  assert.deepEqual(missingIntents(def), [], 'both on in this test');
  assert.deepEqual(normaliseLiveRoleConfig({ roleId: 'x', requiredRoleId: 5, announceChannelId: null }), {
    roleId: '',
    requiredRoleId: '',
    announceChannelId: '',
    createdRoleIds: [],
    paused: '',
    pausedCount: 0,
    pausedDetail: '',
  });
  const id = '100000000000000777';
  assert.equal(normaliseLiveRoleConfig({ roleId: id, requiredRoleId: id }).requiredRoleId, '', 'not itself');
});

test('liveRoleInput keeps only a role Sylo created, takes the bot fields from what is stored, and resumes', () => {
  const made = '100000000000000771';
  const other = '100000000000000772';
  const prev = { roleId: made, createdRoleIds: [made], paused: 'mass-removal', pausedCount: 40 };
  const kept = liveRoleInput({ roleId: made, announceChannelId: '100000000000000773' }, prev);
  assert.equal(kept.droppedRole, false);
  assert.equal(kept.config.roleId, made);
  assert.equal(kept.config.paused, '', 'a save resumes');
  assert.deepEqual(kept.config.createdRoleIds, [made]);

  const forged = liveRoleInput({ roleId: other, createdRoleIds: [other], paused: 'mass-removal' }, prev);
  assert.equal(forged.droppedRole, true);
  assert.equal(forged.config.roleId, '', 'a role Sylo did not make is dropped');
  assert.deepEqual(forged.config.createdRoleIds, [made], 'the list never comes from the input');
  assert.equal(liveRoleInput({ roleId: made }, {}).config.roleId, '', 'another server never made it');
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
  assert.equal(streamingChanged(null, off), false, 'a first presence that is not a stream goes nowhere');
  assert.equal(streamingChanged(null, on), true);
});

test('the gateway listener hands only streams that start or end to the module', async () => {
  const w = await setup();
  const client = new EventEmitter();
  registerModuleEvents(client);
  const m = w.addMember('Ada', { presence: { activities: [playing()] } });
  const old = w.guild.presences.cache.get(m.id);
  client.emit(Events.PresenceUpdate, old, { ...old, activities: [playing(), playing()] });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(w.fetches.one, 0, 'a game change reaches no module');
  const next = w.setPresence(m, { activities: [streaming()] });
  client.emit(Events.PresenceUpdate, old, next);
  for (let i = 0; i < 50 && !w.has(m, w.live); i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.ok(w.has(m, w.live));
});

test('a member who starts streaming gets the role, and loses it when they stop; the cache follows', async () => {
  const w = await setup();
  const m = w.addMember('Ada', { presence: { activities: [playing()] } });
  assert.equal(await presenceUpdate(w, m, [playing(), streaming()]), true);
  assert.ok(w.has(m, w.live));
  assert.ok(m.roles.cache.has(w.live.id), 'the returned copy is written back to the cached member');
  assert.deepEqual(w.changes.at(-1), {
    userId: m.id,
    roleId: w.live.id,
    op: 'add',
    reason: 'Live role: streaming',
  });
  assert.equal(await presenceUpdate(w, m, [playing()]), true);
  assert.ok(!w.has(m, w.live));
  assert.ok(!m.roles.cache.has(w.live.id));
  assert.equal(w.posts.length, 0, 'no channel picked: no post');
});

test('a member that arrived with a presence (no roles cached) is read fresh, so the required role counts', async () => {
  const w = await setup({ requiredRole: true });
  const m = w.addMember('Bo', { roles: [w.streamer], placeholder: true, presence: { activities: [] } });
  assert.ok(!m.roles.cache.has(w.streamer.id), 'the cache does not know the role');
  await presenceUpdate(w, m, [streaming()]);
  assert.ok(w.has(m, w.live));
  assert.ok(w.fetches.one >= 1);
  // A member Sylo had not cached at all is fetched too.
  const n = w.addMember('Cy', { roles: [w.streamer], cached: false });
  const presence = {
    guild: w.guild,
    userId: n.id,
    member: null,
    status: 'online',
    activities: [streaming()],
  };
  await dispatch('presenceUpdate', w.key, { old: null, new: presence });
  assert.ok(w.has(n, w.live));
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

test('an opt-out made after a pass read the list still wins over an add', async () => {
  const w = await setup();
  const m = w.addMember('Ada', { presence: { activities: [streaming()] } });
  await addLiveOptOut(w.key, m.id);
  const r = await syncMember(w.guild, m, w.cfg, { activity: streaming(), optedOut: false });
  assert.equal(r, null);
  assert.ok(!w.has(m, w.live));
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
  await presenceUpdate(w, m, []);
  await presenceUpdate(w, m, [streaming()]);
  assert.ok(w.has(m, w.live));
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
  assert.ok(w.has(m, w.live), 'the role is given even if the post fails');
  const n = w.addMember('Ned', { presence: { activities: [] } });
  n.failRoleChanges = true;
  await presenceUpdate(w, n, [streaming()]);
  assert.ok(!w.has(n, w.live));
});

test('without Manage Roles, or with the role above Sylo, nothing is given', async () => {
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

/** The stored pause of a world's module. */
const pauseOf = async (w) => {
  const c = normaliseLiveRoleConfig((await getGuildModule(w.key, 'live-role')).config);
  return [c.paused, c.pausedDetail];
};

test('a live role with power is given to nobody and pauses the module: its permissions, its rank, an overwrite', async () => {
  // Its own permissions: Administrator, Manage Messages or Mention Everyone, added by hand after Sylo made it.
  for (const bits of [
    PermissionFlagsBits.Administrator,
    PermissionFlagsBits.ManageMessages,
    PermissionFlagsBits.MentionEveryone,
  ]) {
    const w = await setup();
    w.live.permissions.bitfield = bits;
    const lines = await warnings(() =>
      presenceUpdate(w, w.addMember('Cy', { presence: { activities: [] } }), [streaming()])
    );
    assert.equal(w.changes.length, 0);
    assert.deepEqual(await pauseOf(w), ['unsafe-role', 'permissions']);
    assert.ok(
      lines.some((l) => /paused in .*powerful permission/.test(l)),
      lines.join(' | ')
    );
    const cfg = (await getGuildModule(w.key, 'live-role')).config;
    assert.match(moduleProblems('live-role', cfg, w.guild).join(' '), /powerful permission/);
  }

  // Its rank: moved above a role with Manage Roles (a trial mod role), or with Administrator.
  for (const bits of [PermissionFlagsBits.ManageRoles, PermissionFlagsBits.Administrator]) {
    const w = await setup();
    w.addRole('Trial mod', { position: 1, permissions: bits }); // the live role is at 2
    w.addMember('Ada', { presence: { activities: [streaming()] } });
    const result = await reconcileGuild(w.guild, w.cfg);
    assert.equal(result.paused, true);
    assert.equal(w.changes.length, 0);
    assert.deepEqual(await pauseOf(w), ['unsafe-role', 'rank']);
  }
  // Below such a role it is fine.
  const ok = await setup();
  ok.addRole('Mod', { position: 3, permissions: PermissionFlagsBits.KickMembers });
  const okMember = ok.addMember('Ada', { presence: { activities: [] } });
  await presenceUpdate(ok, okMember, [streaming()]);
  assert.ok(ok.has(okMember, ok.live));

  // A role below it without any listed permission never pauses the module (a low bot or colour role).
  const low = await setup();
  low.addRole('Colour', {
    position: 1,
    permissions: PermissionFlagsBits.ViewAuditLog | PermissionFlagsBits.SendMessages,
  });
  const lowMember = low.addMember('Ed', { presence: { activities: [] } });
  await presenceUpdate(low, lowMember, [streaming()]);
  assert.ok(low.has(lowMember, low.live));
  assert.deepEqual(await pauseOf(low), ['', '']);

  // A channel overwrite that allows Manage Webhooks (the same list as for the role itself).
  const hook = await setup();
  hook.addOverwrite(hook.live, PermissionFlagsBits.ManageWebhooks);
  assert.equal(liveRoleUnsafe(hook.guild, hook.live), 'overwrites');

  // A channel overwrite that allows Manage Messages.
  const ow = await setup();
  ow.addOverwrite(ow.live, PermissionFlagsBits.ManageMessages);
  await presenceUpdate(ow, ow.addMember('Di', { presence: { activities: [] } }), [streaming()]);
  assert.equal(ow.changes.length, 0);
  assert.deepEqual(await pauseOf(ow), ['unsafe-role', 'overwrites']);
  // An overwrite that only allows viewing and sending is fine.
  const view = await setup();
  view.addOverwrite(view.live, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages);
  assert.equal(liveRoleUnsafe(view.guild, view.live), null);
});

test('a role that became unsafe is taken off its holders when the pause starts; with too many it is left and counted', async () => {
  const w = await setup();
  const holders = [0, 1, 2].map((i) =>
    w.addMember(`H${i}`, { roles: [w.live], presence: { activities: [streaming()] } })
  );
  const offline = w.addMember('Off', { roles: [w.live], cached: false });
  w.live.permissions.bitfield = PermissionFlagsBits.BanMembers;
  await presenceUpdate(w, w.addMember('New', { presence: { activities: [] } }), [streaming()]);
  for (const m of [...holders, offline]) assert.ok(!w.has(m, w.live), m.displayName);
  const stored = normaliseLiveRoleConfig((await getGuildModule(w.key, 'live-role')).config);
  assert.deepEqual(
    [stored.paused, stored.pausedDetail, stored.pausedCount],
    ['unsafe-role', 'permissions', 0]
  );
  assert.match(moduleProblems('live-role', stored, w.guild).join(' '), /took it off the members who had it/);

  const many = await setup();
  const crowd = [];
  for (let i = 0; i < MAX_REMOVALS + 2; i += 1) crowd.push(many.addMember(`C${i}`, { roles: [many.live] }));
  many.live.permissions.bitfield = PermissionFlagsBits.Administrator;
  await presenceUpdate(many, many.addMember('New', { presence: { activities: [] } }), [streaming()]);
  assert.equal(many.changes.length, 0, 'over the cap: nobody is touched');
  assert.ok(crowd.every((m) => many.has(m, many.live)));
  const paused = normaliseLiveRoleConfig((await getGuildModule(many.key, 'live-role')).config);
  assert.deepEqual([paused.paused, paused.pausedCount], ['unsafe-role', MAX_REMOVALS + 2]);
  assert.match(
    moduleProblems('live-role', paused, many.guild).join(' '),
    /27 members still have it.*remove the role's powerful permissions/
  );
});

test('the pause never overwrites a newer save (another role was created meanwhile)', async () => {
  const w = await setup();
  for (let i = 0; i < MAX_REMOVALS + 1; i += 1) w.addMember(`H${i}`, { roles: [w.live] });
  const next = w.addRole(LIVE_ROLE_NAME, { position: 1 });
  const saved = { ...w.cfg, roleId: next.id, createdRoleIds: [next.id] };
  await setGuildModule(w.key, 'live-role', { config: saved });
  const result = await reconcileGuild(w.guild, w.cfg); // a pass that started with the old role
  assert.equal(result.paused, true);
  const stored = normaliseLiveRoleConfig((await getGuildModule(w.key, 'live-role')).config);
  assert.equal(stored.roleId, next.id);
  assert.deepEqual(stored.createdRoleIds, [next.id]);
  assert.equal(stored.paused, '', 'the newer save is not marked paused by a check of the old role');
});

test('a failed member list: the pass gives the role but takes it off nobody, and tries the list again next time', async () => {
  const w = await setup();
  const stale = w.addMember('Bob', { roles: [w.live] });
  const streamer = w.addMember('Ada', { presence: { activities: [streaming()] } });
  w.guild.failFetch = true;
  const result = await reconcileGuild(w.guild, w.cfg);
  assert.deepEqual(result, { added: 1, removed: 0, skipped: 0 });
  assert.ok(w.has(stale, w.live), 'nothing taken off');
  assert.ok(w.has(streamer, w.live));
  w.guild.failFetch = false;
  const again = await reconcileGuild(w.guild, w.cfg);
  assert.equal(w.fetches.all, 2, 'the list is loaded again, not after 25 minutes');
  assert.deepEqual(again, { added: 0, removed: 1, skipped: 0 });
});

test('the module switched off, or paused: no role changes', async () => {
  const w = await setup();
  await setGuildModule(w.key, 'live-role', { enabled: false });
  const m = w.addMember('Ada', { presence: { activities: [] } });
  await presenceUpdate(w, m, [streaming()]);
  assert.equal(w.changes.length, 0);

  const p = await setup();
  await setGuildModule(p.key, 'live-role', { config: { ...p.cfg, paused: 'mass-removal', pausedCount: 30 } });
  const n = p.addMember('Bo', { presence: { activities: [] } });
  await presenceUpdate(p, n, [streaming()]);
  assert.equal(p.changes.length, 0);
  assert.deepEqual(await reconcileGuild(p.guild, (await getGuildModule(p.key, 'live-role')).config), {
    added: 0,
    removed: 0,
    skipped: 0,
  });
});

test('reconcile: loads the member list, gives the role to streamers and takes it from uncached holders', async () => {
  const w = await setup();
  const streamer = w.addMember('Ada', { presence: { activities: [streaming()] } });
  const stale = w.addMember('Bob', { roles: [w.live], presence: { activities: [playing()] } });
  const offline = w.addMember('Cy', { roles: [w.live], cached: false }); // only the member list shows them
  const ghost = w.addMember('Gus', { roles: [w.live], placeholder: true }); // cached without roles
  const optedOut = w.addMember('Di', { roles: [w.live], presence: { activities: [streaming()] } });
  const keeps = w.addMember('Ed', { roles: [w.live], presence: { activities: [streaming()] } });
  await addLiveOptOut(w.key, optedOut.id);

  const result = await reconcileGuild(w.guild, w.cfg);
  assert.deepEqual(result, { added: 1, removed: 4, skipped: 0 });
  assert.ok(w.has(streamer, w.live));
  for (const m of [stale, offline, ghost, optedOut]) assert.ok(!w.has(m, w.live), m.displayName);
  assert.ok(w.has(keeps, w.live));
  assert.equal(w.fetches.all, 1);
  await reconcileGuild(w.guild, w.cfg);
  assert.equal(w.fetches.all, 1, 'the member list is loaded once per sweep window');
});

test(`safety stop: a pass that would take the role from more than ${MAX_REMOVALS} members changes nothing`, async () => {
  const w = await setup();
  const holders = [];
  for (let i = 0; i < MAX_REMOVALS + 5; i += 1) {
    holders.push(w.addMember(`H${i}`, { roles: [w.live], cached: false })); // not in the cache at all
  }
  const streamer = w.addMember('Ada', { presence: { activities: [streaming()] } });
  const lines = await warnings(async () => {
    const result = await reconcileGuild(w.guild, w.cfg);
    assert.equal(result.paused, true);
  });
  assert.equal(w.changes.length, 0, 'not one role was changed');
  assert.ok(holders.every((m) => w.has(m, w.live)));
  assert.ok(!w.has(streamer, w.live), 'not even the add');
  assert.ok(
    lines.some((l) => /paused in .* from 30 members/.test(l)),
    lines.join('\n')
  );
  const stored = normaliseLiveRoleConfig((await getGuildModule(w.key, 'live-role')).config);
  assert.equal(stored.paused, 'mass-removal');
  assert.equal(stored.pausedCount, MAX_REMOVALS + 5);
  assert.match(
    moduleProblems('live-role', stored, w.guild)[0],
    /^Paused: one check would have taken the live role from 30 members/
  );

  // A presence update does nothing while paused; switching off and on resumes (and the pass stops again).
  await presenceUpdate(w, w.addMember('Zed', { presence: { activities: [] } }), [streaming()]);
  assert.equal(w.changes.length, 0);
  await setGuildModule(w.key, 'live-role', { enabled: false });
  await afterLiveRoleChange(w.guild, { prevConfig: stored, prevEnabled: true }); // clears the role
  await queueReconcile(w.guild);
  assert.ok(
    holders.every((m) => !w.has(m, w.live)),
    'switching off takes the role off everyone'
  );
});

test(`exactly ${MAX_REMOVALS} removals still go through, and adds never count`, async () => {
  const w = await setup();
  for (let i = 0; i < MAX_REMOVALS; i += 1) w.addMember(`H${i}`, { roles: [w.live] });
  for (let i = 0; i < 30; i += 1) w.addMember(`S${i}`, { presence: { activities: [streaming()] } });
  const result = await reconcileGuild(w.guild, w.cfg);
  assert.deepEqual(result, { added: 30, removed: MAX_REMOVALS, skipped: 0 });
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

test('the queue: throttled unless forced, only while the module is on; guildAvailable is not forced', async () => {
  const w = await setup();
  const a = w.addMember('Ada', { presence: { activities: [streaming()] } });
  await queueReconcile(w.guild);
  assert.ok(w.has(a, w.live));
  const later = w.addMember('Bob', { presence: { activities: [streaming()] } });
  await queueReconcile(w.guild);
  assert.ok(!w.has(later, w.live), 'a second pass within minutes is skipped');
  await dispatch('guildAvailable', w.key, w.guild);
  await queueReconcile(w.guild);
  assert.ok(!w.has(later, w.live), 'a server becoming available does not force a pass');
  await queueReconcile(w.guild, { force: true });
  assert.ok(w.has(later, w.live), 'a forced pass runs');
  await setGuildModule(w.key, 'live-role', { enabled: false });
  w.addMember('Cy', { presence: { activities: [streaming()] } });
  await queueReconcile(w.guild, { force: true });
  assert.equal(w.changes.length, 2, 'off: no pass');
});

test('the queue waits while a platform is still connecting', async () => {
  const w = await setup();
  const a = w.addMember('Ada', { presence: { activities: [streaming()] } });
  w.client.isReady = () => false;
  await queueReconcile(w.guild, { force: true });
  assert.ok(!w.has(a, w.live));
  w.client.isReady = () => true;
  await queueReconcile(w.guild, { force: true });
  assert.ok(w.has(a, w.live));
});

test('queueClear takes an old role off everyone, including members not in the cache', async () => {
  const w = await setup();
  const old = w.addRole('Old live', { position: 2 });
  const a = w.addMember('Ada', { roles: [old], presence: { activities: [streaming()] } });
  const b = w.addMember('Bob', { roles: [old], cached: false });
  await queueClear(w.guild, old.id);
  assert.ok(!w.has(a, old) && !w.has(b, old));
});

test('afterLiveRoleChange: a replaced role comes off, the new one goes to streamers', async () => {
  const w = await setup();
  const a = w.addMember('Ada', { roles: [w.live], presence: { activities: [streaming()] } });
  const next = w.addRole(LIVE_ROLE_NAME, { position: 2 });
  const cfg = { ...w.cfg, roleId: next.id, createdRoleIds: [w.live.id, next.id] };
  await setGuildModule(w.key, 'live-role', { config: cfg });
  await afterLiveRoleChange(w.guild, { prevConfig: w.cfg, prevEnabled: true });
  await queueReconcile(w.guild);
  assert.ok(!w.has(a, w.live), 'the old role came off');
  assert.ok(w.has(a, next), 'the new one was given');
});

test('liveNowCount counts streaming members who hold the role', async () => {
  const w = await setup();
  w.addMember('Ada', { roles: [w.live], presence: { activities: [streaming()] } });
  w.addMember('Bob', { roles: [w.live], presence: { activities: [] } });
  w.addMember('Cy', { presence: { activities: [streaming()] } });
  assert.equal(liveNowCount(w.guild, w.live.id), 1);
});

test('createLiveRole: a role at the bottom of the list with no permissions, or a clear error', async () => {
  const w = await setup({ botRank: 7 });
  const made = await createLiveRole(w.guild);
  assert.ok(made.role);
  assert.deepEqual(w.created[0], {
    name: LIVE_ROLE_NAME,
    colors: { primaryColor: LIVE_ROLE_COLOR },
    permissions: [],
    mentionable: false,
    hoist: true,
    reason: 'Live role module',
  });
  w.guild.failCreate = true;
  assert.match((await createLiveRole(w.guild)).error, /could not create the role/);
  const noPerm = liveWorld({ manageRoles: false });
  assert.match((await createLiveRole(noPerm.guild)).error, /Manage Roles/);
});

test('retireLiveRole: deleted only when nobody has it, no channel overrides it and no other module uses it', async () => {
  const w = await setup();
  const empty = w.addRole(LIVE_ROLE_NAME, { position: 1 });
  assert.deepEqual(await retireLiveRole(w.guild, empty.id), {
    deleted: true,
    note: `The old live role @${LIVE_ROLE_NAME} was deleted.`,
  });
  assert.deepEqual(w.deleted, [empty.id]);
  assert.equal(w.fetches.all, 0, 'no member list is loaded: Discord counts the holders');

  const held = w.addRole(LIVE_ROLE_NAME, { position: 1 });
  w.addMember('Ada', { roles: [held], cached: false }); // only Discord's count knows
  const kept = await retireLiveRole(w.guild, held.id);
  assert.equal(kept.deleted, false);
  assert.match(kept.note, /kept because 1 member still has it/);

  const withOverwrite = w.addRole(LIVE_ROLE_NAME, { position: 1 });
  w.addOverwrite(withOverwrite, PermissionFlagsBits.ViewChannel);
  assert.match((await retireLiveRole(w.guild, withOverwrite.id)).note, /channel overrides/);

  const reused = w.addRole(LIVE_ROLE_NAME, { position: 1 });
  await setGuildModule(w.key, 'roles', { config: { autoroles: [reused.id] } });
  assert.match(
    (await retireLiveRole(w.guild, reused.id)).note,
    /kept because Reaction roles & autoroles uses it/
  );

  const unknown = w.addRole(LIVE_ROLE_NAME, { position: 1 });
  w.guild.failCounts = true;
  assert.match((await retireLiveRole(w.guild, unknown.id)).note, /could not check who has it/);
  assert.equal(w.deleted.length, 1);
  assert.deepEqual(await retireLiveRole(w.guild, '100000000000000001'), { deleted: false, note: '' });
});

test('on Fluxer nothing happens', async () => {
  const w = await setup({ platform: 'fluxer' });
  const m = w.addMember('Ada', { presence: { activities: [] } });
  await presenceUpdate(w, m, [streaming()]);
  assert.equal(w.changes.length, 0);
  assert.deepEqual(await reconcileGuild(w.guild, w.cfg), { added: 0, removed: 0, skipped: 0 });
  await queueClear(w.guild, w.live.id);
  assert.equal(w.changes.length, 0);
});
