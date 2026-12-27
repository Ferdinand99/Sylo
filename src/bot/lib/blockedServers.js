// A blocked server (db/blockedServers.js) that has the bot again: leave at once and keep nothing.
import { isBlockedServer, loadBlockedServers } from '../../db/blockedServers.js';
import { purgeGuild } from '../../db/purge.js';
import { hasLeft, leaveServer, markJoined } from '../../platform/leaveServer.js';
import { log } from '../../lib/log.js';

/** One departure per server at a time: several listeners hear the same join. */
const leaving = new Map();

async function leaveAndPurge(key, guild, purge) {
  try {
    await leaveServer(guild);
  } catch (err) {
    log.error('blocked-servers', `could not leave the blocked server ${key}:`, err);
    return;
  }
  log.info('blocked-servers', `Left the blocked server ${key}`);
  // Something may have been written between the join and now.
  try {
    await purge(key);
  } catch (err) {
    log.error('blocked-servers', `could not purge the blocked server ${key}:`, err);
  }
}

/**
 * Call for every join, before anything is done with it. Answers null for a server that is not blocked, so
 * the caller carries on in the same tick; otherwise the (never rejecting) departure.
 * @param {string} key  the guild key
 * @param {any} guild
 * @param {{ purge?: typeof purgeGuild }} [opts]
 * @returns {Promise<void> | null}
 */
export function refuseBlockedServer(key, guild, { purge = purgeGuild } = {}) {
  if (!isBlockedServer(key)) {
    markJoined(guild);
    return null;
  }
  let run = leaving.get(key);
  if (!run) {
    run = leaveAndPurge(key, guild, purge).finally(() => leaving.delete(key));
    leaving.set(key, run);
  }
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
