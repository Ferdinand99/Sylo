// The model of the command palette (Ctrl+K): which places it can jump to, how a typed text ranks them and
// how the recent ones are remembered. Pure functions (the storage calls aside), so the wording and the
// order are tested without rendering anything.
import { cardTone, navModel, TONE_LABEL } from './overviewModel.js';
import { v2Href } from './moduleForms/index.js';

/** The groups of the list, in the order they are shown. */
export const GROUPS = [
  'Recent',
  'Members',
  'Inbox items',
  'Pages',
  'Inbox',
  'Modules',
  'Servers',
  'More',
  'Bot owner',
];

const RECENT_KEY = 'sylo:v2:paletteRecent';
const MAX_RECENT = 5;
/** The most results a typed text shows; the list is for a short pick, not for scrolling a catalogue. */
const MAX_SHOWN = 30;

const pathOf = (href) => String(href).split('?')[0];

/** The recent items' keys, newest first. Best effort, like the other stored conveniences. */
export function readRecent() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((k) => typeof k === 'string').slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

export function rememberRecent(key) {
  try {
    const next = [key, ...readRecent().filter((k) => k !== key)].slice(0, MAX_RECENT);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    return next;
  } catch {
    return [];
  }
}

const NAV_GROUPS = [
  ['top', 'Pages'],
  ['people', 'Pages'],
  ['server', 'Pages'],
  ['inbox', 'Inbox'],
  ['more', 'More'],
  ['bot', 'Bot owner'],
];

// The modules whose queue is a page of the sidebar's Inbox, and where their settings are: on a tab of that
// page, or (tickets, appeals) on the module's own page.
const SETTINGS_ENTRY = {
  tickets: { label: 'Ticket settings' },
  appeals: { label: 'Appeal settings' },
  suggestions: { label: 'Suggestion settings', tab: 'settings' },
  applications: { label: 'Application settings', tab: 'panel' },
};

// Words people still use for a page, that its name no longer says: the Tickets module used to be called
// "Tickets (modmail)", and a person who knows it by that name types "modmail".
const ALIASES = { tickets: 'modmail' };

/**
 * Every place the palette can open for the picked server: the pages of the sidebar, every module page (also a
 * module that is switched off: the person may be looking for where to switch it on), and the other servers.
 * An item is `{ key, group, label, hint, href, icon, keywords }`; `href` is relative to the dashboard base.
 * In the focused moderator view (`focused`) it lists only what that view's sidebar shows, and no module pages.
 * @param {{ guildId: string|null, data: object|null, operator: boolean, openMode?: boolean, focused?: boolean, guilds?: Array<{id: string, name: string}> }} src
 */
export function paletteItems({ guildId, data, operator, openMode = false, guilds = [], focused = false }) {
  const nav = navModel({ guildId, data, operator, openMode, focused });
  const items = [];
  const seen = new Set();
  const add = (item) => {
    if (!item.href) return;
    items.push({ hint: '', keywords: '', ...item });
    seen.add(pathOf(item.href));
  };

  for (const [part, group] of NAV_GROUPS) {
    for (const it of nav[part]) {
      add({
        key: `page:${it.key}`,
        group,
        label: it.label,
        icon: it.icon,
        href: it.href,
        hint: it.count ? `${it.count} waiting` : '',
        keywords: ALIASES[it.key] ?? '',
      });
    }
  }

  const problems = new Set((data?.attention?.problems ?? []).map((p) => p.id));
  for (const grp of focused ? [] : (data?.groups ?? [])) {
    for (const card of grp.cards ?? []) {
      const href = guildId ? v2Href(card, guildId) : null;
      const tone = cardTone(card, problems);
      const hint = [grp.title, tone === 'link' ? '' : TONE_LABEL[tone]].filter(Boolean).join(' · ');
      const entry = SETTINGS_ENTRY[card.id];
      if (href && entry) {
        // The queue of these four is a page of the sidebar; the module's settings are the part with no
        // sidebar entry. The label is written here, not built from the module's name, which may change.
        add({
          key: `module:${card.id}:settings`,
          group: 'Modules',
          label: entry.label,
          icon: card.icon,
          href: entry.tab ? `${href}?tab=${entry.tab}` : href,
          hint,
          keywords: `${grp.title} ${card.name} ${ALIASES[card.id] ?? ''}`.trim(),
        });
      } else if (href && !seen.has(pathOf(href))) {
        add({
          key: `module:${card.id}`,
          group: 'Modules',
          label: card.name,
          icon: card.icon,
          href,
          hint,
          keywords: `${grp.title} ${ALIASES[card.id] ?? ''}`.trim(),
        });
      }
    }
  }

  for (const g of guilds) {
    if (g.id === guildId) continue;
    add({
      key: `guild:${g.id}`,
      group: 'Servers',
      label: `Switch to ${g.name}`,
      icon: 'grid',
      href: `/guilds/${g.id}`,
      access: g.access,
      keywords: `server ${g.name}`,
    });
  }
  return items;
}

const fold = (s) =>
  String(s ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '');

/**
 * How well one item matches the typed words: 0 for no match, higher is better. Every word must be found
 * (in the label, or the words kept with it); a label that starts with the word, or has a word that does,
 * ranks over one that only contains it.
 */
export function scoreItem(item, query) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  const label = fold(item.label);
  const extra = fold(`${item.keywords} ${item.hint}`);
  let total = 0;
  for (const w of words) {
    let s = 0;
    if (label.startsWith(w)) s = 100;
    else if (label.split(/[^a-z0-9]+/).some((p) => p.startsWith(w))) s = 70;
    else if (label.includes(w)) s = 40;
    else if (extra.includes(w)) s = 15;
    if (!s) return 0;
    total += s;
  }
  return total;
}

/**
 * The list to show: with nothing typed, the recent items first and then the pages; with a text, the items
 * that match, best first (a recent one wins a tie), plus the `extra` items found on the server (members,
 * inbox items by number), which come first because the person typed their name or number.
 * @returns {Array<{ group: string } & object>}
 */
export function rankItems(items, query, recent = [], extra = []) {
  const typed = String(query ?? '').trim();
  const byKey = new Map(items.map((i) => [i.key, i]));
  if (!typed) {
    const recents = recent.map((k) => byKey.get(k)).filter(Boolean);
    const rest = items.filter((i) => !recents.includes(i) && ['Pages', 'Inbox'].includes(i.group));
    return [...recents.map((i) => ({ ...i, group: 'Recent' })), ...rest];
  }
  const scored = items
    .map((item, index) => ({ item, index, score: scoreItem(item, typed) }))
    .filter((r) => r.score > 0)
    .sort(
      (a, b) =>
        b.score +
          (recent.includes(b.item.key) ? 25 : 0) -
          (a.score + (recent.includes(a.item.key) ? 25 : 0)) || a.index - b.index
    )
    .slice(0, MAX_SHOWN)
    .map((r) => r.item);
  return [...extra, ...scored];
}

/** The list grouped for display, keeping each group's items in rank order and the groups in GROUPS order. */
export function groupItems(list) {
  const out = [];
  for (const group of GROUPS) {
    const members = list.filter((i) => i.group === group);
    if (members.length) out.push({ group, items: members });
  }
  return out;
}
