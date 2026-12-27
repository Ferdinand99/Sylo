// The operators' Servers page through the real app (src/web/routes/v2Servers.js): who may use it, the list,
// leaving (with and without a block, on both platforms) and unblocking. Its own file: the write limit is per
// account and per process, so most tests sign in as an operator of their own.
import './helpers/trustLoopbackProxy.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { D_GUILD, startOAuthApp, uid } from './helpers/oauthApp.js';
import { anonymous, session } from './helpers/v2Guarded.js';

await startOAuthApp();

const { runtime } = await import('../src/runtime.js');
const { config } = await import('../src/config.js');
const { db } = await import('../src/db/index.js');
const { addBlockedServer, isBlockedServer, listBlockedServers, removeBlockedServer } =
  await import('../src/db/blockedServers.js');
const { addLiveOptOut, liveOptOutIds } = await import('../src/db/liveRole.js');
const { listBotAudit } = await import('../src/db/botAudit.js');

const left = [];
let refuseLeave = false;
let holdLeave = null;
async function leave(key) {
  if (holdLeave) await holdLeave;
  if (refuseLeave) throw new Error('nope');
  left.push(key);
}
const discord = runtime.clients.discord;
const fluxer = runtime.clients.fluxer;
fluxer.user.leaveGuild = (rawId) => leave(`fluxer:${rawId}`);

/** A server the bot is in. Returns its guild object and key. */
function addServer(platform, name, extra = {}) {
  const id = uid('91000000000');
  const client = platform === 'fluxer' ? fluxer : discord;
  const key = platform === 'fluxer' ? `fluxer:${id}` : id;
  const guild = { id, name, client, iconURL: () => null, memberCount: 7, leave: () => leave(key), ...extra };
  client.guilds.cache.set(id, guild);
  return { guild, key };
}

/** A new operator account, so each test has its own rate-limit budget. */
async function operator(guilds = []) {
  const discordId = uid('4444444444');
  config.ownerIds.push(discordId);
  return session({ discordId, guilds });
}

const path = (key) => `/servers/${encodeURIComponent(key)}/leave`;
const unblockPath = (key) => `/servers/blocked/${encodeURIComponent(key)}/remove`;

const ROUTES = [
  ['get', '/servers'],
  ['post', path(D_GUILD)],
  ['post', unblockPath(D_GUILD)],
];

test.beforeEach(() => {
  left.length = 0;
  refuseLeave = false;
  holdLeave = null;
});

test('a signed-out visitor and a server admin are refused every route', async () => {
  const admin = await session({ discordId: uid('5555000000'), guilds: [{ id: D_GUILD, owner: true }] });
  const signedOut = anonymous();
  for (const [method, p] of ROUTES) {
    const res = await admin[method](p, { confirmName: 'D-main' });
    assert.equal(res.status, 403, `admin ${method} ${p}`);
    assert.match((await res.json()).error, /operators/);
    const out = await signedOut[method](p, { confirmName: 'D-main' });
    // A POST without a session fails the CSRF check before anything else; both are a refusal.
    assert.equal(out.status, method === 'post' ? 403 : 401, `anonymous ${method} ${p}`);
  }
  assert.deepEqual(left, []);
});

test('the list: what it shows, sorted by name, mine from the sign-in, blocked newest first', async () => {
  const b = addServer('fluxer', 'bbb list');
  const a = addServer('discord', 'aaa list', { joinedTimestamp: Date.now() - 1000 });
  await addBlockedServer({ key: '900000000000091001', name: 'old', platform: 'discord' });
  await new Promise((r) => setTimeout(r, 2));
  await addBlockedServer({ key: 'fluxer:900000000000091002', name: 'new', platform: 'fluxer' });

  const op = await operator([{ id: a.key, owner: true }]);
  const res = await op.get('/servers');
  assert.equal(res.status, 200);
  const body = await res.json();
  const names = body.servers.map((s) => s.name);
  assert.deepEqual(
    names,
    [...names].sort((x, y) => x.localeCompare(y))
  );
  const first = body.servers.find((s) => s.id === a.key);
  assert.deepEqual(first, {
    id: a.key,
    name: 'aaa list',
    icon: null,
    platform: 'discord',
    memberCount: 7,
    addedAt: a.guild.joinedTimestamp,
    mine: true,
  });
  const second = body.servers.find((s) => s.id === b.key);
  assert.equal(second.platform, 'fluxer');
  assert.equal(second.addedAt, null);
  assert.equal(second.mine, false);
  assert.deepEqual(
    body.blocked.map((x) => x.name),
    ['new', 'old']
  );
  for (const x of body.blocked) await removeBlockedServer(x.id);
});

test('leave: not found, wrong name, then left, purged and recorded', async () => {
  const { key } = addServer('discord', 'Exact Name');
  await addLiveOptOut(key, 'u1');
  const op = await operator();

  const gone = await op.post(path('900000000000099999'), { confirmName: 'x', block: true });
  assert.equal(gone.status, 404);
  assert.equal((await gone.json()).code, 'not_found');

  for (const confirmName of ['exact name', 'Exact Name ', undefined]) {
    const res = await op.post(path(key), { confirmName, block: true });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).code, 'name_mismatch');
  }
  assert.deepEqual(left, []);
  assert.equal(isBlockedServer(key), false);

  const res = await op.post(path(key), { confirmName: 'Exact Name', block: false });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, name: 'Exact Name' });
  assert.deepEqual(left, [key]);
  assert.deepEqual([...(await liveOptOutIds(key))], []);
  assert.equal(isBlockedServer(key), false);
  const [entry] = await listBotAudit(1);
  assert.equal(entry.action, 'servers:leave');
  assert.match(entry.detail, new RegExp(`Exact Name \\(${key}\\)$`));

  // The platform has not sent the guild-delete yet: it is gone from the page all the same.
  const list = await (await op.get('/servers')).json();
  assert.ok(!list.servers.some((s) => s.id === key));
  assert.equal((await op.post(path(key), { confirmName: 'Exact Name' })).status, 404);
});

test('leave and block a Fluxer server (encoded key), then unblock', async () => {
  const { key } = addServer('fluxer', 'Flux');
  await addLiveOptOut(key, 'u1');
  const op = await operator();
  assert.match(path(key), /fluxer%3A/);
  const res = await op.post(path(key), { confirmName: 'Flux', block: true });
  assert.equal(res.status, 200);
  assert.deepEqual(left, [key]);
  assert.deepEqual([...(await liveOptOutIds(key))], []);
  const blocked = (await listBlockedServers()).find((b) => b.id === key);
  assert.equal(blocked.name, 'Flux', 'the block is kept after the purge');
  assert.match((await listBotAudit(1))[0].detail, /and blocked it$/);

  for (let i = 0; i < 2; i += 1) {
    const out = await op.post(unblockPath(key));
    assert.equal(out.status, 200);
    assert.deepEqual(await out.json(), { ok: true });
  }
  assert.equal(isBlockedServer(key), false);
  const audit = await listBotAudit(10);
  assert.equal(audit.filter((e) => e.action === 'servers:unblock' && e.detail.includes(key)).length, 1);
  assert.match(audit[0].detail, /unblocked Flux/);
});

test('a refused leave purges nothing and takes back only the block this call made', async () => {
  const fresh = addServer('discord', 'Fresh');
  const old = addServer('discord', 'Old');
  await addBlockedServer({ key: old.key, name: 'Old', platform: 'discord' });
  await addLiveOptOut(fresh.key, 'u1');
  const op = await operator();
  refuseLeave = true;
  for (const [server, name] of [
    [fresh, 'Fresh'],
    [old, 'Old'],
  ]) {
    const res = await op.post(path(server.key), { confirmName: name, block: true });
    assert.equal(res.status, 502);
    assert.equal((await res.json()).code, 'leave_failed');
  }
  assert.equal(isBlockedServer(fresh.key), false);
  assert.equal(isBlockedServer(old.key), true);
  assert.deepEqual([...(await liveOptOutIds(fresh.key))], ['u1']);
  await removeBlockedServer(old.key);
});

test('an unavailable server is purged too', async () => {
  const { key } = addServer('discord', 'Away', { available: false });
  await addLiveOptOut(key, 'u1');
  const op = await operator();
  assert.equal((await op.post(path(key), { confirmName: 'Away' })).status, 200);
  assert.deepEqual([...(await liveOptOutIds(key))], []);
});

test('two leave calls at once: the server is left once and neither gets an error', async () => {
  const { key } = addServer('discord', 'Twice');
  const op = await operator();
  let release;
  holdLeave = new Promise((r) => (release = r));
  const calls = [
    op.post(path(key), { confirmName: 'Twice', block: false }),
    op.post(path(key), { confirmName: 'Twice', block: true }),
  ];
  await new Promise((r) => setTimeout(r, 50));
  release();
  const answers = await Promise.all(calls);
  assert.deepEqual(
    answers.map((r) => r.status),
    [200, 200]
  );
  assert.deepEqual(left, [key]);
  assert.equal(isBlockedServer(key), true, 'the block the other call asked for is there');
  await removeBlockedServer(key);
});

test('a purge that fails after leaving says so', async () => {
  const { key } = addServer('discord', 'Broken');
  const op = await operator();
  db.exec('ALTER TABLE polls RENAME TO polls_away');
  try {
    const res = await op.post(path(key), { confirmName: 'Broken' });
    assert.equal(res.status, 500);
    assert.equal((await res.json()).code, 'purge_failed');
    assert.deepEqual(left, [key]);
  } finally {
    db.exec('ALTER TABLE polls_away RENAME TO polls');
  }
});

test('the writes are rate limited per account', async () => {
  const op = await operator();
  const statuses = [];
  for (let i = 0; i < 11; i += 1) statuses.push((await op.post(unblockPath('900000000000099998'))).status);
  assert.deepEqual(statuses.slice(0, 10), Array(10).fill(200));
  assert.equal(statuses[10], 429);
});
