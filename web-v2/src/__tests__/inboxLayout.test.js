// The staff inbox's layout rules (wp4-inbox.css). jsdom does no layout, so this reads the stylesheet: the inbox page
// takes the whole content area (the dashboard caps a page at 900px for forms), the conversation takes the room left
// by the list and the details, and each column scrolls on its own so the filters and the writing area stay in view.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
// Comments out, so the name of a declaration is only its name.
const read = (name) =>
  readFileSync(join(here, '..', name), 'utf8')
    .replace(/\r\n/g, '\n')
    .replace(/\/\*[\s\S]*?\*\//g, '');
const css = read('styles/wp4-inbox.css');
const shell = read('styles.css');

/** The declarations of the first rule with exactly this selector, inside the given block of text. */
function rule(text, selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = text.match(new RegExp(`(?:^|\\n)\\s*${esc}\\s*\\{([^}]*)\\}`));
  if (!m) throw new Error(`no rule for ${selector}`);
  return Object.fromEntries(
    m[1]
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()])
  );
}
/** The text of an @media block. */
function media(text, query) {
  const start = text.indexOf(`@media ${query} {`);
  if (start < 0) throw new Error(`no @media ${query}`);
  let depth = 0;
  for (let i = text.indexOf('{', start); i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    if (text[i] === '}' && --depth === 0) return text.slice(start, i + 1);
  }
  throw new Error('unclosed block');
}
/** The [min, max] of a clamp(minpx, …, maxpx). */
const clampRange = (value) => {
  const m = value.match(/^clamp\((\d+)px,\s*[^,]+,\s*(\d+)px\)$/);
  if (!m) throw new Error(`not a clamp: ${value}`);
  return [Number(m[1]), Number(m[2])];
};

describe('staff inbox layout', () => {
  it('lifts the 900px cap of a dashboard page, so the inbox fills the content area', () => {
    expect(rule(shell, '.v2-page')['max-width']).toBe('900px');
    expect(rule(css, '.v2-page:has(.inb)')['max-width']).toBe('none');
  });

  it('gives the list 300-360px, the details 280-320px and the conversation the rest (never a min-content column)', () => {
    const inb = rule(css, '.inb');
    const [listMin, listMax] = clampRange(inb['--inb-list-w']);
    const [sideMin, sideMax] = clampRange(inb['--inb-side-w']);
    expect(listMin).toBeGreaterThanOrEqual(300);
    expect(listMax).toBeLessThanOrEqual(360);
    expect(sideMin).toBeGreaterThanOrEqual(280);
    expect(sideMax).toBeLessThanOrEqual(320);
    expect(inb['grid-template-columns']).toBe('var(--inb-list-w) minmax(0, 1fr)');
    expect(rule(css, '.inb-conv')['grid-template-columns']).toBe('minmax(0, 1fr) var(--inb-side-w)');
    // The header text has a basis of its own, so the buttons wrap under it instead of squeezing it.
    expect(rule(css, '.inb-head')['flex-wrap']).toBe('wrap');
    expect(rule(css, '.inb-head-text').flex).toMatch(/^1 1 \d+rem$/);
  });

  it('is as tall as the window beside the sidebar, with the list rows and the messages scrolling inside', () => {
    const wide = media(css, '(min-width: 861px)');
    const page = rule(wide, '.v2-page:has(.inb)');
    expect(page.height).toBe('calc(100dvh - var(--topbar-h))');
    expect(rule(wide, '.inb')['min-height']).toBe('0');
    expect(rule(wide, '.inb-list').overflow).toBe('hidden');
    expect(rule(wide, '.inb-filters').flex).toBe('none');
    expect(rule(wide, '.inb-rows')['overflow-y']).toBe('auto');
    expect(rule(wide, '.inb-log')['max-height']).toBe('none');
    expect(rule(wide, '.inb-side')['overflow-y']).toBe('auto');
  });

  it('folds the details away behind a button when three columns do not fit, and shows one pane on a phone', () => {
    const narrow = media(css, '(max-width: 1239px)');
    expect(rule(narrow, '.inb-conv')['grid-template-columns']).toBe('minmax(0, 1fr)');
    expect(rule(narrow, '.inb-side').display).toBe('none');
    expect(rule(narrow, '.inb-conv.is-side-open .inb-side').display).toBe('flex');
    expect(rule(css, '.inb-details-toggle,\n.inb-side-close').display).toBe('none');
    const phone = media(css, '(max-width: 760px)');
    expect(rule(phone, '.inb')['grid-template-columns']).toBe('minmax(0, 1fr)');
    expect(phone).toMatch(
      /\.inb\.has-selected \.inb-list,\s*\.inb:not\(\.has-selected\) \.inb-main \{\s*display: none;/
    );
  });
});
