// Import of a configuration export (GET /guilds/:id/export) into a server.
//
// Nothing here writes the file's JSON into the database. Every module config goes through the
// module's own normaliser (the one its settings route uses) and the same writer the settings
// routes use (db/modules.js setGuildModule, which runs the role-grant guard), so the stored
// result is what saving the same values in the dashboard would store.
//
// The file comes from another server, so before it reaches a normaliser:
//   * channel, role, category and emoji ids that this server does not have are cleared;
//   * ids of posted messages (messageId, lastMessageId) are cleared, they belong to the other server;
//   * <#id> and <@&id> mentions of channels and roles this server does not have are removed from text.
//
// The preview (planImport) changes nothing. applyImport reads the file again, plans against the
// server as it is now, and applies only the items the person ticked.
import { getModule, MODULES } from '../../modules/registry.js';
import { getGuildModule, setGuildModule } from '../../db/modules.js';
import {
  getGuildSettings,
  setModlogChannel,
  setEmbedColor,
  getCommandPrefix,
  setCommandPrefix,
  withoutEveryone,
} from '../../db/guildSettings.js';
import { getCommandOverrides, setCommandOverride } from '../../db/commandOverrides.js';
import { recordAudit } from '../../db/audit.js';
import { platformOfGuild, primaryClient } from '../../platform/platformOf.js';
import { commandPrefixError } from '../../lib/commandPrefix.js';
import { canPostInChannel } from './modlogChannel.js';
import { guildTextChannels } from './discord.js';
import { changedSettings } from '../../lib/configSnapshot.js';
import { mayTouchModule, namesFor } from './configUndo.js';
import { log } from '../../lib/log.js';
import { normaliseAfkConfig } from '../../modules/afk.js';
import { normaliseAppleConfig } from '../../modules/appleConnect.js';
import { normaliseAppealsConfig } from '../../modules/appeals.js';
import { normaliseApplicationsConfig } from '../../modules/lib/applicationsForm.js';
import { normaliseAutoReact } from '../../modules/autoReact.js';
import { normaliseAutoThreadsConfig } from '../../modules/autoThreads.js';
import { normaliseAutomodConfig } from '../../modules/automod.js';
import { normaliseAutoresponder } from '../../modules/autoresponder.js';
import { normaliseBirthdaysConfig } from '../../modules/birthdays.js';
import { normaliseCountingConfig } from '../../modules/counting.js';
import { normaliseEconomyConfig } from '../../modules/lib/economyConfig.js';
import { normaliseEventsConfig, refreshEventPosts, refreshPagePosts } from '../../modules/events.js';
import { normaliseGiveawaysConfig } from '../../modules/giveaways.js';
import { normaliseHoneypotConfig, ensureHoneypotMessages } from '../../modules/honeypot.js';
import { normaliseIntroductionsConfig, cancelIntroductionSessions } from '../../modules/introductions.js';
import { normaliseInviteTrackerConfig, primeGuild as primeInviteCache } from '../../modules/inviteTracker.js';
import { normaliseKickConfig } from '../../modules/kickAlerts.js';
import { normaliseLevelingConfig } from '../../modules/leveling.js';
import { LOG_EVENTS } from '../../modules/logging.js';
import { normaliseModerationConfig } from '../../modules/moderation.js';
import { normalisePollsConfig } from '../../modules/polls.js';
import { normaliseQuoteBoardConfig } from '../../modules/quoteBoard.js';
import { normaliseRssConfig } from '../../modules/rss.js';
import { normaliseAutoroles } from '../../modules/roles.js';
import { normaliseServerStats } from '../../modules/serverStats.js';
import { boardsToRescan, normaliseStarboard, scheduleRescan } from '../../modules/starboard.js';
import { normaliseStickyConfig } from '../../modules/sticky.js';
import { normaliseSuggestionsConfig } from '../../modules/suggestions.js';
import { normaliseTempRolesConfig } from '../../modules/tempRoles.js';
import { normaliseTempVoiceConfig } from '../../modules/tempVoice.js';
import { normaliseTicketsConfigKeeping } from '../../modules/tickets.js';
import { webBlockReason } from '../../modules/lib/ticketsWebStatus.js';
import { withTicketsLock } from '../../modules/ticketsWeb.js';
import { normaliseTwitchConfig } from '../../modules/twitchAlerts.js';
import { normaliseVerificationConfig, ensureVerifyMessage } from '../../modules/verification.js';
import { normaliseWelcomeChannelConfig } from '../../modules/welcomeChannel.js';
import { normaliseWelcomeConfig } from '../../modules/welcome.js';
import { syncGuildAutomod } from '../../bot/lib/automodSync.js';
import { cancelApplicationSessions } from '../../modules/applications.js';
import { clearScope } from '../../db/postedKeys.js';
import { afterLiveRoleChange, liveRoleInput } from '../../modules/liveRole.js';

/** The word a person types to confirm an import. */
export const IMPORT_CONFIRM_WORD = 'IMPORT';

export const EXPORT_KIND = 'guild-config-export';
export const EXPORT_VERSION = 1;

// Bounds on what a file may hold. The body is capped at 256 KB by the server; these keep a small but
// deeply nested file from costing much to walk.
const MAX_MODULES = 100;
const MAX_OVERRIDES = 300;
const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_MODULE_BYTES = 128 * 1024;

const MAX_CLEARED_PATHS = 12;

// The columns of guild_settings that decide who may use the dashboard (db/guildSettings.js).
const ACCESS_COLUMNS = ['bot_master_roles', 'dashboard_inbox_roles', 'dashboard_view_roles'];

const SNOWFLAKE = /^\d{17,20}$/;
const MENTION = /<(#|@&)(\d{17,20})>/g;

/** An error the person caused (a bad file); the route answers it with a 400. */
export class ImportError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ImportError';
    this.status = 400;
  }
}

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// --- Clearing ids from another server ------------------------------------------------------------

/** What an id under this property name is, or null when it is not one this server must own. */
function idKind(key) {
  const k = String(key).toLowerCase();
  if (/message_?id$/.test(k)) return 'message';
  if (k.includes('role')) return 'role';
  if (k.includes('channel') || k.includes('category') || k.includes('parent')) return 'channel';
  if (k.includes('emoji')) return 'emoji';
  return null;
}

const DROP = Symbol('drop');

/**
 * A copy of `value` without the ids this server cannot own (see the top of the file). A cleared id in a
 * list leaves the list, a cleared id in a field leaves the field empty. Prototype keys are dropped and the
 * walk is bounded.
 * @param {object} guild  the platform guild
 * @param {unknown} value
 * `emptied` counts the lists that became empty only because every id in them was cleared: an empty list of
 * allowed channels or roles can mean "no restriction".
 * @returns {{ value: unknown, cleared: Record<string, number>, paths: string[], emptied: number }}
 */
export function clearForeignIds(guild, value) {
  const cleared = { channel: 0, role: 0, message: 0, emoji: 0, mention: 0 };
  const paths = [];
  let emptied = 0;
  let nodes = 0;
  const owns = {
    channel: (id) => guild.channels?.cache?.has?.(id) ?? true,
    role: (id) => guild.roles?.cache?.has?.(id) ?? true,
    // A platform that does not list its emojis cannot say: keep them.
    emoji: (id) => (guild.emojis?.cache ? guild.emojis.cache.has(id) : true),
  };
  const note = (kind, path) => {
    cleared[kind] += 1;
    if (paths.length < MAX_CLEARED_PATHS) paths.push(path);
  };

  // `key` is the property the value hangs under, and stays the key for the items of an array.
  const walk = (v, key, path, depth, inList) => {
    nodes += 1;
    if (nodes > MAX_NODES) throw new ImportError('The file is too large to import.');
    if (depth > MAX_DEPTH) throw new ImportError('The file is nested too deeply to import.');
    if (Array.isArray(v)) {
      const out = [];
      v.forEach((item, i) => {
        const r = walk(item, key, `${path}[${i}]`, depth + 1, true);
        if (r !== DROP) out.push(r);
      });
      if (v.length > 0 && out.length === 0 && ['channel', 'role'].includes(idKind(key))) emptied += 1;
      return out;
    }
    if (isPlain(v)) {
      const out = {};
      for (const [k, item] of Object.entries(v)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        const r = walk(item, k, path ? `${path}.${k}` : k, depth + 1, false);
        if (r !== DROP) out[k] = r;
      }
      return out;
    }
    if (typeof v !== 'string') return v;
    if (SNOWFLAKE.test(v)) {
      const kind = idKind(key);
      if (kind === 'message' || (kind && !owns[kind](v))) {
        note(kind, path);
        return inList ? DROP : '';
      }
      return v;
    }
    return v.replace(MENTION, (whole, sign, id) => {
      const kind = sign === '#' ? 'channel' : 'role';
      if (owns[kind](id)) return whole;
      note('mention', path);
      return '';
    });
  };

  return { value: walk(value, '', '', 0, false), cleared, paths, emptied };
}

/** The warning for what was cleared, or null when nothing was. */
function clearedWarning(cleared, emptied = 0) {
  const count = (n, one, many) => (n ? `${n} ${n === 1 ? one : many}` : null);
  const missing = [
    count(cleared.channel, 'channel', 'channels'),
    count(cleared.role, 'role', 'roles'),
    count(cleared.emoji, 'custom emoji', 'custom emojis'),
    count(cleared.mention, 'channel or role mention', 'channel or role mentions'),
  ].filter(Boolean);
  const total = cleared.channel + cleared.role + cleared.emoji + cleared.mention;
  const out = [];
  if (total) {
    out.push(
      `${missing.join(', ')} from the file ${total === 1 ? 'is' : 'are'} not in this server and ${total === 1 ? 'was' : 'were'} cleared.`
    );
  }
  if (cleared.message) {
    const one = cleared.message === 1;
    out.push(
      `${one ? 'A posted message' : `${cleared.message} posted messages`} of the other server ${one ? 'is' : 'are'} not carried over; post ${one ? 'it' : 'them'} again here.`
    );
  }
  if (emptied) {
    out.push(
      `${emptied === 1 ? 'A list' : `${emptied} lists`} of channels or roles became empty. An empty list can mean no restriction, so check ${emptied === 1 ? 'it' : 'them'} after the import.`
    );
  }
  return out.length ? out.join(' ') : null;
}

// --- The change ----------------------------------------------------------------------------------

/**
 * What an item changes, as the change history keeps and shows it (lib/configSnapshot.js): the top-level
 * settings that differ, secrets masked, plus the names of the channels and roles in them. Null when nothing
 * differs.
 * @returns {{ before: object, after: object, names: Record<string, string> } | null}
 */
function changeOf(guild, before, after) {
  const change = changedSettings(before, after);
  return change ? { ...change, names: namesFor(guild, change.before, change.after) } : null;
}

// --- The modules that can be imported ---------------------------------------------------------------

/**
 * How each importable module turns a config from the file into the config to store, through the
 * normaliser of its settings route:
 *   prepare(cfg, prev, guild) -> the config to store (`prev` is what is stored now);
 *   after(guild, { config, enabled, previous, wasEnabled }) -> work the settings route does after saving;
 *   notes(guild, config) -> what applying does besides saving (posting a message, syncing AutoMod), for the
 *     preview, so it is known before the confirmation.
 * Fields the bot keeps itself (the ids of its own posts, trigger counters) come from `prev`, never the file.
 * A module that is not listed here is shown in the preview as "not imported" with the reason in SKIPPED.
 */
const channelName = (guild, id) => {
  const name = guild.channels?.cache?.get?.(id)?.name;
  return name ? `#${name}` : 'its channel';
};

const background = (what, p) =>
  p.catch((err) => log.warn('config-import', `${what} after import failed:`, err.message));

const IMPORTERS = {
  afk: { prepare: (c) => normaliseAfkConfig(c) },
  // Owner-only module: planned and applied only for a Sylo operator, through the same normaliser and
  // setGuildModule as the operator's own save (routes/v2Api.js).
  'apple-connect': { prepare: (c) => normaliseAppleConfig(c) },
  birthdays: { prepare: (c) => normaliseBirthdaysConfig(c) },
  // Like the route: only a role Sylo created for this server is kept (the list comes from what is stored, never
  // the file), and the same work as after a dashboard save follows (an old role comes off, a pass runs).
  'live-role': {
    prepare: (c, prev) => liveRoleInput(c, prev).config,
    after: (guild, { previous, wasEnabled }) =>
      background('live role', afterLiveRoleChange(guild, { prevConfig: previous, prevEnabled: wasEnabled })),
  },
  counting: { prepare: (c) => normaliseCountingConfig(c) },
  moderation: { prepare: (c) => normaliseModerationConfig(c) },
  'auto-threads': {
    // Like the route: a rule for a channel that is not a text or announcement channel of this server could
    // never work, so it is left out.
    prepare: (c, _prev, guild) => {
      const allowed = new Set(guildTextChannels(guild).map((ch) => ch.id));
      const config = normaliseAutoThreadsConfig(c);
      config.rules = config.rules.filter((r) => allowed.has(r.channelId));
      return config;
    },
  },
  autoresponder: { prepare: (c) => normaliseAutoresponder(c) },
  'twitch-alerts': { prepare: (c) => normaliseTwitchConfig(c) },
  'kick-alerts': { prepare: (c) => normaliseKickConfig(c) },
  rss: {
    prepare: (c) => normaliseRssConfig(c),
    // Dedup state of a feed that is gone, so adding the same address again starts fresh.
    after: async (guild, { config, previous }) => {
      const kept = new Set((config.feeds ?? []).map((f) => f.id));
      for (const f of previous.feeds ?? []) if (!kept.has(f.id)) await clearScope(guild.id, `rss:${f.id}`);
    },
  },
  appeals: { prepare: (c) => normaliseAppealsConfig(c) },
  giveaways: { prepare: (c) => normaliseGiveawaysConfig(c) },
  tickets: {
    // What is stored for web tickets stays (a file from before they existed, or from another server, must not switch
    // them off or bring that server's panels along): the panels are always this server's own, and web tickets are
    // switched on by a file only where this instance can run them.
    prepare: (c, prev, guild) => {
      const config = normaliseTicketsConfigKeeping(c, prev, guild, { enableWeb: !webBlockReason(guild) });
      config.staffRoles = withoutEveryone(guild.id, config.staffRoles);
      return config;
    },
  },
  'server-stats': { prepare: (c) => normaliseServerStats(c) },
  'invite-tracker': {
    prepare: (c) => normaliseInviteTrackerConfig(c),
    after: (guild, { enabled }) =>
      enabled ? background('invite cache', primeInviteCache(guild)) : undefined,
  },
  leveling: {
    // The public leaderboard switch lives on the Leaderboard page, like in the settings route.
    prepare: (c, prev) =>
      normaliseLevelingConfig({ ...c, publicLeaderboard: prev.publicLeaderboard !== false }),
  },
  polls: { prepare: (c) => normalisePollsConfig(c) },
  'temp-voice': { prepare: (c) => normaliseTempVoiceConfig(c) },
  'quote-board': { prepare: (c) => normaliseQuoteBoardConfig(c) },
  suggestions: {
    prepare: (c, prev) => normaliseSuggestionsConfig({ ...c, logMode: c.logMode ?? prev.logMode }),
  },
  'temp-roles': { prepare: (c) => normaliseTempRolesConfig(c) },
  economy: { prepare: (c) => normaliseEconomyConfig(c) },
  events: {
    prepare: (c) => normaliseEventsConfig(c),
    // What the settings route and the toggle do: the posts gain or lose their page link when the pages are
    // switched, and every post is refreshed when the module is switched on or off.
    after: (guild, { previous, config, enabled, wasEnabled }) => {
      if (previous.publicPages !== config.publicPages) {
        background('event posts', refreshEventPosts(guild.id));
      }
      if (enabled !== wasEnabled) background('event posts', refreshPagePosts(guild.id));
    },
  },
  introductions: {
    prepare: (c, prev) =>
      normaliseIntroductionsConfig({
        ...c,
        promptChannelId: prev.promptChannelId,
        promptMessageId: prev.promptMessageId,
      }),
  },
  // The panels are rows of their own (not settings), so an import never touches them.
  applications: {
    prepare: (c) => normaliseApplicationsConfig(c),
  },
  starboard: {
    prepare: (c) => normaliseStarboard(c),
    // Catch up on messages that already clear a new or lowered bar, like the settings route.
    after: (guild, { config, previous }) => {
      for (const board of boardsToRescan(normaliseStarboard(previous).boards, config.boards)) {
        scheduleRescan(guild, board);
      }
    },
    notes: (_guild, config, previous) =>
      boardsToRescan(normaliseStarboard(previous).boards, config.boards).length
        ? ['Applying this also checks existing messages for the new or lowered star counts.']
        : [],
  },
  sticky: { prepare: (c, prev) => normaliseStickyConfig(c, prev) },
  'auto-react': { prepare: (c) => normaliseAutoReact(c) },
  automod: {
    // The fields the settings form sends, with deleteMessage on, as the route does.
    prepare: (c) =>
      normaliseAutomodConfig({
        deleteMessage: true,
        timeoutMinutes: c.timeoutMinutes,
        exemptChannels: c.exemptChannels,
        exemptRoles: c.exemptRoles,
        native: c.native,
        rules: c.rules,
      }),
    notes: () => ["Applying this also updates Discord's native AutoMod rules."],
    after: (guild, { config, enabled }) =>
      background(
        'native automod sync',
        syncGuildAutomod(
          guild,
          enabled ? config : { ...config, native: { ...config.native, enabled: false } }
        )
      ),
  },
  verification: {
    prepare: (c, prev) => normaliseVerificationConfig({ ...c, messageId: prev.messageId }),
    notes: (guild, config) =>
      config.channelId
        ? [
            `Applying this posts or updates the verification message in ${channelName(guild, config.channelId)}.`,
          ]
        : [],
    after: (guild, { config }) => background('verification message', ensureVerifyMessage(guild, config)),
  },
  honeypot: {
    prepare: (c, prev) => {
      const byChannel = new Map((prev.messages ?? []).map((m) => [m.channelId, m]));
      const counts = new Map((prev.channels ?? []).map((ch) => [ch.channelId, ch]));
      return normaliseHoneypotConfig({
        exemptRoles: c.exemptRoles,
        channels: (Array.isArray(c.channels) ? c.channels : []).map((ch) => ({
          ...ch,
          triggerCount: counts.get(ch.channelId)?.triggerCount ?? 0,
        })),
        messages: (Array.isArray(c.messages) ? c.messages : []).map((m) => ({
          ...m,
          messageId: byChannel.get(m.channelId)?.messageId ?? '',
          triggerCount: byChannel.get(m.channelId)?.triggerCount ?? 0,
        })),
      });
    },
    notes: (_guild, config) =>
      config.messages.length
        ? [
            `Applying this posts or updates the bait ${config.messages.length === 1 ? 'message' : 'messages'} in ${config.messages.length} ${config.messages.length === 1 ? 'channel' : 'channels'}.`,
          ]
        : [],
    after: (guild, { config }) => background('honeypot messages', ensureHoneypotMessages(guild, config)),
  },
  logging: {
    prepare: (c) => ({
      channel: SNOWFLAKE.test(c.channel ?? '') ? c.channel : '',
      events: Object.fromEntries(LOG_EVENTS.map(([key]) => [key, Boolean(c.events?.[key])])),
    }),
  },
  'free-games': {
    prepare: (c) => ({
      channelId: SNOWFLAKE.test(c.channelId ?? '') ? c.channelId : '',
      roleId: SNOWFLAKE.test(c.roleId ?? '') ? c.roleId : '',
    }),
  },
  'welcome-channel': {
    // The message the other server posted is not this server's; publishing it here is a separate step.
    prepare: (c, prev) => normaliseWelcomeChannelConfig({ ...c, messageId: prev.messageId }),
  },
  welcome: {
    // Like the route: an export from before the "when to welcome" fields keeps what is stored, instead of
    // switching the server back to welcoming on join.
    prepare: (c, prev, guild) =>
      normaliseWelcomeConfig(
        {
          ...c,
          trigger: c.trigger === undefined ? prev.trigger : c.trigger,
          triggerRoleIds: c.triggerRoleIds === undefined ? prev.triggerRoleIds : c.triggerRoleIds,
        },
        guild,
        { prev }
      ),
  },
  roles: {
    // Only the roles given to new members: a reaction-role set is a posted message with its own buttons.
    prepare: (c, prev) => ({ ...prev, autoroles: normaliseAutoroles(c.autoroles) }),
  },
};

/** Why a module of the file is not imported, by module id; the rest is "not available here". */
const SKIPPED = {
  'custom-commands':
    'Custom commands are registered with the platform one by one, so they are in the file but not imported; build them in the module.',
  reminders: 'Reminders are in the file but not imported yet; create them in the module.',
  'youtube-alerts': 'YouTube channels are looked up when you add them; add them in the module.',
  bridge:
    'A bridge joins two servers and needs both to agree with a code, so it cannot be imported; set it up in the module.',
  insights: 'Server insights has nothing to configure.',
  'game-stats': 'Game stats has nothing to configure.',
  'channel-cleanup':
    'Cleanup schedules live in their own list, which is not imported; add them in the module.',
  github: 'GitHub watches hold secrets and live in their own list; add them in the module.',
};

/** The part of the roles module the export carries and this import leaves alone, for a note. */
const ROLES_NOTE =
  'Reaction-role sets are in the file but not imported, because each is a posted message; only the roles for new members are.';

// --- Reading the file ------------------------------------------------------------------------------------

/**
 * The parts of an export file this import reads, checked. Throws an ImportError for a file that is not a
 * Sylo configuration export.
 * @param {unknown} doc
 */
export function readExport(doc) {
  if (!isPlain(doc) || doc.sylo !== EXPORT_KIND) {
    throw new ImportError('This is not a Sylo configuration export.');
  }
  if (doc.version !== EXPORT_VERSION) {
    throw new ImportError(
      `This export has version ${String(doc.version).slice(0, 20)}, which this Sylo cannot import.`
    );
  }
  const modules = Array.isArray(doc.modules) ? doc.modules : [];
  if (modules.length > MAX_MODULES) throw new ImportError(`The file lists more than ${MAX_MODULES} modules.`);
  const overrides = Array.isArray(doc.commandOverrides) ? doc.commandOverrides : [];
  if (overrides.length > MAX_OVERRIDES) {
    throw new ImportError(`The file lists more than ${MAX_OVERRIDES} command limits.`);
  }
  const seen = new Set();
  const cleanModules = [];
  for (const m of modules) {
    if (!isPlain(m) || typeof m.moduleId !== 'string' || !m.moduleId || m.moduleId.length > 64) continue;
    if (seen.has(m.moduleId)) throw new ImportError(`The module ${m.moduleId.slice(0, 40)} is listed twice.`);
    seen.add(m.moduleId);
    const config = isPlain(m.config) ? m.config : {};
    // A file nested deeper than the JSON writer can follow throws a RangeError: that is a bad file too.
    let size;
    try {
      size = JSON.stringify(config).length;
    } catch {
      throw new ImportError('The file is nested too deeply to import.');
    }
    if (size > MAX_MODULE_BYTES) {
      throw new ImportError(`The settings of ${m.moduleId.slice(0, 40)} are too large to import.`);
    }
    cleanModules.push({
      moduleId: m.moduleId,
      enabled: typeof m.enabled === 'boolean' ? m.enabled : null,
      config,
    });
  }
  return {
    sourceGuildId: typeof doc.guildId === 'string' ? doc.guildId.slice(0, 40) : null,
    exportedAt: typeof doc.exportedAt === 'string' ? doc.exportedAt.slice(0, 40) : null,
    settings: isPlain(doc.settings) ? doc.settings : null,
    modules: cleanModules,
    overrides: overrides.filter((o) => isPlain(o) && typeof o.command === 'string' && o.command.length <= 64),
  };
}

// --- Planning -------------------------------------------------------------------------------------------

/**
 * One item of the plan. `todo` (what applying it needs) is kept out of what the preview sends.
 * @typedef {object} PlanItem
 * @property {string} key         'settings', 'module:<id>' or 'command:<name>'
 * @property {'settings'|'module'|'command'} kind
 * @property {string} label
 * @property {'change'|'same'|'skip'} status
 * @property {string[]} notes     warnings and reasons, plain sentences
 * @property {{ before: object, after: object, names: object } | null} change  what it changes, see changeOf
 */

const toItem = (key, kind, label, rest) => ({ key, kind, label, notes: [], change: null, ...rest });

async function planSettings(guild, file) {
  const raw = file.settings;
  if (!raw) return null;
  const notes = [];
  const stored = (await getGuildSettings(guild.id)) ?? {};
  const before = {
    modlogChannelId: stored.modlog_channel_id ?? '',
    embedColor: Number.isInteger(stored.embed_color)
      ? `#${stored.embed_color.toString(16).padStart(6, '0')}`
      : '',
    commandPrefix: stored.command_prefix ?? '',
  };
  const after = { ...before };
  const todo = {};
  // Who may open or change this dashboard (the bot-master, Inbox and View roles) is never imported: a file
  // from another server must not be able to hand out access. Only the three settings below are read.
  if (ACCESS_COLUMNS.some((c) => c in raw)) {
    notes.push('The dashboard access roles in the file are never imported.');
  }

  if (SNOWFLAKE.test(raw.modlog_channel_id ?? '')) {
    if (
      guild.channels?.cache?.has?.(raw.modlog_channel_id) &&
      canPostInChannel(guild, raw.modlog_channel_id)
    ) {
      after.modlogChannelId = raw.modlog_channel_id;
      todo.modlog = raw.modlog_channel_id;
    } else {
      notes.push(
        'The mod-log channel from the file is not in this server, or Sylo cannot post there, so it stays as it is.'
      );
    }
  }
  if (Number.isInteger(raw.embed_color) && raw.embed_color >= 0 && raw.embed_color <= 0xffffff) {
    after.embedColor = `#${raw.embed_color.toString(16).padStart(6, '0')}`;
    todo.color = raw.embed_color;
  }
  if (typeof raw.command_prefix === 'string' && raw.command_prefix.trim()) {
    const prefix = raw.command_prefix.trim();
    if (platformOfGuild(guild) === 'discord') {
      notes.push('The command prefix is for Fluxer servers; Discord uses slash commands, so it is left out.');
    } else if (commandPrefixError(prefix)) {
      notes.push(`The command prefix from the file is not allowed: ${commandPrefixError(prefix)}`);
    } else {
      after.commandPrefix = prefix;
      todo.prefix = prefix;
    }
  }
  const change = changeOf(guild, before, after);
  return toItem('settings', 'settings', 'Server settings', {
    status: change ? 'change' : 'same',
    notes,
    change,
    todo,
  });
}

async function planModule(guild, entry, { owner = false } = {}) {
  const { moduleId } = entry;
  const label = getModule(moduleId)?.name ?? moduleId;
  const key = `module:${moduleId}`;
  const skip = (why) => toItem(key, 'module', label, { status: 'skip', notes: [why] });
  const mod = getModule(moduleId);
  if (!mod) return skip('This Sylo has no module with this name.');
  if (!mayTouchModule(moduleId, owner)) return skip('Only a Sylo operator can set this module up.');
  if (SKIPPED[moduleId]) return skip(SKIPPED[moduleId]);
  const importer = IMPORTERS[moduleId];
  if (!importer) return skip('This module cannot be imported yet.');

  const current = await getGuildModule(guild.id, moduleId);
  const stored = isPlain(current.config) ? current.config : {};
  const { value: cleaned, cleared, paths, emptied } = clearForeignIds(guild, entry.config);
  let config;
  try {
    config = importer.prepare(cleaned, stored, guild);
  } catch (err) {
    // A shape the normaliser cannot read at all: the item is reported, the rest of the file still imports.
    log.warn('config-import', `${moduleId} could not be read from the file:`, err.message);
    return skip('The settings of this module in the file could not be read.');
  }
  const enabled = entry.enabled ?? current.enabled;

  // Both sides through the normaliser, so a module that was never saved compares as its defaults.
  const before = {
    enabled: current.enabled,
    ...flatConfig(moduleId, importer.prepare(stored, stored, guild)),
  };
  const after = { enabled, ...flatConfig(moduleId, config) };
  const change = changeOf(guild, before, after);
  const notes = [];
  const warning = clearedWarning(cleared, emptied);
  if (warning) notes.push(warning);
  if (moduleId === 'roles') notes.push(ROLES_NOTE);
  // What applying does besides saving, shown before the confirmation.
  if (change) notes.push(...(importer.notes?.(guild, config, stored) ?? []));
  return toItem(key, 'module', label, {
    status: change ? 'change' : 'same',
    notes,
    change,
    cleared,
    clearedPaths: paths,
    // `cleaned` and `entryEnabled`: so a module whose stored part can change under the import (tickets: the panels the
    // dashboard publishes) can be worked out again at the moment of writing.
    todo: { config, enabled, importer, previous: stored, cleaned, entryEnabled: entry.enabled },
  });
}

/** What the diff compares of a stored config: the roles module's reaction sets are left out of it. */
function flatConfig(moduleId, config) {
  if (moduleId === 'roles') return { autoroles: config?.autoroles ?? [] };
  return isPlain(config) ? config : {};
}

async function planOverride(guild, entry, current) {
  const name = String(entry.command).slice(0, 64);
  const key = `command:${name}`;
  const label = `/${name}`;
  if (!primaryClient()?.commands?.has(name)) {
    return toItem(key, 'command', label, { status: 'skip', notes: ['This Sylo has no such command.'] });
  }
  const { value, cleared, paths, emptied } = clearForeignIds(guild, {
    allowedChannels: Array.isArray(entry.allowedChannels) ? entry.allowedChannels : [],
    allowedRoles: Array.isArray(entry.allowedRoles) ? entry.allowedRoles : [],
  });
  const keepIds = (list) => list.filter((id) => SNOWFLAKE.test(String(id))).map(String);
  const next = {
    enabled: entry.enabled !== false,
    allowedChannels: keepIds(value.allowedChannels),
    allowedRoles: keepIds(value.allowedRoles),
  };
  const now = current.get(name) ?? { enabled: true, allowedChannels: [], allowedRoles: [] };
  const change = changeOf(
    guild,
    { enabled: now.enabled, allowedChannels: now.allowedChannels, allowedRoles: now.allowedRoles },
    next
  );
  const notes = [];
  const warning = clearedWarning(cleared, emptied);
  if (warning) notes.push(warning);
  return toItem(key, 'command', label, {
    status: change ? 'change' : 'same',
    notes,
    change,
    cleared,
    clearedPaths: paths,
    todo: { name, next },
  });
}

/**
 * What importing `doc` into `guild` would do, item by item. Changes nothing.
 * @param {object} guild
 * @param {unknown} doc  the parsed export
 * @param {{ owner?: boolean }} [opts]  `owner`: the person is a Sylo operator, so owner-only modules are
 *   planned too (anyone else gets them skipped)
 */
export async function planImport(guild, doc, { owner = false } = {}) {
  const file = readExport(doc);
  const items = [];
  const settings = await planSettings(guild, file);
  if (settings) items.push(settings);
  for (const entry of file.modules) items.push(await planModule(guild, entry, { owner }));
  const overrides = await getCommandOverrides(guild.id);
  for (const entry of file.overrides) items.push(await planOverride(guild, entry, overrides));
  return {
    source: {
      guildId: file.sourceGuildId,
      exportedAt: file.exportedAt,
      sameServer: file.sourceGuildId === guild.id,
    },
    notCarried:
      'In the file but not imported yet: reminders, reaction-role sets and custom commands. Not in the file at all: embed messages, the shop and member data.',
    items,
  };
}

/** The plan as the preview sends it: no internals. */
export function publicPlan(plan) {
  return {
    source: plan.source,
    notCarried: plan.notCarried,
    confirmWord: IMPORT_CONFIRM_WORD,
    items: plan.items.map(({ todo, ...item }) => {
      void todo;
      return item;
    }),
  };
}

// --- Applying ---------------------------------------------------------------------------------------

async function applyItem(guild, item, actor) {
  const t = item.todo;
  if (item.kind === 'settings') {
    if (t.modlog) await setModlogChannel(guild.id, t.modlog);
    if (t.color !== undefined) await setEmbedColor(guild.id, t.color);
    if (t.prefix !== undefined && t.prefix !== ((await getCommandPrefix(guild.id)) ?? '')) {
      await setCommandPrefix(guild.id, t.prefix);
    }
    await recordAudit(guild.id, { actor, action: 'settings:server', detail: 'imported from a file' });
    return;
  }
  if (item.kind === 'command') {
    await setCommandOverride(guild.id, t.name, t.next);
    // A command limit is not a module setting: it keeps no change of its own (and must not pick up a module's).
    await recordAudit(guild.id, {
      actor,
      action: `command:/${t.name}`,
      detail: 'imported from a file',
      change: null,
    });
    return;
  }
  const moduleId = item.key.slice('module:'.length);
  // Web ticket panels are published and removed in the dashboard while an import may be running: for tickets the
  // config is worked out again from what is stored when this write's turn comes, inside the same lock as those
  // changes, so a panel published a moment ago is neither dropped nor brought back.
  if (moduleId === 'tickets') {
    return withTicketsLock(guild.id, async () => {
      const now = await getGuildModule(guild.id, moduleId);
      const previous = isPlain(now.config) ? now.config : {};
      const fresh = {
        ...t,
        config: t.importer.prepare(t.cleaned, previous, guild),
        enabled: t.entryEnabled ?? now.enabled,
        previous,
      };
      await saveModule(guild, moduleId, fresh, actor, now.enabled);
    });
  }
  await saveModule(guild, moduleId, t, actor, (await getGuildModule(guild.id, moduleId)).enabled);
}

/** Write one imported module, record it, and do what the module does after a change. */
async function saveModule(guild, moduleId, t, actor, wasEnabled) {
  // Both go through setGuildModule, so the role-grant guard sees the roles this import would hand out.
  await setGuildModule(guild.id, moduleId, { config: t.config, enabled: t.enabled });
  await recordAudit(guild.id, {
    actor,
    action: `module:${moduleId}`,
    detail: `settings imported from a file${t.enabled !== wasEnabled ? (t.enabled ? ', turned on' : ', turned off') : ''}`,
  });
  // What a toggle does besides the flag.
  if (!t.enabled && moduleId === 'introductions') cancelIntroductionSessions(guild.id);
  if (!t.enabled && moduleId === 'applications') cancelApplicationSessions(guild.id);
  await t.importer.after?.(guild, { config: t.config, enabled: t.enabled, previous: t.previous, wasEnabled });
}

/**
 * Apply the ticked items of `doc`. Each item is planned again against the server as it is now. One item
 * failing does not stop the others; its result says why (a role the person may not hand out, for one).
 * @param {object} guild
 * @param {unknown} doc
 * @param {string[]} keys  the item keys to apply
 * @param {{ actor: string, owner?: boolean }} opts
 * @returns {Promise<{ results: { key: string, label: string, ok: boolean, error?: string }[] }>}
 */
export async function applyImport(guild, doc, keys, { actor, owner = false }) {
  const plan = await planImport(guild, doc, { owner });
  const wanted = new Set(keys);
  const results = [];
  let applied = 0;
  for (const item of plan.items) {
    if (!wanted.has(item.key)) continue;
    if (item.status !== 'change') {
      results.push({
        key: item.key,
        label: item.label,
        ok: false,
        error: item.status === 'skip' ? (item.notes[0] ?? 'Not imported.') : 'Nothing to change.',
      });
      continue;
    }
    try {
      await applyItem(guild, item, actor);
      applied += 1;
      results.push({ key: item.key, label: item.label, ok: true });
    } catch (err) {
      if (!err?.status || err.status >= 500) log.error('config-import', `${item.key} failed:`, err);
      results.push({
        key: item.key,
        label: item.label,
        ok: false,
        error: err?.status && err.status < 500 ? err.message : 'Could not be saved.',
      });
    }
  }
  const unknown = [...wanted].filter((k) => !plan.items.some((i) => i.key === k));
  for (const k of unknown) results.push({ key: k, label: k, ok: false, error: 'Not in the file.' });
  if (applied) {
    await recordAudit(guild.id, {
      actor,
      action: 'import:config',
      // The summary of the items above, each of which kept its own change.
      change: null,
      detail: `imported ${applied} item${applied === 1 ? '' : 's'} from a configuration file`,
    });
  }
  return { results };
}

/** Module ids the import can write, for tests and the docs. */
export const IMPORTABLE_MODULES = Object.keys(IMPORTERS);
export const KNOWN_MODULE_IDS = MODULES.map((m) => m.id);
