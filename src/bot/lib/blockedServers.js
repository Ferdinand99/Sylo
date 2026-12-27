// A blocked server (db/blockedServers.js) that has the bot again: leave at once and keep nothing.
import { isBlockedServer, loadBlockedServers } from '../../db/blockedServers.js';
import { purgeGuild } from '../../db/purge.js';
import { hasLeft, leaveServer, markJoined } from '../../platform/leaveServer.js';
import { closeServer } from '../../lib/closedServers.js';
import { log } from '../../lib/log.js';

/** guild key -> the departures running for it: each guild object's own, and the last of them. */
const leaving = new Map();

/** @returns {Promise<'left' | 'leave_failed' | 'purge_failed'>} */
async function leaveAndPurge(key, guild, purge) {
  // Closed by itself as well as by the block, which can be taken away meanwhile.
  const open = closeServer(key);
  try {
    return await leaveAndPurgeClosed(key, guild, purge);
  } finally {
    open();
  }
}

async function leaveAndPurgeClosed(key, guild, purge) {
  try {
    await leaveServer(guild);
  } catch (err) {
    log.error('blocked-servers', `could not leave the blocked server ${key}:`, err);
    return 'leave_failed';
  }
  log.info('blocked-servers', `Left the blocked server ${key}`);
  // Something may have been written between the join and now.
  try {
    await purge(key, guild);
  } catch (err) {
    log.error('blocked-servers', `could not purge the blocked server ${key}:`, err);
    return 'purge_failed';
  }
  return 'left';
}

/**
 * Call for every join, before anything is done with it. Answers null for a server that is not blocked, so
 * the caller carries on in the same tick; otherwise the (never rejecting) departure and how it went.
 * @param {string} key  the guild key
 * @param {any} guild
 * @param {{ purge?: typeof purgeGuild }} [opts]
 * @returns {Promise<'left' | 'leave_failed' | 'purge_failed' | undefined> | null}
 */
export function refuseBlockedServer(key, guild, { purge = purgeGuild } = {}) {
  if (!isBlockedServer(key)) {
    markJoined(guild);
    return null;
  }
  const current = leaving.get(key);
  // Several listeners hear one join.
  const heard = current?.runs.get(guild);
  if (heard) return heard;
  const entry = current ?? { runs: new Map() };
  // Another guild object while a departure runs is another join: that one only left the older membership.
  const run = current
    ? current.last.then(() => (isBlockedServer(key) ? leaveAndPurge(key, guild, purge) : undefined))
    : leaveAndPurge(key, guild, purge);
  entry.runs.set(guild, run);
  entry.last = run;
  leaving.set(key, entry);
  run.then(() => {
    if (entry.last === run) leaving.delete(key);
  });
  return run;
}

/**
 * A platform is ready: a blocked server may have added the bot while it was offline.
 * @param {Iterable<any>} guilds
 * @param {(guild: any) => string} keyOf
 * @param {{ purge?: typeof purgeGuild }} [opts]
 */
export async function leaveBlockedServers(guilds, keyOf, opts) {
  await loadBlockedServers();
  // One at a time, so a long list is not a burst of requests.
  for (const guild of [...guilds]) {
    // Already left on an earlier event, and only still cached.
    if (!hasLeft(guild)) await refuseBlockedServer(keyOf(guild), guild, opts);
  }
}
