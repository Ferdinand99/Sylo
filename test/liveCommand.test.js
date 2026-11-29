// /live optout and /live optin: the opt-out is stored and the role comes off at once, opting back in removes
// the row, and Fluxer gets a plain "Discord only" answer.
import './helpers/presenceIntentOn.js';
import './helpers/tmpDb.js';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { runtime } from '../src/runtime.js';
import { setGuildModule } from '../src/db/modules.js';
import { isLiveOptedOut } from '../src/db/liveRole.js';
import { _setChangeGapMs, queueReconcile, resetLiveRole } from '../src/modules/liveRole.js';
import { data, execute } from '../src/bot/commands/live.js';
import { GROUPS } from '../src/bot/commands/help.js';
import { liveWorld, streaming } from './helpers/liveWorld.js';

_setChangeGapMs(0);
afterEach(() => {
  resetLiveRole();
  runtime.clients.discord = null;
  runtime.clients.fluxer = null;
});

function run(w, member, sub) {
  let sent = null;
  const interaction = {
    inGuild: () => true,
    guild: w.guild,
    guildId: w.key,
    user: { id: member.id },
    member,
    options: { getSubcommand: () => sub },
    reply: async (p) => {
      sent = p;
    },
  };
  return execute(interaction).then(() => sent);
}

test('the command: two subcommands, listed in /help', () => {
  const json = data.toJSON();
  assert.equal(json.name, 'live');
  assert.deepEqual(
    json.options.map((o) => o.name),
    ['optout', 'optin']
  );
  assert.ok(GROUPS.some((g) => g.commands.includes('live')));
});

test('opt out: stored, the role comes off, and a second opt-out says so', async () => {
  const w = liveWorld();
  const live = w.addRole('Live now', { position: 2 });
  await setGuildModule(w.key, 'live-role', { enabled: true, config: { roleId: live.id } });
  const m = w.addMember('Ada', { roles: [live], presence: { activities: [streaming()] } });

  const first = await run(w, m, 'optout');
  assert.match(first.content, /^Done: Sylo will not give you the live role/);
  assert.match(first.content, /taken off you/);
  assert.equal(first.flags, 64, 'a private reply');
  assert.ok(!w.has(m, live));
  assert.ok(!m.roles.cache.has(live.id), 'and the cached member knows');
  assert.equal(await isLiveOptedOut(w.key, m.id), true);

  const again = await run(w, m, 'optout');
  assert.match(again.content, /already opted out/);
});

test('opt in: the row goes, and a streaming member gets the role back', async () => {
  const w = liveWorld();
  const live = w.addRole('Live now', { position: 2 });
  await setGuildModule(w.key, 'live-role', { enabled: true, config: { roleId: live.id } });
  const m = w.addMember('Ada', { presence: { activities: [streaming()] } });
  await run(w, m, 'optout');

  const reply = await run(w, m, 'optin');
  assert.match(reply.content, /^Done: Sylo gives you the live role/);
  assert.equal(await isLiveOptedOut(w.key, m.id), false);
  // The reconcile runs in the background: wait for the queue.
  await queueReconcile(w.guild);
  assert.ok(w.has(m, live));

  const again = await run(w, m, 'optin');
  assert.match(again.content, /You have not opted out/);
});

test('with the module off the choice is still kept, and the reply says the module is off', async () => {
  const w = liveWorld();
  const m = w.addMember('Ada');
  await run(w, m, 'optout');
  assert.equal(await isLiveOptedOut(w.key, m.id), true);
  const reply = await run(w, m, 'optin');
  assert.match(reply.content, /not switched on in this server/);
});

test('when Sylo cannot take the role off, the member is told to ask staff', async () => {
  const w = liveWorld({ manageRoles: false });
  const live = w.addRole('Live now', { position: 2 });
  await setGuildModule(w.key, 'live-role', { enabled: true, config: { roleId: live.id } });
  const m = w.addMember('Ada', { roles: [live] });
  const reply = await run(w, m, 'optout');
  assert.match(reply.content, /could not take the live role off you/);
  assert.equal(await isLiveOptedOut(w.key, m.id), true);
});

test('on Fluxer: Discord only, nothing stored', async () => {
  const w = liveWorld({ platform: 'fluxer' });
  const m = w.addMember('Ada');
  const reply = await run(w, m, 'optout');
  assert.match(reply.content, /only on Discord/);
  assert.equal(await isLiveOptedOut(w.key, m.id), false);
});
