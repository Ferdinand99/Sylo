// JSON API for the dashboard SPA (web-v2/). Mounted at /api/v2, entirely
// after the app-wide requireAuth (src/web/server.js), so every route here
// already has a signed-in req.session.user from the cookie session.
import { accountDevices, accountPlatforms } from '../lib/accountView.js';
import { revokeApiToken } from '../../db/apiTokens.js';
import { deleteAccount, unlinkIdentity } from '../../db/accounts.js';
import { listDevLogEntries } from '../../db/devLogEntries.js';
import { openTicketCount, unreadTicketCount } from '../../db/tickets.js';
import {
  allGuilds,
  clientOfGuild,
  guildByKey,
  guildSupports,
  platformOfGuild,
  primaryClient,
} from '../../platform/platformOf.js';
import { COMMAND_PREFIX_MAX, commandPrefixError } from '../../lib/commandPrefix.js';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { raw } from 'express';
import { PermissionFlagsBits } from 'discord.js';
import {
  requireOwner,
  requireRealUser,
  isOwner,
  manageableGuilds,
  guildEntries,
  holdsManageServerLive,
  userIdForGuild,
  currentUser,
  sessionUserId,
  botInviteUrls,
  refreshServerLists,
} from '../middleware/auth.js';
import {
  checkLevelRewardGrants,
  checkModuleGrants,
  checkRoleGrants,
  guardRoleGrants,
  RoleGrantError,
  specGrants,
} from '../middleware/roleGrants.js';
import { composedMentionPolicy } from '../lib/composedMentions.js';
import {
  accessRouter,
  requestCan,
  useMiddleware,
  requireGuildAccess,
  roleAccessGuildKeys,
  accountGuildAccess,
  checksLive,
} from '../middleware/access.js';
import { clientKey, limitWhen, platformActionLimit, rateLimit } from '../middleware/rateLimit.js';
import { asyncHandler } from '../lib/asyncHandler.js';
import { changelogHandler } from '../lib/changelogFeed.js';
import { ticketsRouter, staffRouter } from './v2Staff.js';
import guildDataRouter from './v2GuildData.js';
import configImportRouter from './v2ConfigImport.js';
import duplicateRouter from './v2Duplicate.js';
import healthRouter, { dropHealthOnWrite } from './v2Health.js';
import updateRouter from './v2Update.js';
import serversRouter from './v2Servers.js';
import { moduleIcon } from '../lib/moduleIcons.js';
import eventsRouter from './v2Events.js';
import suggestionsRouter from './v2Suggestions.js';
import tempRolesRouter from './v2TempRoles.js';
import quotesRouter from './v2Quotes.js';
import searchRouter from './v2Search.js';
import introRouter from './v2Intro.js';
import bridgeRouter from './v2Bridge.js';
import applicationsRouter from './v2Applications.js';
import setupRouter from './v2Setup.js';
import mirrorRouter from './v2Mirror.js';
import applyMemberRouter from './v2Apply.js';
import economyRouter from './v2Economy.js';
import shopRouter from './v2Shop.js';
import publicLookRouter from './v2PublicLook.js';
import shopMemberRouter from './v2ShopMember.js';
import { cancelIntroductionSessions } from '../../modules/introductions.js';
import { cancelApplicationSessions } from '../../modules/applications.js';
import { getGuild, baseContext, assignableRoles } from '../lib/guildContext.js';
import { buildReactionPairs } from '../lib/reactionPairs.js';
import { guildCustomEmojis } from '../lib/guildEmojis.js';
import { canPostInChannel } from '../lib/modlogChannel.js';
import { withRowIds } from '../lib/rowIds.js';
import { shouldSaveBotMasters } from '../lib/botMasters.js';
import { guildTextChannels, guildVoiceChannels, guildCategories, resolveUserTags } from '../lib/discord.js';
import { nameIn, resolveProfiles } from '../lib/memberProfiles.js';
import { buildOverview } from '../lib/overviewSummary.js';
import { buildAttention } from '../lib/overviewAttention.js';
import {
  ROADMAP_STATUSES,
  listPublicPosts,
  listPendingPosts,
  createPost as createRoadmapPost,
  setPostStatus as setRoadmapPostStatus,
  updatePost as updateRoadmapPost,
  deletePost as deleteRoadmapPost,
  toggleVote as toggleRoadmapVote,
  getPost as getRoadmapPost,
  cleanTitle as cleanRoadmapTitle,
  cleanDescription as cleanRoadmapDescription,
} from '../../db/roadmap.js';
import { mdToHtml } from '../lib/markdown.js';
import { voteLimit as roadmapVoteLimit, suggestLimit as roadmapSuggestLimit } from '../lib/roadmapLimits.js';
import { roadmapView } from '../lib/roadmapView.js';
import {
  getGuildModule,
  getGuildModules,
  listEnabledModuleConfigs,
  setGuildModule,
  checkSwitchOn,
} from '../../db/modules.js';
import {
  normaliseLevelingConfig,
  validXp,
  ANNOUNCE_MODES,
  XP_RATES,
  syncRewards,
} from '../../modules/leveling.js';
import { normaliseTicketsConfigKeeping } from '../../modules/tickets.js';
import { normaliseWebConfig } from '../../modules/lib/ticketsWebConfig.js';
import { webBlockReason } from '../../modules/lib/ticketsWebStatus.js';
import { webInfo, withTicketsLock } from '../../modules/ticketsWeb.js';
import { closeMemberStreams } from '../lib/ticketHub.js';
import { levelFromXp } from '../../modules/lib/levels.js';
import {
  SCHEDULE_PRESETS,
  WEEKDAYS,
  MIN_INTERVAL_MINUTES,
  MAX_INTERVAL_MINUTES,
  normaliseReminderConfig,
  reminderMentions,
  remindersMayPing,
} from '../../modules/scheduledMessages.js';
import {
  listScheduled,
  getScheduled,
  createReminder,
  updateReminder,
  deleteScheduled,
  setScheduledEnabled,
} from '../../db/scheduledMessages.js';
import {
  normaliseWelcomeChannelConfig,
  WC_PRESETS,
  publishWelcome,
  unpublishWelcome,
  createWelcomeChannel,
} from '../../modules/welcomeChannel.js';
import { normalisePollsConfig, POLL_PLACEHOLDERS, RESULTS_PLACEHOLDERS } from '../../modules/polls.js';
import {
  publishReactionMessage,
  normaliseReactionMessage,
  normaliseAutoroles,
  reactionMessagesFull,
  LIMITS as ROLES_LIMITS,
} from '../../modules/roles.js';
import { normaliseCustomCommands, CC_PLACEHOLDERS, NAME_RE } from '../../modules/customCommands.js';
import { normaliseStickyConfig } from '../../modules/sticky.js';
import { normaliseAutoThreadsConfig } from '../../modules/autoThreads.js';
import {
  listCleanupSchedules,
  getCleanupSchedule,
  createCleanupSchedule,
  updateCleanupSchedule,
  deleteCleanupSchedule,
  setCleanupScheduleEnabled,
} from '../../db/channelCleanup.js';
import {
  listGithubWatches,
  getGithubWatch,
  createGithubWatch,
  updateGithubWatch,
  deleteGithubWatch,
  setGithubWatchEnabled,
  regenerateGithubWatchSecret,
} from '../../db/githubWatches.js';
import { GITHUB_EVENT_TYPES, normaliseGithubWatch } from '../../modules/githubAlerts.js';
import { normaliseTempVoiceConfig } from '../../modules/tempVoice.js';
import { normaliseCleanupSchedule, CLEANUP_MAX_AGE_HOURS } from '../../modules/channelCleanup.js';
import { serverTimeZone } from '../../lib/serverTimeZone.js';
import { boardsToRescan, normaliseStarboard, scheduleRescan } from '../../modules/starboard.js';
import {
  normaliseAutomodConfig,
  AUTOMOD_RULES,
  AUTOMOD_ACTIONS,
  NATIVE_MAPPABLE,
  PRESET_KEYS,
} from '../../modules/automod.js';
import { normaliseHoneypotConfig, HONEYPOT_ACTIONS, ensureHoneypotMessages } from '../../modules/honeypot.js';
import { recentHoneypotCatches } from '../../db/honeypotCatches.js';
import { primeGuild as primeInviteCache } from '../../modules/inviteTracker.js';
import { syncGuildAutomod } from '../../bot/lib/automodSync.js';
import { TESTABLE, sendModuleTest } from '../../bot/lib/moduleTest.js';
import {
  customCommandRoom,
  reservedCommandNames,
  syncGuildCustomCommands,
} from '../../bot/lib/customCommandSync.js';
import {
  WELCOME_PLACEHOLDERS,
  normaliseWelcomeConfig,
  validTriggerRoleIds,
  welcomeTrigger,
} from '../../modules/welcome.js';
import { MODULE_LIMITS } from '../../modules/limits.js';
import { LIMITS as CEILINGS } from '../../lib/limits.js';
import { normaliseBirthdaysConfig } from '../../modules/birthdays.js';
import { normaliseAfkConfig } from '../../modules/afk.js';
import { normaliseAppealsConfig } from '../../modules/appeals.js';
import {
  normaliseThresholds,
  normaliseModerationConfig,
  THRESHOLD_ACTIONS,
} from '../../modules/moderation.js';
import { normaliseServerStats, statTypesFor } from '../../modules/serverStats.js';
import {
  afterLiveRoleChange,
  createLiveRole,
  liveRoleInput,
  normaliseLiveRoleConfig,
  retireLiveRole,
} from '../../modules/liveRole.js';
import { normaliseAutoresponder, AR_MATCH_MODES, AR_PLACEHOLDERS } from '../../modules/autoresponder.js';
import { normaliseInviteTrackerConfig } from '../../modules/inviteTracker.js';
import { topInviters, inviterCount, setBonus } from '../../db/inviteTracker.js';
import { normaliseTwitchConfig, DEFAULT_MESSAGE as TWITCH_DEFAULT_MSG } from '../../modules/twitchAlerts.js';
import { normaliseKickConfig, DEFAULT_MESSAGE as KICK_DEFAULT_MSG } from '../../modules/kickAlerts.js';
import {
  normaliseYoutubeConfig,
  resolveYtChannel,
  MAX_YOUTUBE_ALERTS,
  DEFAULT_VIDEO_MESSAGE as YT_DEFAULT_VIDEO_MSG,
  DEFAULT_LIVE_MESSAGE as YT_DEFAULT_LIVE_MSG,
} from '../../modules/youtubeAlerts.js';
import { syncSubscriptions as syncYoutubeWebsub } from '../../modules/youtubeWebsub.js';
import {
  normaliseRssConfig,
  maskFeedUrl,
  DEFAULT_TEMPLATE as RSS_DEFAULT_TPL,
  FEED_TYPES,
} from '../../modules/rss.js';
import { clearScope } from '../../db/postedKeys.js';
import { deleteBoardEntries } from '../../db/starboard.js';
import {
  dailySeries,
  hourlySeries,
  messagesOnDay,
  topChannels,
  topVoiceChannels,
  utcDay,
} from '../../db/insights.js';
import { flushGuild as flushGuildInsights } from '../../modules/insights.js';
import { recentLookups } from '../../db/cache.js';
import {
  normaliseGiveawaysConfig,
  cancelGiveaway,
  endGiveaway,
  clampWinners,
} from '../../modules/giveaways.js';
import {
  listComposed,
  getComposed,
  createComposed,
  saveComposedDraft,
  claimComposedPost,
  clearComposedPost,
  deleteComposed,
} from '../../db/composedMessages.js';
import {
  sendComposed,
  publishComposed,
  deletePostedMessage,
  storedChannel,
  normaliseComposedSpec,
} from '../../modules/messageCreator.js';
import {
  activeGiveaways,
  endedGiveaways,
  giveawayEntryCount,
  getGiveawayInGuild,
} from '../../db/giveaways.js';
import { getCounting, setCount, resetCount } from '../../db/counting.js';
import { listCountingPenalties } from '../../db/countingPenalties.js';
import { releaseCountingPenalty, normaliseCountingConfig, validCount } from '../../modules/counting.js';
import { normaliseAutoReact, AUTO_REACT_MODES, AUTO_REACT_ROLE_ACTIONS } from '../../modules/autoReact.js';
import { LOG_EVENTS, normaliseLoggingConfig } from '../../modules/logging.js';
import {
  normaliseVerificationConfig,
  VERIFY_MODES,
  ensureVerifyMessage,
  effectiveMode as effectiveVerifyMode,
} from '../../modules/verification.js';
import {
  topMembers,
  topMembersForPeriod,
  memberCount,
  memberCountForPeriod,
  periodKeys,
  setXp,
  resetGuildLeveling,
} from '../../db/leveling.js';
import { getVanitySlug, setVanitySlug, clearVanitySlug } from '../../db/leaderboardVanity.js';
import {
  getGuildSettings,
  setModlogChannel,
  getBotMasterRoles,
  setBotMasterRoles,
  getDashboardAccessRoles,
  setDashboardAccessRoles,
  setEmbedColor,
  guildEmbedColor,
  getCommandPrefix,
  setCommandPrefix,
  withoutEveryone,
} from '../../db/guildSettings.js';
import { recordAudit } from '../../db/audit.js';
import { runWithCapture } from '../../db/auditCapture.js';
import { recordBotAudit, listBotAudit } from '../../db/botAudit.js';
import { platformInfo } from '../../platform/modulePlatformNotes.js';
import { guildCommandPrefix } from '../../platform/commandPrefix.js';
import { normaliseAppleConfig } from '../../modules/appleConnect.js';
import { runtime, uptimeSeconds, isAnyClientReady, totalGuildCount, platformStatus } from '../../runtime.js';
import {
  getPresenceConfig,
  setPresenceConfig,
  PRESENCE_TYPES,
  PRESENCE_STATUSES,
  getAnnouncement,
  setAnnouncement,
  clearAnnouncement,
  ANNOUNCEMENT_SEVERITIES,
} from '../../db/appSettings.js';
import { applyPresence } from '../../bot/lib/presence.js';
import { config } from '../../config.js';
import { dashboardStats, moduleUsage } from '../../db/dashboardStats.js';
import { statsCacheRows } from '../lib/statsCache.js';
import { sendWelcomeCardPreview } from '../lib/welcomeCardPreview.js';
import {
  listBackups,
  runBackup,
  deleteBackup,
  dbFileInfo,
  importBuffer,
  restoreFromBackup,
  resolveBackup,
  openBackup,
  isBackupName,
  inspectDbFile,
  restoreConfirmationError,
} from '../../db/backup.js';
import { roleRisks, lastRolePrivileges, ROLE_DOCS_URL } from '../../db/dbRole.js';
import { offsiteBackupStatus } from '../../db/offsiteBackup.js';
import { BETA_PAGES, MODULES, getModule, missingIntents, moduleOnPlatform } from '../../modules/registry.js';
import { timeAgo, formatUptime, formatBytes } from '../lib/format.js';
import { log } from '../../lib/log.js';
import { refreshPagePosts } from '../../modules/events.js';
import { sendDevLogTest } from '../../lib/devLog.js';

const require = createRequire(import.meta.url);
const { version } = require('../../../package.json');

// Same budget as the /health routes (src/web/routes/health.js) — a stuck script
// shouldn't be able to fill the disk or thrash restarts. Keyed by mount path + IP, so this is
// an independent bucket from /health's, not shared.
const backupLimit = rateLimit({
  windowMs: 60_000,
  max: 12,
  message: 'Too many backup operations — wait a minute.',
});

const router = accessRouter('');

// The name written into audit-log "actor" strings.
function moderatorDisplayName(req) {
  return currentUser(req)?.open ? 'Dashboard' : `${currentUser(req).name} (dashboard)`;
}

// Mirrors guilds.js's private parseUserId() — a raw snowflake or an
// `<@id>`/`<@!id>` mention, as pasted straight out of Discord.
function parseUserId(raw) {
  const m = String(raw ?? '')
    .trim()
    .match(/^<@!?(\d{17,20})>$|^(\d{17,20})$/);
  return m ? m[1] || m[2] : null;
}

// The servers the signed-in person can use in the dashboard — the server switcher and the "Choose a
// server" picker (see src/web/middleware/auth.js): the ones they manage, and the ones an access role
// (bot-master, Inbox or View) lets them in to, as the bot's member cache sees it. `access` is their
// level in each (src/web/middleware/access.js).
router.get(
  '/guilds',
  asyncHandler(async (req, res) => {
    const managed = manageableGuilds(req);
    const viaRole = guildEntries(await roleAccessGuildKeys(req.account, new Set(managed.map((g) => g.id))));
    const all = [...managed, ...viaRole].sort((a, b) => a.name.localeCompare(b.name));
    if (!req.viaToken) {
      // The managed ones from the sign-in snapshot as before (each page checks again); a role is
      // checked now, as the page would.
      const managedIds = new Set(managed.map((g) => g.id));
      const levels = await Promise.all(
        all.map((g) =>
          managedIds.has(g.id)
            ? 'edit'
            : accountGuildAccess(req.account, g.id, { live: checksLive(req, g.id) }).catch(() => null)
        )
      );
      return res.json({ guilds: all.map((g, i) => ({ ...g, access: levels[i] })).filter((g) => g.access) });
    }
    // The Sylo app: the sign-in snapshot, minus any server where the person no longer has the
    // rights (checked live, the same way requireGuildAccess does for token requests).
    const levels = await Promise.all(
      all.map((g) => accountGuildAccess(req.account, g.id, { live: true }).catch(() => null))
    );
    const guilds = all.map((g, i) => ({ ...g, access: levels[i] })).filter((g) => g.access);
    // Server insights, for the app's "messages today": one query each for every server, and a
    // server only has a number while the module is on for it (null otherwise). "Today" is the UTC
    // day, which is how Server insights keeps its daily rows (it also flushes about hourly, so the
    // number can lag by up to an hour).
    const insightsOn = new Set((await listEnabledModuleConfigs('insights')).map((m) => m.guildId));
    const messagesToday = insightsOn.size ? await messagesOnDay(utcDay()) : new Map();
    // Ticket counts for the app's server list: which servers have tickets waiting. The member
    // count is the bot's cached one (the figure on the dashboard's Overview), never fetched.
    const withCounts = await Promise.all(
      guilds.map(async (g) => ({
        ...g,
        // The same cached count on both platforms (guild.memberCount, as the dashboard
        // overview reads it); null when the platform sent none, so the app shows nothing.
        memberCount: Number.isFinite(guildByKey(g.id)?.memberCount) ? guildByKey(g.id).memberCount : null,
        messagesToday: insightsOn.has(g.id) ? (messagesToday.get(g.id) ?? 0) : null,
        openTickets: await openTicketCount(g.id),
        unreadTickets: await unreadTicketCount(g.id),
      }))
    );
    res.json({ guilds: withCounts });
  })
);

// The signed-in person's connected platforms and signed-in Sylo app devices (the account
// page), disconnecting a platform, and signing a device out.
router.get(
  '/account',
  asyncHandler(async (req, res) => {
    if (!req.account) return res.json({ open: true, platforms: [], devices: [] });
    res.json({
      open: false,
      // Whether this person runs this Sylo (OWNER_IDS / FLUXER_OWNER_IDS): the app shows Health.
      operator: isOwner(req),
      platforms: accountPlatforms(req.account),
      devices: await accountDevices(req.account, req.apiTokenId),
    });
  })
);

router.post(
  '/account/devices/:id/revoke',
  asyncHandler(async (req, res) => {
    if (!req.account) return res.status(400).json({ error: 'Not signed in.' });
    const ok = await revokeApiToken(req.account.id, req.params.id);
    if (!ok) return res.status(404).json({ error: 'That device was already signed out.' });
    res.json({ ok: true });
  })
);

// "Refresh server list": look again for servers the bot joined since sign-in, for this account's own
// identities only. Each look can cost the platform a member lookup, so once per 30 seconds per account.
const refreshGuildsLimit = rateLimit({
  windowMs: 30_000,
  max: 1,
  message: 'The server list was just refreshed. Wait a few seconds and try again.',
  keyFn: (req) => `refresh-guilds|${req.account?.id ?? clientKey(req)}`,
});

router.post(
  '/account/refresh-guilds',
  refreshGuildsLimit,
  asyncHandler(async (req, res) => {
    // Open mode lists every server already.
    if (!req.account) return res.json({ ok: true, added: 0 });
    res.json({ ok: true, added: await refreshServerLists(req.account) });
  })
);

router.post(
  '/account/disconnect/:platform',
  asyncHandler(async (req, res) => {
    if (!req.account) return res.status(400).json({ error: 'Not signed in.' });
    const ok = await unlinkIdentity(req.account.id, req.params.platform, { keepSession: req.session?.sid });
    if (!ok) return res.status(409).json({ error: "You can't disconnect your only sign-in." });
    res.json({ ok: true });
  })
);

// Delete the whole dashboard account: sign-ins, sessions, app devices (this one too) and
// preferences. Works with an app token, so the Sylo app can offer it.
router.post(
  '/account/delete',
  asyncHandler(async (req, res) => {
    if (!req.account) return res.status(400).json({ error: 'Not signed in.' });
    if (req.body?.confirm !== true)
      return res.status(400).json({ error: 'Send confirm: true to delete the account.' });
    await deleteAccount(req.account.id);
    if (req.session) req.session = null;
    res.json({ ok: true });
  })
);

// Sylo's release notes for the Sylo app, parsed like the V2 "What's new" page. Not tied to a
// server: anyone signed in (session or app token) may read it, like /account above.
router.get('/changelog', changelogHandler());

// The "add a server" links, one per platform Sylo runs on.
router.get('/invites', (req, res) => {
  res.json({ invites: botInviteUrls() });
});

// The SPA is served as static files (no EJS), so it has no <meta name="csrf-token"> to read —
// this hands it the per-session token the shared `csrf` middleware already put on
// req.session.csrf, for the x-csrf-token header on state-changing calls.
router.get('/csrf', (req, res) => {
  res.json({ token: req.session?.csrf ?? null });
});

// The setting limits of every module (max lengths, ranges, item counts), so the forms do not
// carry their own copies. Static for the life of the process: the body and its ETag are built
// once, and the browser may reuse it for a few minutes. Express answers 304 on a matching ETag.
const LIMITS_BODY = JSON.stringify(MODULE_LIMITS);
const LIMITS_ETAG = `"${createHash('sha256').update(LIMITS_BODY).digest('base64url').slice(0, 22)}"`;
router.get('/modules/limits', (req, res) => {
  res.set({ ETag: LIMITS_ETAG, 'Cache-Control': 'private, max-age=300' });
  res.type('json').send(LIMITS_BODY);
});

// Looks the server up for every /guilds/:guildId route and answers a JSON 404 when the bot
// does not have it.
function loadGuildJson(req, res, next) {
  req.guild = getGuild(req);
  if (!req.guild) return res.status(404).json({ error: 'Unknown or unavailable server' });
  next();
}
// Tickets go before the access guard: members with a configured staff role may use
// them without other dashboard access (ticketsRouter does its own access check).
// The web shop (/shop/<server>): for the signed-in members of a server, not only admins, so it
// sits before the access guard below and does its own access check (v2ShopMember.js).
// Every /guilds/:guildId route after the guard needs the level src/web/lib/routeAccess.js gives it
// (view, inbox or edit; edit when it gives none), checked by the access router (access.js).
// The operators' update notice and Wise Wren's "Update now" (v2Update.js): operator routes, not per server.
router.use(updateRouter);
// The operators' Servers page (v2Servers.js): list, leave and block.
router.use(serversRouter);
router.use('/shop/:guildId', shopMemberRouter);
// The web form of an application (/apply/<server>/<form>): the same kind of page, the same access rule.
router.use('/apply/:guildId', applyMemberRouter);
router.use('/guilds/:guildId/tickets', ticketsRouter);
// A dashboard save runs inside a capture of the module configs it writes (src/db/auditCapture.js), which is
// what the audit entry it writes keeps as the change: the settings before and after, for the history view.
function captureConfigChanges(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  runWithCapture(next);
}
router.use(
  '/guilds/:guildId',
  requireGuildAccess,
  useMiddleware(loadGuildJson),
  useMiddleware(guardRoleGrants),
  useMiddleware(dropHealthOnWrite),
  useMiddleware(captureConfigChanges)
);
// Appeals review, command limits and the moderation hub (v2Staff.js).
router.use('/guilds/:guildId', staffRouter);
// Audit log, config export and member data (v2GuildData.js).
router.use('/guilds/:guildId', guildDataRouter);
// Import of a configuration export: preview and apply (v2ConfigImport.js).
router.use('/guilds/:guildId', configImportRouter);
// "Duplicate" for reminders, embed messages, reaction-role sets, custom commands and shop items (v2Duplicate.js).
router.use('/guilds/:guildId', duplicateRouter);
// The permission and role-hierarchy health check (v2Health.js).
router.use('/guilds/:guildId', healthRouter);
// Events: settings, create, edit, cancel (v2Events.js).
router.use('/guilds/:guildId', eventsRouter);
// Suggestions: settings, list, decide, delete (v2Suggestions.js).
router.use('/guilds/:guildId', suggestionsRouter);
// Temporary roles: settings, list, member search, add, remove (v2TempRoles.js).
router.use('/guilds/:guildId', tempRolesRouter);
// Quote board: settings, searchable list, remove (v2Quotes.js).
router.use('/guilds/:guildId', quotesRouter);
// Introductions: settings, publish the prompt message (v2Intro.js).
router.use('/guilds/:guildId', introRouter);
// Bridge: links to a channel on the other platform, requests and codes, options (v2Bridge.js).
router.use('/guilds/:guildId', bridgeRouter);
// Economy: settings, members and their ledger, staff changes, reset (v2Economy.js).
router.use('/guilds/:guildId', economyRouter);
// Economy shop: items, a member's inventory, the activity log (v2Shop.js).
router.use('/guilds/:guildId', shopRouter);
// The server's own look on the public member pages: accent colour and background (v2PublicLook.js).
router.use('/guilds/:guildId', publicLookRouter);
// Applications: settings, forms, the panel, submissions, export (v2Applications.js).
router.use('/guilds/:guildId', applicationsRouter);
// Setup wizard: the proposal for the server and applying it (v2Setup.js).
router.use('/guilds/:guildId', setupRouter);
// Mirror to Fluxer: ask, agree, preview, copy, pause and stop (v2Mirror.js).
router.use('/guilds/:guildId', mirrorRouter);
// The command palette's lookup of an inbox item by number (v2Search.js).
router.use('/guilds/:guildId', searchRouter);

// What the new dashboard needs to know about a server's platform: its capabilities (to hide
// what the platform cannot do) and the per-module notes (what behaves differently there).
router.get(
  '/guilds/:guildId/platform',
  asyncHandler(async (req, res) => {
    res.json(platformInfo(req.guild, await guildCommandPrefix(req.guild)));
  })
);

// Custom emojis for the reaction-role emoji picker (custom emojis of the server).
router.get('/guilds/:guildId/emojis', (req, res) => res.json({ custom: guildCustomEmojis(req.guild) }));

router.get(
  '/guilds/:guildId/overview',
  asyncHandler(async (req, res) => {
    // baseContext for the guild/ticket/appeal summary; buildOverview (see
    // src/web/lib/overviewSummary.js) for the category-grouped module cards
    // — reused wholesale rather than re-deriving the same grouping here.
    // The module rows and the two counts are read once and shared.
    const modules = await getGuildModules(req.guild.id);
    const { guild, openTickets, openAppeals } = await baseContext(req.guild, 'overview', modules);
    const [{ groups }, attention] = await Promise.all([
      buildOverview(req.guild, { owner: isOwner(req), modules }),
      buildAttention(req.guild, { owner: isOwner(req), modules, openTickets, openAppeals }),
    ]);
    // `betaPages`: ids of dashboard pages that are not modules but carry the Beta mark (today: "mirror").
    // A module's own mark is `beta` on its card in `groups`.
    res.json({ guild, openTickets, openAppeals, groups, attention, betaPages: BETA_PAGES });
  })
);

// Members of this server by name, for the @ suggestions in the message fields. Only the members Sylo has
// cached are searched (no id is looked up), bots are left out and at most MENTION_SHOWN come back. A
// query needs at least two characters, so one letter does not scan a large member list.
const MENTION_SHOWN = 8;
const MENTION_MIN_QUERY = 2;
const NAMES_MAX_IDS = 20;
const NAMES_MAX_FETCH = 5;
// A scan of the member cache on every pause in typing (the @ suggestions, the member picker, the command
// palette): a person never needs more than a couple a second, a script should not scan all day.
const memberSearchLimit = rateLimit({
  windowMs: 60_000,
  max: 120,
  message: 'Too many searches — wait a moment.',
});
router.get('/guilds/:guildId/members/search', memberSearchLimit, (req, res) => {
  const q = String(req.query.q ?? '')
    .trim()
    .toLowerCase()
    .slice(0, 100);
  const found = [];
  if (q.length >= MENTION_MIN_QUERY) {
    for (const m of req.guild.members.cache.values()) {
      if (m.user?.bot) continue;
      const names = [m.displayName, m.user?.username].map((v) => String(v ?? '').toLowerCase());
      if (names.some((n) => n.includes(q))) found.push(m);
      if (found.length >= MENTION_SHOWN) break;
    }
  }
  res.json({
    members: found.map((m) => ({
      id: m.id,
      name: m.displayName ?? m.user?.username ?? m.id,
      username: m.user?.username ?? '',
    })),
  });
});

// The names of members by id, for the mentions saved in a message (a saved <@id> shows as a name after a
// reload). Cached members first; a few unknown ids are fetched, and an id that cannot be found is left
// out, so the page shows "@member" for it.
router.get(
  '/guilds/:guildId/members/names',
  asyncHandler(async (req, res) => {
    const ids = [
      ...new Set(
        String(req.query.ids ?? '')
          .split(',')
          .filter((id) => /^\d{17,20}$/.test(id))
      ),
    ].slice(0, NAMES_MAX_IDS);
    const names = {};
    let fetches = 0;
    for (const id of ids) {
      let m = req.guild.members.cache.get(id);
      if (!m && fetches < NAMES_MAX_FETCH) {
        fetches += 1;
        m = await req.guild.members.fetch(id).catch(() => null);
      }
      const name = m ? (m.displayName ?? m.user?.username) : null;
      if (name) names[id] = name;
    }
    res.json({ names });
  })
);

// Bulk enable/disable from the overview page's "select mode" — mirrors
// guilds.js's own /modules/bulk route (same per-module side effects as a
// single toggle, just looped). Registered before the `:moduleId` route
// below so "bulk" isn't read as a module id.
router.post(
  '/guilds/:guildId/modules/bulk',
  asyncHandler(async (req, res) => {
    const ids = [
      ...new Set(
        (Array.isArray(req.body.ids) ? req.body.ids : []).filter(
          (id) =>
            getModule(id) &&
            (!getModule(id).ownerOnly || isOwner(req)) &&
            moduleOnPlatform(getModule(id), platformOfGuild(req.guild))
        )
      ),
    ];
    const enabled = Boolean(req.body.enabled);
    // The live role is never switched on without the intents it needs (it would see nobody streaming).
    if (enabled && ids.includes('live-role') && liveRoleBlocked(req.guild))
      ids.splice(ids.indexOf('live-role'), 1);
    // Switching modules on brings back what their settings hand out: if the person may not do that for one of
    // them, none is switched on (a half-applied bulk change would be shown wrongly by the page).
    if (enabled) await checkSwitchOn(req.guild.id, ids);
    for (const id of ids) {
      const wasLiveRole = id === 'live-role' ? await getGuildModule(req.guild.id, id) : null;
      await setGuildModule(req.guild.id, id, { enabled });
      if (wasLiveRole) liveRoleSwitched(req.guild, wasLiveRole);
      if (id === 'introductions' && !enabled) cancelIntroductionSessions(req.guild.id);
      if (id === 'applications' && !enabled) cancelApplicationSessions(req.guild.id);
      if (id === 'events') {
        refreshPagePosts(req.guild.id).catch((err) =>
          log.warn('events', 'could not update the event posts after a bulk toggle:', err.message)
        );
      }
      if (id === 'custom-commands') {
        syncGuildCustomCommands(req.guild).catch((err) =>
          log.error('custom-commands', 'sync after bulk toggle failed:', err.message)
        );
      }
      if (id === 'invite-tracker' && enabled) {
        primeInviteCache(req.guild).catch((err) =>
          log.error('invite-tracker', 'cache prime after bulk enable failed:', err.message)
        );
      }
      if (id === 'automod') {
        const cfg = normaliseAutomodConfig((await getGuildModule(req.guild.id, 'automod')).config);
        const target = enabled ? cfg : { ...cfg, native: { ...cfg.native, enabled: false } };
        syncGuildAutomod(req.guild, target).catch((err) =>
          log.error('automod', 'native sync after bulk toggle failed:', err.message)
        );
      }
    }
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:bulk',
      detail: `${enabled ? 'enabled' : 'disabled'} ${ids.length} module(s)`,
    });
    res.json({ ok: true, count: ids.length, enabled });
  })
);

/** Whether the live role is missing an intent it needs on this server (Discord only; Fluxer is refused anyway). */
function liveRoleBlocked(guild) {
  return platformOfGuild(guild) === 'discord' && missingIntents(getModule('live-role')).length > 0;
}

/**
 * The live role after its switch moved (see afterLiveRoleChange): switched off, Sylo takes the role off
 * everyone; switched on, it goes to whoever is streaming now. In the background: the switch answers at once.
 */
function liveRoleSwitched(guild, before) {
  afterLiveRoleChange(guild, { prevConfig: before?.config, prevEnabled: Boolean(before?.enabled) }).catch(
    (err) => log.warn('live-role', 'the work after the switch failed:', err.message)
  );
}

// Toggle a module on/off. Per-module side effects on enable/disable: re-sync custom commands,
// prime the invite-tracker cache, push/tear down automod's native Discord AutoMod rules.
router.post(
  '/guilds/:guildId/modules/:moduleId',
  asyncHandler(async (req, res) => {
    const mod = getModule(req.params.moduleId);
    if (!mod) return res.status(404).json({ error: 'Unknown module' });
    const enabled = Boolean(req.body?.enabled);
    // A module this platform cannot run is never switched on (switching it off is always allowed).
    if (enabled && !moduleOnPlatform(mod, platformOfGuild(req.guild))) {
      return res.status(400).json({ error: `${mod.name} is not available on this platform.` });
    }
    if (enabled && mod.id === 'live-role' && liveRoleBlocked(req.guild)) {
      return res.status(400).json({
        error:
          'The live role needs the Presence and Server Members intents, which this Sylo does not request.',
      });
    }
    const wasLiveRole = mod.id === 'live-role' ? await getGuildModule(req.guild.id, mod.id) : null;
    await setGuildModule(req.guild.id, mod.id, { enabled });
    if (wasLiveRole) liveRoleSwitched(req.guild, wasLiveRole);
    // Members in the middle of the questions are told it stopped.
    if (mod.id === 'introductions' && !enabled) cancelIntroductionSessions(req.guild.id);
    if (mod.id === 'applications' && !enabled) cancelApplicationSessions(req.guild.id);
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: `module:${mod.id}`,
      detail: enabled ? 'enabled' : 'disabled',
    });
    if (mod.id === 'events') {
      // With the event pages on, the posts carry a link that only works while the module is on.
      refreshPagePosts(req.guild.id).catch((err) =>
        log.warn('events', 'could not update the event posts after a toggle:', err.message)
      );
    }
    if (mod.id === 'custom-commands') {
      syncGuildCustomCommands(req.guild).catch((err) =>
        log.error('custom-commands', 'sync after toggle failed:', err.message)
      );
    }
    if (mod.id === 'invite-tracker' && enabled) {
      primeInviteCache(req.guild).catch((err) =>
        log.error('invite-tracker', 'cache prime after enable failed:', err.message)
      );
    }
    if (mod.id === 'automod') {
      const cfg = normaliseAutomodConfig((await getGuildModule(req.guild.id, 'automod')).config);
      const target = enabled ? cfg : { ...cfg, native: { ...cfg.native, enabled: false } };
      syncGuildAutomod(req.guild, target).catch((err) =>
        log.error('automod', 'native sync after toggle failed:', err.message)
      );
    }
    res.json({ enabled });
  })
);

// "Send test message" — mirrors guilds.js's POST /m/:moduleId/test: posts one
// representative message to the module's configured channel (from the SAVED
// config). Owner-only modules are already refused by ownerOnlyModules
// (server.js), before this router. Reminders has its own draft-based
// /modules/reminders/test route further down, so it is passed through.
router.post(
  '/guilds/:guildId/modules/:moduleId/test',
  // Reminders passes through to its own route, which counts it.
  limitWhen((req) => req.params.moduleId !== 'reminders', platformActionLimit),
  asyncHandler(async (req, res, next) => {
    const id = req.params.moduleId;
    if (id === 'reminders') return next();
    if (!TESTABLE.has(id)) return res.status(400).json({ error: 'This module has no test message.' });
    res.json(await sendModuleTest(req.guild, id));
  })
);

// --- Per-module config ------------------------------------------------------
// One GET+POST pair per module with a form (see web-v2/src/moduleForms/). There's no way to
// generalise that across modules (every module's config shape and field names are different),
// so each gets its own small pair here, as the Leaderboard/Settings/Personalizer/Health pages do.

router.get(
  '/guilds/:guildId/modules/afk/config',
  asyncHandler(async (req, res) => {
    const { config } = await getGuildModule(req.guild.id, 'afk');
    res.json({
      config: {
        setNickname: config.setNickname !== false,
        mentionReply: config.mentionReply !== false,
        ignoreChannels: Array.isArray(config.ignoreChannels) ? config.ignoreChannels : [],
      },
      channels: guildTextChannels(req.guild),
    });
  })
);

router.post(
  '/guilds/:guildId/modules/afk/config',
  asyncHandler(async (req, res) => {
    const config = normaliseAfkConfig(req.body);
    await setGuildModule(req.guild.id, 'afk', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:afk',
      detail: 'settings saved',
    });
    res.json({ config });
  })
);

router.get(
  '/guilds/:guildId/modules/welcome/config',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const { config: cfg } = await getGuildModule(guild.id, 'welcome');
    const rolesModule = await getGuildModule(guild.id, 'roles');
    const picked = Array.isArray(rolesModule.config.autoroles) ? rolesModule.config.autoroles : [];
    const verification = await getGuildModule(guild.id, 'verification');

    // Same explicit-flag-with-old-config-fallback as welcome.ejs (the toggle-
    // reverts-on-save bug fixed for issue #197) — never infer "on" from
    // content for a config that has an explicit flag already.
    const joinEnabled =
      cfg.joinEnabled !== undefined
        ? Boolean(cfg.joinEnabled)
        : Boolean(cfg.joinChannel && String(cfg.joinMessage || '').trim());
    const dmEnabled =
      cfg.dmEnabled !== undefined ? Boolean(cfg.dmEnabled) : Boolean(String(cfg.dmMessage || '').trim());
    const leaveEnabled =
      cfg.leaveEnabled !== undefined
        ? Boolean(cfg.leaveEnabled)
        : Boolean(cfg.leaveChannel && String(cfg.leaveMessage || '').trim());
    const autoroleEnabled =
      cfg.autoroleEnabled !== undefined ? Boolean(cfg.autoroleEnabled) : picked.length > 0;

    const { trigger, roleIds } = welcomeTrigger(cfg);
    const triggerRoleIds = validTriggerRoleIds(guild, roleIds);

    res.json({
      config: {
        trigger,
        triggerRoleIds,
        joinEnabled,
        joinChannel: cfg.joinChannel || '',
        joinMessage: cfg.joinMessage || '',
        useEmbed: Boolean(cfg.useEmbed),
        card: Boolean(cfg.card),
        cardBackground: cfg.cardBackground || '',
        dmEnabled,
        dmMessage: cfg.dmMessage || '',
        leaveEnabled,
        leaveChannel: cfg.leaveChannel || '',
        leaveMessage: cfg.leaveMessage || '',
        autoroleEnabled,
        autoroles: picked,
      },
      channels: guildTextChannels(guild),
      roles: assignableRoles(guild),
      verificationEnabled: verification.enabled,
      // 'button' or 'captcha' (captcha only counts when the captcha keys are set), for the verify row.
      verificationMode: effectiveVerifyMode(verification.config),
      placeholders: WELCOME_PLACEHOLDERS,
    });
  })
);

router.post(
  '/guilds/:guildId/modules/welcome/config',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    // A client that does not know the "when to welcome" fields (the Sylo app) leaves them out: that keeps
    // what is saved, instead of switching the server back to welcoming on join.
    const prev = (await getGuildModule(guild.id, 'welcome')).config;
    const body = { ...req.body };
    if (body.trigger === undefined) body.trigger = prev.trigger;
    if (body.triggerRoleIds === undefined) body.triggerRoleIds = prev.triggerRoleIds;
    // The time each trigger role started counting is the server's to set, from what was stored before.
    const config = normaliseWelcomeConfig(body, guild, { prev });
    const newRoles = config.autoroleEnabled ? normaliseAutoroles(req.body.autoroles) : [];
    const rolesMod = await getGuildModule(guild.id, 'roles');
    await setGuildModule(guild.id, 'roles', {
      enabled: rolesMod.enabled || newRoles.length > 0,
      config: { ...rolesMod.config, autoroles: newRoles },
    });
    await setGuildModule(guild.id, 'welcome', { config });
    await recordAudit(guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:welcome',
      detail: 'settings saved',
    });
    // Saved either way, but a "when a member gets a role" welcome with no usable role never fires.
    const warning =
      config.trigger === 'role' && config.triggerRoleIds.length === 0
        ? 'No usable role is picked, so no welcome is sent until you pick one.'
        : undefined;
    res.json({ config: { ...config, autoroles: newRoles }, ...(warning ? { warning } : {}) });
  })
);

// A PNG of the welcome image with a sample member and the saved background .
router.get(
  '/guilds/:guildId/modules/welcome/card-preview',
  asyncHandler((req, res) => sendWelcomeCardPreview(req.guild, res))
);

router.get(
  '/guilds/:guildId/modules/birthdays/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'birthdays');
    res.json({
      config: normaliseBirthdaysConfig(cfg),
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
    });
  })
);

router.post(
  '/guilds/:guildId/modules/birthdays/config',
  asyncHandler(async (req, res) => {
    const config = normaliseBirthdaysConfig(req.body);
    await setGuildModule(req.guild.id, 'birthdays', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:birthdays',
      detail: 'settings saved',
    });
    res.json({ config });
  })
);

router.get(
  '/guilds/:guildId/modules/verification/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'verification');
    res.json({
      config: normaliseVerificationConfig(cfg),
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
      modes: VERIFY_MODES,
      turnstileEnabled: config.turnstileEnabled,
    });
  })
);

router.post(
  '/guilds/:guildId/modules/verification/config',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const prev = (await getGuildModule(guild.id, 'verification')).config;
    const cfg = normaliseVerificationConfig({
      mode: req.body.mode,
      verifiedRoleId: req.body.verifiedRoleId,
      channelId: req.body.channelId,
      messageId: prev.messageId, // bot-managed, not form-editable
      // Where that message is: the channel it was posted in, which the form may be changing now.
      messageChannelId: prev.messageChannelId || (prev.messageId ? prev.channelId : ''),
      title: req.body.title,
      message: req.body.message,
      successMessage: req.body.successMessage,
      logChannelId: req.body.logChannelId,
      kickAfterMinutes: req.body.kickAfterMinutes,
    });
    await setGuildModule(guild.id, 'verification', { config: cfg });
    await recordAudit(guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:verification',
      detail: 'settings saved',
    });
    ensureVerifyMessage(guild).catch((err) =>
      log.error('verification', 'ensure message after save failed:', err.message)
    );
    res.json({ config: cfg });
  })
);

router.get(
  '/guilds/:guildId/modules/honeypot/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'honeypot');
    res.json({
      config: normaliseHoneypotConfig(cfg),
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
      actions: HONEYPOT_ACTIONS,
      catches: (await recentHoneypotCatches(req.guild.id, 25)).map((c) => ({
        userTag: c.user_tag,
        kind: c.kind,
        channelName: req.guild.channels.cache.get(c.channel_id)?.name ?? 'deleted channel',
        action: c.action,
        ago: timeAgo(c.created_at),
      })),
    });
  })
);

router.post(
  '/guilds/:guildId/modules/honeypot/config',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    // messageId and triggerCount are bot-managed — never trust whatever the
    // client echoes back, re-derive both server-side by channelId.
    const prev = (await getGuildModule(guild.id, 'honeypot')).config;
    const prevMsgByChannel = new Map((prev.messages ?? []).map((m) => [m.channelId, m]));
    const prevChanByChannel = new Map((prev.channels ?? []).map((c) => [c.channelId, c]));
    const rawChannels = Array.isArray(req.body.channels) ? req.body.channels : [];
    const rawMessages = Array.isArray(req.body.messages) ? req.body.messages : [];
    const config = normaliseHoneypotConfig({
      exemptRoles: req.body.exemptRoles,
      channels: rawChannels.map((c) => ({
        ...c,
        triggerCount: prevChanByChannel.get(c.channelId)?.triggerCount ?? 0,
      })),
      messages: rawMessages.map((m) => ({
        ...m,
        messageId: prevMsgByChannel.get(m.channelId)?.messageId ?? '',
        triggerCount: prevMsgByChannel.get(m.channelId)?.triggerCount ?? 0,
      })),
    });
    await setGuildModule(guild.id, 'honeypot', { config });
    await recordAudit(guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:honeypot',
      detail: 'settings saved',
    });
    ensureHoneypotMessages(guild, config).catch((err) =>
      log.error('honeypot', 'ensure message after save failed:', err.message)
    );
    res.json({ config });
  })
);

router.get(
  '/guilds/:guildId/modules/free-games/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'free-games');
    res.json({
      config: {
        channelId: cfg.channelId || '',
        roleId: cfg.roleId || '',
      },
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
    });
  })
);

router.post(
  '/guilds/:guildId/modules/free-games/config',
  asyncHandler(async (req, res) => {
    const config = {
      channelId: /^\d{17,20}$/.test(req.body.channelId ?? '') ? req.body.channelId : '',
      roleId: /^\d{17,20}$/.test(req.body.roleId ?? '') ? req.body.roleId : '',
    };
    await setGuildModule(req.guild.id, 'free-games', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:free-games',
      detail: 'settings saved',
    });
    res.json({ config });
  })
);

router.get(
  '/guilds/:guildId/modules/counting/config',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const { config: cfg } = await getGuildModule(guild.id, 'counting');
    const state = await getCounting(guild.id);
    const penalties = await listCountingPenalties(guild.id);
    // The member cache only holds members seen since the last restart: look further, the id is the last resort.
    const people = await resolveProfiles(
      guild,
      penalties.map((p) => p.user_id)
    );
    res.json({
      config: {
        channelId: cfg.channelId || '',
        react: cfg.react !== false,
        allowSameUser: Boolean(cfg.allowSameUser),
        resetOnFail: cfg.resetOnFail !== false,
        penaltyRoleId: cfg.penaltyRoleId || '',
        penaltyMinutes: cfg.penaltyMinutes || 15,
      },
      channels: guildTextChannels(guild),
      roles: assignableRoles(guild),
      state: {
        current: state.current,
        record: state.record,
        lastUserId: state.last_user_id,
      },
      penalties: penalties.map((p) => ({
        userId: p.user_id,
        label: nameIn(people, p.user_id),
        roleName: guild.roles.cache.get(p.role_id)?.name ?? p.role_id,
        restoreAt: Number(p.restore_at),
      })),
    });
  })
);

router.post(
  '/guilds/:guildId/modules/counting/config',
  asyncHandler(async (req, res) => {
    const config = normaliseCountingConfig(req.body);
    await setGuildModule(req.guild.id, 'counting', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:counting',
      detail: 'settings saved',
    });
    res.json({ config });
  })
);

router.post(
  '/guilds/:guildId/modules/counting/count',
  asyncHandler(async (req, res) => {
    if (req.body.reset === true) {
      await resetCount(req.guild.id);
      await recordAudit(req.guild.id, {
        actor: moderatorDisplayName(req),
        action: 'counting:reset',
        detail: 'count set to 0',
      });
      return res.json({ state: await getCounting(req.guild.id) });
    }
    const n = validCount(req.body.current);
    if (n === null) {
      return res.status(400).json({ error: 'Invalid count' });
    }
    await setCount(req.guild.id, n);
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'counting:set',
      detail: `count = ${n}`,
    });
    res.json({ state: await getCounting(req.guild.id) });
  })
);

router.post(
  '/guilds/:guildId/modules/counting/penalty/release',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const userId = String(req.body.userId ?? '');
    if (!/^\d{17,20}$/.test(userId)) return res.status(400).json({ error: 'Invalid user' });

    // The role stored with the penalty, and only for someone who is benched.
    if (!(await releaseCountingPenalty(guild, userId))) {
      return res.status(404).json({ error: 'That member is not benched.' });
    }
    await recordAudit(guild.id, {
      actor: moderatorDisplayName(req),
      action: 'counting:unbench',
      detail: `released ${userId}`,
    });
    res.json({ ok: true });
  })
);

router.get(
  '/guilds/:guildId/modules/auto-react/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'auto-react');
    res.json({
      config: normaliseAutoReact(cfg),
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
      modes: AUTO_REACT_MODES,
      roleActions: AUTO_REACT_ROLE_ACTIONS,
    });
  })
);

router.post(
  '/guilds/:guildId/modules/auto-react/config',
  asyncHandler(async (req, res) => {
    // The form sends a raw "target users" string per rule (IDs/@mentions,
    // space/comma separated) — split it into
    // ids here rather than pushing that parsing into the React form.
    const rules = Array.isArray(req.body.rules) ? req.body.rules : [];
    const config = normaliseAutoReact({
      cooldownSeconds: req.body.cooldownSeconds,
      logChannelId: req.body.logChannelId,
      rules: rules.map((r) => ({
        targetUsers: String(r.targetUsersText ?? '')
          .split(/[\s,]+/)
          .map((s) => parseUserId(s))
          .filter(Boolean),
        targetRoles: r.targetRoleId ? [r.targetRoleId] : [],
        emojis: r.emojis,
        mode: r.mode,
        chance: r.chance,
        roleId: r.roleId,
        roleAction: r.roleAction,
        channelId: r.channelId,
      })),
    });
    await setGuildModule(req.guild.id, 'auto-react', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:auto-react',
      detail: 'settings saved',
    });
    res.json({ config });
  })
);

router.get(
  '/guilds/:guildId/modules/moderation/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'moderation');
    res.json({
      config: {
        dmOnPunish: cfg.dmOnPunish !== false,
        warnThresholds: normaliseThresholds(cfg.warnThresholds),
        infractionRetentionDays: Number(cfg.infractionRetentionDays) || 0,
      },
      thresholdActions: THRESHOLD_ACTIONS,
    });
  })
);

router.post(
  '/guilds/:guildId/modules/moderation/config',
  asyncHandler(async (req, res) => {
    const config = normaliseModerationConfig(req.body);
    await setGuildModule(req.guild.id, 'moderation', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:moderation',
      detail: 'settings saved',
    });
    res.json({ config });
  })
);

router.get(
  '/guilds/:guildId/modules/automod/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'automod');
    const settings = await getGuildSettings(req.guild.id);
    res.json({
      config: normaliseAutomodConfig(cfg),
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
      automodRules: AUTOMOD_RULES,
      automodActions: AUTOMOD_ACTIONS,
      nativeMappable: NATIVE_MAPPABLE,
      presetKeys: PRESET_KEYS,
      modlogChannelId: settings?.modlog_channel_id || '',
      // Native AutoMod rules exist on Discord only; the Sylo app hides that section elsewhere.
      nativeAutomod: Boolean(platformInfo(req.guild).capabilities.nativeAutomod),
    });
  })
);

// Immunity roles: members with one of these are never touched by auto-moderation
// or the warning auto-actions. Patches only automod's exemptRoles.
router.post(
  '/guilds/:guildId/modules/automod/immunity',
  asyncHandler(async (req, res) => {
    const prev = (await getGuildModule(req.guild.id, 'automod')).config;
    const exemptRoles = (Array.isArray(req.body.exemptRoles) ? req.body.exemptRoles : []).filter((r) =>
      /^\d{17,20}$/.test(r)
    );
    const config = normaliseAutomodConfig({ ...prev, exemptRoles });
    await setGuildModule(req.guild.id, 'automod', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:automod',
      detail: `immunity roles (${config.exemptRoles.length})`,
    });
    res.json({ exemptRoles: config.exemptRoles });
  })
);

router.post(
  '/guilds/:guildId/modules/automod/config',
  asyncHandler(async (req, res) => {
    // The web form saves the immunity roles with the rest of the page through `immunityRoles`
    // (absent = keep what is stored, [] = clear). `exemptRoles` in this body is ignored on purpose:
    // the Sylo app sends its stale copy of that list back on every save and would overwrite
    // changes made in the web dashboard.
    const prev = (await getGuildModule(req.guild.id, 'automod')).config;
    const config = normaliseAutomodConfig({
      deleteMessage: true,
      timeoutMinutes: req.body.timeoutMinutes,
      exemptChannels: req.body.exemptChannels,
      exemptRoles: Array.isArray(req.body.immunityRoles) ? req.body.immunityRoles : (prev.exemptRoles ?? []),
      native: req.body.native,
      rules: req.body.rules,
    });
    await setGuildModule(req.guild.id, 'automod', { config });

    let nativeNote = '';
    let nativeWarned = false;
    const r = await syncGuildAutomod(req.guild, config);
    if (r.skipped === 'missing-permission') {
      nativeNote = 'native rules skipped: Sylo needs the Manage Server permission';
      nativeWarned = true;
    } else if (r.skipped === 'fetch-failed' || r.errors.length) {
      nativeNote = 'some native rules could not be updated';
      nativeWarned = true;
    } else if (r.created || r.edited || r.removed) {
      nativeNote = `native rules +${r.created} ~${r.edited} -${r.removed}`;
    }

    const before = prev.exemptRoles ?? [];
    const immunityChanged =
      before.length !== config.exemptRoles.length || before.some((id, i) => id !== config.exemptRoles[i]);
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:automod',
      detail: immunityChanged
        ? `settings saved, immunity roles (${config.exemptRoles.length})`
        : 'settings saved',
    });
    res.json({ config, nativeNote, nativeWarned });
  })
);

router.get(
  '/guilds/:guildId/modules/sticky/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'sticky');
    res.json({
      config: { stickies: Array.isArray(cfg.stickies) ? cfg.stickies : [] },
      channels: guildTextChannels(req.guild),
    });
  })
);

router.post(
  '/guilds/:guildId/modules/sticky/config',
  asyncHandler(async (req, res) => {
    // lastMessageId is bot-managed (the currently-posted sticky message per
    // channel) — carried over from the previous config by channelId, rather than letting the
    // form touch it.
    const prev = (await getGuildModule(req.guild.id, 'sticky')).config;
    const config = normaliseStickyConfig({ stickies: req.body.stickies }, prev);
    await setGuildModule(req.guild.id, 'sticky', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:sticky',
      detail: 'settings saved',
    });
    res.json({ config });
  })
);

router.get(
  '/guilds/:guildId/modules/auto-threads/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'auto-threads');
    res.json({
      config: normaliseAutoThreadsConfig(cfg),
      // Text and announcement channels only: a forum already makes a thread for every post.
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
    });
  })
);

router.post(
  '/guilds/:guildId/modules/auto-threads/config',
  asyncHandler(async (req, res) => {
    const allowed = new Set(guildTextChannels(req.guild).map((c) => c.id));
    const config = normaliseAutoThreadsConfig({ rules: req.body?.rules });
    // A rule for a channel that is not a text or announcement channel of this server (a forum, a
    // voice channel, one that was deleted) could never work: leave it out.
    config.rules = config.rules.filter((r) => allowed.has(r.channelId));
    await setGuildModule(req.guild.id, 'auto-threads', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:auto-threads',
      detail: 'settings saved',
    });
    res.json({ config });
  })
);

router.get(
  '/guilds/:guildId/modules/server-stats/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'server-stats');
    res.json({
      config: normaliseServerStats(cfg),
      voiceChannels: guildVoiceChannels(req.guild),
      // "Online members" needs presence, which Fluxer does not send: it is not offered there.
      statTypes: statTypesFor(req.guild),
    });
  })
);

router.post(
  '/guilds/:guildId/modules/server-stats/config',
  asyncHandler(async (req, res) => {
    const config = normaliseServerStats({
      refreshMinutes: req.body.refreshMinutes,
      channels: req.body.channels,
    });
    await setGuildModule(req.guild.id, 'server-stats', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:server-stats',
      detail: 'settings saved',
    });
    res.json({ config });
  })
);

/** The live role as the settings page shows it: its name, or that it was deleted. */
function liveRoleView(guild, cfg) {
  if (!cfg.roleId) return null;
  const role = guild.roles.cache.get(cfg.roleId);
  return role
    ? { id: role.id, name: role.name, deleted: false }
    : { id: cfg.roleId, name: '', deleted: true };
}

const liveRolePage = (guild, cfg) => ({
  config: cfg,
  role: liveRoleView(guild, cfg),
  channels: guildTextChannels(guild),
  roles: assignableRoles(guild),
  // Fluxer sends no presence: the page says so instead of offering settings that do nothing.
  available: moduleOnPlatform(getModule('live-role'), platformOfGuild(guild)),
  missingIntents: platformOfGuild(guild) === 'discord' ? missingIntents(getModule('live-role')) : [],
});

router.get(
  '/guilds/:guildId/modules/live-role/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'live-role');
    res.json(liveRolePage(req.guild, normaliseLiveRoleConfig(cfg)));
  })
);

// The role is one Sylo creates (see modules/liveRole.js): a form can keep it or clear it, never name another.
router.post(
  '/guilds/:guildId/modules/live-role/config',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    if (!moduleOnPlatform(getModule('live-role'), platformOfGuild(guild))) {
      return res.status(400).json({ error: 'Live role is not available on this platform.' });
    }
    const before = await getGuildModule(guild.id, 'live-role');
    const { config, droppedRole } = liveRoleInput(req.body, before.config);
    if (droppedRole) {
      return res
        .status(400)
        .json({ error: 'Create the live role with the button: Sylo only uses a role it made.' });
    }
    if (config.requiredRoleId && !guild.roles.cache.get(config.requiredRoleId)) config.requiredRoleId = '';
    if (
      config.announceChannelId &&
      !guildTextChannels(guild).some((c) => c.id === config.announceChannelId)
    ) {
      config.announceChannelId = '';
    }
    await setGuildModule(guild.id, 'live-role', { config });
    await recordAudit(guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:live-role',
      detail: 'settings saved',
    });
    afterLiveRoleChange(guild, { prevConfig: before.config, prevEnabled: before.enabled }).catch((err) =>
      log.warn('live-role', 'the work after saving failed:', err.message)
    );
    res.json(liveRolePage(guild, config));
  })
);

// "Create live role": Sylo makes a plain role at the bottom of the role list and uses it from now on. An earlier
// live role is deleted when nobody has it; otherwise it comes off everyone and the admin is told to delete it.
router.post(
  '/guilds/:guildId/modules/live-role/create-role',
  platformActionLimit,
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    if (!moduleOnPlatform(getModule('live-role'), platformOfGuild(guild))) {
      return res.status(400).json({ error: 'Live role is not available on this platform.' });
    }
    const before = await getGuildModule(guild.id, 'live-role');
    const prev = normaliseLiveRoleConfig(before.config);
    const made = await createLiveRole(guild);
    if (made.error) return res.status(400).json({ error: made.error });
    // Only the new role counts as Sylo's from now on: an old one can never be picked again (it may be repurposed).
    const config = normaliseLiveRoleConfig({
      ...prev,
      roleId: made.role.id,
      createdRoleIds: [made.role.id],
      paused: '',
    });
    try {
      // The rank rule of the dashboard applies (roleGrants.js): the person may only set up a role below their own.
      await setGuildModule(guild.id, 'live-role', { config });
    } catch (err) {
      await made.role.delete('The live role could not be saved').catch(() => {});
      throw err;
    }
    await recordAudit(guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:live-role',
      detail: `created the live role @${made.role.name}`,
    });
    // The role it replaces: deleted when nobody has it, otherwise kept with a note (and taken off everyone below).
    const retired = prev.roleId ? await retireLiveRole(guild, prev.roleId) : { note: '' };
    afterLiveRoleChange(guild, { prevConfig: before.config, prevEnabled: before.enabled }).catch((err) =>
      log.warn('live-role', 'the work after creating the role failed:', err.message)
    );
    res.json({ ...liveRolePage(guild, config), note: retired.note });
  })
);

router.get(
  '/guilds/:guildId/modules/autoresponder/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'autoresponder');
    res.json({
      config: normaliseAutoresponder(cfg),
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
      matchModes: AR_MATCH_MODES,
      placeholders: AR_PLACEHOLDERS,
    });
  })
);

router.post(
  '/guilds/:guildId/modules/autoresponder/config',
  asyncHandler(async (req, res) => {
    // embedColor isn't exposed on this form, so normaliseAutoresponder's default applies on
    // every save.
    const config = normaliseAutoresponder({
      cooldownSeconds: req.body.cooldownSeconds,
      ignoreChannels: req.body.ignoreChannels,
      ignoreRoles: req.body.ignoreRoles,
      responders: req.body.responders,
    });
    await setGuildModule(req.guild.id, 'autoresponder', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:autoresponder',
      detail: 'settings saved',
    });
    res.json({ config });
  })
);

async function inviteBoard(guild) {
  const rows = await topInviters(guild.id, 15);
  const tags = await resolveUserTags(
    guild.client,
    rows.map((r) => r.user_id)
  );
  return {
    total: await inviterCount(guild.id),
    canReadInvites: Boolean(guild.members.me?.permissions.has(PermissionFlagsBits.ManageGuild)),
    rows: rows.map((r, i) => ({
      rank: i + 1,
      userId: r.user_id,
      name: tags.get(r.user_id) ?? r.user_id,
      net: r.net,
      regular: r.regular,
      leaves: r.leaves,
      bonus: r.bonus,
    })),
  };
}

router.get(
  '/guilds/:guildId/modules/invite-tracker/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'invite-tracker');
    res.json({
      config: normaliseInviteTrackerConfig(cfg),
      channels: guildTextChannels(req.guild),
      board: await inviteBoard(req.guild),
    });
  })
);

router.post(
  '/guilds/:guildId/modules/invite-tracker/config',
  asyncHandler(async (req, res) => {
    const config = normaliseInviteTrackerConfig({
      joinLogChannelId: req.body.joinLogChannelId,
      graceHours: req.body.graceHours,
    });
    await setGuildModule(req.guild.id, 'invite-tracker', { config });
    primeInviteCache(req.guild).catch((err) =>
      log.error('invite-tracker', 'cache prime after save failed:', err.message)
    );
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:invite-tracker',
      detail: 'settings saved',
    });
    res.json({ config });
  })
);

router.post(
  '/guilds/:guildId/modules/invite-tracker/bonus',
  asyncHandler(async (req, res) => {
    const userId = parseUserId(req.body.userId);
    const bonus = Number(req.body.bonus);
    if (!userId || !Number.isInteger(bonus) || bonus < -100000 || bonus > 100000) {
      return res.status(400).json({ error: 'Invalid member id or bonus value.' });
    }
    await setBonus(req.guild.id, userId, bonus);
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:invite-tracker',
      detail: `${userId} bonus → ${bonus}`,
    });
    res.json({ board: await inviteBoard(req.guild) });
  })
);

router.get(
  '/guilds/:guildId/modules/apple-connect/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'apple-connect');
    res.json({
      config: normaliseAppleConfig(cfg),
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
      appleEnabled: config.appleEnabled,
    });
  })
);

router.post(
  '/guilds/:guildId/modules/apple-connect/config',
  asyncHandler(async (req, res) => {
    const cfg = normaliseAppleConfig(req.body ?? {});
    await setGuildModule(req.guild.id, 'apple-connect', { config: cfg });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:apple-connect',
      detail: 'settings saved',
    });
    res.json({ config: cfg });
  })
);

router.get(
  '/guilds/:guildId/modules/twitch-alerts/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'twitch-alerts');
    res.json({
      config: normaliseTwitchConfig(cfg),
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
      twitchEnabled: config.twitchEnabled,
      defaultMessage: TWITCH_DEFAULT_MSG,
    });
  })
);

router.post(
  '/guilds/:guildId/modules/twitch-alerts/config',
  asyncHandler(async (req, res) => {
    const config = normaliseTwitchConfig({ alerts: req.body.alerts });
    await setGuildModule(req.guild.id, 'twitch-alerts', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:twitch-alerts',
      detail: 'settings saved',
    });
    res.json({ config });
  })
);

// --- Temporary voice (mirrors guilds.js's "Temporary voice hub builder"
// section — hubs live in guild_modules.config as { hubs: [...] }, same
// generic getModuleConfig/saveModuleConfig shape every other array-of-rows
// module here already uses, unlike channel-cleanup/github's own tables.)

router.get(
  '/guilds/:guildId/modules/temp-voice/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'temp-voice');
    res.json({
      config: normaliseTempVoiceConfig(cfg),
      voiceChannels: guildVoiceChannels(req.guild),
      categories: guildCategories(req.guild),
      roles: assignableRoles(req.guild),
    });
  })
);

router.post(
  '/guilds/:guildId/modules/temp-voice/config',
  asyncHandler(async (req, res) => {
    const config = normaliseTempVoiceConfig({ hubs: withRowIds(req.body.hubs) });
    await setGuildModule(req.guild.id, 'temp-voice', { enabled: true, config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:temp-voice',
      detail: 'settings saved',
    });
    res.json({ config });
  })
);

// --- Starboard (mirrors guilds.js's "Starboard board builder" section —
// boards live in guild_modules.config as { boards: [...] }, same generic
// shape as temp-voice.) ------------------------------------------------

/** Custom emoji ids round-trip through the text field as <:emoji:id> so
 * they're editable/copyable — mirrors guilds.js's renderSbBuilder exactly. */
function boardEmojiText(board, guild) {
  return board.emojis
    .map((e) => {
      if (!/^\d+$/.test(e)) return e;
      const ge = guild.emojis.cache.get(e);
      return ge ? ge.toString() : `<:emoji:${e}>`;
    })
    .join(' ');
}

router.get(
  '/guilds/:guildId/modules/starboard/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'starboard');
    const config = normaliseStarboard(cfg);
    res.json({
      config: {
        boards: config.boards.map((b) => ({ ...b, emojiText: boardEmojiText(b, req.guild) })),
      },
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
    });
  })
);

router.post(
  '/guilds/:guildId/modules/starboard/config',
  asyncHandler(async (req, res) => {
    // Never guess from absence: a save with no board list must not read as "remove every board".
    if (!Array.isArray(req.body.boards)) return res.status(400).json({ error: 'boards must be a list' });
    const config = normaliseStarboard({ boards: withRowIds(req.body.boards) });
    const prev = normaliseStarboard((await getGuildModule(req.guild.id, 'starboard')).config);
    await setGuildModule(req.guild.id, 'starboard', { enabled: true, config });
    // A board the person removed takes the record of its starboard posts with it,
    // but only when the form names it in `removedBoardIds`, and never for a board that is
    // still in the saved list. A board that merely went missing from the list (a stale tab) keeps
    // its records.
    const kept = new Set(config.boards.map((b) => b.id));
    const removed = Array.isArray(req.body.removedBoardIds) ? req.body.removedBoardIds : [];
    for (const id of new Set(removed.filter((x) => typeof x === 'string' && x !== ''))) {
      if (!kept.has(id)) await deleteBoardEntries(req.guild.id, id);
    }
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:starboard',
      detail: 'settings saved',
    });
    // Catch up on messages that already clear a just-lowered bar (or a new board's) —
    // queued in the background, one rescan per server at a time.
    for (const board of boardsToRescan(prev.boards, config.boards)) scheduleRescan(req.guild, board);
    res.json({
      config: { boards: config.boards.map((b) => ({ ...b, emojiText: boardEmojiText(b, req.guild) })) },
    });
  })
);

router.get(
  '/guilds/:guildId/modules/kick-alerts/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'kick-alerts');
    res.json({
      config: normaliseKickConfig(cfg),
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
      kickEnabled: config.kickEnabled,
      defaultMessage: KICK_DEFAULT_MSG,
    });
  })
);

router.post(
  '/guilds/:guildId/modules/kick-alerts/config',
  asyncHandler(async (req, res) => {
    const config = normaliseKickConfig({ alerts: req.body.alerts });
    await setGuildModule(req.guild.id, 'kick-alerts', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:kick-alerts',
      detail: 'settings saved',
    });
    res.json({ config });
  })
);

router.get(
  '/guilds/:guildId/modules/youtube-alerts/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'youtube-alerts');
    res.json({
      config: normaliseYoutubeConfig(cfg),
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
      defaultVideoMessage: YT_DEFAULT_VIDEO_MSG,
      defaultLiveMessage: YT_DEFAULT_LIVE_MSG,
    });
  })
);

// A channel is given as a raw @handle/URL the client never resolves itself
// — resolveYtChannel does a live network
// fetch, so this route can be slow; the previously-resolved ytChannelId/name
// are carried forward (same UC_RE re-check) when the input field is
// left blank on an already-resolved row, so re-saving other rows doesn't
// force a re-resolve of ones that didn't change.
router.post(
  '/guilds/:guildId/modules/youtube-alerts/config',
  asyncHandler(async (req, res) => {
    // Each row may mean a youtube.com lookup: cap the rows before looking anything up.
    const rows = (Array.isArray(req.body.alerts) ? req.body.alerts : [])
      .filter((a) => a && (String(a.input ?? '').trim() || a.ytChannelId))
      .slice(0, MAX_YOUTUBE_ALERTS);
    const UC_RE = /^UC[\w-]{20,}$/;
    const alerts = [];
    for (const a of rows) {
      const input = String(a.input ?? '').trim();
      const prevId = a.ytChannelId ?? '';
      const prevName = a.name ?? '';
      if (!input && !prevId) continue;
      let resolved = UC_RE.test(prevId) && !input ? { channelId: prevId, name: prevName } : null;
      if (!resolved) resolved = (await resolveYtChannel(input || prevId)) || null;
      if (!resolved && UC_RE.test(prevId)) resolved = { channelId: prevId, name: prevName };
      if (!resolved) continue;
      const notify = a.notify || 'both';
      alerts.push({
        ytChannelId: resolved.channelId,
        name: resolved.name || prevName || '',
        discordChannelId: a.discordChannelId ?? '',
        roleId: a.roleId ?? '',
        onVideo: notify === 'both' || notify === 'video',
        onLive: notify === 'both' || notify === 'live',
        onEnd: a.onEnd ?? 'delete',
        videoMessage: a.videoMessage ?? '',
        liveMessage: a.liveMessage ?? '',
      });
    }
    const config = normaliseYoutubeConfig({ alerts });
    await setGuildModule(req.guild.id, 'youtube-alerts', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:youtube-alerts',
      detail: 'settings saved',
    });
    // A channel added here is subscribed at the hub, one removed is unsubscribed (a no-op without
    // WebSub). Not awaited: the hub's requests must not slow the save.
    syncYoutubeWebsub().catch((err) => log.warn('youtube-alerts', `WebSub sync after save: ${err.message}`));
    res.json({ config });
  })
);

router.get(
  '/guilds/:guildId/modules/rss/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'rss');
    const config = normaliseRssConfig(cfg);
    res.json({
      // A feed URL can carry a token (src/modules/rss.js): below Edit only its address's origin shows.
      config: requestCan(req, 'edit') ? config : { ...config, feeds: config.feeds.map(maskFeedUrl) },
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
      feedTypes: FEED_TYPES,
      defaultTemplate: RSS_DEFAULT_TPL,
    });
  })
);

router.post(
  '/guilds/:guildId/modules/rss/config',
  asyncHandler(async (req, res) => {
    const prevIds = new Set(
      ((await getGuildModule(req.guild.id, 'rss')).config.feeds ?? []).map((f) => f.id)
    );
    const config = normaliseRssConfig({ feeds: req.body.feeds });
    // Drop dedup state for feeds that were removed, so re-adding the same
    // URL later starts fresh rather than silently swallowing a backlog —
    // same cleanup guilds.js's POST handler does.
    const keptIds = new Set(config.feeds.map((f) => f.id));
    for (const id of prevIds) {
      if (!keptIds.has(id)) await clearScope(req.guild.id, `rss:${id}`);
    }
    await setGuildModule(req.guild.id, 'rss', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:rss',
      detail: 'settings saved',
    });
    res.json({ config });
  })
);

// No POST route — this module has nothing to configure beyond the
// enable/disable toggle every module already gets. Read-only (command docs + the shared lookup
// cache).
router.get(
  '/guilds/:guildId/modules/game-stats/config',
  asyncHandler(async (req, res) => {
    // The cache holds every server's lookups: only operators see them (and the full view).
    res.json({
      operator: isOwner(req),
      recent: (isOwner(req) ? await recentLookups(15) : []).map((r) => ({
        game: r.game,
        title: r.title,
        username: r.username,
        platform: r.platform,
        ago: timeAgo(r.created_at),
      })),
    });
  })
);

router.get(
  '/guilds/:guildId/modules/logging/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'logging');
    res.json({
      config: {
        channel: cfg.channel || '',
        attachDeletedImages: Boolean(cfg.attachDeletedImages),
        events: Object.fromEntries(LOG_EVENTS.map(([key]) => [key, Boolean(cfg.events?.[key])])),
      },
      channels: guildTextChannels(req.guild),
      logEvents: LOG_EVENTS,
    });
  })
);

router.post(
  '/guilds/:guildId/modules/logging/config',
  asyncHandler(async (req, res) => {
    // The iOS app does not send attachDeletedImages: a save from it keeps the stored value.
    const { config: prev } = await getGuildModule(req.guild.id, 'logging');
    const config = normaliseLoggingConfig(req.body, prev);
    await setGuildModule(req.guild.id, 'logging', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:logging',
      detail: 'settings saved',
    });
    res.json({ config });
  })
);

// What the settings page shows of the tickets config: the older fields, and the web tickets settings (with the panels as
// stored: which message each one is is known only here, a client never sends it).
const ticketsConfigView = (cfg, guild) => ({
  greeting: cfg.greeting || '',
  closeMessage: cfg.closeMessage || '',
  notifyChannel: cfg.notifyChannel || '',
  staffRoles: Array.isArray(cfg.staffRoles) ? cfg.staffRoles : [],
  transcriptRetentionDays: Number(cfg.transcriptRetentionDays) || 0,
  showMessageInAlert: Boolean(cfg.showMessageInAlert),
  dmEnabled: cfg.dmEnabled !== false,
  web: normaliseWebConfig(cfg.web, guild),
});

router.get(
  '/guilds/:guildId/modules/tickets/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'tickets');
    res.json({
      config: ticketsConfigView(cfg, req.guild),
      webInfo: await webInfo(req.guild, { editor: requestCan(req, 'edit') }),
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
    });
  })
);

router.post(
  '/guilds/:guildId/modules/tickets/config',
  asyncHandler(async (req, res) => {
    const key = req.guild.id;
    // One at a time with the panel and link changes, and read when its turn comes: what is stored for web tickets (the
    // panels above all) is kept, whatever this body says about it.
    const result = await withTicketsLock(key, async () => {
      const { config: stored } = await getGuildModule(key, 'tickets');
      const was = normaliseWebConfig(stored.web, req.guild);
      const config = normaliseTicketsConfigKeeping(req.body, stored, req.guild);
      // Web tickets need somewhere to put a member's first message: with no category the picker would be empty. So this
      // holds on every save while they are on (removing the last category is refused), and switching on also needs a
      // platform that can run them.
      if (config.web.enabled) {
        const reason =
          (was.enabled ? null : webBlockReason(req.guild)) ??
          (config.web.categories.length
            ? null
            : was.enabled
              ? 'Web tickets need at least one category. Add another before you remove the last one, or switch web tickets off.'
              : 'Add at least one category before you switch web tickets on.');
        if (reason) return { error: reason };
      }
      config.staffRoles = withoutEveryone(key, config.staffRoles);
      await setGuildModule(key, 'tickets', { config });
      return { config, was };
    });
    if (result.error) return res.status(400).json({ error: result.error });
    await recordAudit(key, {
      actor: moderatorDisplayName(req),
      action: 'module:tickets',
      detail: 'settings saved',
    });
    // Members on the page when it is switched off are told at once, not at the next check.
    if (result.was.enabled && !result.config.web.enabled) closeMemberStreams(key, 'web_off');
    res.json({
      config: ticketsConfigView(result.config, req.guild),
      webInfo: await webInfo(req.guild, { editor: true }),
    });
  })
);

router.get(
  '/guilds/:guildId/modules/appeals/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'appeals');
    res.json({
      config: normaliseAppealsConfig(cfg),
      channels: guildTextChannels(req.guild),
      dashboardUrlSet: Boolean(config.dashboardUrl),
    });
  })
);

router.post(
  '/guilds/:guildId/modules/appeals/config',
  asyncHandler(async (req, res) => {
    const cfg = normaliseAppealsConfig({
      questions: req.body.questions,
      autoUnbanOnAccept: req.body.autoUnbanOnAccept,
      reviewChannelId: req.body.reviewChannelId,
      cooldownDays: req.body.cooldownDays,
      appealMessage: req.body.appealMessage,
      appealServerInvite: req.body.appealServerInvite,
    });
    await setGuildModule(req.guild.id, 'appeals', { config: cfg });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:appeals',
      detail: 'settings saved',
    });
    res.json({ config: cfg });
  })
);

async function giveawaysList(guild) {
  const channels = guildTextChannels(guild);
  const raw = [
    ...(await activeGiveaways(guild.id)).map((g) => ({ ...g, state: 'active' })),
    ...(await endedGiveaways(guild.id, 8)).map((g) => ({ ...g, state: 'ended' })),
  ];
  // Winner names for the "Recently ended" rows; an id that cannot be resolved stays its own name.
  // The member cache is read first and at most 25 users are fetched per request; the rest show as
  // "a member (ID …)".
  const winnerTags = await resolveUserTags(
    guild.client,
    raw.flatMap((g) => g.wonIds ?? []),
    { guild, maxFetch: 25 }
  );
  return Promise.all(
    raw.map(async (g) => ({
      id: g.id,
      prize: g.prize,
      state: g.state,
      winners: g.winners,
      endsAt: g.ends_at,
      entries: await giveawayEntryCount(g.id),
      wonIds: g.wonIds,
      wonNames: (g.wonIds ?? []).map((id) => winnerTags.get(id) ?? id),
      channel: channels.find((c) => c.id === g.channel_id)?.name ?? g.channel_id,
      requiredRoleId: g.required_role_id,
      entryFee: g.entry_fee,
      prizeAmount: g.prize_amount,
      cancelled: g.cancelled,
    }))
  );
}

router.get(
  '/guilds/:guildId/modules/giveaways/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'giveaways');
    res.json({
      config: normaliseGiveawaysConfig(cfg),
      giveaways: await giveawaysList(req.guild),
    });
  })
);

router.post(
  '/guilds/:guildId/modules/giveaways/config',
  asyncHandler(async (req, res) => {
    const config = normaliseGiveawaysConfig({ ping: req.body.ping, dmWinners: req.body.dmWinners });
    await setGuildModule(req.guild.id, 'giveaways', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:giveaways',
      detail: 'settings saved',
    });
    res.json({ config });
  })
);

router.post(
  '/guilds/:guildId/modules/giveaways/:id/end',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const g = await getGiveawayInGuild(id, req.guild.id);
    if (!g || g.ended) return res.status(400).json({ error: 'Not an active giveaway' });
    await endGiveaway(id);
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:giveaways',
      detail: `ended #${id}`,
    });
    res.json({ giveaways: await giveawaysList(req.guild) });
  })
);

// Cancel a running giveaway: nobody wins and every entry fee is given back (modules/giveaways.js).
router.post(
  '/guilds/:guildId/modules/giveaways/:id/cancel',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const g = await getGiveawayInGuild(id, req.guild.id);
    // A cancelled giveaway may be cancelled again: that finishes the refunds that are still open.
    if (!g || (g.ended && !g.cancelled)) return res.status(400).json({ error: 'Not an active giveaway' });
    const out = await cancelGiveaway(id);
    if (!out.ok) return res.status(400).json({ error: 'Not an active giveaway' });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:giveaways',
      detail: `cancelled #${id}${out.refunded ? ` (${out.refunded} entry fee(s) given back)` : ''}`,
    });
    res.json({ giveaways: await giveawaysList(req.guild), refunded: out.refunded, failed: out.failed });
  })
);

router.post(
  '/guilds/:guildId/modules/giveaways/:id/reroll',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const g = await getGiveawayInGuild(id, req.guild.id);
    if (!g || !g.ended) return res.status(400).json({ error: 'Not an ended giveaway' });
    const count = clampWinners(req.body.count);
    await endGiveaway(id, { rerollCount: count });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:giveaways',
      detail: `rerolled #${id}`,
    });
    res.json({ giveaways: await giveawaysList(req.guild) });
  })
);

// --- Embed messages (mirrors src/web/routes/guildMessages.js) --------------
// Not a toggleable module (no /modules/:id route, no enable/disable) — its
// own top-level guild-scoped feature, same as Leaderboard/Settings. Overview
// and the sidebar special-case its href instead of assuming the standard
// `/m/:id` module-page path.

const numericId = (v) => /^\d+$/.test(v ?? '');
const specTitle = (spec) => spec?.embeds?.[0]?.title || spec?.content?.slice(0, 60) || '(no text)';

function composedListItem(guild, c) {
  return {
    id: c.id,
    name: c.name || specTitle(c.spec),
    channel: guildTextChannels(guild).find((ch) => ch.id === c.channel_id)?.name ?? c.channel_id,
    published: Boolean(c.message_id),
    when: timeAgo(c.updated_at),
  };
}

class ComposedRaceError extends Error {
  constructor() {
    super('Someone else just published this message. Reload the page to see the current post.');
  }
}

function composedRecJson(rec) {
  return { id: rec.id, name: rec.name, channelId: rec.channel_id, messageId: rec.message_id, spec: rec.spec };
}

router.get(
  '/guilds/:guildId/messages',
  asyncHandler(async (req, res) => {
    const items = (await listComposed(req.guild.id, 200)).map((c) => composedListItem(req.guild, c));
    res.json({ items });
  })
);

router.get(
  '/guilds/:guildId/messages/:id',
  asyncHandler(async (req, res) => {
    const isNew = req.params.id === 'new';
    let rec = null;
    if (!isNew) {
      if (!numericId(req.params.id)) return res.status(404).json({ error: 'Not found' });
      rec = await getComposed(req.guild.id, Number(req.params.id));
      if (!rec) return res.status(404).json({ error: 'Not found' });
    }
    res.json({
      isNew,
      rec: rec
        ? composedRecJson(rec)
        : { id: '', name: '', channelId: '', messageId: null, spec: { content: '', embeds: [], rows: [] } },
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
    });
  })
);

router.post(
  '/guilds/:guildId/messages/:id',
  limitWhen((req) => req.body.action === 'publish', platformActionLimit),
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const isNew = req.params.id === 'new';
    if (!isNew && !numericId(req.params.id)) return res.status(400).json({ error: 'Invalid id' });
    const existing = isNew ? null : await getComposed(guild.id, Number(req.params.id));
    if (!isNew && !existing) return res.status(404).json({ error: 'Not found' });

    const spec = req.body.spec;
    if (!spec || typeof spec !== 'object') return res.status(400).json({ error: "Missing 'spec'" });
    const normalisedSpec = normaliseComposedSpec(spec);
    if (!normalisedSpec) return res.status(400).json({ error: 'The message is too large to save.' });
    const name =
      String(req.body.name ?? '')
        .trim()
        .slice(0, 100) || 'Untitled embed';
    const channelId = /^\d{17,20}$/.test(req.body.channelId ?? '') ? req.body.channelId : '';
    const publish = req.body.action === 'publish';

    // A posted message lives in the channel it was posted to: a new channel applies when it is
    // published (the old post is deleted and a fresh one posted), not when a draft is saved. The
    // draft save never writes the message id, so it cannot undo a publish that runs at the same time.
    const wantedChannel = channelId || existing?.channel_id || '';
    let rec = existing;
    if (!rec) {
      rec = await createComposed(guild.id, { name, channelId, messageId: null, spec: normalisedSpec });
    } else {
      rec = await saveComposedDraft(guild.id, rec.id, {
        name,
        channelId: wantedChannel,
        spec: normalisedSpec,
      });
    }

    if (!publish) return res.json({ rec: composedRecJson(rec), status: 'saved' });

    if (!/^\d{17,20}$/.test(wantedChannel)) {
      return res.status(400).json({ error: 'Pick a channel before publishing.', rec: composedRecJson(rec) });
    }
    // A new post (first publish, a re-publish after unpublish, another channel) is a new place the role buttons
    // and menus hand out their roles: the person publishing must be able to hand out every one of them.
    if (!rec.message_id || (rec.channel_id && rec.channel_id !== wantedChannel)) {
      await checkRoleGrants(specGrants(normalisedSpec));
    }
    try {
      const { allowedMentions, rolesSilent } = await composedMentionPolicy(req, guild, normalisedSpec);
      const posted = await publishComposed(
        guild,
        { channelId: rec.channel_id, messageId: rec.message_id },
        wantedChannel,
        normalisedSpec,
        // Store the new post only if the message is still posted as it was when this began; the
        // loser of two publishes at the same time has its own post removed again.
        async (post) => {
          const won = await claimComposedPost(guild.id, rec.id, {
            name,
            channelId: post.channelId,
            messageId: post.messageId,
            spec: normalisedSpec,
            expectedMessageId: rec.message_id,
          });
          if (!won) throw new ComposedRaceError();
        },
        { allowedMentions }
      );
      if (posted.messageId !== rec.message_id) rec = await getComposed(guild.id, rec.id);
      return res.json({
        rec: composedRecJson(rec),
        status: posted.status,
        ...(posted.status === 'sent' ? { rolesSilent } : {}),
      });
    } catch (err) {
      const current = (await getComposed(guild.id, rec.id)) ?? rec;
      if (err instanceof ComposedRaceError) {
        return res.status(409).json({ error: err.message, rec: composedRecJson(current) });
      }
      return res.status(400).json({ error: err.message, rec: composedRecJson(current) });
    }
  })
);

router.post(
  '/guilds/:guildId/messages/:id/unpublish',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    if (!numericId(req.params.id)) return res.status(400).json({ error: 'Invalid id' });
    const rec = await getComposed(guild.id, Number(req.params.id));
    if (!rec) return res.status(404).json({ error: 'Not found' });
    if (rec.message_id) {
      // Clear the id only while it is still the one read above: a publish that moved the post in
      // the meantime stored a newer one, and that post must stay. Nothing is deleted then.
      if (await clearComposedPost(guild.id, rec.id, rec.message_id)) {
        await deletePostedMessage(guild, rec.channel_id, rec.message_id);
      }
    }
    res.json({ rec: composedRecJson(await getComposed(guild.id, rec.id)) });
  })
);

router.post(
  '/guilds/:guildId/messages/:id/delete',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    if (!numericId(req.params.id)) return res.status(400).json({ error: 'Invalid id' });
    const rec = await getComposed(guild.id, Number(req.params.id));
    if (rec) {
      if (rec.message_id) await deletePostedMessage(guild, rec.channel_id, rec.message_id);
      await deleteComposed(guild.id, rec.id);
    }
    res.json({ ok: true });
  })
);

// --- Leveling (mirrors guilds.js's mod.id === 'leveling' config branch +
// the /m/leveling/xp set/reset route) ---------------------------------------

router.get(
  '/guilds/:guildId/modules/leveling/config',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'leveling');
    const rows = await topMembers(req.guild.id, 15);
    const tags = await resolveUserTags(
      clientOfGuild(req.guild),
      rows.map((r) => r.user_id)
    );
    res.json({
      config: normaliseLevelingConfig(cfg),
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
      announceModes: ANNOUNCE_MODES,
      xpRates: XP_RATES,
      board: {
        total: await memberCount(req.guild.id),
        rows: rows.map((r, i) => ({
          rank: i + 1,
          name: tags.get(r.user_id) ?? r.user_id,
          level: r.level,
          xp: r.xp,
          voiceXp: r.voice_xp ?? 0,
          voiceMinutes: r.voice_minutes ?? 0,
          messages: r.messages,
        })),
      },
    });
  })
);

router.post(
  '/guilds/:guildId/modules/leveling/config',
  asyncHandler(async (req, res) => {
    const prev = (await getGuildModule(req.guild.id, 'leveling')).config;
    const config = normaliseLevelingConfig({
      ...req.body,
      // The public-leaderboard toggle lives on the Leaderboard V2 page — keep it.
      publicLeaderboard: prev.publicLeaderboard !== false,
    });
    await setGuildModule(req.guild.id, 'leveling', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:leveling',
      detail: 'settings saved',
    });
    res.json({ config });
  })
);

router.post(
  '/guilds/:guildId/modules/leveling/xp',
  asyncHandler(async (req, res) => {
    if (req.body.reset === true) {
      await resetGuildLeveling(req.guild.id);
      await recordAudit(req.guild.id, {
        actor: moderatorDisplayName(req),
        action: 'leveling:reset',
        detail: 'all XP wiped',
      });
      return res.json({ ok: true });
    }
    const userId = parseUserId(req.body.userId);
    const xp = validXp(req.body.xp);
    if (!userId || xp === null) {
      return res
        .status(400)
        .json({ error: 'Enter a valid user id/mention and a non-negative whole XP value.' });
    }
    // The reward roles the new level hands out are grants: refuse before anything changes.
    await checkLevelRewardGrants(req.guild, userId, xp);
    await setXp(req.guild.id, userId, xp);
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'leveling:setxp',
      detail: `${userId} → ${xp} XP`,
    });

    const cfg = normaliseLevelingConfig((await getGuildModule(req.guild.id, 'leveling')).config);
    const member =
      req.guild.members.cache.get(userId) ?? (await req.guild.members.fetch(userId).catch(() => null));
    if (member) await syncRewards(member, levelFromXp(xp), cfg).catch(() => {});

    res.json({ ok: true });
  })
);

// --- Leaderboard (mirrors guilds.js:614-696) --------------------------------

router.get(
  '/guilds/:guildId/leaderboard',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const { enabled, config: levelingConfig } = await getGuildModule(guild.id, 'leveling');
    const cfg = normaliseLevelingConfig(levelingConfig);
    const period = ['week', 'month'].includes(req.query.period) ? req.query.period : 'all';
    const keys = periodKeys();
    const rows =
      period === 'all'
        ? await topMembers(guild.id, 10)
        : await topMembersForPeriod(guild.id, keys[period], 10);
    const total =
      period === 'all' ? await memberCount(guild.id) : await memberCountForPeriod(guild.id, keys[period]);
    const tags = await resolveUserTags(
      clientOfGuild(req.guild),
      rows.map((r) => r.user_id)
    );
    res.json({
      guild: { id: guild.id, name: guild.name, icon: guild.iconURL({ size: 64 }) },
      levelingEnabled: enabled,
      publicLeaderboard: cfg.publicLeaderboard,
      period,
      vanitySlug: await getVanitySlug(guild.id),
      total,
      rows: rows.map((r, i) => ({
        rank: i + 1,
        name: tags.get(r.user_id) ?? r.user_id,
        level: period === 'all' ? r.level : null,
        xp: r.xp,
        voiceMinutes: r.voice_minutes ?? 0,
        messages: r.messages,
      })),
    });
  })
);

router.post(
  '/guilds/:guildId/leaderboard/public',
  asyncHandler(async (req, res) => {
    const prev = (await getGuildModule(req.guild.id, 'leveling')).config;
    const publicLeaderboard = Boolean(req.body.publicLeaderboard);
    await setGuildModule(req.guild.id, 'leveling', { config: { ...prev, publicLeaderboard } });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'leveling:leaderboard',
      detail: publicLeaderboard ? 'made public' : 'made private',
    });
    res.json({ publicLeaderboard });
  })
);

router.post(
  '/guilds/:guildId/leaderboard/vanity',
  asyncHandler(async (req, res) => {
    const raw = String(req.body.slug ?? '').trim();
    if (raw === '') {
      await clearVanitySlug(req.guild.id);
      await recordAudit(req.guild.id, {
        actor: moderatorDisplayName(req),
        action: 'leveling:vanity',
        detail: 'cleared',
      });
      return res.json({ vanitySlug: null });
    }
    const r = await setVanitySlug(req.guild.id, raw);
    if (!r.ok) return res.status(400).json({ error: r.error });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'leveling:vanity',
      detail: `/lb/${r.slug}`,
    });
    res.json({ vanitySlug: r.slug });
  })
);

// --- Guild settings (mirrors guilds.js:262-324) -----------------------------

router.get(
  '/guilds/:guildId/settings',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const settings = await getGuildSettings(guild.id);
    const color = await guildEmbedColor(guild.id);
    const roles = assignableRoles(guild);
    const stored = new Set(await getBotMasterRoles(guild.id));
    const platform = platformOfGuild(guild);
    res.json({
      guild: { id: guild.id, name: guild.name, icon: guild.iconURL({ size: 64 }) },
      platform,
      // Fluxer only (Discord uses slash commands). commandPrefix is the server's own, '' = the
      // instance default; effectiveCommandPrefix is the one members type today.
      commandPrefix: settings?.command_prefix ?? '',
      defaultCommandPrefix: config.commandPrefix,
      commandPrefixMaxLength: COMMAND_PREFIX_MAX,
      effectiveCommandPrefix: await guildCommandPrefix(guild),
      modlogChannelId: settings?.modlog_channel_id ?? '',
      embedColorHex: '#' + color.toString(16).padStart(6, '0'),
      channels: guildTextChannels(guild),
      roles,
      botMasterRoleIds: [...stored],
    });
  })
);

router.post(
  '/guilds/:guildId/settings',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    // Before anything is saved: a bot master may not change who the bot masters are.
    const botMasterRoleIds = [].concat(req.body.botMasterRoleIds ?? []);
    const saveBotMasters = await shouldSaveBotMasters(
      req,
      guild,
      botMasterRoleIds,
      await getBotMasterRoles(guild.id)
    );

    // Checked before anything is saved, so a bad prefix does not leave a half-saved form.
    // Left out of the request = unchanged; '' = back to the instance default.
    let newPrefix;
    if (req.body.commandPrefix !== undefined) {
      if (typeof req.body.commandPrefix !== 'string') {
        return res.status(400).json({ error: 'The command prefix must be text.' });
      }
      newPrefix = req.body.commandPrefix.trim();
      if (newPrefix !== '') {
        if (platformOfGuild(guild) === 'discord') {
          return res
            .status(400)
            .json({ error: 'A command prefix is for Fluxer servers; Discord uses slash commands.' });
        }
        const prefixError = commandPrefixError(newPrefix);
        if (prefixError) return res.status(400).json({ error: prefixError });
      }
    }

    const channelId = String(req.body.modlogChannelId ?? '').trim();
    const storedModlog = (await getGuildSettings(guild.id))?.modlog_channel_id ?? '';
    if (channelId === '') {
      await setModlogChannel(guild.id, null);
    } else if (channelId === storedModlog) {
      // Unchanged: leave it as it is, so the other settings still save when the bot lost access to it.
    } else if (guildTextChannels(guild).some((c) => c.id === channelId)) {
      if (!canPostInChannel(guild, channelId)) {
        return res
          .status(400)
          .json({ error: 'Sylo needs View Channel, Send Messages and Embed Links in that channel.' });
      }
      await setModlogChannel(guild.id, channelId);
    } else {
      return res.status(400).json({ error: 'Unknown channel' });
    }

    if (saveBotMasters) await setBotMasterRoles(guild.id, botMasterRoleIds);

    const hex = String(req.body.embedColor ?? '').replace('#', '');
    if (req.body.embedColorReset || hex === '') await setEmbedColor(guild.id, null);
    else if (/^[0-9a-fA-F]{6}$/.test(hex)) await setEmbedColor(guild.id, parseInt(hex, 16));
    else return res.status(400).json({ error: 'embedColor must be a 6-digit hex value' });

    let detail = 'saved';
    if (newPrefix !== undefined && platformOfGuild(guild) !== 'discord') {
      const before = await getCommandPrefix(guild.id);
      if ((newPrefix || null) !== before) {
        await setCommandPrefix(guild.id, newPrefix || null);
        detail = newPrefix
          ? `saved; command prefix set to ${newPrefix}`
          : `saved; command prefix reset to the default (${config.commandPrefix})`;
      }
    }

    await recordAudit(guild.id, {
      actor: moderatorDisplayName(req),
      action: 'settings:server',
      detail,
    });
    res.json({ ok: true });
  })
);

// --- Dashboard access (src/web/middleware/access.js) ------------------------
// Which roles may use the dashboard at which level. Edit roles are the bot-master roles, and only the
// server owner or someone with Manage Server may change those (lib/botMasters.js), here as on the
// settings page. Inbox and View roles may be changed by anyone with Edit.

async function accessView(req) {
  const roles = await getDashboardAccessRoles(req.guild.id);
  return {
    // The signed-in person's own level in this server: the dashboard hides what it does not allow.
    level: req.access ?? 'edit',
    editRoleIds: roles.edit,
    inboxRoleIds: roles.inbox,
    viewRoleIds: roles.view,
    canChangeEditRoles:
      !config.authEnabled ||
      (requestCan(req, 'edit') &&
        (await holdsManageServerLive(req.guild.id, userIdForGuild(req, req.guild.id)))),
  };
}

router.get(
  '/guilds/:guildId/access',
  asyncHandler(async (req, res) => {
    res.json(await accessView(req));
  })
);

router.post(
  '/guilds/:guildId/access',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const { editRoleIds, inboxRoleIds, viewRoleIds } = req.body;
    const lists = [editRoleIds, inboxRoleIds, viewRoleIds];
    if (lists.every((v) => v === undefined)) {
      return res.status(400).json({ error: 'Send editRoleIds, inboxRoleIds or viewRoleIds.' });
    }
    if (lists.some((v) => v !== undefined && !Array.isArray(v))) {
      return res.status(400).json({ error: 'Each role list must be an array of role ids.' });
    }
    const before = await getDashboardAccessRoles(guild.id);
    // Before anything is saved: only the owner or Manage Server may change the Edit roles.
    const saveEdit =
      editRoleIds !== undefined && (await shouldSaveBotMasters(req, guild, editRoleIds, before.edit));
    const saved = await setDashboardAccessRoles(guild.id, {
      inbox: inboxRoleIds ?? before.inbox,
      view: viewRoleIds ?? before.view,
    });
    const edit = saveEdit ? await setBotMasterRoles(guild.id, editRoleIds) : before.edit;
    await recordAudit(guild.id, {
      actor: moderatorDisplayName(req),
      action: 'settings:access',
      detail: `edit: ${edit.length} role(s), inbox: ${saved.inbox.length}, view: ${saved.view.length}`,
    });
    res.json(await accessView(req));
  })
);

// --- Server insights (mirrors guilds.js:2804-2864) -------------------------

const INSIGHTS_HOURLY = { 24: 24, 48: 48 };
const INSIGHTS_DAILY = { 7: 7, 30: 30, 90: 90 };

router.get(
  '/guilds/:guildId/insights',
  asyncHandler(async (req, res) => {
    const raw = String(req.query.range ?? '30');
    const hourly = raw in INSIGHTS_HOURLY;
    const range = hourly ? INSIGHTS_HOURLY[raw] : (INSIGHTS_DAILY[raw] ?? 30);
    const series = hourly ? await hourlySeries(req.guild.id, range) : await dailySeries(req.guild.id, range);

    // Per-channel totals ("top channels") are only kept daily; for an
    // hourly window fall back to the last day.
    const topDays = hourly ? 1 : range;
    const chans = [...guildTextChannels(req.guild), ...guildVoiceChannels(req.guild)];
    const nameOf = (id) =>
      id.startsWith('name:') ? id.slice(5) : (chans.find((c) => c.id === id)?.name ?? 'deleted channel');

    res.json({
      range,
      granularity: hourly ? 'hour' : 'day',
      series,
      totals: {
        messages: series.reduce((t, d) => t + d.messages, 0),
        joins: series.reduce((t, d) => t + d.joins, 0),
        leaves: series.reduce((t, d) => t + d.leaves, 0),
        net: series.reduce((t, d) => t + d.joins - d.leaves, 0),
        peakActive: series.reduce((m, d) => Math.max(m, d.activeMembers), 0),
        voiceMinutes: series.reduce((t, d) => t + d.voiceMinutes, 0),
        voicePeak: series.reduce((m, d) => Math.max(m, d.voicePeak), 0),
      },
      topChannels: (await topChannels(req.guild.id, topDays, 6)).map((t) => ({
        name: nameOf(t.channelId),
        messages: t.messages,
      })),
      topVoice: (await topVoiceChannels(req.guild.id, topDays, 6)).map((t) => ({
        name: nameOf(t.channelId),
        minutes: t.minutes,
      })),
    });
  })
);

router.post(
  '/guilds/:guildId/insights/refresh',
  asyncHandler(async (req, res) => {
    await flushGuildInsights(req.guild.id);
    res.json({ ok: true });
  })
);

// --- Bot Personalizer (mirrors settings.js) — bot-wide, not per-guild ------
// Owner only: this changes the bot's identity everywhere it's installed, not
// just in the admin's own guild, so a per-server access level isn't strict enough.

router.get('/personalizer', requireOwner, (req, res) => {
  const u = primaryClient()?.user ?? null;
  res.json({
    bot: u
      ? {
          tag: u.tag,
          username: u.username,
          id: u.id,
          avatar: u.displayAvatarURL({ size: 128 }),
          banner: u.bannerURL ? u.bannerURL({ size: 512 }) : null,
        }
      : null,
  });
});

router.get(
  '/personalizer/presence',
  requireOwner,
  asyncHandler(async (req, res) => {
    res.json({
      presence: await getPresenceConfig(),
      types: PRESENCE_TYPES,
      statuses: PRESENCE_STATUSES,
      announcementSeverities: ANNOUNCEMENT_SEVERITIES,
    });
  })
);

router.post(
  '/personalizer/identity',
  requireOwner,
  asyncHandler(async (req, res) => {
    const u = primaryClient()?.user;
    if (!u) return res.status(503).json({ error: 'The bot is not connected yet — try again in a moment.' });

    const isHttps = (s) => /^https:\/\/\S+$/i.test(s);
    const done = [];
    const failed = [];

    const name = String(req.body.username || '').trim();
    if (name && name !== u.username) {
      if (name.length < 2 || name.length > 32) failed.push('username (2–32 characters)');
      else {
        try {
          await u.setUsername(name);
          done.push('username');
        } catch (e) {
          failed.push(`username (${e.message || 'rejected — Discord limits this to ~2 changes/hour'})`);
        }
      }
    }

    if (req.body.resetAvatar) {
      try {
        await u.setAvatar(null);
        done.push('avatar reset to default');
      } catch {
        failed.push('avatar reset');
      }
    } else {
      const avatar = String(req.body.avatarUrl || '').trim();
      if (avatar) {
        if (!isHttps(avatar)) failed.push('avatar (must be an https image URL)');
        else {
          try {
            await u.setAvatar(avatar);
            done.push('avatar');
          } catch (e) {
            failed.push(`avatar (${e.message || 'could not load that image'})`);
          }
        }
      }
    }

    const banner = String(req.body.bannerUrl || '').trim();
    if (banner) {
      if (!isHttps(banner)) failed.push('banner (must be an https image URL)');
      else {
        try {
          await u.setBanner(banner);
          done.push('banner');
        } catch (e) {
          failed.push(`banner (${e.message || 'not available for this bot'})`);
        }
      }
    }

    if (done.length) {
      await recordBotAudit({
        actor: moderatorDisplayName(req),
        action: 'personalizer:identity',
        detail: done.join(', '),
      });
    }
    res.json({ done, failed });
  })
);

router.post(
  '/personalizer/presence',
  requireOwner,
  asyncHandler(async (req, res) => {
    const presence = await setPresenceConfig({
      status: req.body.status,
      type: req.body.type,
      text: req.body.text,
    });
    if (runtime.client) applyPresence(runtime.client);
    await recordBotAudit({
      actor: moderatorDisplayName(req),
      action: 'personalizer:presence',
      detail: `${presence.status} / ${presence.type} / ${presence.text}`,
    });
    res.json({ presence });
  })
);

// Deliberately NOT requireOwner: every signed-in dashboard user needs to see
// a live announcement (e.g. an incident notice), not just the operator.
router.get(
  '/announcement',
  asyncHandler(async (req, res) => {
    res.json({ announcement: await getAnnouncement() });
  })
);

router.post(
  '/personalizer/announcement',
  requireOwner,
  asyncHandler(async (req, res) => {
    const announcement = await setAnnouncement({
      title: req.body.title,
      body: req.body.body,
      severity: req.body.severity,
    });
    await recordBotAudit({
      actor: moderatorDisplayName(req),
      action: 'personalizer:announcement',
      detail: announcement
        ? `published (${announcement.severity}): ${announcement.title}`
        : 'cleared (blank title)',
    });
    res.json({ announcement });
  })
);

router.post(
  '/personalizer/announcement/clear',
  requireOwner,
  asyncHandler(async (req, res) => {
    await clearAnnouncement();
    await recordBotAudit({
      actor: moderatorDisplayName(req),
      action: 'personalizer:announcement',
      detail: 'cleared',
    });
    res.json({ announcement: null });
  })
);

// --- Health (mirrors health.js's owner-only HTML page in full — status,
// stats, module adoption, error log, dev-log test, and backups
// create/download/import/delete/restore. The one thing NOT duplicated here
// is the backup-file download, which streams bytes instead of JSON and is
// GET /health/backups/:name below.)

router.get(
  '/health',
  requireOwner,
  asyncHandler(async (req, res) => {
    const client = primaryClient();
    const guilds = allGuilds();
    const memberReach = guilds.reduce((sum, g) => sum + (g.memberCount ?? 0), 0);
    const gatewayPing = client?.ws?.ping;

    const usage = await moduleUsage();
    const modules = MODULES.map((m) => ({
      name: m.name,
      icon: m.icon,
      iconName: moduleIcon(m.id),
      guilds: usage.get(m.id) ?? 0,
    }))
      .filter((m) => m.guilds > 0)
      .sort((a, b) => b.guilds - a.guilds);

    const dbInfo = await dbFileInfo();
    const ready = isAnyClientReady();
    const platforms = platformStatus();

    res.json({
      ready,
      // Every connected bot, as on the Health page ("Sylo#9455 · Sylo#4291").
      botTag:
        platforms
          .map((p) => p.tag)
          .filter(Boolean)
          .join(' · ') || null,
      // Per platform: { platform, ready, guilds, tag }, for the server split.
      platforms,
      version,
      uptime: formatUptime(uptimeSeconds()),
      guildCount: totalGuildCount(),
      memberReach,
      gatewayPing: typeof gatewayPing === 'number' && gatewayPing >= 0 ? Math.round(gatewayPing) : null,
      pingHistory: runtime.pingHistory.slice(),
      stats: await dashboardStats(),
      modules,
      lastError: runtime.lastError,
      lastErrorAgo: runtime.lastError ? timeAgo(runtime.lastError.at) : null,
      errors: runtime.errors.slice(0, 25).map((e) => ({
        message: e.message,
        scope: e.scope,
        // The module's display name when the error came from one ("module:starboard", "youtube-alerts").
        source: getModule(String(e.scope ?? '').replace(/^module:/, ''))?.name ?? null,
        ago: timeAgo(e.at),
      })),
      botAudit: (await listBotAudit(50)).map((a) => ({
        actor: a.actor,
        action: a.action,
        detail: a.detail,
        ago: timeAgo(a.created_at),
      })),
      db: {
        size: formatBytes(dbInfo.size),
        wal: dbInfo.wal === null ? null : formatBytes(dbInfo.wal),
        postgres: Boolean(config.databaseUrl),
        // Rights of the database role that are more than Sylo needs (empty when fine, or on SQLite).
        roleRisks: roleRisks(lastRolePrivileges()),
        roleDocsUrl: ROLE_DOCS_URL,
        intervalHours: config.backupIntervalHours,
        retention: config.backupRetention,
        offsite: offsiteBackupStatus(),
      },
      backups: listBackups()
        .slice(0, 25)
        .map((b) => ({ name: b.name, size: formatBytes(b.size), ago: timeAgo(b.mtime) })),
      devLogConfigured: Boolean(config.devLogChannelId),
      // 'env' | 'file' | 'generated-ephemeral' (the last one: sessions and signed links die on restart).
      sessionSecret: config.sessionSecretSource,
    });
  })
);

// The game-stats lookup cache, as the Stats page lists it: operators only, newest 50.
router.get(
  '/stats',
  requireOwner,
  asyncHandler(async (req, res) => {
    res.json({ rows: await statsCacheRows(50), ttlMinutes: config.cacheTtlMinutes });
  })
);

// Sylo's own errors and warnings, stored (src/db/devLogEntries.js): the app's Health page.
router.get(
  '/dev-log',
  requireOwner,
  asyncHandler(async (req, res) => {
    const level = req.query.level === 'error' ? 'error' : undefined;
    res.json({ entries: await listDevLogEntries({ limit: req.query.limit, level }) });
  })
);

router.post(
  '/health/dev-log-test',
  requireOwner,
  backupLimit,
  asyncHandler(async (req, res) => {
    const result = await sendDevLogTest();
    res.json(result.ok ? { ok: true } : { ok: false, error: result.error });
  })
);

router.post('/health/dev-log-error-test', requireOwner, backupLimit, (req, res) => {
  log.error(
    'dev-log-test',
    'Manually triggered from the V2 dashboard — if you see this in the dev-log channel, the real error pipeline works end to end.'
  );
  res.json({ ok: true });
});

// Download a snapshot (the same strict name check and attachment headers as /health/backups/:name).
router.get('/health/backups/:name', requireOwner, backupLimit, (req, res) => {
  if (!isBackupName(req.params.name)) return res.status(400).json({ error: 'invalid backup name' });
  const stream = openBackup(req.params.name);
  if (!stream) return res.status(404).json({ error: 'no such backup' });
  res.setHeader('Content-Disposition', `attachment; filename="${req.params.name}"`);
  res.type('application/octet-stream');
  stream.on('error', () => res.destroy());
  stream.pipe(res);
});

router.post(
  '/health/backups',
  requireOwner,
  backupLimit,
  asyncHandler(async (req, res) => {
    try {
      const { name } = await runBackup('manual');
      res.json({ name });
    } catch (err) {
      res.status(500).json({ error: err.message || 'backup failed' });
    }
  })
);

router.post('/health/backups/:name/delete', requireOwner, backupLimit, (req, res) => {
  deleteBackup(req.params.name);
  res.json({ ok: true });
});

router.post(
  '/health/backups/import',
  requireOwner,
  backupLimit,
  raw({ type: () => true, limit: '128mb' }),
  asyncHandler(async (req, res) => {
    const result = await importBuffer(req.body);
    if (!result.ok) return res.status(400).json({ error: result.error });
    res.json({ name: result.name });
  })
);

// Restores, then exits the process so the container/process manager restarts
// Sylo on the restored data. Responds first so the request
// doesn't hang while the process is going down.
router.post(
  '/health/backups/:name/restore',
  requireOwner,
  backupLimit,
  asyncHandler(async (req, res) => {
    const name = req.params.name;
    const full = resolveBackup(name);
    if (!full) return res.status(404).json({ error: 'no such backup' });
    // A confirmation that is sent has to be the right one. An uploaded Postgres dump is restored by
    // running the SQL in it with the rights of the database role, so for that one the request must
    // name the snapshot and say that it knows (the dashboard sends both after its own warning).
    // Other snapshots stay restorable without a body, as the app sends it.
    const problem = restoreConfirmationError(name, req.body, { postgres: Boolean(config.databaseUrl) });
    if (problem) return res.status(400).json({ error: problem });

    const check = await inspectDbFile(full);
    if (!check.ok) return res.status(400).json({ error: check.error });

    res.json({ ok: true });
    setTimeout(() => {
      restoreFromBackup(name).catch((err) => log.error('db', 'Restore failed:', err.message));
    }, 750);
  })
);

// --- Roadmap (bot-wide, not per-guild, same as Health/Personalizer above). The vote/suggest
// rate limiters live in src/web/lib/roadmapLimits.js. The public read-only list is
// GET /api/v2/public/roadmap (v2Public.js); this one returns the same view.)

function withRoadmapHtml(p) {
  return { ...p, descriptionHtml: mdToHtml(p.description) };
}

router.get(
  '/roadmap',
  asyncHandler(async (req, res) => {
    const userId = sessionUserId(req);
    res.json(await roadmapView({ userId, owner: userId ? isOwner(req) : false }));
  })
);

router.post(
  '/roadmap/:id/vote',
  requireRealUser,
  roadmapVoteLimit,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const post = Number.isInteger(id) ? await getRoadmapPost(id) : null;
    if (!post || post.status === 'pending') return res.status(404).json({ error: 'No such post' });
    res.json(await toggleRoadmapVote(id, sessionUserId(req)));
  })
);

router.post(
  '/roadmap/suggest',
  requireRealUser,
  roadmapSuggestLimit,
  asyncHandler(async (req, res) => {
    const title = cleanRoadmapTitle(req.body.title);
    const description = cleanRoadmapDescription(req.body.description);
    if (!title || !description) {
      return res.status(400).json({ error: 'Title (3-100 chars) and description are required.' });
    }
    await createRoadmapPost({ title, description, userId: sessionUserId(req), status: 'pending' });
    res.json({ ok: true });
  })
);

router.get(
  '/roadmap/admin',
  requireOwner,
  asyncHandler(async (req, res) => {
    const [pending, publicPosts] = await Promise.all([listPendingPosts(), listPublicPosts()]);
    res.json({
      statuses: ROADMAP_STATUSES.filter((s) => s !== 'pending'),
      pending: pending.map((p) => ({ ...withRoadmapHtml(p), ago: timeAgo(p.createdAt) })),
      posts: publicPosts
        .slice()
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((p) => ({ ...withRoadmapHtml(p), ago: timeAgo(p.createdAt) })),
    });
  })
);

router.post(
  '/roadmap/admin',
  requireOwner,
  requireRealUser,
  asyncHandler(async (req, res) => {
    const title = cleanRoadmapTitle(req.body.title);
    const description = cleanRoadmapDescription(req.body.description);
    if (!title || !description) {
      return res.status(400).json({ error: 'Title (3-100 chars) and description are required.' });
    }
    const post = await createRoadmapPost({
      title,
      description,
      userId: sessionUserId(req),
      status: 'planned',
    });
    res.json({ post: withRoadmapHtml(post) });
  })
);

router.post(
  '/roadmap/admin/:id/approve',
  requireOwner,
  asyncHandler(async (req, res) => {
    res.json({ post: await setRoadmapPostStatus(Number(req.params.id), 'planned') });
  })
);

router.post(
  '/roadmap/admin/:id/reject',
  requireOwner,
  asyncHandler(async (req, res) => {
    await deleteRoadmapPost(Number(req.params.id));
    res.json({ ok: true });
  })
);

router.post(
  '/roadmap/admin/:id/status',
  requireOwner,
  asyncHandler(async (req, res) => {
    const status = String(req.body.status ?? '');
    if (!ROADMAP_STATUSES.includes(status) || status === 'pending') {
      return res.status(400).json({ error: 'Invalid status' });
    }
    res.json({ post: await setRoadmapPostStatus(Number(req.params.id), status) });
  })
);

router.post(
  '/roadmap/admin/:id/edit',
  requireOwner,
  asyncHandler(async (req, res) => {
    const title = cleanRoadmapTitle(req.body.title);
    const description = cleanRoadmapDescription(req.body.description);
    if (!title || !description) {
      return res.status(400).json({ error: 'Title (3-100 chars) and description are required.' });
    }
    const post = await updateRoadmapPost(Number(req.params.id), { title, description });
    res.json({ post: withRoadmapHtml(post) });
  })
);

router.post(
  '/roadmap/admin/:id/delete',
  requireOwner,
  asyncHandler(async (req, res) => {
    await deleteRoadmapPost(Number(req.params.id));
    res.json({ ok: true });
  })
);

// --- Channel cleanup (mirrors guilds.js's "Channel cleanup builder" section
// — schedules live in their own table, not guild_modules.config, so this
// isn't the usual getModuleConfig/saveModuleConfig shape.) -----------------

function shapeCleanupSchedule(rec) {
  return {
    id: rec.id,
    channelId: rec.channel_id,
    days: rec.dayList,
    timeHhmm: rec.time_hhmm,
    maxAgeHours: rec.max_age_hours,
    skipPinned: Boolean(rec.skip_pinned),
    enabled: Boolean(rec.enabled),
    lastRunDate: rec.last_run_date || null,
    lastRunCount: rec.last_run_count ?? null,
  };
}

router.get(
  '/guilds/:guildId/modules/channel-cleanup/schedules',
  asyncHandler(async (req, res) => {
    const rows = await listCleanupSchedules(req.guild.id);
    res.json({
      schedules: rows.map(shapeCleanupSchedule),
      channels: guildTextChannels(req.guild),
      weekdays: WEEKDAYS,
      maxAgeHoursCap: CLEANUP_MAX_AGE_HOURS,
      // The zone the days and the time of day are counted in (see lib/serverTimeZone.js).
      timeZone: serverTimeZone(),
    });
  })
);

router.post(
  '/guilds/:guildId/modules/channel-cleanup/schedules',
  asyncHandler(async (req, res) => {
    const s = normaliseCleanupSchedule(req.body);
    if (!s.channelId) return res.status(400).json({ error: 'Pick a channel.' });
    if (!s.timeOk) return res.status(400).json({ error: 'Pick a valid time.' });
    const id = await createCleanupSchedule(req.guild.id, s);
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:channel-cleanup',
      detail: `created schedule for #${guildTextChannels(req.guild).find((c) => c.id === s.channelId)?.name ?? s.channelId}`,
    });
    res.json({ schedule: shapeCleanupSchedule(await getCleanupSchedule(req.guild.id, id)) });
  })
);

router.post(
  '/guilds/:guildId/modules/channel-cleanup/schedules/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const existing = Number.isInteger(id) ? await getCleanupSchedule(req.guild.id, id) : null;
    if (!existing) return res.status(404).json({ error: 'No such schedule' });
    const s = normaliseCleanupSchedule(req.body);
    if (!s.channelId) return res.status(400).json({ error: 'Pick a channel.' });
    if (!s.timeOk) return res.status(400).json({ error: 'Pick a valid time.' });
    await updateCleanupSchedule(req.guild.id, id, s);
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:channel-cleanup',
      detail: `updated schedule for #${guildTextChannels(req.guild).find((c) => c.id === s.channelId)?.name ?? s.channelId}`,
    });
    res.json({ schedule: shapeCleanupSchedule(await getCleanupSchedule(req.guild.id, id)) });
  })
);

router.post(
  '/guilds/:guildId/modules/channel-cleanup/schedules/:id/delete',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (Number.isInteger(id)) await deleteCleanupSchedule(req.guild.id, id);
    res.json({ ok: true });
  })
);

router.post(
  '/guilds/:guildId/modules/channel-cleanup/schedules/:id/toggle',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const rec = Number.isInteger(id) ? await getCleanupSchedule(req.guild.id, id) : null;
    if (rec) await setCleanupScheduleEnabled(req.guild.id, id, !rec.enabled);
    res.json({ schedule: rec ? shapeCleanupSchedule(await getCleanupSchedule(req.guild.id, id)) : null });
  })
);

// --- GitHub alerts (mirrors guilds.js's "GitHub repo watch builder" section
// — same repo/changelog-path/webhook-token shape, own table.) --------------

function githubWebhookUrl(token) {
  return config.dashboardUrl ? `${config.dashboardUrl.replace(/\/+$/, '')}/webhooks/github/${token}` : null;
}

function shapeGithubWatch(rec) {
  return {
    id: rec.id,
    repo: rec.repo,
    channelId: rec.channel_id,
    roleId: rec.role_id || '',
    changelogPath: rec.changelog_path || '',
    events: rec.events,
    enabled: Boolean(rec.enabled),
    secret: rec.secret,
    webhookUrl: githubWebhookUrl(rec.token),
  };
}

router.get(
  '/guilds/:guildId/modules/github/watches',
  asyncHandler(async (req, res) => {
    const rows = await listGithubWatches(req.guild.id);
    // The webhook secret and address are credentials: only for those who may change the watches.
    const watches = rows.map(shapeGithubWatch);
    res.json({
      watches: requestCan(req, 'edit')
        ? watches
        : watches.map((w) => ({ ...w, secret: null, webhookUrl: null })),
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
      eventTypes: GITHUB_EVENT_TYPES,
      dashboardUrlSet: Boolean(config.dashboardUrl),
    });
  })
);

function githubBodyError(s) {
  if (!s.repo) return 'Enter a repo as owner/repo (or paste its github.com URL).';
  if (!s.channelId) return 'Pick a channel.';
  if (!s.changelogOk)
    return 'That changelog path looks invalid — a plain relative file path, e.g. CHANGELOG.md.';
  if (!s.events.length && !s.changelogPath)
    return 'Pick at least one event to announce, or set a changelog file path.';
  return null;
}

router.post(
  '/guilds/:guildId/modules/github/watches',
  asyncHandler(async (req, res) => {
    const s = normaliseGithubWatch(req.body);
    const err = githubBodyError(s);
    if (err) return res.status(400).json({ error: err });
    const id = await createGithubWatch(req.guild.id, s);
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:github',
      detail: `added watch for ${s.repo}`,
    });
    res.json({ watch: shapeGithubWatch(await getGithubWatch(req.guild.id, id)) });
  })
);

router.post(
  '/guilds/:guildId/modules/github/watches/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const existing = Number.isInteger(id) ? await getGithubWatch(req.guild.id, id) : null;
    if (!existing) return res.status(404).json({ error: 'No such watch' });
    const s = normaliseGithubWatch(req.body);
    const err = githubBodyError(s);
    if (err) return res.status(400).json({ error: err });
    await updateGithubWatch(req.guild.id, id, s);
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:github',
      detail: `updated watch for ${s.repo}`,
    });
    res.json({ watch: shapeGithubWatch(await getGithubWatch(req.guild.id, id)) });
  })
);

router.post(
  '/guilds/:guildId/modules/github/watches/:id/delete',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (Number.isInteger(id)) await deleteGithubWatch(req.guild.id, id);
    res.json({ ok: true });
  })
);

router.post(
  '/guilds/:guildId/modules/github/watches/:id/toggle',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const rec = Number.isInteger(id) ? await getGithubWatch(req.guild.id, id) : null;
    if (rec) await setGithubWatchEnabled(req.guild.id, id, !rec.enabled);
    res.json({ watch: rec ? shapeGithubWatch(await getGithubWatch(req.guild.id, id)) : null });
  })
);

router.post(
  '/guilds/:guildId/modules/github/watches/:id/regen-secret',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const rec = Number.isInteger(id) ? await getGithubWatch(req.guild.id, id) : null;
    if (!rec) return res.status(404).json({ error: 'No such watch' });
    await regenerateGithubWatchSecret(req.guild.id, id);
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:github',
      detail: `regenerated secret for ${rec.repo}`,
    });
    res.json({ watch: shapeGithubWatch(await getGithubWatch(req.guild.id, id)) });
  })
);

// --- Reminders (mirrors guilds.js's "Reminders builder (MEE6-style)" section
// — schedules live in their own table, not guild_modules.config.) ----------

function num(v) {
  return v === null || v === undefined ? null : Number(v);
}

function shapeReminder(rec) {
  return {
    id: rec.id,
    name: rec.name,
    channelId: rec.channel_id,
    spec: rec.spec,
    mode: rec.mode,
    intervalMinutes: rec.interval_minutes,
    days: rec.dayList,
    startAt: num(rec.start_at),
    endAt: num(rec.end_at),
    runAt: num(rec.run_at),
    enabled: rec.enabled === 1,
    lastRunAt: num(rec.last_run_at),
  };
}

router.get(
  '/guilds/:guildId/modules/reminders/list',
  asyncHandler(async (req, res) => {
    const rows = await listScheduled(req.guild.id);
    res.json({
      reminders: rows.map(shapeReminder),
      allowPings: remindersMayPing((await getGuildModule(req.guild.id, 'reminders')).config, rows.length),
      channels: guildTextChannels(req.guild),
      schedulePresets: SCHEDULE_PRESETS,
      weekdays: WEEKDAYS,
      minIntervalMinutes: MIN_INTERVAL_MINUTES,
      maxIntervalMinutes: MAX_INTERVAL_MINUTES,
      // The most reminders one server may have (db/scheduledMessages.js refuses the next one), for the counter.
      maxReminders: CEILINGS.reminders,
      // The zone the weekdays, the repeat time and the wall-clock times are counted in.
      timeZone: serverTimeZone(),
    });
  })
);

router.post(
  // Not /modules/reminders: that path is the module's on/off switch (POST /modules/:moduleId).
  '/guilds/:guildId/modules/reminders/new',
  asyncHandler(async (req, res) => {
    const r = normaliseReminderConfig(req.body);
    if (!r.channelId) return res.status(400).json({ error: 'Pick a channel.' });
    if (!r.spec.content.trim() && !r.spec.embeds.length) {
      return res.status(400).json({ error: 'Add a message or an embed.' });
    }
    if (r.mode === 'single' && !r.runAt)
      return res.status(400).json({ error: 'Pick a date and time to send at.' });
    // A server's first reminder after the pings setting existed: record "off" now, so a missing
    // choice (which means "on" for a server that already had reminders) cannot turn it on.
    const mod = await getGuildModule(req.guild.id, 'reminders');
    if (typeof mod.config?.allowPings !== 'boolean' && (await listScheduled(req.guild.id)).length === 0) {
      await setGuildModule(req.guild.id, 'reminders', { config: { ...mod.config, allowPings: false } });
    }
    const id = await createReminder(req.guild.id, r);
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:reminders',
      detail: `created "${r.name}"`,
    });
    res.json({ reminder: shapeReminder(await getScheduled(req.guild.id, id)) });
  })
);

// Whether reminders may ping @everyone, @here and roles. Only the owner or someone with Manage
// Server (checked live) may change it: a bot master may not, as they could otherwise make Sylo
// ping with rights they do not have. Before /reminders/:id, which would take "settings" for an id.
router.post(
  '/guilds/:guildId/modules/reminders/settings',
  asyncHandler(async (req, res) => {
    const allowPings = req.body.allowPings === true;
    const current = await getGuildModule(req.guild.id, 'reminders');
    const now = remindersMayPing(current.config, (await listScheduled(req.guild.id)).length);
    if (
      allowPings !== now &&
      config.authEnabled &&
      !(await holdsManageServerLive(req.guild.id, userIdForGuild(req, req.guild.id)))
    ) {
      throw new RoleGrantError('Only the server owner or someone with Manage Server can change this.');
    }
    await setGuildModule(req.guild.id, 'reminders', { config: { ...current.config, allowPings } });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:reminders',
      detail: allowPings ? 'allowed reminders to ping' : 'stopped reminders pinging',
    });
    res.json({ allowPings });
  })
);

// Before /reminders/:id, which would otherwise take "test" for an id.
router.post(
  '/guilds/:guildId/modules/reminders/test',
  platformActionLimit,
  asyncHandler(async (req, res) => {
    const r = normaliseReminderConfig(req.body);
    if (!r.channelId) return res.status(400).json({ error: 'Pick a channel.' });
    if (!r.spec.content.trim() && !r.spec.embeds.length) {
      return res.status(400).json({ error: 'Add a message or an embed.' });
    }
    try {
      // The test posts like the reminder will: it pings only when the server's choice (owner or Manage
      // Server) allows it.
      const allowPings = remindersMayPing(
        (await getGuildModule(req.guild.id, 'reminders')).config,
        (await listScheduled(req.guild.id)).length
      );
      await sendComposed(req.guild, r.channelId, r.spec, { allowedMentions: reminderMentions(allowPings) });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  })
);

router.post(
  '/guilds/:guildId/modules/reminders/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const existing = Number.isInteger(id) ? await getScheduled(req.guild.id, id) : null;
    if (!existing) return res.status(404).json({ error: 'No such reminder' });
    const r = normaliseReminderConfig(req.body);
    if (!r.channelId) return res.status(400).json({ error: 'Pick a channel.' });
    if (!r.spec.content.trim() && !r.spec.embeds.length) {
      return res.status(400).json({ error: 'Add a message or an embed.' });
    }
    if (r.mode === 'single' && !r.runAt)
      return res.status(400).json({ error: 'Pick a date and time to send at.' });
    await updateReminder(req.guild.id, id, r);
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:reminders',
      detail: `updated "${r.name}"`,
    });
    res.json({ reminder: shapeReminder(await getScheduled(req.guild.id, id)) });
  })
);

router.post(
  '/guilds/:guildId/modules/reminders/:id/delete',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (Number.isInteger(id)) await deleteScheduled(req.guild.id, id);
    res.json({ ok: true });
  })
);

router.post(
  '/guilds/:guildId/modules/reminders/:id/toggle',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const rec = Number.isInteger(id) ? await getScheduled(req.guild.id, id) : null;
    if (rec) await setScheduledEnabled(req.guild.id, id, rec.enabled !== 1);
    res.json({ reminder: rec ? shapeReminder(await getScheduled(req.guild.id, id)) : null });
  })
);

// --- Polls (mirrors guilds.js's "polls" config branch — generic
// getGuildModule/setGuildModule config, same as most other modules.) -------

router.get(
  '/guilds/:guildId/modules/polls/config',
  asyncHandler(async (req, res) => {
    const { config } = await getGuildModule(req.guild.id, 'polls');
    res.json({
      config: normalisePollsConfig(config),
      roles: assignableRoles(req.guild),
      pollPlaceholders: POLL_PLACEHOLDERS,
      resultsPlaceholders: RESULTS_PLACEHOLDERS,
    });
  })
);

router.post(
  '/guilds/:guildId/modules/polls/config',
  asyncHandler(async (req, res) => {
    const config = normalisePollsConfig({
      voteRoleMode: req.body.voteRoleMode,
      voteRoles: Array.isArray(req.body.voteRoles) ? req.body.voteRoles : [],
      pollMessage: req.body.pollMessage,
      resultsMessage: req.body.resultsMessage,
    });
    await setGuildModule(req.guild.id, 'polls', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:polls',
      detail: 'settings saved',
    });
    res.json({ config });
  })
);

// --- Welcome Channel (mirrors guilds.js's "welcome-channel" branch + its
// create-channel/unpublish routes — generic config, plus three actions that
// touch the live channel.) ---------------------------------------------

router.get(
  '/guilds/:guildId/modules/welcome-channel/config',
  asyncHandler(async (req, res) => {
    const { config } = await getGuildModule(req.guild.id, 'welcome-channel');
    res.json({
      config: normaliseWelcomeChannelConfig(config),
      channels: guildTextChannels(req.guild),
      presets: WC_PRESETS.map((p) => ({ id: p.id, label: p.label, kind: p.kind, defaults: p.make() })),
    });
  })
);

router.post(
  '/guilds/:guildId/modules/welcome-channel/config',
  asyncHandler(async (req, res) => {
    const prev = (await getGuildModule(req.guild.id, 'welcome-channel')).config;
    // The posted message stays in its channel until it is published again.
    const config = normaliseWelcomeChannelConfig({
      channelId: storedChannel(prev.channelId, prev.messageId, req.body.channelId),
      messageId: prev.messageId,
      spec: req.body.spec,
    });
    await setGuildModule(req.guild.id, 'welcome-channel', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:welcome-channel',
      detail: 'settings saved',
    });
    res.json({ config });
  })
);

router.post(
  '/guilds/:guildId/modules/welcome-channel/publish',
  platformActionLimit, // a post, and a delete when the message moves
  asyncHandler(async (req, res) => {
    const prev = (await getGuildModule(req.guild.id, 'welcome-channel')).config;
    const config = normaliseWelcomeChannelConfig({
      channelId: req.body.channelId,
      messageId: prev.messageId,
      spec: req.body.spec,
    });
    // Save the text first. The channel changes only once the new post worked: until then the
    // stored channel and message id still say where the old post is.
    const posted = {
      channelId: storedChannel(prev.channelId, prev.messageId, config.channelId),
      messageId: prev.messageId,
    };
    await setGuildModule(req.guild.id, 'welcome-channel', {
      config: { ...config, channelId: posted.channelId },
    });
    // The new channel and message id are stored before the old post is deleted.
    const r = await publishWelcome(req.guild, config, posted, ({ channelId, messageId }) =>
      setGuildModule(req.guild.id, 'welcome-channel', {
        enabled: true,
        config: { ...config, channelId, messageId },
      })
    );
    if (!r.ok) return res.status(400).json({ error: r.error });
    const published = { ...config, channelId: r.channelId, messageId: r.messageId };
    await setGuildModule(req.guild.id, 'welcome-channel', { enabled: true, config: published });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:welcome-channel',
      detail: 'published to channel',
    });
    res.json({ config: published });
  })
);

router.post(
  '/guilds/:guildId/modules/welcome-channel/unpublish',
  asyncHandler(async (req, res) => {
    const config = normaliseWelcomeChannelConfig(
      (await getGuildModule(req.guild.id, 'welcome-channel')).config
    );
    await unpublishWelcome(req.guild, config);
    const next = { ...config, messageId: '' };
    await setGuildModule(req.guild.id, 'welcome-channel', { config: next });
    res.json({ config: next });
  })
);

router.post(
  '/guilds/:guildId/modules/welcome-channel/create-channel',
  asyncHandler(async (req, res) => {
    const r = await createWelcomeChannel(req.guild);
    if (!r.ok) return res.status(400).json({ error: r.error });
    const cfg = normaliseWelcomeChannelConfig((await getGuildModule(req.guild.id, 'welcome-channel')).config);
    // A posted message stays in its channel until it is published again; the page selects the
    // new channel (createdChannelId) and Publish moves the message there.
    const next = { ...cfg, channelId: storedChannel(cfg.channelId, cfg.messageId, r.channelId) };
    await setGuildModule(req.guild.id, 'welcome-channel', { config: next });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:welcome-channel',
      detail: 'created #welcome',
    });
    res.json({ config: next, createdChannelId: r.channelId, channels: guildTextChannels(req.guild) });
  })
);

// --- Reaction roles & autoroles (mirrors guilds.js's "Reaction-role builder"
// section — reactionMessages/autoroles live in the generic module config,
// but a save always (re-)publishes the live message, unlike a plain draft.) -

router.get(
  '/guilds/:guildId/modules/roles/list',
  asyncHandler(async (req, res) => {
    const { config } = await getGuildModule(req.guild.id, 'roles');
    res.json({
      reactionMessages: Array.isArray(config.reactionMessages) ? config.reactionMessages : [],
      autoroles: Array.isArray(config.autoroles) ? config.autoroles : [],
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
    });
  })
);

router.post(
  '/guilds/:guildId/modules/roles/autoroles',
  asyncHandler(async (req, res) => {
    const { config: cfg } = await getGuildModule(req.guild.id, 'roles');
    const autoroles = normaliseAutoroles(Array.isArray(req.body.autoroles) ? req.body.autoroles : []);
    await setGuildModule(req.guild.id, 'roles', { config: { ...cfg, autoroles } });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:roles',
      detail: 'autoroles saved',
    });
    res.json({ autoroles });
  })
);

router.post(
  '/guilds/:guildId/modules/roles/rr',
  platformActionLimit, // every save publishes
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const { config: cfg, enabled: rolesOn } = await getGuildModule(guild.id, 'roles');
    const list = Array.isArray(cfg.reactionMessages) ? cfg.reactionMessages : [];

    const channelId = /^\d{17,20}$/.test(req.body.channelId ?? '') ? req.body.channelId : '';
    if (!channelId) return res.status(400).json({ error: 'Pick a channel.' });

    const style = ['buttons', 'select'].includes(req.body.style) ? req.body.style : 'reaction';
    const { pairs, errors } = buildReactionPairs(
      Array.isArray(req.body.pairs) ? req.body.pairs.map((row) => row ?? {}) : [],
      style,
      guild
    );
    if (errors.length) return res.status(400).json({ error: errors.join(' ') });

    const id = /^\d+$/.test(req.body.id ?? '') ? req.body.id : String(Date.now());
    const existing = list.find((x) => String(x.id) === id);
    if (!existing && reactionMessagesFull(list.length)) {
      return res.status(400).json({
        error: `This server already has the maximum of ${ROLES_LIMITS.reactionMessages.maxItems} reaction-role messages.`,
      });
    }
    const rm = {
      id,
      channelId,
      messageId: existing?.messageId || '',
      style,
      ...normaliseReactionMessage(req.body),
      pairs,
    };
    // The guard on the save below would refuse a role this person may not hand out, but only
    // after the message was posted: check first, so a refused set never reaches the channel.
    // This save switches the module on, which checks everything it holds, not only this set.
    await checkModuleGrants('roles', rolesOn ? cfg : {}, {
      ...cfg,
      reactionMessages: existing ? list.map((x) => (String(x.id) === id ? rm : x)) : [...list, rm],
    });
    // Re-publishing after a style change: drop the old message so the new one is
    // posted cleanly (components vs reactions differ enough that editing is messy).
    if (existing && existing.style && existing.style !== style && existing.messageId) {
      const oldCh = guild.channels.cache.get(existing.channelId);
      const oldMsg = oldCh && (await oldCh.messages.fetch(existing.messageId).catch(() => null));
      if (oldMsg) await oldMsg.delete().catch(() => {});
      rm.messageId = '';
    }

    const saveSet = (entry) =>
      setGuildModule(guild.id, 'roles', {
        enabled: true,
        config: {
          ...cfg,
          reactionMessages: existing ? list.map((x) => (String(x.id) === id ? entry : x)) : [...list, entry],
        },
      });
    let publishError = null;
    let stored = false;
    try {
      // A new post is stored before the old one is deleted (see publishComposed).
      rm.messageId = await publishReactionMessage(guild, rm, existing?.channelId, async (post) => {
        await saveSet({ ...rm, ...post });
        // Stored: from here on `rm` is the new pair, so nothing that fails later can write the old one.
        Object.assign(rm, post);
        stored = true;
      });
    } catch (err) {
      publishError = err.message;
      log.error('roles', 'publish reaction message failed:', err.message);
      // The old post is still where it was: keep its channel stored next to its message id.
      if (!stored && existing && rm.messageId) rm.channelId = existing.channelId;
    }

    await saveSet(rm);
    await recordAudit(guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:roles',
      detail: `${existing ? 'updated' : 'created'} reaction-role set`,
    });
    // The set is saved either way — a publish failure is surfaced as a
    // notice, not an error response, so the caller doesn't lose the edit.
    res.json({ reactionMessage: rm, error: publishError });
  })
);

router.post(
  '/guilds/:guildId/modules/roles/rr/:id/delete',
  asyncHandler(async (req, res) => {
    const guild = req.guild;
    const cfg = (await getGuildModule(guild.id, 'roles')).config;
    const list = Array.isArray(cfg.reactionMessages) ? cfg.reactionMessages : [];
    const rm = list.find((x) => String(x.id) === req.params.id);
    if (rm?.messageId && rm.channelId) {
      const ch = guild.channels.cache.get(rm.channelId);
      const m = ch && (await ch.messages.fetch(rm.messageId).catch(() => null));
      if (m) await m.delete().catch(() => {});
    }
    await setGuildModule(guild.id, 'roles', {
      config: { ...cfg, reactionMessages: list.filter((x) => String(x.id) !== req.params.id) },
    });
    await recordAudit(guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:roles',
      detail: 'deleted reaction-role set',
    });
    res.json({ ok: true });
  })
);

// --- Custom commands (mirrors guilds.js's "Custom-command builder" section
// — commands live in the generic module config; actions arrive as real JSON
// here instead of a hidden-input string, since this is the JSON API.) ------

router.get(
  '/guilds/:guildId/modules/custom-commands/list',
  asyncHandler(async (req, res) => {
    const { config } = await getGuildModule(req.guild.id, 'custom-commands');
    const { commands } = normaliseCustomCommands(config);
    // A command made before a built-in of the same name existed is skipped at sync: flag it.
    const reserved = reservedCommandNames(clientOfGuild(req.guild));
    // Discord registers only the first `room` commands, in list order (the same number the sync uses), and not
    // the ones that are switched off by a built-in of the same name. Fluxer has no slash commands and so no
    // such limit.
    const limited = guildSupports(req.guild, 'slashCommands');
    const room = limited ? customCommandRoom(req.guild) : null;
    let registered = 0;
    const flagged = commands.map((c) => {
      const isReserved = reserved.has(c.name);
      const beyondLimit = limited && !isReserved && ++registered > room;
      return { ...c, reserved: isReserved, beyondLimit };
    });
    res.json({
      commands: flagged,
      registeredLimit: room,
      overLimit: flagged.filter((c) => c.beyondLimit).length,
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
      placeholders: CC_PLACEHOLDERS,
    });
  })
);

router.post(
  '/guilds/:guildId/modules/custom-commands/cmd',
  asyncHandler(async (req, res) => {
    const name = String(req.body.name ?? '')
      .trim()
      .toLowerCase();
    if (!NAME_RE.test(name)) {
      return res.status(400).json({ error: 'Invalid name — lowercase letters, numbers, - and _ only.' });
    }
    if (primaryClient()?.commands?.has(name)) {
      return res.status(400).json({ error: `/${name} is reserved by a built-in command.` });
    }

    const prev = normaliseCustomCommands((await getGuildModule(req.guild.id, 'custom-commands')).config);
    const id = /^\d+$/.test(req.body.id ?? '') ? String(req.body.id) : String(Date.now());
    const existing = prev.commands.find((c) => c.id === id);
    if (prev.commands.some((c) => c.name === name && c.id !== id)) {
      return res.status(400).json({ error: `/${name} already exists.` });
    }

    const merged = {
      id,
      name,
      description: req.body.description ?? '',
      actions: Array.isArray(req.body.actions) ? req.body.actions : [],
      allowedRoles: Array.isArray(req.body.allowedRoles) ? req.body.allowedRoles : [],
      allowedChannels: Array.isArray(req.body.allowedChannels) ? req.body.allowedChannels : [],
      cooldownSeconds: req.body.cooldownSeconds ?? 0,
    };
    const nextList = existing
      ? prev.commands.map((c) => (c.id === id ? merged : c))
      : [...prev.commands, merged];
    const config = normaliseCustomCommands({ commands: nextList });

    if (!config.commands.some((c) => c.id === id)) {
      return res.status(400).json({ error: 'Every action was empty — add at least one message, role, etc.' });
    }

    await setGuildModule(req.guild.id, 'custom-commands', { enabled: true, config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:custom-commands',
      detail: `${existing ? 'updated' : 'created'} /${name}`,
    });
    await syncGuildCustomCommands(req.guild).catch((err) =>
      log.error('custom-commands', 'sync after save failed:', err.message)
    );
    res.json({ command: config.commands.find((c) => c.id === id) });
  })
);

router.post(
  '/guilds/:guildId/modules/custom-commands/cmd/:id/delete',
  asyncHandler(async (req, res) => {
    const prev = normaliseCustomCommands((await getGuildModule(req.guild.id, 'custom-commands')).config);
    const config = normaliseCustomCommands({
      commands: prev.commands.filter((c) => c.id !== req.params.id),
    });
    await setGuildModule(req.guild.id, 'custom-commands', { config });
    await recordAudit(req.guild.id, {
      actor: moderatorDisplayName(req),
      action: 'module:custom-commands',
      detail: 'deleted a command',
    });
    await syncGuildCustomCommands(req.guild).catch((err) =>
      log.error('custom-commands', 'sync after delete failed:', err.message)
    );
    res.json({ ok: true });
  })
);

export default router;
