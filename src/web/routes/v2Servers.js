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
import { guildJoinedAt } from '../../bot/lib/guildJoins.js';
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

/**
 * One leave request. `before` is the answer of the request for the same server that ran just ahead of
 * this one, if there was one.
 */
async function leaveOne(req, key, before) {
  const confirmName = req.body?.confirmName;
  const block = req.body?.block === true;

  // The other request has done it: this one is no error, it only may still ask for the block.
  if (before?.status === 200) {
    const { name, platform } = before;
    if (confirmName !== name) return mismatch();
    if (block && (await blockServer(req, key, name, platform))) {
      await audit(req, 'servers:block', `blocked ${name} (${key})`);
    }
    return before;
  }

  const guild = guildByKey(key);
  if (!guild || hasLeft(guild) || guildKey(guild) !== key) {
    return answer(404, { error: 'Sylo is not in that server.', code: 'not_found' });
  }
  const name = serverName(guild, key);
  if (confirmName !== name) return mismatch();
  const platform = platformOfGuild(guild);

  // Blocked first, so the server cannot add the bot again between leaving and blocking.
  const created = block && (await blockServer(req, key, name, platform));
  try {
    await leaveServer(guild);
  } catch (err) {
    log.warn('servers', `could not leave ${key}:`, err);
    if (created) await removeBlockedServer(key);
    return answer(502, {
      error: 'The platform did not let Sylo leave that server. Nothing was deleted.',
      code: 'leave_failed',
    });
  }
  await audit(req, 'servers:leave', `left ${name} (${key})${block ? ' and blocked it' : ''}`);
  log.info('servers', `an operator made Sylo leave ${key}${block ? ' and blocked it' : ''}`);

  // Here as well as on the guild-leave event, which skips a server that is unavailable.
  try {
    await purgeGuild(key);
  } catch (err) {
    log.error('servers', `left ${key}, but could not purge it:`, err);
    return answer(500, {
      error: 'Sylo left the server, but deleting its stored data failed. The log has the details.',
      code: 'purge_failed',
    });
  }
  return { status: 200, body: { ok: true, name }, name, platform };
}

/** guild key -> the latest leave request for it, so that two at once take turns. */
const leaveQueue = new Map();

router.post(
  '/servers/:key/leave',
  requireLogin,
  requireOwner,
  writeLimit,
  asyncHandler(async (req, res) => {
    const { key } = req.params;
    const run = (leaveQueue.get(key) ?? Promise.resolve())
      .catch(() => null)
      .then((before) => leaveOne(req, key, before));
    leaveQueue.set(key, run);
    try {
      const { status, body } = await run;
      res.status(status).json(body);
    } finally {
      if (leaveQueue.get(key) === run) leaveQueue.delete(key);
    }
  })
);

router.post(
  '/servers/blocked/:key/remove',
  requireLogin,
  requireOwner,
  writeLimit,
  asyncHandler(async (req, res) => {
    const { key } = req.params;
    const entry = (await listBlockedServers()).find((b) => b.id === key);
    if (await removeBlockedServer(key)) {
      await audit(req, 'servers:unblock', `unblocked ${entry?.name ?? 'a server'} (${key})`);
    }
    res.json({ ok: true });
  })
);

export default router;
