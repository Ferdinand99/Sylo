// The live role opt-out table (src/db/liveRole.js) on SQLite: add and remove, the guild's list, and that
// /forget, the member-data export and the server purge cover it.
import './helpers/tmpDb.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, MIGRATIONS, SCHEMA_VERSION } from '../src/db/index.js';
import { addLiveOptOut, isLiveOptedOut, liveOptOutIds, removeLiveOptOut } from '../src/db/liveRole.js';
import { GUILD_TABLES, describeUserData, exportUserData, forgetUser, purgeGuild } from '../src/db/purge.js';

const G = '900000000000071001';
const H = '900000000000071002';
const U = '100000000000081001';
const V = '100000000000081002';

test('the table holds only the server and member ids', () => {
  assert.equal(SCHEMA_VERSION, MIGRATIONS.length);
  const cols = db
    .prepare('PRAGMA table_info(live_role_optouts)')
    .all()
    .map((c) => c.name);
  assert.deepEqual(cols, ['guild_id', 'user_id']);
  assert.ok(GUILD_TABLES.includes('live_role_optouts'));
});

test('opt out, opt out again, opt back in', async () => {
  assert.equal(await isLiveOptedOut(G, U), false);
  assert.equal(await addLiveOptOut(G, U), true);
  assert.equal(await addLiveOptOut(G, U), false, 'already opted out');
  assert.equal(await isLiveOptedOut(G, U), true);
  assert.equal(await isLiveOptedOut(H, U), false, 'per server');
  await addLiveOptOut(G, V);
  assert.deepEqual([...(await liveOptOutIds(G))].sort(), [U, V].sort());
  assert.equal(await removeLiveOptOut(G, U), true);
  assert.equal(await removeLiveOptOut(G, U), false);
  assert.deepEqual([...(await liveOptOutIds(G))], [V]);
});

test('/forget deletes the opt-out, the export lists it, the purge removes all', async () => {
  await addLiveOptOut(G, U);
  await addLiveOptOut(H, U);
  const described = await describeUserData(G, U);
  assert.equal(described.items.find((i) => i.key === 'liveRoleOptOut').count, 1);
  const exported = await exportUserData(G, U);
  assert.deepEqual(exported.data.liveRoleOptOut, [{ guild_id: G, user_id: U }]);

  const r = await forgetUser(G, U);
  assert.equal(r.liveRoleOptOut, 1);
  assert.equal(await isLiveOptedOut(G, U), false);
  assert.equal(await isLiveOptedOut(H, U), true, 'another server keeps its own');

  await addLiveOptOut(G, V);
  await purgeGuild(G);
  assert.equal((await liveOptOutIds(G)).size, 0);
  assert.equal(await isLiveOptedOut(H, U), true);
});
