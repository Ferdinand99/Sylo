// The Live role (#418) and the "Online members" counter against a SIMULATED Discord (helpers/simDiscord.js): the
// presence updates arrive through the real gateway listeners, /live is run through the bot's own interaction
// listener, and every role change, post and channel rename the bot makes is read back from the recorded calls.
// It runs on SQLite, and on Postgres when DATABASE_URL is set (the "postgres" leg of CI).
// mock.timers is experimental until Node 23.1 but works on the Node 22 this project requires.
/* eslint-disable n/no-unsupported-features/node-builtins */
import './helpers/simDb.js';
import './helpers/presenceIntentOn.js';
import test, { after, afterEach, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { Events } from 'discord.js';
import { runtime } from '../src/runtime.js';
import { closePostgres } from '../src/db/driver.js';
import { setGuildModule, getGuildModule } from '../src/db/modules.js';
import { isLiveOptedOut } from '../src/db/liveRole.js';
import { startSchedules, stopSchedules } from '../src/modules/schedule.js';
import {
  ANNOUNCE_COOLDOWN_MS,
  LIVE_ROLE_NAME,
  MAX_CHANGES_PER_PASS,
  MAX_REMOVALS,
  _setChangeGapMs,
  normaliseLiveRoleConfig,
  queueReconcile,
  resetLiveRole,
  sweepLiveRoles,
} from '../src/modules/liveRole.js';
import { normaliseServerStats } from '../src/modules/serverStats.js';
import { liveWorld, playing, streaming } from './helpers/liveWorld.js';
import { keepAlive, simDiscord } from './helpers/simDiscord.js';

// A Postgres database is shared by every test file of a run: the ids of this file are its own.
const SALT = 100 + Math.floor(Math.random() * 800);

_setChangeGapMs(0);
keepAlive();
after(async () => {
  await closePostgres();
});
beforeEach(() => resetLiveRole());
afterEach(() => {
  mock.timers.reset();
  runtime.clients.discord = null;
  runtime.clients.fluxer = null;
});

/**
 * A server with the module on, the role Sylo made for it, and a simulated gateway around its client.
 * `announce`: post "is live" in a channel. `required`: only members with another role are eligible.
 */
async function setup({ announce = false, required = false, ...opts } = {}) {
  const rest = [];
  const w = liveWorld({ rest, salt: SALT, ...opts });
  const live = w.addRole(LIVE_ROLE_NAME, { position: 2 });
  const streamer = required ? w.addRole('Streamer', { position: 3 }) : null;
  const cfg = normaliseLiveRoleConfig({
    roleId: live.id,
    requiredRoleId: streamer?.id ?? '',
    announceChannelId: announce ? w.channel.id : '',
    createdRoleIds: [live.id],
  });
  await setGuildModule(w.key, 'live-role', { enabled: true, config: cfg });
  const sim = await simDiscord(w.client, { rest });
  return { ...w, sim, live, streamer, cfg };
}

const roleCalls = (sim, ...ops) => sim.calls(...(ops.length ? ops : ['role.add', 'role.remove']));
const slash = (w, member, sub) => w.sim.slash('live', { guild: w.guild, member, sub });

test('a member starts streaming: the role and the post come; they stop: the role goes', async () => {
  const w = await setup({ announce: true });
  const ada = w.addMember('Ada');
  const bob = w.addMember('Bob');

  await w.sim.presence(w, ada, { activities: [streaming({ details: 'Speedrun night' })] });
  assert.deepEqual(
    roleCalls(w.sim).map(({ op, userId, roleId }) => ({ op, userId, roleId })),
    [{ op: 'role.add', userId: ada.id, roleId: w.live.id }],
    'only the streamer gets the role'
  );
  assert.equal(w.has(ada, w.live), true);
  assert.equal(w.has(bob, w.live), false);
  const posts = w.sim.calls('message.send');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].channelId, w.channel.id);
  assert.match(posts[0].payload.content ?? posts[0].payload, /Ada/);
  assert.match(JSON.stringify(posts[0].payload), /twitch\.tv\/someone/);

  w.sim.clear();
  await w.sim.presence(w, ada, { activities: [] });
  assert.deepEqual(
    roleCalls(w.sim).map(({ op, userId }) => ({ op, userId })),
    [{ op: 'role.remove', userId: ada.id }]
  );
  assert.equal(w.has(ada, w.live), false);
  assert.equal(w.sim.calls('message.send').length, 0, 'nothing is posted when a stream ends');
});

test('presence changes that are not a stream starting or ending make no call at all', async () => {
  const w = await setup({ announce: true });
  const ada = w.addMember('Ada');
  await w.sim.presence(w, ada, { status: 'online' });
  await w.sim.presence(w, ada, { status: 'idle', activities: [playing()] });
  await w.sim.presence(w, ada, { status: 'dnd', activities: [playing()] });
  assert.deepEqual(w.sim.calls(), []);
  assert.equal(w.has(ada, w.live), false);
  // The stream starts while she is already "playing": the role comes.
  await w.sim.presence(w, ada, { activities: [playing(), streaming()] });
  assert.equal(w.has(ada, w.live), true);
  // Another change while the stream goes on (a new game title) does not touch the role again.
  w.sim.clear();
  await w.sim.presence(w, ada, { activities: [streaming({ details: 'Another game' })] });
  assert.deepEqual(w.sim.calls(), []);
});

test('bots and members without the required role never get it; a member who gets the role later does', async () => {
  const w = await setup({ required: true });
  const robot = w.addMember('Robo', { bot: true, roles: [w.streamer] });
  const plain = w.addMember('Plain');
  const ok = w.addMember('Okay', { roles: [w.streamer] });
  for (const m of [robot, plain, ok]) await w.sim.presence(w, m, { activities: [streaming()] });
  assert.deepEqual(
    roleCalls(w.sim).map((c) => c.userId),
    [ok.id]
  );
});

test('/live optout: the role is taken off at once, the member never gets it again, and /live optin brings it back', async () => {
  const w = await setup({ announce: true });
  const ada = w.addMember('Ada');
  await w.sim.presence(w, ada, { activities: [streaming()] });
  assert.equal(w.has(ada, w.live), true);

  w.sim.clear();
  const out = await slash(w, ada, 'optout');
  assert.equal(out.ephemeral, true, 'the answer is for her only');
  assert.match(out.text, /will not give you the live role/i);
  assert.match(out.text, /taken off you/i);
  assert.equal(await isLiveOptedOut(w.key, ada.id), true);
  assert.deepEqual(
    roleCalls(w.sim).map(({ op, userId }) => ({ op, userId })),
    [{ op: 'role.remove', userId: ada.id }]
  );
  assert.equal(w.has(ada, w.live), false);

  // The stream stops and starts again: nothing is given, nothing is posted.
  w.sim.clear();
  await w.sim.presence(w, ada, { activities: [] });
  await w.sim.presence(w, ada, { activities: [streaming()] });
  assert.deepEqual(w.sim.calls(), [], 'an opted-out member gets no role and no post');
  assert.equal(w.has(ada, w.live), false);

  // Opting out twice says so.
  const again = await slash(w, ada, 'optout');
  assert.match(again.text, /already opted out/i);

  // Opting in while she streams gives the role back without waiting for the next stream.
  w.sim.clear();
  const back = await slash(w, ada, 'optin');
  assert.match(back.text, /gives you the live role/i);
  assert.equal(await isLiveOptedOut(w.key, ada.id), false);
  assert.equal(w.has(ada, w.live), true, 'the role is back at once');
  assert.deepEqual(
    roleCalls(w.sim).map(({ op, userId }) => ({ op, userId })),
    [{ op: 'role.add', userId: ada.id }]
  );
});

test('the opt-out is per server: another member streaming in the same server is not affected', async () => {
  const w = await setup();
  const ada = w.addMember('Ada');
  const bob = w.addMember('Bob');
  await slash(w, ada, 'optout');
  await w.sim.presence(w, ada, { activities: [streaming()] });
  await w.sim.presence(w, bob, { activities: [streaming()] });
  assert.equal(w.has(ada, w.live), false);
  assert.equal(w.has(bob, w.live), true);
});

test('a restart while members streamed and stopped: the first pass puts the role right, only where it is wrong', async () => {
  const w = await setup();
  const stillLive = w.addMember('Live', { presence: { activities: [streaming()] } }); // streaming, never got the role
  const alreadyOk = w.addMember('Fine', { roles: [w.live], presence: { activities: [streaming()] } });
  const stopped = w.addMember('Stopped', { roles: [w.live] }); // has the role, stopped while Sylo was down
  const offlineHolder = w.addMember('Offline', { roles: [w.live], cached: false }); // not in the cache at all
  const quiet = w.addMember('Quiet');
  w.sim.shutdown();

  // The process starts again: its memory is empty, a new client wiring, and Discord announces the server.
  resetLiveRole();
  runtime.clients.discord = w.client;
  const restarted = await simDiscord(w.client, { rest: w.rest });
  restarted.clear();
  await restarted.emit(Events.GuildAvailable, w.guild);

  const changes = roleCalls(restarted).map(({ op, userId }) => `${op}:${userId}`);
  assert.deepEqual(
    changes.sort(),
    [`role.add:${stillLive.id}`, `role.remove:${stopped.id}`, `role.remove:${offlineHolder.id}`].sort()
  );
  assert.equal(w.has(stillLive, w.live), true);
  assert.equal(w.has(alreadyOk, w.live), true);
  assert.equal(w.has(stopped, w.live), false);
  assert.equal(
    w.has(offlineHolder, w.live),
    false,
    'a holder Sylo had not loaded is found through the member list'
  );
  assert.equal(w.has(quiet, w.live), false);
  assert.equal(w.fetches.all, 1, 'the member list is loaded once');

  // A pass again within five minutes changes nothing and does not load the list again.
  restarted.clear();
  await restarted.emit(Events.GuildAvailable, w.guild);
  assert.deepEqual(restarted.calls(), []);
  assert.equal(w.fetches.all, 1);
});

test('the half-hourly sweep is throttled per server and leaves an opted-out member alone', async () => {
  const w = await setup();
  const ada = w.addMember('Ada', { presence: { activities: [streaming()] } });
  await slash(w, ada, 'optout');
  w.sim.clear();
  await sweepLiveRoles();
  await w.sim.settle();
  assert.deepEqual(w.sim.calls(), [], 'she streams but opted out');
  const bob = w.addMember('Bob', { presence: { activities: [streaming()] } });
  await sweepLiveRoles();
  await w.sim.settle();
  assert.deepEqual(w.sim.calls(), [], 'the next sweep within five minutes is skipped');
  await queueReconcile(w.guild, { force: true });
  assert.deepEqual(
    roleCalls(w.sim).map((c) => c.userId),
    [bob.id],
    'a forced pass (settings saved) goes ahead'
  );
});

test(`a pass changes at most ${MAX_CHANGES_PER_PASS} roles: the rest follows in a second pass after a pause`, async () => {
  _setChangeGapMs(0, 60);
  try {
    const w = await setup();
    const total = MAX_CHANGES_PER_PASS + 20;
    for (let i = 0; i < total; i += 1)
      w.addMember(`Streamer ${i}`, { presence: { activities: [streaming()] } });
    await queueReconcile(w.guild, { force: true });
    const adds = roleCalls(w.sim, 'role.add');
    assert.equal(adds.length, total, 'everybody has it in the end');
    assert.equal(new Set(adds.map((c) => c.userId)).size, total, 'nobody twice');
    const pause = adds[MAX_CHANGES_PER_PASS].at - adds[MAX_CHANGES_PER_PASS - 1].at;
    assert.ok(
      pause >= 50,
      `the second pass started ${pause} ms after the first, behind the other servers in the queue`
    );
  } finally {
    _setChangeGapMs(0);
  }
});

test('role changes are spaced out: Sylo waits between two changes so Discord never rate limits it', async () => {
  _setChangeGapMs(25, 25);
  try {
    const w = await setup();
    for (let i = 0; i < 5; i += 1) w.addMember(`S${i}`, { presence: { activities: [streaming()] } });
    await queueReconcile(w.guild, { force: true });
    const times = roleCalls(w.sim, 'role.add').map((c) => c.at);
    assert.equal(times.length, 5);
    for (let i = 1; i < times.length; i += 1) {
      assert.ok(
        times[i] - times[i - 1] >= 20,
        `change ${i} came ${times[i] - times[i - 1]} ms after the one before`
      );
    }
  } finally {
    _setChangeGapMs(0);
  }
});

test(`a pass that would take the role from more than ${MAX_REMOVALS} members does nothing and pauses the module`, async () => {
  const w = await setup();
  for (let i = 0; i < MAX_REMOVALS + 1; i += 1) w.addMember(`Holder ${i}`, { roles: [w.live] });
  const ok = w.addMember('Streamer', { presence: { activities: [streaming()] } });
  await queueReconcile(w.guild, { force: true });
  const removed = roleCalls(w.sim, 'role.remove');
  assert.equal(removed.length, 0, 'not one member lost the role');
  assert.equal(roleCalls(w.sim).length, 0, 'a paused check changes nothing at all, not even an add');
  const stored = normaliseLiveRoleConfig((await getGuildModule(w.key, 'live-role')).config);
  assert.equal(stored.paused, 'mass-removal');
  assert.equal(stored.pausedCount, MAX_REMOVALS + 1);
  // While it is paused a new stream gives nothing either.
  const late = w.addMember('Late');
  await w.sim.presence(w, late, { activities: [streaming()] });
  assert.equal(roleCalls(w.sim).length, 0);
  assert.equal(w.has(ok, w.live), false);
  assert.equal(w.has(late, w.live), false);
});

test('the "is live" post: once per half hour for the same member, even if the stream drops and comes back', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const w = await setup({ announce: true });
  const ada = w.addMember('Ada');
  await w.sim.presence(w, ada, { activities: [streaming()] });
  await w.sim.presence(w, ada, { activities: [] });
  await w.sim.presence(w, ada, { activities: [streaming()] });
  assert.equal(
    w.sim.calls('message.send').length,
    1,
    'a dropped and restarted stream is not announced twice'
  );
  assert.equal(roleCalls(w.sim, 'role.add').length, 2, 'the role itself follows the stream');
  mock.timers.tick(ANNOUNCE_COOLDOWN_MS + 1000);
  await w.sim.presence(w, ada, { activities: [] });
  await w.sim.presence(w, ada, { activities: [streaming()] });
  assert.equal(w.sim.calls('message.send').length, 2, 'after half an hour it is announced again');
});

test('Sylo without Manage Roles gives nothing, and says nothing to the member', async () => {
  const w = await setup({ manageRoles: false });
  const ada = w.addMember('Ada');
  await w.sim.presence(w, ada, { activities: [streaming()] });
  assert.deepEqual(w.sim.calls(), []);
});

test('Fluxer: no presence reaches the module, and /live explains why', async () => {
  const w = await setup({ platform: 'fluxer' });
  const ada = w.addMember('Ada');
  await w.sim.presence(w, ada, { activities: [streaming()] });
  assert.deepEqual(w.sim.calls(), []);
  const out = await slash(w, ada, 'optout');
  assert.match(out.text, /only on Discord/i);
});

test('"Online members": renamed from the presences on the first tick, then at the server own interval, and only when the number changed', async () => {
  const rest = [];
  const w = liveWorld({ rest, salt: SALT });
  const sim = await simDiscord(w.client, { rest });
  const voice = w.addVoiceChannel('Online: 0');
  const cfg = normaliseServerStats({
    refreshMinutes: 10,
    channels: [{ channelId: voice.id, type: 'online', template: 'Online: {count}' }],
  });
  await setGuildModule(w.key, 'server-stats', { enabled: true, config: cfg });
  const members = ['A', 'B', 'C', 'D', 'E'].map((n) => w.addMember(n));
  w.setPresence(members[0], { status: 'online' });
  w.setPresence(members[1], { status: 'idle' });
  w.setPresence(members[2], { status: 'offline' });

  // Only the timers of the schedule and the clock are faked: the simulated bot needs real timers to settle.
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  startSchedules();
  try {
    mock.timers.tick(60_000); // the first tick, a minute after start
    await sim.waitFor(() => sim.calls('channel.rename').length > 0, { what: 'the first rename' });
    await sim.settle();
    assert.deepEqual(
      sim.calls('channel.rename').map((c) => c.to),
      ['Online: 2'],
      'online and idle count, offline does not'
    );

    // Three more members come online, but this server's interval (10 minutes) is not over: no rename yet.
    sim.clear();
    for (const m of members.slice(2))
      await sim.emit(Events.PresenceUpdate, null, w.setPresence(m, { status: 'online' }));
    mock.timers.tick(60_000 * 5);
    await sim.settle({ quiet: 250 });
    assert.deepEqual(
      sim.calls('channel.rename'),
      [],
      'throttled: Discord allows two renames per ten minutes'
    );

    mock.timers.tick(60_000 * 5);
    await sim.waitFor(() => sim.calls('channel.rename').length > 0, { what: 'the second rename' });
    assert.deepEqual(
      sim.calls('channel.rename').map((c) => c.to),
      ['Online: 5']
    );

    // Nothing changed at the next due tick: no rename at all.
    sim.clear();
    mock.timers.tick(60_000 * 10);
    await sim.settle({ quiet: 250 });
    assert.deepEqual(sim.calls('channel.rename'), []);

    // Members go offline: the number follows at the next due tick.
    for (const m of members.slice(0, 3))
      await sim.emit(Events.PresenceUpdate, null, w.setPresence(m, { status: 'offline' }));
    mock.timers.tick(60_000 * 10);
    await sim.waitFor(() => sim.calls('channel.rename').length > 0, { what: 'the third rename' });
    assert.deepEqual(
      sim.calls('channel.rename').map((c) => c.to),
      ['Online: 2']
    );
  } finally {
    await stopSchedules();
  }
});
