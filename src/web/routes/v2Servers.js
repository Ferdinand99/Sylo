// The operators' Servers page: which servers the bot is in, leaving one, and blocking it. Operator-only
// (requireOwner), and off altogether when the dashboard has no login: requireOwner lets everyone through
// there, so every route refuses by itself. Leaving deletes everything stored for the server. The answers
// name a server and say how big it is, never who is in it, who added it or what is in it.
import { accessRouter } from '../middleware/access.js';
import { adminGuildIds, currentUser, requireOwner, sessionUserId } from '../middleware/auth.js';
import { clientKey, rateLimit } from '../middleware/rateLimit.js';
import { asyncHandler } from '../lib/asyncHandler.js';
import { addBlockedServer, listBlockedServers, removeBlockedServer } from '../../db/blockedServers.js';
import { recordBotAudit } from '../../db/botAudit.js';
import { purgeGuild } from '../../db/purge.js';
import { allGuilds, guildByKey, guildKey, platformOfGuild } from '../../platform/platformOf.js';
import { hasLeft, leaveServer } from '../../platform/leaveServer.js';
import { refuseBlockedServer } from '../../bot/lib/blockedServers.js';
import { guildJoinedAt } from '../../bot/lib/guildJoins.js';
import { closeServer } from '../../lib/closedServers.js';
import { config } from '../../config.js';
import { log } from '../../lib/log.js';

const router = accessRouter('');

function requireLogin(req, res, next) {
  if (config.authEnabled) return next();
  res.status(403).json({
    error: 'The Servers page needs a dashboard login. Set up Discord or Fluxer login to use it.',
    code: 'login_required',
  });
}

const writeLimit = rateLimit({
  windowMs: 60_000,
  max: 10,
  message: 'Too many server changes — wait a minute.',
  keyFn: (req) => `servers-write|${req.account?.id ?? clientKey(req)}`,
});

/** The name shown in the list, and the one to type to leave. An unavailable server may have none. */
const serverName = (guild, key) => guild.name || key;

function joinedAt(key, guild) {
  return guildJoinedAt(key, guild) || guild.members?.me?.joinedAt?.getTime?.() || null;
}

async function audit(req, action, detail) {
  try {
    await recordBotAudit({
      actor: `${currentUser(req)?.name ?? 'operator'} (dashboard)`,
      action,
      detail,
    });
  } catch (err) {
    log.warn('servers', 'audit entry failed:', err);
  }
}

router.get(
  '/servers',
  requireLogin,
  requireOwner,
  asyncHandler(async (req, res) => {
    const mine = adminGuildIds(req);
    const servers = allGuilds()
      .filter((guild) => !hasLeft(guild))
      .map((guild) => {
        const id = guildKey(guild);
        return {
          id,
          name: serverName(guild, id),
          icon: guild.iconURL?.({ size: 64 }) ?? null,
          platform: platformOfGuild(guild),
          memberCount: Number.isFinite(guild.memberCount) ? guild.memberCount : null,
          addedAt: joinedAt(id, guild),
          mine: mine.has(id),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    res.set('Cache-Control', 'no-store');
    res.json({ servers, blocked: await listBlockedServers() });
  })
);

const answer = (status, body) => ({ status, body });
const mismatch = () => answer(409, { error: "That is not the server's exact name.", code: 'name_mismatch' });

async function blockServer(req, key, name, platform) {
  return addBlockedServer({ key, name, platform, by: sessionUserId(req) ?? '' });
}

/** The server the bot is in now under this key, or null. */
function memberOf(key) {
  const guild = guildByKey(key);
  return guild && !hasLeft(guild) && guildKey(guild) === key ? guild : null;
}

const refused = (error) => answer(502, { error, code: 'leave_failed' });
const purgeFailed = () =>
  answer(500, {
    error: 'Sylo left the server, but deleting its stored data failed. The log has the details.',
    code: 'purge_failed',
  });

/** Block (if asked), leave and purge one membership. */
async function depart(req, key, guild, name, block) {
  const platform = platformOfGuild(guild);
  // Closed until the purge is done, so nothing is written for it on the way out.
  const open = closeServer(key);
  try {
    // Blocked first, so the server cannot add the bot again between leaving and blocking.
    const created = block && (await blockServer(req, key, name, platform));
    try {
      await leaveServer(guild);
    } catch (err) {
      log.warn('servers', `could not leave ${key}:`, err);
      try {
        if (created) await removeBlockedServer(key);
      } catch (rollback) {
        log.error('servers', `could not take back the block of ${key}:`, rollback);
        return refused(
          'The platform did not let Sylo leave that server, and the block could not be taken back: the server is still blocked. You can unblock it on this page.'
        );
      }
      return refused('The platform did not let Sylo leave that server. Nothing was deleted.');
    }
    await audit(req, 'servers:leave', `left ${name} (${key})${block ? ' and blocked it' : ''}`);
    log.info('servers', `an operator made Sylo leave ${key}${block ? ' and blocked it' : ''}`);

    // Here as well as on the guild-leave event, which skips a server that is unavailable.
    let result = answer(200, { ok: true, name });
    try {
      await purgeGuild(key, guild);
    } catch (err) {
      log.error('servers', `left ${key}, but could not purge it:`, err);
      result = purgeFailed();
    }
    return { ...result, departed: { ...result, name, platform } };
  } finally {
    open();
  }
}

/** Block a server the bot has just left. Answers null, or the refusal when the bot is back and cannot leave. */
async function blockDeparted(req, key, { name, platform }) {
  const open = closeServer(key);
  try {
    if (!(await blockServer(req, key, name, platform))) return null;
    await audit(req, 'servers:block', `blocked ${name} (${key})`);
    // It may have come back while the block was being stored, too early for the join to be refused.
    for (let back = memberOf(key); back; back = memberOf(key)) {
      const outcome = await refuseBlockedServer(key, back);
      if (outcome === 'purge_failed') return purgeFailed();
      if (outcome !== 'left')
        return refused(
          'The server is blocked, but it added the bot again and the platform did not let Sylo leave.'
        );
    }
    return null;
  } finally {
    open();
  }
}

/**
 * One leave request. `before` is the result of the request for the same server that ran just ahead of
 * this one, if there was one; its `departed` says that the bot has been made to leave.
 */
async function leaveOne(req, key, before) {
  const confirmName = req.body?.confirmName;
  const block = req.body?.block === true;
  const departed = before?.departed;
  const guild = memberOf(key);

  // Another request has done the leaving: this one is no error, it only may still ask for the block. A bot
  // that is back in the server is another membership, which is left like any other (below).
  if (departed && !guild) {
    if (confirmName !== departed.name) return { ...mismatch(), departed };
    const failed = block ? await blockDeparted(req, key, departed) : null;
    return failed ?? { status: departed.status, body: departed.body, departed };
  }

  if (!guild) return answer(404, { error: 'Sylo is not in that server.', code: 'not_found' });
  const name = serverName(guild, key);
  if (confirmName !== name) return mismatch();
  return depart(req, key, guild, name, block);
}

/** guild key -> the latest change asked for it, so that leaves and unblocks take turns. */
const queue = new Map();

async function inTurn(key, task) {
  const run = (queue.get(key) ?? Promise.resolve()).catch(() => null).then(task);
  queue.set(key, run);
  try {
    return await run;
  } finally {
    if (queue.get(key) === run) queue.delete(key);
  }
}

router.post(
  '/servers/:key/leave',
  requireLogin,
  requireOwner,
  writeLimit,
  asyncHandler(async (req, res) => {
    const { key } = req.params;
    const { status, body } = await inTurn(key, (before) => leaveOne(req, key, before));
    res.status(status).json(body);
  })
);

router.post(
  '/servers/blocked/:key/remove',
  requireLogin,
  requireOwner,
  writeLimit,
  asyncHandler(async (req, res) => {
    const { key } = req.params;
    await inTurn(key, async (before) => {
      const entry = (await listBlockedServers()).find((b) => b.id === key);
      if (await removeBlockedServer(key)) {
        await audit(req, 'servers:unblock', `unblocked ${entry?.name ?? 'a server'} (${key})`);
      }
      return { departed: before?.departed };
    });
    res.json({ ok: true });
  })
);

export default router;
