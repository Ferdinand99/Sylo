// The shared name and avatar lookup for dashboard lists (src/web/lib/memberProfiles.js).
import './helpers/tmpDb.js';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  _notFoundMemory,
  _resetUnknownProfiles,
  lookupState,
  nameIn,
  resolveProfiles,
} from '../src/web/lib/memberProfiles.js';

beforeEach(() => _resetUnknownProfiles());

const member = (name, avatar = null) => ({ displayName: name, displayAvatarURL: () => avatar });
const gone = (code = 10007) => Object.assign(new Error('Unknown'), { code });
const outage = () => Object.assign(new Error('Service Unavailable'), { status: 503 });

/**
 * A fake guild. `members` and `users.fetch` map an id to a value, or to a function that returns one (it may
 * throw). Everything asked for is recorded in `calls`.
 */
function guildWith({ id = 'g1', cache = {}, members = {}, users = {}, calls = [] } = {}) {
  const answer = (table, kind) => async (uid) => {
    calls.push(`${kind}:${uid}`);
    const v = table[uid];
    if (typeof v === 'function') return v();
    if (v) return v;
    throw gone(kind === 'member' ? 10007 : 10013);
  };
  const client = {
    users: { cache: new Map(Object.entries(users.cache ?? {})), fetch: answer(users.fetch ?? {}, 'user') },
  };
  return {
    id,
    client,
    members: { cache: new Map(Object.entries(cache)), fetch: answer(members, 'member') },
  };
}

test('cache first: no request goes out for a cached member', async () => {
  const calls = [];
  const out = await resolveProfiles(guildWith({ cache: { 1: member('Ann', 'a.png') }, calls }), ['1']);
  assert.deepEqual(out.get('1'), { name: 'Ann', avatar: 'a.png' });
  assert.deepEqual(calls, []);
});

test('the server display name wins over the account name the user cache knows', async () => {
  const calls = [];
  const guild = guildWith({
    members: { 2: member('Nick Bob', 'n.png') },
    users: { cache: { 2: { username: 'bob', globalName: 'Bob Global', displayAvatarURL: () => 'g.png' } } },
    calls,
  });
  const out = await resolveProfiles(guild, ['2']);
  assert.deepEqual(out.get('2'), { name: 'Nick Bob', avatar: 'n.png' });
  assert.deepEqual(calls, ['member:2']);
});

test('someone who left: the user cache is used with no second request, and the definite answer is remembered', async () => {
  const calls = [];
  const guild = guildWith({
    users: { cache: { 3: { username: 'cy', displayAvatarURL: () => 'c.png' } } },
    calls,
  });
  assert.equal((await resolveProfiles(guild, ['3'])).get('3').name, 'cy');
  assert.equal((await resolveProfiles(guild, ['3'])).get('3').name, 'cy');
  assert.deepEqual(calls, ['member:3'], 'the second load does not ask again whether they are a member');
});

test('member fetch, then the account, then nothing; the id is the caller fallback', async () => {
  const guild = guildWith({
    members: { 4: member('Cy') },
    users: { fetch: { 5: { globalName: 'Di', username: 'di' } } },
  });
  const out = await resolveProfiles(guild, ['4', '5', '6']);
  assert.equal(out.get('4').name, 'Cy');
  assert.equal(out.get('5').name, 'Di', 'the global name wins over the username');
  assert.equal(out.has('6'), false);
  assert.equal(nameIn(out, '6'), '6');
  assert.equal(nameIn(out, null), null);
  assert.equal(lookupState(out, '6'), 'missing', 'the platform said there is no such account');
  assert.equal(lookupState(out, '4'), null);
});

test('ids are asked once, null and empty ids are ignored, and a throwing avatar does not break the name', async () => {
  const calls = [];
  const guild = guildWith({
    members: {
      7: {
        displayName: 'Eve',
        displayAvatarURL: () => {
          throw new Error('no avatar');
        },
      },
    },
    calls,
  });
  const out = await resolveProfiles(guild, ['7', '7', null, undefined, '']);
  assert.deepEqual(out.get('7'), { name: 'Eve', avatar: null });
  assert.deepEqual(calls, ['member:7']);
});

test('no more than maxFetch lookups per call; the rest keep their id and are "unavailable", not "missing"', async () => {
  const calls = [];
  const guild = guildWith({ members: { 8: member('G'), 9: member('H'), 10: member('I') }, calls });
  const out = await resolveProfiles(guild, ['8', '9', '10'], { maxFetch: 2 });
  assert.equal(out.size, 2);
  assert.equal(calls.length, 2);
  assert.equal(lookupState(out, '10'), 'unavailable');
  const none = await resolveProfiles(guild, ['8'], { maxFetch: 0 });
  assert.equal(none.size, 0, 'maxFetch 0 looks at the caches only');
});

test('a definite "not found" is remembered; a resolvable id is never blocked by another one', async () => {
  const calls = [];
  const guild = guildWith({ members: { 12: member('Fay') }, calls });
  await resolveProfiles(guild, ['11']);
  await resolveProfiles(guild, ['11']);
  assert.equal(calls.filter((c) => c === 'member:11').length, 1);
  assert.equal(calls.filter((c) => c === 'user:11').length, 1);
  assert.equal((await resolveProfiles(guild, ['11', '12'])).get('12').name, 'Fay');
});

test('a temporary error (5xx) is not remembered: the id shows for this call only, then it is asked again', async () => {
  let up = false;
  const calls = [];
  const guild = guildWith({
    members: {
      13: () => {
        if (!up) throw outage();
        return member('Gil');
      },
    },
    users: {
      fetch: {
        13: () => {
          throw outage();
        },
      },
    },
    calls,
  });
  const first = await resolveProfiles(guild, ['13']);
  assert.equal(first.has('13'), false);
  assert.equal(lookupState(first, '13'), 'unavailable', 'not "missing": the account may well exist');
  up = true;
  const second = await resolveProfiles(guild, ['13']);
  assert.equal(second.get('13').name, 'Gil', 'asked again after the outage');
  assert.deepEqual(calls, ['member:13', 'user:13', 'member:13']);
});

test('a timeout and a rate limit are temporary too; a 404 and the Fluxer not-found shapes are definite', async () => {
  const fail = (extra) => () => {
    throw Object.assign(new Error('x'), extra);
  };
  const guild = guildWith({
    members: {
      14: fail({ name: 'AbortError' }),
      15: fail({ status: 429 }),
      16: fail({ statusCode: 404 }),
      17: fail({ cause: { statusCode: 404 } }),
    },
    users: { fetch: { 14: fail({ status: 503 }), 15: fail({ status: 503 }), 16: fail({}), 17: fail({}) } },
  });
  await resolveProfiles(guild, ['14', '15', '16', '17']);
  const key = (id) => `g1:${id}`;
  assert.equal(_notFoundMemory.notMember.has(key('14')), false);
  assert.equal(_notFoundMemory.notMember.has(key('15')), false);
  assert.equal(_notFoundMemory.notMember.has(key('16')), true);
  assert.equal(_notFoundMemory.notMember.has(key('17')), true);
});

test('what is remembered expires after the TTL', async () => {
  const guild = guildWith({});
  await resolveProfiles(guild, ['18']);
  assert.equal(_notFoundMemory.noAccount.has('g1:18'), true);
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 11 * 60_000;
    assert.equal(_notFoundMemory.noAccount.has('g1:18'), false, 'ten minutes later it is asked again');
  } finally {
    Date.now = realNow;
  }
});

test('the memory is kept per server: an unknown id in one server does not block another', async () => {
  const calls = [];
  const a = guildWith({ id: 'ga', calls });
  const b = guildWith({ id: 'gb', members: { 19: member('Hal') }, calls });
  await resolveProfiles(a, ['19']);
  assert.equal((await resolveProfiles(b, ['19'])).get('19').name, 'Hal');
});

test('when the memory is full the expired entries go first and fresh ones are kept', () => {
  const set = _notFoundMemory.noAccount;
  const t0 = 1_000_000;
  for (let i = 0; i < 1000; i++) set.add(`old:${i}`, 1000, t0); // expire at t0 + 1000
  for (let i = 0; i < 1000; i++) set.add(`new:${i}`, 600_000, t0);
  set.add('latest', 600_000, t0 + 5000); // the memory is full: the 1000 expired go, not everything
  assert.equal(set.size, 1001);
  assert.equal(set.has('new:0', t0 + 5000), true);
  assert.equal(set.has('latest', t0 + 5000), true);
  assert.equal(set.has('old:0', t0 + 5000), false);
  // with nothing expired, the oldest entries make room one by one
  for (let i = 0; i < 1000; i++) set.add(`fresh:${i}`, 600_000, t0 + 5000);
  assert.equal(set.size, 2000);
  assert.equal(set.has('latest', t0 + 5000), true);
  assert.equal(set.has('new:0', t0 + 5000), false, 'the oldest left');
});

test('lookups share requests: 100 concurrent calls for the same person ask the platform once', async () => {
  const calls = [];
  const guild = guildWith({
    members: {
      20: async () => {
        await new Promise((r) => setTimeout(r, 20));
        return member('Ivy');
      },
    },
    calls,
  });
  const all = await Promise.all(Array.from({ length: 100 }, () => resolveProfiles(guild, ['20'])));
  assert.ok(all.every((m) => m.get('20').name === 'Ivy'));
  assert.deepEqual(calls, ['member:20']);
});

test('one call has a deadline: it returns what it has, and a late answer does not change the result', async () => {
  const guild = guildWith({
    members: {
      21: member('Quick'),
      22: async () => {
        await new Promise((r) => setTimeout(r, 200));
        return member('Slow');
      },
    },
  });
  const started = Date.now();
  const out = await resolveProfiles(guild, ['21', '22'], { deadlineMs: 30 });
  assert.ok(Date.now() - started < 150, 'did not wait for the slow lookup');
  assert.equal(out.get('21').name, 'Quick');
  assert.equal(lookupState(out, '22'), 'unavailable');
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(out.has('22'), false, 'the map of the finished call is not touched later');
});

test('lookups run in parallel, a few at a time', async () => {
  let running = 0;
  let peak = 0;
  const slow = (name) => async () => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 10));
    running--;
    return member(name);
  };
  const ids = Array.from({ length: 20 }, (_, i) => String(100 + i));
  const guild = guildWith({ members: Object.fromEntries(ids.map((id) => [id, slow(`n${id}`)])) });
  const out = await resolveProfiles(guild, ids);
  assert.equal(out.size, 20);
  assert.ok(peak > 1 && peak <= 8, `peak ${peak}`);
});
