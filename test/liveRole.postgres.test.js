// The live role opt-out table on a real Postgres connection: the bootstrap creates it, ON CONFLICT DO NOTHING
// reports no change for a second opt-out, and /forget and the purge remove the rows.
import './helpers/isolateSqlite.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { closePostgres } from '../src/db/driver.js';

const url = process.env.DATABASE_URL;

test(
  'live role opt-outs against a real Postgres connection',
  { skip: !url && 'DATABASE_URL not set (sqlite-only run)' },
  async (t) => {
    const live = await import('../src/db/liveRole.js');
    const purge = await import('../src/db/purge.js');
    t.after(closePostgres);

    const G = `pgtest-live-${Date.now()}`;
    const H = `${G}-other`;
    const U = 'user-1';
    const V = 'user-2';

    assert.equal(await live.isLiveOptedOut(G, U), false);
    assert.equal(await live.addLiveOptOut(G, U), true);
    assert.equal(await live.addLiveOptOut(G, U), false, 'a second opt-out changes nothing');
    assert.equal(await live.isLiveOptedOut(G, U), true);
    await live.addLiveOptOut(G, V);
    await live.addLiveOptOut(H, U);
    assert.deepEqual([...(await live.liveOptOutIds(G))].sort(), [U, V]);

    const r = await purge.forgetUser(G, U);
    assert.equal(r.liveRoleOptOut, 1);
    assert.equal(await live.isLiveOptedOut(G, U), false);
    assert.equal(await live.removeLiveOptOut(G, V), true);
    assert.equal(await live.removeLiveOptOut(G, V), false);

    await live.addLiveOptOut(G, V);
    await purge.purgeGuild(G);
    assert.equal((await live.liveOptOutIds(G)).size, 0);
    assert.equal(await live.isLiveOptedOut(H, U), true);
    await purge.purgeGuild(H);
  }
);
