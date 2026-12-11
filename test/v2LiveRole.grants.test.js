// The dashboard rank rule for the live role: someone may only set it up when it is below their own highest role.
// "Create live role" makes the role first and saves it through that rule; when the rule refuses, the role Sylo
// just made is deleted again, so no unrecorded role is left behind.
import test from 'node:test';
import assert from 'node:assert/strict';
import { D_GUILD, browser, profiles, setProfiles, signIn, startOAuthApp } from './helpers/oauthApp.js';

await startOAuthApp();

const { runtime } = await import('../src/runtime.js');
const { getGuildModule } = await import('../src/db/modules.js');

const guild = runtime.clients.discord.guilds.cache.get(D_GUILD);
const created = [];
const deleted = [];
let seq = 0;

guild.roles.create = async (opts) => {
  seq += 1;
  const id = String(700000000000000900n + BigInt(seq));
  const role = {
    id,
    name: opts.name,
    position: 1,
    managed: false,
    permissions: { bitfield: 0n, has: () => false },
    members: new Map(),
    comparePositionTo: (o) => 1 - (o?.position ?? 0),
    delete: async () => {
      deleted.push(id);
      guild.roles.cache.delete(id);
    },
  };
  created.push(id);
  guild.roles.cache.set(id, role);
  return role;
};
guild.roles.fetchMemberCounts = async () => new Map();
// Sylo itself: Manage Roles, with its highest role near the top.
guild.members.me = {
  id: 'bot-id',
  permissions: { has: (p) => p === 'ManageRoles' },
  roles: { highest: { position: 50, comparePositionTo: (o) => 50 - (o?.position ?? 0) } },
};

const fakeMember = (id, top, perms = []) => ({
  id,
  permissions: { has: (p) => perms.includes(p) },
  roles: { highest: { position: top }, cache: { hasAny: () => false } },
});

async function signedIn(top, perms) {
  setProfiles();
  const id = profiles.discord.id;
  const b = browser();
  await signIn(b, 'discord');
  guild.members.cache.set(id, fakeMember(id, top, perms));
  const token = (await (await b.get('/api/v2/csrf')).json()).token;
  return (path, body = {}) =>
    b.get(path, {
      method: 'POST',
      headers: { 'x-csrf-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
}

const url = `/api/v2/guilds/${D_GUILD}/modules/live-role/create-role`;

test('a Manage Server admin with no role above the new one is refused, and the new role is deleted again', async () => {
  const post = await signedIn(0, ['ManageGuild']);
  const res = await post(url);
  assert.equal(res.status, 403);
  assert.match((await res.json()).error, /above or equal to your highest role/);
  assert.equal(created.length, 1);
  assert.deepEqual(deleted, created, 'the role Sylo just made is gone');
  assert.equal((await getGuildModule(D_GUILD, 'live-role')).config.roleId, undefined, 'nothing stored');
});

test('an admin whose highest role is above it gets the role', async () => {
  const post = await signedIn(10, ['ManageGuild']);
  const res = await post(url);
  assert.equal(res.status, 200);
  const { config } = await res.json();
  assert.equal(config.roleId, created.at(-1));
  assert.deepEqual(deleted, [created[0]], 'only the refused one was deleted');
});
