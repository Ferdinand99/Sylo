// Blocked servers (src/db/blockedServers.js) on SQLite, and what happens when one of them has the bot again:
// it is left at once on both platforms, no module hears of it, the join is not noted, and nothing stays.
import './helpers/tmpDb.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { db, MIGRATIONS, SCHEMA_VERSION } from '../src/db/index.js';
import {
  addBlockedServer,
  isBlockedServer,
  listBlockedServers,
  loadBlockedServers,
  removeBlockedServer,
} from '../src/db/blockedServers.js';
import { purgeGuild } from '../src/db/purge.js';
import { addLiveOptOut, liveOptOutIds } from '../src/db/liveRole.js';
import { setGuildModule } from '../src/db/modules.js';
import { dispatch, on } from '../src/modules/dispatch.js';
import { runtime } from '../src/runtime.js';
import { register as registerModuleEvents } from '../src/bot/events/moduleEvents.js';
import { register as registerSnapshot } from '../src/bot/events/adminSnapshot.js';
import { execute as discordReady } from '../src/bot/events/blockedServers.js';
import { registerFluxerModuleEvents } from '../src/bot/fluxerModuleEvents.js';
import { lastGuildJoin, resetGuildJoins } from '../src/bot/lib/guildJoins.js';
import { hasLeft } from '../src/platform/leaveServer.js';

const D = '900000000000081001';
const D2 = '900000000000081002';
const F = '900000000000081003';
const F_KEY = `fluxer:${F}`;
const U = '100000000000081001';

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const left = [];
let refuseLeave = false;
const discord = Object.assign(new EventEmitter(), { isReady: () => true, guilds: { cache: new Map() } });
const fluxer = Object.assign(new EventEmitter(), {
  isReady: () => true,
  guilds: { cache: new Map() },
  user: {
    id: '1',
    leaveGuild: async (rawId) => {
      if (refuseLeave) throw new Error('nope');
      left.push(`fluxer:${rawId}`);
    },
  },
});
runtime.clients.discord = discord;
runtime.clients.fluxer = fluxer;
test.after(() => {
  runtime.clients.discord = null;
  runtime.clients.fluxer = null;
});

const discordGuild = (id) => ({
  id,
  name: `D ${id}`,
  client: discord,
  leave: async () => {
    if (refuseLeave) throw new Error('nope');
    left.push(id);
  },
});
const fluxerGuild = (id) => ({ id, name: `F ${id}`, client: fluxer });

const heard = [];
on('afk', 'guildCreate', (guild) => heard.push(guild.id));
on('afk', 'guildAvailable', (guild) => heard.push(guild.id));

registerModuleEvents(discord);
registerSnapshot(discord);
const fluxerDispatched = [];
registerFluxerModuleEvents(fluxer, { dispatch: async (...args) => fluxerDispatched.push(args) });

const block = (key, platform) => addBlockedServer({ key, name: `name of ${key}`, platform, by: U });

/** A purge takes the module settings with it, so each test switches the listener on again. */
async function reset() {
  for (const key of [D, D2, F_KEY]) await setGuildModule(key, 'afk', { enabled: true });
  left.length = 0;
  heard.length = 0;
  fluxerDispatched.length = 0;
  refuseLeave = false;
  resetGuildJoins();
}

test('the table is keyed by server_key, so purging a server keeps its block', async () => {
  assert.equal(SCHEMA_VERSION, MIGRATIONS.length);
  const cols = db
    .prepare('PRAGMA table_info(blocked_servers)')
    .all()
    .map((c) => c.name);
  assert.deepEqual(cols, ['server_key', 'name', 'platform', 'blocked_by', 'blocked_at']);
  await block(D, 'discord');
  await purgeGuild(D);
  assert.equal(isBlockedServer(D), true);
  assert.deepEqual(
    (await listBlockedServers()).map((b) => b.id),
    [D]
  );
  await removeBlockedServer(D);
});

test('block, block again, unblock, newest first', async () => {
  assert.equal(isBlockedServer(D), false);
  assert.equal(await block(D, 'discord'), true);
  assert.equal(await block(D, 'discord'), false, 'already blocked');
  await new Promise((r) => setTimeout(r, 2));
  await block(F_KEY, 'fluxer');
  const list = await listBlockedServers();
  assert.deepEqual(
    list.map((b) => [b.id, b.name, b.platform]),
    [
      [F_KEY, `name of ${F_KEY}`, 'fluxer'],
      [D, `name of ${D}`, 'discord'],
    ]
  );
  assert.equal(typeof list[0].blockedAt, 'number');
  assert.equal(await removeBlockedServer(D), true);
  assert.equal(await removeBlockedServer(D), false);
  assert.equal(isBlockedServer(D), false);
  await removeBlockedServer(F_KEY);
});

test('the keys are read back from the database, and a failed read changes nothing', async () => {
  db.prepare(
    "INSERT INTO blocked_servers (server_key, name, platform, blocked_at) VALUES (?, 'x', 'discord', 1)"
  ).run(D2);
  assert.equal(isBlockedServer(D2), false);
  await loadBlockedServers();
  assert.equal(isBlockedServer(D2), true);

  db.exec('ALTER TABLE blocked_servers RENAME TO blocked_servers_away');
  try {
    await loadBlockedServers(); // logs, does not throw
    assert.equal(isBlockedServer(D2), true);
    assert.equal(isBlockedServer(D), false);
  } finally {
    db.exec('ALTER TABLE blocked_servers_away RENAME TO blocked_servers');
  }
  await removeBlockedServer(D2);
});

test('a blocked Discord server is left once: no module, no join noted, nothing stored', async () => {
  await reset();
  await block(D, 'discord');
  await addLiveOptOut(D, U);
  const guild = discordGuild(D);
  discord.emit('guildCreate', guild);
  await settle();
  assert.deepEqual(left, [D], 'one leave although two listeners heard the join');
  assert.equal(hasLeft(guild), true);
  assert.deepEqual(heard, []);
  assert.equal(lastGuildJoin('discord'), 0);
  assert.deepEqual([...(await liveOptOutIds(D))], [], 'purged');
  assert.equal(isBlockedServer(D), true);

  // Nothing is dispatched for it either while the bot is on its way out.
  await dispatch('guildCreate', D, guild);
  assert.deepEqual(heard, []);
  await removeBlockedServer(D);
});

test('a blocked Fluxer server is left once, without dispatch or join', async () => {
  await reset();
  await block(F_KEY, 'fluxer');
  await addLiveOptOut(F_KEY, U);
  fluxer.emit('guildCreate', fluxerGuild(F));
  await settle();
  assert.deepEqual(left, [F_KEY]);
  assert.deepEqual(fluxerDispatched, []);
  assert.equal(lastGuildJoin('fluxer'), 0);
  assert.deepEqual([...(await liveOptOutIds(F_KEY))], []);
  await removeBlockedServer(F_KEY);
});

test('a server that is not blocked joins as before, on both platforms', async () => {
  await reset();
  discord.emit('guildCreate', discordGuild(D));
  fluxer.emit('guildCreate', fluxerGuild(F));
  assert.ok(lastGuildJoin('discord') > 0, 'noted in the same tick');
  assert.ok(lastGuildJoin('fluxer') > 0);
  await settle();
  assert.deepEqual(left, []);
  assert.deepEqual(heard, [D]);
  assert.deepEqual(
    fluxerDispatched.map((c) => [c[0], c[1]]),
    [['guildCreate', F_KEY]]
  );
});

test('a failure to leave does not throw, and purges nothing', async () => {
  await reset();
  await block(D, 'discord');
  await block(F_KEY, 'fluxer');
  await addLiveOptOut(D, U);
  refuseLeave = true;
  discord.emit('guildCreate', discordGuild(D));
  fluxer.emit('guildCreate', fluxerGuild(F));
  await settle();
  assert.deepEqual(left, []);
  assert.deepEqual([...(await liveOptOutIds(D))], [U]);
  await removeBlockedServer(D);
  await removeBlockedServer(F_KEY);
  await purgeGuild(D);
});

test('once a platform is ready, blocked servers that added the bot meanwhile are left', async () => {
  await reset();
  await block(D, 'discord');
  await block(F_KEY, 'fluxer');
  discord.guilds.cache = new Map([
    [D, discordGuild(D)],
    [D2, discordGuild(D2)],
  ]);
  fluxer.guilds.cache = new Map([[F, fluxerGuild(F)]]);
  await discordReady(discord);
  fluxer.emit('ready');
  await settle();
  assert.deepEqual(left.sort(), [D, F_KEY].sort());
  await removeBlockedServer(D);
  await removeBlockedServer(F_KEY);
});

test('a blocked server that only becomes available later is left too', async () => {
  await reset();
  await block(D, 'discord');
  await block(F_KEY, 'fluxer');
  discord.emit('guildAvailable', discordGuild(D));
  fluxer.emit('guildAvailable', fluxerGuild(F));
  await settle();
  assert.deepEqual(left.sort(), [D, F_KEY].sort());
  assert.deepEqual(heard, []);
  await removeBlockedServer(D);
  await removeBlockedServer(F_KEY);
});

test('two purges of one server at once are harmless', async () => {
  await addLiveOptOut(D, U);
  await Promise.all([purgeGuild(D), purgeGuild(D)]);
  assert.deepEqual([...(await liveOptOutIds(D))], []);
});
