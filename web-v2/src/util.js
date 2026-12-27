export function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const LAST_GUILD_KEY = 'sylo:v2:lastGuildId';

/** Best-effort read/write — private browsing or blocked storage just no-ops. */
export function readLastGuildId() {
  try {
    return localStorage.getItem(LAST_GUILD_KEY);
  } catch {
    return null;
  }
}

export function writeLastGuildId(guildId) {
  try {
    localStorage.setItem(LAST_GUILD_KEY, guildId);
  } catch {
    // ignore — nothing to fall back to, this is just a convenience
  }
}

export function clearLastGuildId() {
  try {
    localStorage.removeItem(LAST_GUILD_KEY);
  } catch {
    // ignore, see writeLastGuildId
  }
}

// An Inbox person's choice to see the whole dashboard instead of the focused moderator view. One choice
// for this browser, which belongs to one person.
const SHOW_EVERYTHING_KEY = 'sylo:v2:showEverything';

export function readShowEverything() {
  try {
    return localStorage.getItem(SHOW_EVERYTHING_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeShowEverything(on) {
  try {
    if (on) localStorage.setItem(SHOW_EVERYTHING_KEY, '1');
    else localStorage.removeItem(SHOW_EVERYTHING_KEY);
  } catch {
    // ignore — this is just a convenience
  }
}

const THEME_KEY = 'sylo:v2:theme';

/** 'light' or 'dark' — null means "no explicit choice yet", so the default applies. */
export function readTheme() {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : null;
  } catch {
    return null;
  }
}

export function writeTheme(theme) {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // ignore — nothing to fall back to, this is just a convenience
  }
}

// Where a dismissed announcement is remembered in this browser.
const DISMISSED_ANNOUNCEMENT_KEY = 'sylo:dismissedAnnouncement';

export function readDismissedAnnouncement() {
  try {
    return localStorage.getItem(DISMISSED_ANNOUNCEMENT_KEY);
  } catch {
    return null;
  }
}

export function writeDismissedAnnouncement(createdAt) {
  try {
    localStorage.setItem(DISMISSED_ANNOUNCEMENT_KEY, String(createdAt));
  } catch {
    // ignore — nothing to fall back to, this is just a convenience
  }
}

const RECENT_COLORS_KEY = 'sylo:v2:recentEmbedColors';
const MAX_RECENT_COLORS = 8;

/** Most-recently-used embed colours first, for the "History" row in ColorPicker. */
export function readRecentColors() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_COLORS_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((c) => typeof c === 'string') : [];
  } catch {
    return [];
  }
}

export function addRecentColor(color) {
  try {
    const next = [color, ...readRecentColors().filter((c) => c !== color)].slice(0, MAX_RECENT_COLORS);
    localStorage.setItem(RECENT_COLORS_KEY, JSON.stringify(next));
  } catch {
    // ignore — nothing to fall back to, this is just a convenience
  }
}

// Intl.Segmenter splits on grapheme clusters, so a flag, a skin-toned emoji or
// an accented letter built from two code points stays one "character". Built
// lazily — older browsers without it fall back to code points below.
let segmenter;
function firstGrapheme(text) {
  if (segmenter === undefined) {
    segmenter =
      typeof Intl !== 'undefined' && Intl.Segmenter
        ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
        : null;
  }
  if (segmenter) {
    const first = segmenter.segment(text)[Symbol.iterator]().next();
    return first.done ? '' : first.value.segment;
  }
  return [...text][0] ?? '';
}

/**
 * The placeholder letter shown in place of a missing server/bot icon:
 * the name's first visible character, uppercased. Unlike `name.charAt(0)`
 * this keeps an emoji-first name ("🎮 Gaming Hub") whole instead of
 * cutting a surrogate pair in half and rendering "�". '?' for no name.
 */
export function initial(name) {
  const text = String(name ?? '').trim();
  if (!text) return '?';
  return firstGrapheme(text).toUpperCase();
}

/**
 * A count for display: thousands separators in the viewer's locale
 * ("1,284"), and '—' when the value is missing instead of "undefined"/"NaN".
 * Non-number values (an already-formatted string) pass through unchanged.
 */
export function formatCount(value) {
  if (value === null || value === undefined) return '—';
  if (typeof value !== 'number') return value;
  return Number.isFinite(value) ? value.toLocaleString() : '—';
}

// The newest release this browser has opened the Changelog page for. The
// account menu shows a "new" dot while the running release is newer.
const CHANGELOG_SEEN_KEY = 'sylo:v2:changelogSeen';
export const SYLO_VERSION = import.meta.env?.VITE_SYLO_VERSION ?? null;
export const CHANGELOG_SEEN_EVENT = 'sylo:changelog-seen';

export function hasUnseenChangelog() {
  if (!SYLO_VERSION) return false;
  try {
    const seen = localStorage.getItem(CHANGELOG_SEEN_KEY);
    // A first visit has nothing new to point at: remember this release and
    // show the dot from the next one on.
    if (seen === null) {
      localStorage.setItem(CHANGELOG_SEEN_KEY, SYLO_VERSION);
      return false;
    }
    return seen !== SYLO_VERSION;
  } catch {
    return false;
  }
}

export function markChangelogSeen() {
  if (!SYLO_VERSION) return;
  try {
    localStorage.setItem(CHANGELOG_SEEN_KEY, SYLO_VERSION);
  } catch {
    // private mode: the dot just shows again next visit
  }
  window.dispatchEvent(new Event(CHANGELOG_SEEN_EVENT));
}

/** The title of a repeatable card, taken from what it holds ("#general", "ninja"); the old generic
 *  word ("Board", "New streamer") while the card is still empty. Long text is cut for the title. */
export function cardTitle(value, fallback, max = 60) {
  const s = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return fallback;
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** "#general" for a channel id found in `channels` ([{id, name}]); `fallback` when none is picked. */
export function channelTitle(channels, id, fallback) {
  const name = id ? channels?.find((c) => c.id === id)?.name : '';
  return name ? `#${name}` : fallback;
}

/** "example.com" from a feed URL (without "www."), or `fallback` when it isn't a web address. */
export function hostOf(url, fallback) {
  try {
    const u = new URL(String(url ?? '').trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return fallback;
    const host = u.hostname.replace(/^www\./, '');
    return host || fallback;
  } catch {
    return fallback;
  }
}

/** "= 24 hours" style reading of a number of minutes, for fields that take minutes: the largest unit plus
 *  one smaller ("90" -> "1 hour 30 minutes", "1500" -> "25 hours", "2880" -> "2 days", "3000" -> "2 days 2 hours").
 *  Under two days it counts in hours, from two days up in days. A remainder that does not fit
 *  those two units is not dropped silently: the text starts with "about". Empty under an hour. */
export function minutesAsText(minutes) {
  const n = Math.round(Number(minutes));
  if (!Number.isFinite(n) || n < 60) return '';
  const unit = (v, one) => `${v} ${one}${v === 1 ? '' : 's'}`;
  if (n < 2880) {
    const hours = Math.floor(n / 60);
    const mins = n % 60;
    return mins ? `${unit(hours, 'hour')} ${unit(mins, 'minute')}` : unit(hours, 'hour');
  }
  const days = Math.floor(n / 1440);
  const hours = Math.floor((n % 1440) / 60);
  const exact = n % 60 === 0;
  const text = hours ? `${unit(days, 'day')} ${unit(hours, 'hour')}` : unit(days, 'day');
  return exact ? text : `about ${text}`;
}
