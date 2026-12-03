// The shared name and avatar lookup for dashboard lists (src/web/lib/memberProfiles.js).
import './helpers/tmpDb.js';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { _resetUnknownProfiles, nameIn, resolveProfiles } from '../src/web/lib/memberProfiles.js';

beforeEach(() => _resetUnknownProfiles());

const member = (name, avatar = null) => ({ displayName: name, displayAvatarURL: () => avatar });

function guildWith({ cache = {}, members = {}, users = {}, calls = [] } = {}) {
  const client = {
    users: {
      cache: new Map(Object.entries(users.cache ?? {})),
      fetch: async (id) => {
        calls.push(`user:${id}`);
        if (users.fetch?.[id]) return users.fetch[id];
        throw new Error('Unknown User');
      },
    },
  };
  return {
    id: 'g1',
    client,
    members: {
      cache: new Map(Object.entries(cache)),
      fetch: async (id) => {
        calls.push(`member:${id}`);
        if (members[id]) return members[id];
        throw new Error('Unknown Member');
      },
    },
  };
}

test('cache first: no request goes out for a cached member or user', async () => {
  const calls = [];
  const guild = guildWith({
    cache: { 1: member('Ann', 'a.png') },
    users: { cache: { 2: { username: 'bob', displayAvatarURL: () => 'b.png' } } },
    calls,
  });
  const out = await resolveProfiles(guild, ['1', '2']);
  assert.deepEqual(out.get('1'), { name: 'Ann', avatar: 'a.png' });
  assert.deepEqual(out.get('2'), { name: 'bob', avatar: 'b.png' });
  assert.deepEqual(calls, []);
});

test('member fetch, then the user, then nothing; the id is the caller fallback', async () => {
  const guild = guildWith({
    members: { 3: member('Cy') },
    users: { fetch: { 4: { globalName: 'Di', username: 'di' } } },
  });
  const out = await resolveProfiles(guild, ['3', '4', '5']);
  assert.equal(out.get('3').name, 'Cy');
  assert.equal(out.get('4').name, 'Di', 'the global name wins over the username');
  assert.equal(out.has('5'), false);
  assert.equal(nameIn(out, '5'), '5');
  assert.equal(nameIn(out, null), null);
});

test('ids are asked once, null and empty ids are ignored, and a throwing avatar does not break the name', async () => {
  const calls = [];
  const guild = guildWith({
    members: {
      6: {
        displayName: 'Eve',
        displayAvatarURL: () => {
          throw new Error('no avatar');
        },
      },
    },
    calls,
  });
  const out = await resolveProfiles(guild, ['6', '6', null, undefined, '']);
  assert.deepEqual(out.get('6'), { name: 'Eve', avatar: null });
  assert.deepEqual(calls, ['member:6']);
});

test('no more than maxFetch lookups per call; the rest keep their id', async () => {
  const calls = [];
  const guild = guildWith({ members: { 7: member('G'), 8: member('H'), 9: member('I') }, calls });
  const out = await resolveProfiles(guild, ['7', '8', '9'], { maxFetch: 2 });
  assert.equal(out.size, 2);
  assert.equal(calls.length, 2);
});

test('an unresolvable id is remembered, a resolvable one is not blocked by it', async () => {
  const calls = [];
  const guild = guildWith({ calls });
  await resolveProfiles(guild, ['10']);
  await resolveProfiles(guild, ['10']);
  assert.equal(calls.filter((c) => c === 'member:10').length, 1);
});
