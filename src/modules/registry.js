// Registry of dashboard modules. A module is a feature group that can be
// toggled and configured per guild (like MEE6/Dyno plugins). Phase 1 defines
// the catalogue and enable state; later phases attach behaviour (event
// handlers, commands) and richer settings.
import { config } from '../config.js';

/**
 * @typedef {Object} ModuleDef
 * @property {string} id                Stable id, used as the DB key and URL slug.
 * @property {string} name              Display name.
 * @property {string} description       One-line summary for the module list.
 * @property {string} icon             Emoji shown in the sidebar.
 * @property {string[]} requiredIntents Privileged intents the module needs
 *   ("GuildMembers", "MessageContent", "GuildPresences"). Empty = works with the base intents.
 * @property {boolean} defaultEnabled   Whether it is on by default in a new guild.
 * @property {boolean} configurable     Whether it has a settings panel yet.
 * @property {boolean} [beta]           Shows a "Beta" tag wherever the module is listed.
 *   Set on a newly-added module and removed once it's proven stable in practice.
 * @property {boolean} [ownerOnly]   Only the Sylo owner (OWNER_IDS / FLUXER_OWNER_IDS) may see,
 *   enable, configure or read it: hidden from everyone else and refused server-side
 *   (see web/middleware/ownerOnlyModules.js).
 * @property {Array<'discord' | 'fluxer'>} [platforms]  Only these platforms can run it (all when left out):
 *   on any other platform the module has no card, cannot be switched on and does nothing.
 */

/** @type {ModuleDef[]} */
export const MODULES = [
  {
    id: 'moderation',
    name: 'Moderation',
    description: 'Mod-log channel, warning thresholds, mute role, ban manager.',
    icon: '🛡️',
    requiredIntents: [],
    defaultEnabled: true,
    configurable: true,
  },
  {
    id: 'logging',
    name: 'Server logging',
    description: 'Send member, message, role and channel events to log channels.',
    icon: '📝',
    requiredIntents: ['GuildMembers', 'MessageContent'],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'tickets',
    name: 'Tickets',
    description: 'Members DM the bot; staff read and reply from this dashboard.',
    icon: '🎫',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'roles',
    name: 'Reaction roles & autoroles',
    description: 'Self-assign roles from a message; roles automatically on join.',
    icon: '🎭',
    requiredIntents: ['GuildMembers'],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'verification',
    name: 'Verification',
    description: 'Gate new members behind a Verify button or a captcha before they get a role.',
    icon: '✅',
    requiredIntents: ['GuildMembers'],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'welcome',
    name: 'Welcome & leave',
    description: 'Greet new members and announce departures.',
    icon: '👋',
    requiredIntents: ['GuildMembers'],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'birthdays',
    name: 'Birthdays',
    description: 'Members save their birthday; Sylo posts a greeting and can grant a role for the day.',
    icon: '🎂',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'welcome-channel',
    name: 'Welcome channel',
    description: 'Build one rich, pinned message for a dedicated read-only welcome channel.',
    icon: '📢',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'custom-commands',
    name: 'Custom commands',
    description:
      'Build /slash commands from an ordered list of actions: reply, post to a channel, add or remove a role.',
    icon: '⌨️',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'autoresponder',
    name: 'Autoresponder',
    description: 'Automatically reply when a message matches a trigger phrase.',
    icon: '💬',
    requiredIntents: ['MessageContent'],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'auto-react',
    name: 'Auto-react',
    description: 'Automatically react — and optionally add or remove a role — for chosen users or roles.',
    icon: '🎯',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'reminders',
    name: 'Reminders',
    description: 'Post a text or embed message to a channel — once, or on a repeating schedule.',
    icon: '⏰',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'sticky',
    name: 'Sticky messages',
    description: 'Keep a message pinned to the bottom of a channel by re-posting it.',
    icon: '📌',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'counting',
    name: 'Counting',
    description: 'Members count upward one number at a time in a dedicated channel.',
    icon: '🔢',
    requiredIntents: ['MessageContent'],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'leveling',
    name: 'Leveling',
    description: 'XP and levels from activity, with role rewards and a leaderboard.',
    icon: '📈',
    requiredIntents: ['GuildMembers'],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'automod',
    name: 'Auto-moderation',
    description: 'Filter invites, links, spam, caps and banned words automatically.',
    icon: '🚦',
    requiredIntents: ['MessageContent'],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'honeypot',
    name: 'Honeypot',
    description: 'Trap channels and messages that instantly punish scrapers and raid bots.',
    icon: '🍯',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
    beta: true,
  },
  {
    id: 'afk',
    name: 'AFK',
    description: 'Members mark themselves away; Sylo replies to anyone who mentions them.',
    icon: '💤',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'server-stats',
    name: 'Server statistics',
    description: 'Keep voice channels named with live member / role / boost counts.',
    icon: '📊',
    requiredIntents: ['GuildMembers'],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'free-games',
    name: 'Free games',
    description: 'Announce games that become free to claim on the Epic Games Store.',
    icon: '🎮',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'appeals',
    name: 'Ban appeals',
    description: 'DM banned members a link to an appeal form; staff accept or deny it here.',
    icon: '⚖️',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'temp-voice',
    name: 'Temporary voice channels',
    description:
      'Join-to-create hubs: join one to spawn your own voice (and text) channel, controlled with /voice-* commands.',
    icon: '🎙️',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'starboard',
    name: 'Starboard',
    description: 'Re-post messages that get enough of a reaction into a highlights channel.',
    icon: '⭐',
    requiredIntents: ['MessageContent'],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'invite-tracker',
    name: 'Invite tracker',
    description: 'Track who invited each new member and rank inviters on a leaderboard.',
    icon: '📨',
    requiredIntents: ['GuildMembers'],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'polls',
    name: 'Polls',
    description: 'Members create reaction polls with /poll; they auto-close on a timer or vote cap.',
    icon: '🗳️',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'twitch-alerts',
    name: 'Twitch alerts',
    description: 'Announce in a channel when a Twitch streamer goes live.',
    icon: '📺',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'youtube-alerts',
    name: 'YouTube alerts',
    description: "Announce a channel's new uploads and when it goes live.",
    icon: '▶️',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'kick-alerts',
    name: 'Kick alerts',
    description: 'Announce in a channel when a Kick.com streamer goes live.',
    icon: '🟢',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'rss',
    name: 'RSS alerts',
    description: 'Post new items from RSS/Atom feeds — plus Reddit, Mastodon and Bluesky handles.',
    icon: '📰',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'apple-connect',
    name: 'App Store Connect',
    description:
      'Alerts for your Apple apps: version review state, builds, reviews, TestFlight and certificate expiry. Owner only.',
    icon: '🍎',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
    beta: true,
    ownerOnly: true,
  },
  {
    id: 'insights',
    name: 'Server insights',
    description: 'Track messages, joins and leaves per day and chart server activity over time.',
    icon: '📈',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: false,
  },
  {
    id: 'giveaways',
    name: 'Giveaways',
    description: 'Run prize giveaways with an Enter button; winners drawn automatically at the end time.',
    icon: '🎉',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'events',
    name: 'Events',
    description:
      'Schedule events with Join / Maybe / Leave sign-ups, a participant role and a reminder before the start.',
    icon: '📅',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
    beta: true,
  },
  {
    id: 'suggestions',
    name: 'Suggestions',
    description:
      'Members post ideas with /suggest; others vote 👍 / 👎, staff approve or deny with a reason, and decided ideas can move to a log channel.',
    icon: '💡',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
    beta: true,
  },
  {
    id: 'temp-roles',
    name: 'Temporary roles',
    description:
      'Give a member a role for a set time with /temprole add; Sylo takes it back automatically and notes it in the mod log.',
    icon: '⏳',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
    beta: true,
  },
  {
    id: 'live-role',
    name: 'Live role',
    description:
      'Give members a role while they stream (their Discord status shows "Streaming"), and optionally post a link to the stream.',
    icon: '🔴',
    // Presence to see who streams; the member list so Discord's role data in the cache is current.
    requiredIntents: ['GuildPresences', 'GuildMembers'],
    defaultEnabled: false,
    configurable: true,
    beta: true,
    // Fluxer sends no presence (status or activities) to bots.
    platforms: ['discord'],
  },
  {
    id: 'auto-threads',
    name: 'Auto threads',
    description: 'Open a thread for every new post in chosen channels, named from a template. Discord only.',
    icon: '🧵',
    requiredIntents: ['MessageContent'],
    defaultEnabled: false,
    configurable: true,
    beta: true,
  },
  {
    id: 'quote-board',
    name: 'Quote board',
    description:
      'Save memorable messages with the "Save quote" menu or /quote save, show them with /quote random, search and user, and optionally list them on a public page.',
    icon: '💬',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
    beta: true,
  },
  {
    id: 'introductions',
    name: 'Introductions',
    description:
      'Members answer a few questions in DM and Sylo posts a server membership card for them in the introductions channel.',
    icon: '🪪',
    requiredIntents: ['GuildMembers'],
    defaultEnabled: false,
    configurable: true,
    beta: true,
  },
  {
    id: 'applications',
    name: 'Applications',
    description:
      'Forms members fill in, in DM or on the web, for staff to accept or deny: roles, requirements, a post for each submission and messages to the applicant.',
    icon: '📋',
    requiredIntents: ['GuildMembers'],
    defaultEnabled: false,
    configurable: true,
    beta: true,
  },
  {
    id: 'bridge',
    name: 'Bridge',
    description:
      'Share one conversation between a Discord channel and a Fluxer channel. Both servers agree to a link with a one-time code, and either can unlink at any time.',
    icon: '🌉',
    requiredIntents: ['MessageContent'],
    defaultEnabled: false,
    configurable: true,
    beta: true,
  },
  {
    id: 'economy',
    name: 'Economy',
    description:
      'A currency members earn by chatting and in voice, keep in cash or a bank, send to each other and compete for on a leaderboard. Staff can add or remove money.',
    icon: '🪙',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
    beta: true,
  },
  {
    id: 'game-stats',
    name: 'Game stats',
    description:
      'Player stat lookups via /stats: the Battlefield series, Old School RuneScape and RuneScape 3.',
    icon: '🎯',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'channel-cleanup',
    name: 'Channel cleanup',
    description: 'Auto-delete old messages from a channel on a weekly schedule you pick.',
    icon: '🧹',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
  },
  {
    id: 'github',
    name: 'GitHub alerts',
    description: 'Post GitHub activity — pushes, releases, issues, pull requests — from a repo to a channel.',
    icon: '🐙',
    requiredIntents: [],
    defaultEnabled: false,
    configurable: true,
  },
];

const BY_ID = new Map(MODULES.map((m) => [m.id, m]));

/** @param {string} id */
export function getModule(id) {
  return BY_ID.get(id) ?? null;
}

/**
 * Dashboard pages that are not modules (they have no switch of their own) but are new enough to carry the
 * same "Beta" mark. Remove an id here once the feature has proven itself; a module uses `beta` on its def.
 */
export const BETA_PAGES = Object.freeze(['mirror']);

/** Does this module id, or beta page id (see BETA_PAGES), carry the Beta mark? */
export function isBeta(id) {
  return BETA_PAGES.includes(id) || getModule(id)?.beta === true;
}

/** Whether a privileged intent is switched on in config (an unknown name counts as on). */
export function intentEnabled(intent) {
  if (intent === 'GuildMembers') return config.intentGuildMembers;
  if (intent === 'MessageContent') return config.intentMessageContent;
  if (intent === 'GuildPresences') return config.intentGuildPresences;
  return true;
}

/** Whether every intent a module needs is currently enabled in config. */
export function intentsSatisfied(mod) {
  return mod.requiredIntents.every(intentEnabled);
}

/** Human list of the intents a module is missing, for the UI. */
export function missingIntents(mod) {
  return mod.requiredIntents.filter((i) => !intentEnabled(i));
}

/** Whether a module can run on a platform ('discord' | 'fluxer'); see `platforms` on ModuleDef. */
export function moduleOnPlatform(mod, platform) {
  return !mod?.platforms || mod.platforms.includes(platform);
}
