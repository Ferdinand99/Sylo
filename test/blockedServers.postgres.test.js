// The blocked servers table on a real Postgres connection: the bootstrap creates it, ON CONFLICT DO NOTHING
// reports no change for a second block, the time comes back as a number and the purge keeps the block.
import './helpers/isolateSqlite.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { closePostgres } from '../src/db/driver.js';

const url = process.env.DATABASE_URL;

test(
  'blocked servers against a real Postgres connection',
  { skip: !url && 'DATABASE_URL not set (sqlite-only run)' },
  async (t) => {
    const blocks = await import('../src/db/blockedServers.js');
    const { purgeGuild } = await import('../src/db/purge.js');
    t.after(closePostgres);

    const G = `pgtest-blocked-${Date.now()}`;
    const server = { key: G, name: 'Server', platform: 'discord', by: 'user-1' };
    assert.equal(await blocks.addBlockedServer(server), true);
    assert.equal(await blocks.addBlockedServer(server), false, 'a second block changes nothing');
    await purgeGuild(G);
    await blocks.loadBlockedServers();
    assert.equal(blocks.isBlockedServer(G), true);
    const row = (await blocks.listBlockedServers()).find((b) => b.id === G);
    assert.equal(row.name, 'Server');
    assert.equal(typeof row.blockedAt, 'number');
    assert.equal(await blocks.removeBlockedServer(G), true);
    assert.equal(await blocks.removeBlockedServer(G), false);
  }
);
