// A Sylo started with INTENT_GUILD_PRESENCES=false (the default): the intent is not requested, the live role module is
// blocked (and its card says why), the overview warns when a presence feature is on, the "Online members"
// channel is left as it is, and the live role does nothing.
import './helpers/noPresenceIntent.js';
import './helpers/tmpDb.js';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { runtime } from '../src/runtime.js';
import { config } from '../src/config.js';
import { setGuildModule } from '../src/db/modules.js';
import { getModule, intentsSatisfied, missingIntents } from '../src/modules/registry.js';
import { normaliseServerStats, refreshGuild } from '../src/modules/serverStats.js';
import {
  _setChangeGapMs,
  afterLiveRoleChange,
  queueClear,
  queueReconcile,
  reconcileGuild,
  sweepLiveRoles,
} from '../src/modules/liveRole.js';
import { dispatch } from '../src/modules/dispatch.js';
import { execute as liveCommand } from '../src/bot/commands/live.js';
import { addLiveOptOut, isLiveOptedOut } from '../src/db/liveRole.js';
import { moduleProblems } from '../src/web/lib/overviewAttention.js';
import { buildOverview } from '../src/web/lib/overviewSummary.js';
import { fakeGuild } from './helpers/fakeGuild.js';
import { liveWorld, streaming } from './helpers/liveWorld.js';

afterEach(() => {
  runtime.clients.discord = null;
  runtime.clients.fluxer = null;
});

test('the flag is off and the live role misses the Presence intent', () => {
  assert.equal(config.intentGuildPresences, false);
  assert.equal(config.intentGuildMembers, true, 'the other intents are untouched');
  const def = getModule('live-role');
  assert.deepEqual(missingIntents(def), ['GuildPresences']);
  assert.equal(intentsSatisfied(def), false);
  assert.deepEqual(
    missingIntents(getModule('server-stats')),
    [],
    'server statistics is not blocked as a whole'
  );
});

test('the overview: the card is blocked, and presencesBlocking is set for the live role or an online counter', async () => {
  const { guild, client } = fakeGuild();
  runtime.client = client;
  const key = guild.id;
  let overview = await buildOverview(guild);
  assert.equal(overview.health.intents.presences, false);
  assert.equal(overview.health.intents.presencesBlocking, false, 'nothing uses presence yet');

  await setGuildModule(key, 'live-role', { enabled: true });
  overview = await buildOverview(guild);
  const card = overview.groups.flatMap((g) => g.cards).find((c) => c.id === 'live-role');
  assert.equal(card.status, 'blocked');
  assert.deepEqual(card.missingIntents, ['GuildPresences']);
  assert.equal(overview.health.intents.presencesBlocking, true);

  await setGuildModule(key, 'live-role', { enabled: false });
  await setGuildModule(key, 'server-stats', {
    enabled: true,
    config: { channels: [{ channelId: '100000000000000004', type: 'members', template: '{count}' }] },
  });
  assert.equal((await buildOverview(guild)).health.intents.presencesBlocking, false, 'no online counter');
  await setGuildModule(key, 'server-stats', {
    enabled: true,
    config: { channels: [{ channelId: '100000000000000004', type: 'online', template: '{count}' }] },
  });
  assert.equal((await buildOverview(guild)).health.intents.presencesBlocking, true);
  runtime.client = null;
});

test('"Online members" is left as it is, and the overview says why', async () => {
  const w = liveWorld();
  w.addMember('Ada', { presence: { status: 'online' } });
  const renames = [];
  const voice = {
    id: '100000000000095009',
    name: 'x',
    manageable: true,
    setName: async (n) => renames.push(n),
  };
  w.guild.channels.cache.set(voice.id, voice);
  const cfg = normaliseServerStats({
    channels: [{ channelId: voice.id, type: 'online', template: 'Online: {count}' }],
  });
  await refreshGuild(w.guild, cfg);
  assert.deepEqual(renames, []);
  assert.deepEqual(moduleProblems('server-stats', cfg, w.guild), [
    'Online members needs the Presence intent, which this Sylo does not request, so that channel is not updated',
  ]);
});

test('every live role path does nothing: sweep, queue, reconcile, clear, a server becoming available, the switch, /live', async () => {
  _setChangeGapMs(0);
  const w = liveWorld();
  const live = w.addRole('🔴 Live', { position: 2 });
  const cfg = { roleId: live.id, createdRoleIds: [live.id] };
  await setGuildModule(w.key, 'live-role', { enabled: true, config: cfg });
  const streamer = w.addMember('Ada', { presence: { activities: [streaming()] } });
  const holder = w.addMember('Bob', { roles: [live] });
  const offline = w.addMember('Cy', { roles: [live], cached: false });

  await sweepLiveRoles();
  await queueReconcile(w.guild, { force: true });
  assert.deepEqual(await reconcileGuild(w.guild, cfg), { added: 0, removed: 0, skipped: 0 });
  await queueClear(w.guild, live.id);
  await dispatch('guildAvailable', w.key, w.guild);
  await afterLiveRoleChange(w.guild, { prevConfig: cfg, prevEnabled: false });
  await setGuildModule(w.key, 'live-role', { enabled: false });
  await afterLiveRoleChange(w.guild, { prevConfig: cfg, prevEnabled: true });
  await dispatch('presenceUpdate', w.key, {
    old: null,
    new: { guild: w.guild, userId: streamer.id, status: 'online', activities: [streaming()] },
  });

  // /live: the choice is still recorded, but the role is not touched.
  await setGuildModule(w.key, 'live-role', { enabled: true });
  const replies = [];
  const run = (member, sub) =>
    liveCommand({
      inGuild: () => true,
      guild: w.guild,
      user: { id: member.id },
      member,
      options: { getSubcommand: () => sub },
      reply: async (p) => replies.push(p),
    });
  await run(holder, 'optout');
  assert.equal(await isLiveOptedOut(w.key, holder.id), true);
  await addLiveOptOut(w.key, streamer.id);
  await run(streamer, 'optin');
  await queueReconcile(w.guild, { force: true });

  assert.deepEqual(w.changes, [], 'no role was given or taken');
  assert.equal(w.fetches.all, 0, 'no member list was loaded');
  assert.ok(w.has(holder, live) && w.has(offline, live) && !w.has(streamer, live));
});
