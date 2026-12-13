import './helpers/tmpDb.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { registerFluxerModuleEvents } from '../src/bot/fluxerModuleEvents.js';
import { moderationOutcome } from '../src/modules/lib/messageModeration.js';
import { log } from '../src/lib/log.js';

const RAW = '900000000000000060';
const KEY = `fluxer:${RAW}`;
const BOT = '555555555555555555';

function setup({ loggingWanted = async () => true } = {}) {
  const calls = [];
  const purged = [];
  const client = new EventEmitter();
  client.user = { id: BOT };
  client.channels = new Map([['c1', { id: 'c1', guildId: RAW }]]);
  client.users = { fetch: async (id) => ({ id, username: `user-${id}` }) };
  client.guilds = { cache: new Map() };
  registerFluxerModuleEvents(client, {
    dispatch: async (event, key, payload) => calls.push({ event, key, payload }),
    purge: async (key) => purged.push(key),
    loggingWanted,
  });
  const fire = async (event, ...args) => {
    client.emit(event, ...args);
    await new Promise((r) => setImmediate(r));
  };
  return { client, calls, fire, purged };
}

test('member add / update / remove are keyed by the fluxer guild key', async () => {
  const { calls, fire } = setup();
  const member = { id: 'u1', guild: { id: RAW }, user: { id: 'u1', username: 'a' } };
  await fire('guildMemberAdd', member);
  await fire('guildMemberRemove', member);
  await fire('guildMemberUpdate', null, member);
  assert.deepEqual(
    calls.map((c) => [c.event, c.key]),
    [
      ['guildMemberAdd', KEY],
      ['guildMemberRemove', KEY],
      ['guildMemberUpdate', KEY],
    ]
  );
  assert.deepEqual(calls[2].payload, { old: member, new: member }); // no previous state: old = new
});

test('a leaving member the SDK only knows by id gets a full user', async () => {
  const { calls, fire } = setup();
  await fire('guildMemberRemove', { id: 'u9', guild: { id: RAW }, user: { id: 'u9' } });
  assert.equal(calls[0].payload.user.username, 'user-u9');
});

test('ban add / remove use the ban guild id', async () => {
  const { calls, fire } = setup();
  await fire('guildBanAdd', { guildId: RAW, user: { id: 'u2' } });
  await fire('guildBanRemove', { guildId: RAW, user: { id: 'u2' } });
  assert.deepEqual(
    calls.map((c) => [c.event, c.key]),
    [
      ['guildBanAdd', KEY],
      ['guildBanRemove', KEY],
    ]
  );
});

test('messageCreate: humans reach messageCreate and messageCreateAny, bots only messageCreateAny, DMs neither', async () => {
  const { calls, fire } = setup();
  await fire('messageCreate', { guildId: RAW, author: { id: 'u1', bot: false } });
  await fire('messageCreate', { guildId: RAW, author: { id: 'b1', bot: true } });
  await fire('messageCreate', { guildId: null, author: { id: 'u1' } });
  assert.deepEqual(
    calls.map((c) => c.event),
    ['messageCreateAny', 'messageCreate', 'messageCreateAny']
  );
  assert.ok(calls.every((c) => c.key === KEY));
});

test('message update and delete are keyed, a delete without a guild is ignored', async () => {
  const { calls, fire } = setup();
  await fire('messageUpdate', { id: 'm' }, { id: 'm', guildId: RAW });
  await fire('messageDelete', { id: 'm', guildId: RAW });
  await fire('messageDelete', { id: 'm', guildId: null });
  assert.deepEqual(
    calls.map((c) => [c.event, c.key]),
    [
      ['messageUpdate', KEY],
      ['messageDelete', KEY],
    ]
  );
});

const withFile = (id, over = {}) => ({
  id,
  guildId: RAW,
  channelId: 'c1',
  partial: false,
  content: '',
  author: { id: 'u1', bot: false },
  attachments: new Map([
    ['f', { id: 'f', filename: 'cat.png', contentType: 'image/png', size: 2048, url: 'u' }],
  ]),
  stickers: [{ name: 'Wave' }],
  embeds: [],
  ...over,
});
const deleted = (calls) => calls.filter((c) => c.event === 'messageDelete').map((c) => c.payload);

test("a delete carries the files, stickers and embeds the message had (the SDK's delete event drops them)", async () => {
  const { calls, fire } = setup();
  await fire('messageCreate', withFile('m1'));
  const partial = { id: 'm1', guildId: RAW, partial: true, content: '', author: { id: 'u1' } };
  await fire('messageDelete', partial);
  const sent = deleted(calls)[0];
  assert.equal(sent.id, 'm1');
  assert.equal(sent.partial, true);
  assert.equal(sent.attachments[0].name, 'cat.png');
  assert.equal(sent.attachments[0].kind, 'image');
  assert.equal(sent.stickers[0].name, 'Wave');

  // Used up: a second delete of the same id (or a message never seen) goes through as it is.
  await fire('messageDelete', partial);
  assert.equal(deleted(calls)[1], partial);
});

test('files are remembered only for a server whose logging reports deleted or edited messages', async () => {
  const asked = [];
  const { calls, fire } = setup({
    loggingWanted: async (key) => {
      asked.push(key);
      return false;
    },
  });
  await fire('messageCreate', withFile('m1'));
  await fire('messageUpdate', withFile('m1'), withFile('m1'));
  const partial = { id: 'm1', guildId: RAW, partial: true, content: '' };
  await fire('messageDelete', partial);
  assert.equal(deleted(calls)[0], partial, 'nothing was kept, so nothing is put back');
  assert.ok(asked.length >= 2 && asked.every((k) => k === KEY));
});

test('a direct message is not remembered', async () => {
  const asked = [];
  const { calls, fire } = setup({
    loggingWanted: async (key) => {
      asked.push(key);
      return true;
    },
  });
  await fire('messageCreate', withFile('dm1', { guildId: null }));
  assert.deepEqual(asked, []);
  const partial = { id: 'dm1', guildId: RAW, partial: true, content: '' };
  await fire('messageDelete', partial);
  assert.equal(deleted(calls)[0], partial);
});

test('a bulk delete and leaving the server clear what was remembered', async () => {
  const { calls, fire } = setup();
  await fire('messageCreate', withFile('b1'));
  await fire('messageCreate', withFile('b2'));
  await fire('messageDeleteBulk', { ids: ['b1'], channelId: 'c1', guildId: RAW });
  await fire('guildDelete', { id: RAW, name: 'Gone' });
  for (const id of ['b1', 'b2']) {
    const partial = { id, guildId: RAW, partial: true, content: '' };
    await fire('messageDelete', partial);
    assert.equal(deleted(calls).at(-1), partial, `${id} was forgotten`);
  }
});

test('bulk delete becomes a Map of partial messages plus the channel', async () => {
  const { calls, fire } = setup();
  await fire('messageDeleteBulk', { ids: ['a', 'b'], channelId: 'c1', guildId: RAW });
  const { messages, channel } = calls[0].payload;
  assert.equal(calls[0].key, KEY);
  assert.deepEqual([...messages.keys()], ['a', 'b']);
  assert.equal(channel.id, 'c1');
});

test('role create / delete: a delete the SDK has no role object for still carries id and guild', async () => {
  const { calls, fire } = setup();
  await fire('guildRoleCreate', { id: 'r1', guildId: RAW });
  await fire('guildRoleDelete', null, RAW, 'r2');
  assert.deepEqual(
    calls.map((c) => [c.event, c.key]),
    [
      ['roleCreate', KEY],
      ['roleDelete', KEY],
    ]
  );
  assert.deepEqual(calls[1].payload, { id: 'r2', guildId: RAW, name: null });
});

test('invites and channels are keyed', async () => {
  const { calls, fire } = setup();
  await fire('inviteCreate', { guildSnapshot: { id: RAW } });
  await fire('inviteDelete', { guildId: RAW, code: 'x' });
  await fire('channelCreate', { id: 'c', guildId: RAW });
  await fire('channelDelete', { id: 'c', guildId: RAW });
  await fire('channelCreate', { id: 'dm', guildId: null });
  assert.deepEqual(
    calls.map((c) => [c.event, c.key]),
    [
      ['inviteCreate', KEY],
      ['inviteDelete', KEY],
      ['channelCreate', KEY],
      ['channelDelete', KEY],
    ]
  );
});

test('guildCreate carries the guild', async () => {
  const { calls, fire } = setup();
  const guild = { id: RAW };
  await fire('guildCreate', guild);
  assert.deepEqual(calls[0], { event: 'guildCreate', key: KEY, payload: guild });
});

test('reactions reach the modules as { reaction, user } with the message and its guild resolved', async () => {
  const { calls, fire, client } = setup();
  const message = { id: 'm1', channelId: 'c1', guildId: null };
  const payload = {
    reaction: { emoji: { name: '⭐' }, message },
    message,
    channel: client.channels.get('c1'),
    channelId: 'c1',
    emoji: { name: '⭐' },
    userId: 'u1',
    user: { id: 'u1', bot: false },
  };
  await fire('messageReactionAdd', payload);
  await fire('messageReactionRemove', payload);
  assert.deepEqual(
    calls.map((c) => [c.event, c.key]),
    [
      ['reactionAdd', KEY],
      ['reactionRemove', KEY],
    ]
  );
  assert.equal(calls[0].payload.user.id, 'u1');
  assert.equal(calls[0].payload.reaction.emoji.name, '⭐');
  assert.equal(calls[0].payload.reaction.message.guildId, RAW);
});

test("Sylo's own reactions are not forwarded to modules", async () => {
  const { calls, fire } = setup();
  await fire('messageReactionAdd', { userId: BOT, emoji: { name: '⭐' }, channelId: 'c1' });
  assert.equal(calls.length, 0);
});

test('a handler that throws does not break the event loop', async () => {
  const client = new EventEmitter();
  client.user = { id: BOT };
  client.channels = new Map();
  client.users = { fetch: async () => null };
  registerFluxerModuleEvents(client, {
    dispatch: async () => {
      throw new Error('boom');
    },
  });
  client.emit('guildCreate', { id: RAW });
  await new Promise((r) => setImmediate(r)); // an unhandled rejection would fail the run
});

test('removing Sylo from a guild purges that guild by its key, unless the guild is only unavailable', async () => {
  const { purged, fire } = setup();
  await fire('guildDelete', { id: RAW, name: 'Gone' });
  await fire('guildDelete', { id: '900000000000000061', available: false });
  assert.deepEqual(purged, [KEY]);
});

test('a command message reaches messageCreateAny and the moderation-only commandMessageCreate, not the chat modules', async () => {
  const calls = [];
  const client = new EventEmitter();
  client.user = { id: BOT };
  client.channels = new Map();
  client.users = { fetch: async () => null };
  registerFluxerModuleEvents(client, {
    dispatch: async (event, key, message) => calls.push([event, key, message.content]),
    isCommand: (m) => m.content.startsWith('!'),
  });
  client.emit('messageCreate', { guildId: RAW, content: '!afk lunsj', author: { id: 'u1', bot: false } });
  client.emit('messageCreate', { guildId: RAW, content: 'hello', author: { id: 'u1', bot: false } });
  await new Promise((r) => setImmediate(r));
  // The two messages are handled concurrently, so compare as sets of (event, text).
  assert.deepEqual(calls.map((c) => `${c[0]}:${c[2]}`).sort(), [
    'commandMessageCreate:!afk lunsj',
    'messageCreate:hello',
    'messageCreateAny:!afk lunsj',
    'messageCreateAny:hello',
  ]);
});

// isCommand may be async (a server's own prefix is looked up): the answer is awaited.
function commandSetup(isCommand) {
  const calls = [];
  const client = new EventEmitter();
  client.user = { id: BOT };
  client.channels = new Map();
  client.users = { fetch: async () => null };
  registerFluxerModuleEvents(client, {
    dispatch: async (event, key, message) => calls.push(`${event}:${message.content}`),
    isCommand,
  });
  const fire = async (message) => {
    client.emit('messageCreate', message);
    await new Promise((r) => setTimeout(r, 20));
  };
  return { calls, fire };
}

test('an isCommand that answers true later still makes it a command message', async () => {
  const { calls, fire } = commandSetup(async (m) => {
    await new Promise((r) => setTimeout(r, 5));
    return m.content.startsWith('?');
  });
  await fire({ guildId: RAW, content: '?afk', author: { id: 'u1', bot: false } });
  await fire({ guildId: RAW, content: 'hello', author: { id: 'u1', bot: false } });
  assert.deepEqual(calls, [
    'messageCreateAny:?afk',
    'commandMessageCreate:?afk',
    'messageCreateAny:hello',
    'messageCreate:hello',
  ]);
});

test('an isCommand that rejects is logged, escapes nowhere and does not hold moderation back', async (t) => {
  const logged = t.mock.method(log, 'error', () => {});
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  try {
    const { calls, fire } = commandSetup(async () => {
      throw new Error('lookup failed');
    });
    const message = { guildId: RAW, content: '?afk', author: { id: 'u1', bot: false } };
    await fire(message);
    assert.equal(logged.mock.callCount(), 1);
    assert.match(String(logged.mock.calls[0].arguments[1]), /messageCreate handler failed/);
    assert.deepEqual(calls, ['messageCreateAny:?afk'], 'not dispatched as chat or as a command');
    assert.equal(await moderationOutcome(message), false, 'the command router is not kept waiting');
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('voice state changes from the tracker reach the modules keyed by the fluxer guild', async () => {
  const calls = [];
  const client = new EventEmitter();
  client.user = { id: BOT };
  client.channels = new Map();
  client.users = { fetch: async () => null };
  let listener;
  const voice = {
    track: (_client, cb) => {
      listener = cb;
    },
  };
  registerFluxerModuleEvents(client, {
    dispatch: async (event, key, payload) => calls.push({ event, key, payload }),
    voice,
  });
  const oldState = { guildId: RAW, channelId: null };
  const newState = { guildId: RAW, channelId: 'vc1' };
  listener(oldState, newState);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, [
    { event: 'voiceStateUpdate', key: KEY, payload: { old: oldState, new: newState } },
  ]);
});

test('a lifted ban ends the temporary-ban timer even when no module handles the event', async () => {
  const { scheduleTempBan, getTempBan } = await import('../src/db/tempBans.js');
  await scheduleTempBan({
    guildId: KEY,
    userId: 'u3',
    modId: 'm',
    reason: 'r',
    unbanAt: Date.now() + 60_000,
  });
  const { fire } = setup();
  await fire('guildBanRemove', { guildId: RAW, user: { id: 'u3' } });
  assert.equal(await getTempBan(KEY, 'u3'), null);
});

test('by default the bridge asks the stored logging settings, and only a server that logs deletes or edits is remembered', async () => {
  const { setGuildModule } = await import('../src/db/modules.js');
  const { calls, fire } = setup({ loggingWanted: null });
  const msg = (id, guildId) => withFile(id, { guildId });
  const partial = (id) => ({ id, guildId: RAW, partial: true, content: '' });

  await fire('messageCreate', msg('d1', RAW));
  await fire('messageDelete', partial('d1'));
  assert.ok(!('attachments' in deleted(calls)[0]), 'logging is off: nothing was kept');

  await setGuildModule(KEY, 'logging', {
    enabled: true,
    config: { channel: '100000000000000001', events: { messageEdit: true } },
  });
  const { calls: calls2, fire: fire2 } = setup({ loggingWanted: null });
  await fire2('messageCreate', msg('d2', RAW));
  await fire2('messageDelete', partial('d2'));
  assert.equal(deleted(calls2)[0].attachments[0].name, 'cat.png');
});
