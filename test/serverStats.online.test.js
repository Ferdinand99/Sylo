// The "Online members" server statistic: counted from the presence cache at refresh time (online, idle and
// do not disturb count; offline does not), kept by the normaliser, not offered on Fluxer, and a channel that
// cannot be counted (Fluxer; no Presence intent: presenceIntentOff.test.js) is left as it is
// instead of renamed to 0.
import './helpers/presenceIntentOn.js';
import './helpers/tmpDb.js';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { runtime } from '../src/runtime.js';
import {
  STAT_TYPES,
  computeCount,
  normaliseServerStats,
  onlineCount,
  refreshGuild,
  statTypesFor,
} from '../src/modules/serverStats.js';
import { moduleProblems } from '../src/web/lib/overviewAttention.js';
import { liveWorld } from './helpers/liveWorld.js';

afterEach(() => {
  runtime.clients.discord = null;
  runtime.clients.fluxer = null;
});

/** A world with members in every status and one voice channel that records its renames. */
function world(opts) {
  const w = liveWorld(opts);
  for (const status of ['online', 'idle', 'dnd', 'offline', 'online']) {
    w.addMember(`M-${status}`, { presence: { status } });
  }
  w.addMember('Never seen'); // offline members have no presence in the cache
  const renames = [];
  const voice = {
    id: '100000000000095001',
    name: 'Online: 0',
    manageable: true,
    setName: async (name) => {
      renames.push(name);
      voice.name = name;
    },
  };
  w.guild.channels.cache.set(voice.id, voice);
  return { ...w, voice, renames };
}

const onlineCfg = (voice) =>
  normaliseServerStats({ channels: [{ channelId: voice.id, type: 'online', template: 'Online: {count}' }] });

test('the type exists and the normaliser keeps it', () => {
  assert.ok(STAT_TYPES.some(([t, label]) => t === 'online' && label === 'Online members'));
  const cfg = normaliseServerStats({
    channels: [{ channelId: '100000000000095001', type: 'online', template: '🟢 {count}' }],
  });
  assert.equal(cfg.channels[0].type, 'online');
});

test('online, idle and do not disturb count; offline does not', () => {
  const w = world();
  assert.equal(onlineCount(w.guild), 4);
  assert.equal(computeCount(w.guild, 'online', null), 4);
  assert.equal(onlineCount({ presences: undefined }), 0);
});

test('a refresh renames the channel to the current count', async () => {
  const w = world();
  await refreshGuild(w.guild, onlineCfg(w.voice));
  assert.deepEqual(w.renames, ['Online: 4']);
  await refreshGuild(w.guild, onlineCfg(w.voice));
  assert.deepEqual(w.renames, ['Online: 4'], 'no rename when nothing changed');
});

test('Fluxer: not offered, never renamed, and the overview says why', async () => {
  const w = world({ platform: 'fluxer' });
  assert.ok(!statTypesFor(w.guild).some(([t]) => t === 'online'));
  assert.ok(statTypesFor(w.guild).some(([t]) => t === 'members'));
  await refreshGuild(w.guild, onlineCfg(w.voice));
  assert.deepEqual(w.renames, []);
  assert.match(moduleProblems('server-stats', onlineCfg(w.voice), w.guild)[0], /not available on Fluxer/);

  const d = world();
  assert.ok(statTypesFor(d.guild).some(([t]) => t === 'online'));
});
