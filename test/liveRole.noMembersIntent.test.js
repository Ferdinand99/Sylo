// The live role on a Sylo with the Presence intent but without the Server Members intent: discord.js's role data
// in the cache is not kept current then, so the module is blocked and touches no role.
import './helpers/presenceIntentOn.js';
import './helpers/noMembersIntent.js';
import './helpers/tmpDb.js';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { runtime } from '../src/runtime.js';
import { setGuildModule } from '../src/db/modules.js';
import { getModule, missingIntents } from '../src/modules/registry.js';
import { dispatch } from '../src/modules/dispatch.js';
import { _setChangeGapMs, liveRoleReady, queueReconcile, reconcileGuild } from '../src/modules/liveRole.js';
import { liveWorld, streaming } from './helpers/liveWorld.js';

afterEach(() => {
  runtime.clients.discord = null;
});

test('blocked on the Server Members intent, and no role is given or taken', async () => {
  _setChangeGapMs(0);
  assert.deepEqual(missingIntents(getModule('live-role')), ['GuildMembers']);
  assert.equal(liveRoleReady(), false);
  const w = liveWorld();
  const live = w.addRole('🔴 Live', { position: 2 });
  const cfg = { roleId: live.id, createdRoleIds: [live.id] };
  await setGuildModule(w.key, 'live-role', { enabled: true, config: cfg });
  const a = w.addMember('Ada', { presence: { activities: [streaming()] } });
  w.addMember('Bob', { roles: [live] });
  await dispatch('presenceUpdate', w.key, { old: null, new: w.guild.presences.cache.get(a.id) });
  await queueReconcile(w.guild, { force: true });
  assert.deepEqual(await reconcileGuild(w.guild, cfg), { added: 0, removed: 0, skipped: 0 });
  assert.deepEqual(w.changes, []);
});
