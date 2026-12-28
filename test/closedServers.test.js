// A server Sylo is on its way out of, or has blocked, is closed (src/lib/closedServers.js): no module, command
// or dashboard request reaches it. Also: one cleanup per departure, a second join during a departure, a block
// asked for late, a rollback that fails, and what is buffered or listed when a server goes.
import './helpers/trustLoopbackProxy.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { startOAuthApp, uid } from './helpers/oauthApp.js';
import { session } from './helpers/v2Guarded.js';

await startOAuthApp();

const { runtime } = await import('../src/runtime.js');
const { config } = await import('../src/config.js');
const { db } = await import('../src/db/index.js');
const { addBlockedServer, isBlockedServer, listBlockedServers, removeBlockedServer } =
  await import('../src/db/blockedServers.js');
const { addLiveOptOut, liveOptOutIds } = await import('../src/db/liveRole.js');
const { onBeforePurge, purgeGuild } = await import('../src/db/purge.js');
const { getGuildModule, setGuildModule } = await import('../src/db/modules.js');
const { createLink } = await import('../src/db/bridge.js');
const { dispatch, on } = await import('../src/modules/dispatch.js');
const { _internals: insights } = await import('../src/modules/insights.js');
const { accountGuildAccessDetail } = await import('../src/web/middleware/access.js');
const { execute: onInteraction } = await import('../src/bot/events/interactionCreate.js');
const { handleMessage } = await import('../src/bot/framework/router.js');
const { execute: onGuildDelete } = await import('../src/bot/events/guildDelete.js');
const { refuseBlockedServer } = await import('../src/bot/lib/blockedServers.js');
const { isClosedServer } = await import('../src/lib/closedServers.js');

const discord = runtime.clients.discord;
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

// Counts the purges of each server, and can hold one.
const purges = new Map();
const holds = new Map();
onBeforePurge(async (key) => {
  purges.set(key, (purges.get(key) ?? 0) + 1);
  await holds.get(key)?.promise;
});
function holdPurge(key) {
  const gate = deferred();
  holds.set(key, gate);
  return () => {
    holds.delete(key);
    gate.resolve();
  };
}

/** A server the bot is in, in the Discord client's cache. */
function addServer(name, extra = {}, id = uid('92000000000')) {
  const left = [];
  const guild = {
    id,
    name,
    client: discord,
    iconURL: () => null,
    memberCount: 3,
    channels: { cache: new Map() },
    members: { cache: new Map() },
    roles: { cache: new Map() },
    left,
    leave: async () => {
      await guild.answer?.();
      left.push(id);
    },
    ...extra,
  };
  discord.guilds.cache.set(id, guild);
  return { guild, key: id };
}

async function operator(guilds = []) {
  const discordId = uid('4444444444');
  config.ownerIds.push(discordId);
  return session({ discordId, guilds });
}
// One sign-in for several tests: a file may only sign in so often a minute (as may an account change servers).
const shared = [];
const sharedOperator = (n = 0) => (shared[n] ??= operator());
const leave = (op, key, confirmName, block = false) =>
  op.post(`/servers/${key}/leave`, { confirmName, block });

const heard = [];
on('afk', 'guildCreate', (guild) => heard.push(guild.id));

test('a module is not called for a server that closes while its settings are read', async () => {
  const { guild, key } = addServer('Reading');
  await setGuildModule(key, 'afk', { enabled: true });
  const running = dispatch('guildCreate', key, guild);
  const release = holdPurge(key);
  const purge = purgeGuild(key);
  await running;
  assert.deepEqual(heard, []);
  release();
  await purge;
  await setGuildModule(key, 'afk', { enabled: true });
  await dispatch('guildCreate', key, guild);
  assert.deepEqual(heard, [key], 'open again');
});

test('slash commands and prefix commands are not answered for a closed server', async () => {
  const { guild, key } = addServer('Commands');
  const ran = [];
  const command = {
    data: { toJSON: () => ({ name: 'ping' }) },
    execute: async (i) => ran.push(i.commandName),
  };
  const commands = new Map([['ping', command]]);
  const slash = (guildId) =>
    onInteraction({
      guildId,
      commandName: 'ping',
      client: { ...discord, commands },
      inGuild: () => Boolean(guildId),
      isMessageComponent: () => false,
      isChatInputCommand: () => true,
    });
  // The interaction's client has to read as Discord for the key.
  const message = (g) => ({
    author: { id: 'u1', bot: false },
    content: '!ping',
    guild: g,
    guildId: g?.id,
    client: discord,
  });
  const release = holdPurge(key);
  const purge = purgeGuild(key);
  await slash(key);
  await handleMessage(message(guild), { commands, prefix: '!' });
  assert.deepEqual(ran, []);
  await slash(null); // a DM is untouched
  assert.deepEqual(ran, ['ping']);
  release();
  await purge;
  await slash(key);
  await handleMessage(message(guild), { commands, prefix: '!' });
  assert.equal(ran.length, 3);
});

test('a closed server gives no dashboard access, and no write gets in during a leave', async () => {
  const { key } = addServer('Dashboard');
  const account = { identities: [{ platform: 'discord', platformUserId: 'u1', guildIds: [key] }] };
  const access = async () => (await accountGuildAccessDetail(account, key, { live: false })).level;
  assert.equal(await access(), 'edit');
  const op = await operator([{ id: key, owner: true }]);
  const release = holdPurge(key);
  const leaving = leave(op, key, 'Dashboard');
  await settle();
  assert.equal(await access(), null);
  // The bot is added again while the old data is still being deleted.
  addServer('Dashboard', {}, key);
  const write = await op.post(`/guilds/${key}/modules/afk`, { enabled: true });
  assert.equal(write.status, 403);
  release();
  assert.equal((await leaving).status, 200);
  assert.equal(await access(), 'edit');
  assert.equal((await getGuildModule(key, 'afk')).enabled, false);
});

test('a refused leave opens the server again at once', async () => {
  const gate = deferred();
  const { key } = addServer('Stays', {
    answer: async () => {
      await gate.promise;
      throw new Error('nope');
    },
  });
  const account = { identities: [{ platform: 'discord', platformUserId: 'u1', guildIds: [key] }] };
  const access = async () => (await accountGuildAccessDetail(account, key, { live: false })).level;
  const op = await operator();
  const leaving = leave(op, key, 'Stays');
  await settle();
  assert.equal(await access(), null, 'closed while the platform is asked');
  gate.resolve();
  assert.equal((await leaving).status, 502);
  assert.equal(await access(), 'edit');
});

test('the guild-leave event before the platform answers: one purge, and a rejoin keeps its data', async () => {
  const { guild, key } = addServer('EventFirst');
  guild.answer = async () => {
    await onGuildDelete(guild);
    await addLiveOptOut(key, 'back');
  };
  const op = await operator();
  assert.equal((await leave(op, key, 'EventFirst')).status, 200);
  assert.equal(purges.get(key), 1);
  assert.deepEqual([...(await liveOptOutIds(key))], ['back']);
});

test('the guild-leave event while the route purges: one purge between them', async () => {
  const { guild, key } = addServer('RouteFirst');
  const op = await operator();
  const release = holdPurge(key);
  const leaving = leave(op, key, 'RouteFirst');
  await settle();
  const event = onGuildDelete(guild);
  release();
  await event;
  assert.equal((await leaving).status, 200);
  assert.equal(purges.get(key), 1);
});

test('a later membership is purged anew, and a failed purge can be asked for again', async () => {
  const key = uid('92000000000');
  const first = {};
  await purgeGuild(key, first);
  await purgeGuild(key, first);
  assert.equal(purges.get(key), 1);
  await purgeGuild(key, {});
  assert.equal(purges.get(key), 2);
  const third = {};
  db.exec('ALTER TABLE polls RENAME TO polls_away');
  try {
    await assert.rejects(purgeGuild(key, third));
  } finally {
    db.exec('ALTER TABLE polls_away RENAME TO polls');
  }
  await purgeGuild(key, third);
  assert.equal(purges.get(key), 4);
});

test('a second join during a blocked departure is left too', async () => {
  const first = addServer('Again');
  const second = addServer('Again', {}, first.key).guild;
  await addBlockedServer({ key: first.key, name: 'Again', platform: 'discord' });
  const release = holdPurge(first.key);
  const a = refuseBlockedServer(first.key, first.guild);
  assert.equal(refuseBlockedServer(first.key, first.guild), a, 'one join heard twice');
  await settle();
  const b = refuseBlockedServer(first.key, second);
  release();
  await Promise.all([a, b]);
  assert.equal(first.guild.left.length, 1);
  assert.equal(second.left.length, 1);
  await removeBlockedServer(first.key);
});

test('a block asked for late is stored, and a bot that is back by then leaves', async () => {
  const { key } = addServer('Late');
  const op = await sharedOperator(1);
  const release = holdPurge(key);
  const plain = leave(op, key, 'Late');
  await settle();
  const blocking = leave(op, key, 'Late', true);
  await settle();
  const back = addServer('Late', {}, key).guild;
  release();
  assert.equal((await plain).status, 200);
  assert.equal((await blocking).status, 200);
  assert.equal(back.left.length, 1);
  assert.equal(isBlockedServer(key), true);
  await removeBlockedServer(key);
});

test('a bot that is back under another name is not left on the old name', async () => {
  const { key } = addServer('Before');
  const op = await sharedOperator();
  const release = holdPurge(key);
  const plain = leave(op, key, 'Before');
  await settle();
  const blocking = leave(op, key, 'Before', true);
  await settle();
  const back = addServer('After', {}, key).guild;
  release();
  assert.equal((await plain).status, 200);
  assert.equal((await blocking).status, 409);
  assert.equal(back.left.length, 0);
  assert.equal(isBlockedServer(key), false);
});

test('a leave after an unblock is not answered with an older leave', async () => {
  const { key } = addServer('Twice');
  const op = await sharedOperator();
  const release = holdPurge(key);
  const first = leave(op, key, 'Twice');
  await settle();
  const unblock = op.post(`/servers/blocked/${key}/remove`);
  await settle();
  const second = leave(op, key, 'Twice');
  await settle();
  const back = addServer('Twice', {}, key).guild;
  release();
  assert.equal((await first).status, 200);
  assert.equal((await unblock).status, 200);
  assert.equal((await second).status, 200);
  assert.equal(back.left.length, 1);
});

test('a bot that comes back while a late block is stored leaves', async () => {
  const { key } = addServer('Between');
  const op = await sharedOperator();
  const release = holdPurge(key);
  const plain = leave(op, key, 'Between');
  await settle();
  const blocking = leave(op, key, 'Between', true);
  await settle();
  const { cache } = discord.guilds;
  let back = null;
  cache.get = (id) => {
    if (id === key && !back && isBlockedServer(key)) back = addServer('Between', {}, key).guild;
    return Map.prototype.get.call(cache, id);
  };
  try {
    release();
    assert.equal((await plain).status, 200);
    assert.equal((await blocking).status, 200);
  } finally {
    delete cache.get;
  }
  assert.equal(back?.left.length, 1);
  await removeBlockedServer(key);
});

test('a late block follows every membership, and says when the second clean-up fails', async () => {
  const { key } = addServer('Again');
  const op = await sharedOperator(1);
  const release = holdPurge(key);
  const plain = leave(op, key, 'Again');
  await settle();
  const blocking = leave(op, key, 'Again', true);
  await settle();
  const { cache } = discord.guilds;
  const back = [];
  const answer = () => {
    if (back.length === 1) back.push(addServer('Again', { answer }, key).guild);
    else db.exec('ALTER TABLE polls RENAME TO polls_away');
  };
  cache.get = (id) => {
    if (id === key && !back.length && isBlockedServer(key))
      back.push(addServer('Again', { answer }, key).guild);
    return Map.prototype.get.call(cache, id);
  };
  try {
    release();
    assert.equal((await plain).status, 200);
    const res = await blocking;
    assert.equal(res.status, 500);
    assert.equal((await res.json()).code, 'purge_failed');
  } finally {
    delete cache.get;
    db.exec('ALTER TABLE polls_away RENAME TO polls');
  }
  assert.deepEqual(
    back.map((g) => g.left.length),
    [1, 1]
  );
  await removeBlockedServer(key);
});

test('a late block says so when the bot is back and cannot leave', async () => {
  const { key } = addServer('Stuck');
  const op = await sharedOperator(1);
  const release = holdPurge(key);
  const plain = leave(op, key, 'Stuck');
  await settle();
  const blocking = leave(op, key, 'Stuck', true);
  await settle();
  const { cache } = discord.guilds;
  let back = null;
  const answer = async () => {
    throw new Error('refused');
  };
  cache.get = (id) => {
    if (id === key && !back && isBlockedServer(key)) back = addServer('Stuck', { answer }, key).guild;
    return Map.prototype.get.call(cache, id);
  };
  try {
    release();
    assert.equal((await plain).status, 200);
    const res = await blocking;
    assert.equal(res.status, 502);
    assert.equal((await res.json()).code, 'leave_failed');
  } finally {
    delete cache.get;
  }
  assert.equal(isBlockedServer(key), true);
  await removeBlockedServer(key);
  assert.equal(isClosedServer(key), false);
});

test('a blocked server stays closed until it is left, also when it is unblocked meanwhile', async () => {
  const gate = deferred();
  const { guild, key } = addServer('Unblocked', { answer: () => gate.promise });
  await addBlockedServer({ key, name: 'Unblocked', platform: 'discord' });
  const leaving = refuseBlockedServer(key, guild);
  await removeBlockedServer(key);
  assert.equal(isClosedServer(key), true);
  gate.resolve();
  await leaving;
  assert.equal(isClosedServer(key), false);
});

test('a server that closes while the member is looked up gives no access', async () => {
  const { key } = addServer('Lookup');
  const account = { identities: [{ platform: 'discord', platformUserId: 'u1', guildIds: [key] }] };
  const member = { id: 'u1', permissions: { has: () => true }, roles: { cache: new Map() } };
  const access = async (fetchMember) =>
    (await accountGuildAccessDetail(account, key, { live: true, fetchMember })).level;
  assert.equal(await access(async () => member), 'edit');
  const release = holdPurge(key);
  let purge;
  const level = await access(async () => {
    purge = purgeGuild(key);
    return member;
  });
  assert.equal(level, null);
  release();
  await purge;
});

test('a block asked for late is stored also when the first cleanup failed', async () => {
  const gate = deferred();
  const { key } = addServer('LateFailed', { answer: () => gate.promise });
  const op = await sharedOperator(1);
  db.exec('ALTER TABLE polls RENAME TO polls_away');
  try {
    const plain = leave(op, key, 'LateFailed');
    await settle();
    const blocking = leave(op, key, 'LateFailed', true);
    await settle();
    gate.resolve();
    assert.equal((await plain).status, 500);
    const second = await blocking;
    assert.equal(second.status, 500);
    assert.equal((await second.json()).code, 'purge_failed');
    assert.equal(isBlockedServer(key), true);
  } finally {
    db.exec('ALTER TABLE polls_away RENAME TO polls');
  }
  await removeBlockedServer(key);
});

test('a block that cannot be taken back is said so', async () => {
  const { guild, key } = addServer('Rollback');
  guild.answer = async () => {
    db.exec('ALTER TABLE blocked_servers RENAME TO blocked_servers_away');
    throw new Error('nope');
  };
  const op = await operator();
  try {
    const res = await leave(op, key, 'Rollback', true);
    assert.equal(res.status, 502);
    const body = await res.json();
    assert.equal(body.code, 'leave_failed');
    assert.match(body.error, /still blocked.*unblock/);
  } finally {
    db.exec('ALTER TABLE blocked_servers_away RENAME TO blocked_servers');
  }
  assert.equal(isBlockedServer(key), true);
  await removeBlockedServer(key);
});

test('unblocking waits for a leave of the same server', async () => {
  const gate = deferred();
  const { key } = addServer('Queued', { answer: () => gate.promise });
  const op = await operator();
  const leaving = leave(op, key, 'Queued', true);
  await settle();
  const unblocking = op.post(`/servers/blocked/${key}/remove`);
  await settle();
  assert.equal(isBlockedServer(key), true, 'not unblocked under the running leave');
  gate.resolve();
  assert.equal((await leaving).status, 200);
  assert.equal((await unblocking).status, 200);
  assert.ok(!(await listBlockedServers()).some((b) => b.id === key));
});

const insightRows = (key) =>
  db
    .prepare(
      'SELECT (SELECT COUNT(*) FROM guild_daily WHERE guild_id = ?) + (SELECT COUNT(*) FROM guild_hourly WHERE guild_id = ?) AS n'
    )
    .get(key, key).n;

test('buffered insights are dropped with the server', async () => {
  const { key } = addServer('Buffered');
  (await insights.slot(key)).joins = 1;
  await purgeGuild(key);
  await insights.flushAll();
  assert.equal(insightRows(key), 0);
  assert.equal(insights.buf.has(key), false);
});

test('a flush that is running finishes before the purge deletes', async () => {
  const { key } = addServer('Flushing');
  const slot = await insights.slot(key);
  slot.joins = 1;
  // Many open voice sessions keep the flush busy for longer than a purge takes.
  for (let i = 0; i < 3000; i += 1)
    slot.voiceStart.set(String(i), { at: Date.now() - 60_000, channelId: 'c' });
  const flush = insights.flushSlot(key, slot);
  await purgeGuild(key);
  await flush;
  assert.equal(insightRows(key), 0);
});

test('events that arrive while the day changes share the new day', async () => {
  const { key } = addServer('Midnight');
  const old = await insights.slot(key);
  old.day = '2026-01-01';
  old.joins = 1;
  const count = async () => ((await insights.slot(key)).messages += 1);
  await Promise.all([count(), count(), count()]);
  assert.notEqual(insights.buf.get(key), old);
  assert.equal(insights.buf.get(key).messages, 3);
  // A purge during the change leaves no slot behind.
  insights.buf.get(key).day = '2026-01-02';
  const late = count();
  await purgeGuild(key);
  await late;
  assert.equal(insights.buf.has(key), false);
  assert.equal(insightRows(key), 0);
});

test('a server Sylo has just left is not in the server list', async () => {
  const { key } = addServer('Switcher');
  const op = await operator([{ id: key, owner: true }]);
  const ids = async () => (await (await op.get('/guilds')).json()).guilds.map((g) => g.id);
  assert.ok((await ids()).includes(key));
  assert.equal((await leave(op, key, 'Switcher')).status, 200);
  assert.ok(discord.guilds.cache.has(key), 'still cached');
  assert.ok(!(await ids()).includes(key));
  assert.equal((await op.post(`/guilds/${key}/modules/afk`, { enabled: true })).status, 403);
  assert.equal((await getGuildModule(key, 'afk')).enabled, false);
});

test('the bridge still tells the server on its other end', async () => {
  const sent = [];
  const channel = (id) => ({ id, name: id, send: async (m) => sent.push([id, m.content]) });
  const gone = addServer('Bridged', { channels: { cache: new Map([['ca', channel('ca')]]) } });
  const other = addServer('Other', { channels: { cache: new Map([['cb', channel('cb')]]) } });
  await createLink({ guildA: gone.key, channelA: 'ca', guildB: other.key, channelB: 'cb' });
  const op = await sharedOperator(1);
  assert.equal((await leave(op, gone.key, 'Bridged', true)).status, 200);
  assert.ok(
    sent.some(([id, text]) => id === 'cb' && /Bridge ended/.test(text)),
    JSON.stringify(sent)
  );
  await removeBlockedServer(gone.key);
});
