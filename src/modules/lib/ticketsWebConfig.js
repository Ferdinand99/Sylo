// The settings of web tickets (the `web` part of the tickets module's config) and the limits of a conversation.
// A leaf module: modules/tickets.js (which normalises the whole tickets config) and modules/ticketsWeb.js both use
// it, and neither imports the other's state.
//
//   web: { enabled: false,
//          categories: [{ id, name, emoji, description, prompt }]   at most 10
//          dmOnReply: true, showStaffNames: true, maxOpenPerMember: 3 (1 to 10),
//          panels: [{ id, channelId, messageId, text, buttonLabel }]  at most 5 }
//
// Every text is cut to its limit (by characters, never through the middle of an emoji), a category without a name
// and a panel without a channel are dropped, and a row without a usable id gets one (and keeps it from then on).
import { parseEmoji } from '../roles.js';
import { withRowIds } from '../../web/lib/rowIds.js';

/**
 * The limits of the settings, in the dotted form modules/limits.js serves to the dashboard. They are relative to the
 * tickets module's config, so a field of the web part starts with `web`. (modules/tickets.js adds them to its `LIMITS`).
 */
export const WEB_LIMITS = Object.freeze({
  'web.categories': { maxItems: 10 },
  'web.categories[].name': { maxLength: 40 },
  'web.categories[].description': { maxLength: 100 },
  'web.categories[].prompt': { maxLength: 200 },
  'web.panels': { maxItems: 5 },
  'web.panels[].text': { maxLength: 2000 },
  'web.panels[].buttonLabel': { maxLength: 40 },
  'web.maxOpenPerMember': { min: 1, max: 10 },
});

/**
 * The limits of what is written in a conversation and how fast. The member page and the staff inbox read the same
 * numbers (a request that goes past them is answered 400 or 429).
 */
export const CHAT_LIMITS = Object.freeze({
  /** Characters in one message from a member or from staff (a DM ticket keeps its own 2000 for staff). */
  messageMaxLength: 4000,
  /** Characters in an internal note, and in a saved reply's text. */
  noteMaxLength: 2000,
  /** Messages a member may send per minute in all, per server. */
  memberMessagesPerMinute: 20,
  /** New tickets a member may open per hour, per server. */
  memberNewTicketsPerHour: 3,
  /** Images a member may send per ten minutes, per server. */
  memberImagesPerTenMinutes: 10,
  /** The shortest wait between two "is typing" signals from one person in one ticket, in milliseconds. */
  typingEveryMs: 3000,
});

export const DEFAULT_WEB_CONFIG = Object.freeze({
  enabled: false,
  categories: [],
  dmOnReply: true,
  showStaffNames: true,
  maxOpenPerMember: 3,
  panels: [],
});

const ID_RE = /^\d{1,15}$/;
const SNOWFLAKE_RE = /^\d{17,20}$/;
// A custom emoji, or a unicode one: something with a pictograph or a flag in it, or a keycap.
const CUSTOM_EMOJI_RE = /^<a?:[a-zA-Z0-9_]{1,32}:\d{1,20}>$/;
const UNICODE_EMOJI_RE = /\p{Extended_Pictographic}|\p{Regional_Indicator}|[0-9#*]️?⃣/u;
const EMOJI_MAX_CHARS = 16;

/** `value` as text of at most `max` characters (code points), trimmed. */
function text(value, max) {
  const s = String(value ?? '').trim();
  const points = [...s];
  return points.length <= max ? s : points.slice(0, max).join('').trimEnd();
}

const clampInt = (v, min, max, dflt) => {
  if (v === null || v === undefined || v === '') return dflt;
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : dflt;
};

// parseEmoji wants the server only to resolve :shortcode:. Without one the shortcode cannot be resolved, so it is dropped.
const NO_GUILD = { emojis: { cache: { find: () => null } } };

/**
 * An emoji a person typed, as the text to store: a custom emoji, a unicode emoji, or '' (not an emoji).
 * @param {unknown} raw
 * @param {object} [guild]  to resolve :shortcode: against the server's own emojis
 */
export function cleanEmoji(raw, guild) {
  let parsed;
  try {
    parsed = parseEmoji(raw, guild ?? NO_GUILD);
  } catch {
    return '';
  }
  const shown = String(parsed?.display ?? '').trim();
  if (!shown) return '';
  if (CUSTOM_EMOJI_RE.test(shown)) return shown;
  if ([...shown].length <= EMOJI_MAX_CHARS && UNICODE_EMOJI_RE.test(shown)) return shown;
  return '';
}

const idOrNone = (id) => (ID_RE.test(String(id ?? '')) ? String(id) : '');

/**
 * Coerce the submitted `web` settings into the canonical shape.
 * @param {unknown} raw
 * @param {object} [guild]  for emoji shortcodes
 */
export function normaliseWebConfig(raw, guild) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};

  const categories = (Array.isArray(r.categories) ? r.categories : [])
    .filter((c) => c && typeof c === 'object' && text(c.name, 1))
    .slice(0, WEB_LIMITS['web.categories'].maxItems)
    .map((c) => ({
      id: idOrNone(c.id),
      name: text(c.name, WEB_LIMITS['web.categories[].name'].maxLength),
      emoji: cleanEmoji(c.emoji, guild),
      description: text(c.description, WEB_LIMITS['web.categories[].description'].maxLength),
      prompt: text(c.prompt, WEB_LIMITS['web.categories[].prompt'].maxLength),
    }));

  const panels = (Array.isArray(r.panels) ? r.panels : [])
    .filter((p) => p && typeof p === 'object' && SNOWFLAKE_RE.test(String(p.channelId ?? '')))
    .slice(0, WEB_LIMITS['web.panels'].maxItems)
    .map((p) => ({
      id: idOrNone(p.id),
      channelId: String(p.channelId),
      messageId: SNOWFLAKE_RE.test(String(p.messageId ?? '')) ? String(p.messageId) : '',
      text: text(p.text, WEB_LIMITS['web.panels[].text'].maxLength),
      buttonLabel: text(p.buttonLabel, WEB_LIMITS['web.panels[].buttonLabel'].maxLength),
    }));

  const { min, max } = WEB_LIMITS['web.maxOpenPerMember'];
  return {
    enabled: Boolean(r.enabled),
    categories: withRowIds(categories),
    dmOnReply: r.dmOnReply === undefined ? DEFAULT_WEB_CONFIG.dmOnReply : Boolean(r.dmOnReply),
    showStaffNames:
      r.showStaffNames === undefined ? DEFAULT_WEB_CONFIG.showStaffNames : Boolean(r.showStaffNames),
    maxOpenPerMember: clampInt(r.maxOpenPerMember, min, max, DEFAULT_WEB_CONFIG.maxOpenPerMember),
    panels: withRowIds(panels),
  };
}

/** The label a ticket keeps of its category ("emoji name"): a later rename or delete does not change the ticket. */
export const categoryLabelOf = (category) =>
  [category?.emoji, category?.name].filter(Boolean).join(' ').slice(0, 80);

/**
 * The line a system message shows. Web tickets store a code for who joined: `joined` (author_id is who) and
 * `reopened`; the older plain texts ("Ticket closed by staff.") are shown as they are.
 * @param {string} content
 * @param {string} [name]  the staff member's display name ('Staff' when names are off)
 */
export function systemMessageText(content, name = 'Staff') {
  if (content === 'joined') return `${name} joined the conversation`;
  if (content === 'reopened') return 'The conversation was reopened';
  return content;
}
