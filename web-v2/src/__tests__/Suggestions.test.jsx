import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Suggestions from '../moduleForms/Suggestions.jsx';
import { resetModuleLimits } from '../components/useModuleLimits.js';
import { renderAtGuild } from './routerHarness.jsx';

vi.mock('../api.js', () => ({
  ApiError: class ApiError extends Error {},
  getModuleConfig: vi.fn(),
  saveModuleConfig: vi.fn(),
  getModuleLimits: vi.fn(),
  getSuggestions: vi.fn(),
  decideSuggestion: vi.fn(),
  deleteSuggestion: vi.fn(),
}));
vi.mock('../components/ConfirmDialog.jsx', () => ({ confirmDialog: vi.fn().mockResolvedValue(true) }));
const { getModuleConfig, getModuleLimits, getSuggestions, decideSuggestion, deleteSuggestion } =
  await import('../api.js');
const { confirmDialog } = await import('../components/ConfirmDialog.jsx');

const GUILD = '123456789012345678';
const CHANNEL = '555555555555555555';

// What GET /api/v2/modules/limits answers for the suggestions module (src/modules/suggestions.js, LIMITS).
const limits = {
  suggestions: {
    title: { maxLength: 100 },
    text: { maxLength: 1000 },
    reason: { maxLength: 500 },
    cooldownSeconds: { min: 0, max: 3600 },
    staffRoles: { maxItems: 25 },
  },
  _embed: {},
};

const item = (over = {}) => ({
  id: 70,
  number: 7,
  title: 'Movie night',
  text: 'Add a movie night on Fridays',
  status: 'open',
  reason: '',
  up: 3,
  down: 1,
  anonymous: false,
  authorId: '111111111111111111',
  author: 'Alice',
  decidedBy: null,
  decidedAt: null,
  createdAt: Date.UTC(2030, 0, 5),
  channelId: CHANNEL,
  ...over,
});

const config = {
  channel: '',
  logChannel: '',
  anonymous: false,
  dmAuthor: true,
  messagesToSuggestions: false,
  cooldownSeconds: 60,
  staffRoles: [],
};

const load = (suggestions) =>
  getModuleConfig.mockResolvedValue({
    config,
    channels: [{ id: CHANNEL, name: 'ideas' }],
    roles: [],
    suggestions,
  });

beforeEach(() => {
  vi.resetAllMocks();
  confirmDialog.mockResolvedValue(true);
  resetModuleLimits();
  getModuleLimits.mockResolvedValue(limits);
  load([
    item(),
    item({
      id: 69,
      number: 6,
      title: '',
      text: 'Older',
      status: 'approved',
      anonymous: true,
      up: 0,
      down: 0,
    }),
  ]);
  getSuggestions.mockResolvedValue({ suggestions: [item()] });
});

// "Delete" sits in the "⋯" menu of the first row.
async function deleteFirst() {
  fireEvent.click((await screen.findAllByRole('button', { name: /More actions for suggestion/ }))[0]);
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
}

const LONG = 'A very long idea that goes on. '.repeat(30);

describe('reading a whole suggestion', () => {
  it('the row shows a cut preview; "Show full text" opens text, reason, status, votes, author and date', async () => {
    load([
      item({
        text: `${LONG}\nSecond line\n\nThird paragraph`,
        reason: 'Because of reasons that are also quite long.\nSecond reason line',
        status: 'denied',
        authorAvatar: 'https://cdn.example/alice.png',
      }),
    ]);
    renderAtGuild(<Suggestions />, GUILD);
    const toggle = await screen.findByRole('button', { name: 'Show full text of suggestion #7' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    // nothing to control while it is closed (the detail list does not exist then)
    expect(toggle.hasAttribute('aria-controls')).toBe(false);
    expect(document.querySelector('.v2-sug-meta')).toBeTruthy();
    expect(document.querySelector('.v2-sug-detail')).toBeNull();
    expect(document.querySelector('.v2-sug-text.is-clamped')).toBeTruthy();

    fireEvent.click(toggle);
    const hide = screen.getByRole('button', { name: 'Hide details of suggestion #7' });
    expect(hide.getAttribute('aria-expanded')).toBe('true');
    // votes, author and date are in the detail list, so the meta line is not repeated above it
    expect(document.querySelector('.v2-sug-meta')).toBeNull();
    expect(document.querySelectorAll('.v2-sug-author')).toHaveLength(1);
    const detail = document.getElementById(hide.getAttribute('aria-controls'));
    expect(detail).toBeTruthy();
    const full = detail.querySelectorAll('.v2-sug-full');
    // the whole text and the whole reason, in one piece with their line breaks (CSS keeps them)
    expect(full[0].textContent).toBe(`${LONG}\nSecond line\n\nThird paragraph`);
    expect(full[1].textContent).toBe('Because of reasons that are also quite long.\nSecond reason line');
    const text = detail.textContent;
    expect(text).toContain('Denied');
    expect(text).toContain('👍 3 · 👎 1');
    expect(text).toContain('Alice');
    expect(detail.querySelector('time')).toBeTruthy();
    expect(detail.querySelector('img.v2-sug-avatar').getAttribute('src')).toBe(
      'https://cdn.example/alice.png'
    );
    // the cut preview is replaced, not repeated
    expect(document.querySelector('.v2-sug-text.is-clamped')).toBeNull();

    fireEvent.click(hide);
    expect(document.querySelector('.v2-sug-detail')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show full text of suggestion #7' })).toBeTruthy();
  });

  it('each row opens on its own, and the reason row is left out when there is no reason', async () => {
    load([item(), item({ id: 69, number: 6, title: '', text: 'Older', reason: '' })]);
    renderAtGuild(<Suggestions />, GUILD);
    fireEvent.click(await screen.findByRole('button', { name: 'Show full text of suggestion #6' }));
    expect(screen.getByRole('button', { name: 'Show full text of suggestion #7' })).toBeTruthy();
    const details = document.querySelectorAll('.v2-sug-detail');
    expect(details).toHaveLength(1);
    expect(details[0].textContent).not.toContain('Reason');
  });

  // jsdom has no layout, so the size of a box is given here (clientHeight: what shows, scrollHeight: all of it).
  const withBoxSizes = async (client, scroll, run) => {
    const proto = HTMLElement.prototype;
    const before = ['clientHeight', 'scrollHeight'].map((n) => [
      n,
      Object.getOwnPropertyDescriptor(proto, n),
    ]);
    Object.defineProperty(proto, 'clientHeight', { configurable: true, get: () => client });
    Object.defineProperty(proto, 'scrollHeight', { configurable: true, get: () => scroll });
    try {
      await run();
    } finally {
      for (const [name, desc] of before) {
        if (desc) Object.defineProperty(proto, name, desc);
        else delete proto[name];
      }
    }
  };

  it('a preview that shows all its text offers "Show details", not "Show full text"', async () => {
    await withBoxSizes(40, 40, async () => {
      renderAtGuild(<Suggestions />, GUILD);
      const button = await screen.findByRole('button', { name: 'Show details of suggestion #7' });
      expect(button.textContent).toBe('Show details');
      expect(screen.queryByRole('button', { name: /Show full text/ })).toBeNull();
    });
  });

  it('a preview that is cut offers "Show full text"', async () => {
    await withBoxSizes(40, 90, async () => {
      renderAtGuild(<Suggestions />, GUILD);
      const button = await screen.findByRole('button', { name: 'Show full text of suggestion #7' });
      expect(button.textContent).toBe('Show full text');
    });
  });

  it('user text is shown as text, never as markup', async () => {
    load([item({ text: '<img src=x onerror="window.__pwned=1"><b>bold</b>', reason: '<script>1</script>' })]);
    renderAtGuild(<Suggestions />, GUILD);
    fireEvent.click(await screen.findByRole('button', { name: 'Show full text of suggestion #7' }));
    const full = document.querySelectorAll('.v2-sug-full');
    expect(full[0].textContent).toBe('<img src=x onerror="window.__pwned=1"><b>bold</b>');
    expect(full[0].querySelector('img, b')).toBeNull();
    expect(full[1].querySelector('script')).toBeNull();
    expect(window.__pwned).toBeUndefined();
  });

  it('staff buttons keep working while a row is open', async () => {
    decideSuggestion.mockResolvedValue({});
    renderAtGuild(<Suggestions />, GUILD);
    fireEvent.click(await screen.findByRole('button', { name: 'Show full text of suggestion #7' }));
    expect(screen.getByRole('button', { name: 'Approve suggestion #7' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approve suggestion #7' }));
    expect(await screen.findByLabelText(/Reason/)).toBeTruthy();
  });
});

describe('who wrote it', () => {
  it('shows the display name with the avatar', async () => {
    load([item({ authorAvatar: 'https://cdn.example/alice.png' })]);
    renderAtGuild(<Suggestions />, GUILD);
    await screen.findByText(/#7 · Movie night/);
    const meta = document.querySelector('.v2-sug-meta');
    expect(meta.querySelector('img.v2-sug-avatar').getAttribute('src')).toBe('https://cdn.example/alice.png');
    expect(meta.querySelector('.v2-sug-author-name').textContent).toBe('Alice');
  });

  it('a name without an avatar gets the initial; a broken avatar falls back to it', async () => {
    load([item({ authorAvatar: 'https://cdn.example/broken.png' })]);
    renderAtGuild(<Suggestions />, GUILD);
    await screen.findByText(/#7 · Movie night/);
    const img = document.querySelector('.v2-sug-meta img.v2-sug-avatar');
    fireEvent.error(img);
    await waitFor(() => expect(document.querySelector('.v2-sug-meta img.v2-sug-avatar')).toBeNull());
    expect(document.querySelector('.v2-sug-meta .v2-sug-avatar.is-initial').textContent).toBe('A');
  });

  it('falls back to the raw id when nobody was found (no initial, no avatar, a hint)', async () => {
    const id = '1178849749181403271';
    load([item({ authorId: id, author: id, authorAvatar: null })]);
    renderAtGuild(<Suggestions />, GUILD);
    await screen.findByText(/#7 · Movie night/);
    const name = document.querySelector('.v2-sug-meta .v2-sug-author-name');
    expect(name.textContent).toBe(id);
    expect(name.getAttribute('title')).toMatch(/could not be loaded just now/);
    expect(document.querySelector('.v2-sug-meta .v2-sug-avatar')).toBeNull();
  });

  it('says no account was found when the server knows the account is gone', async () => {
    const id = '1178849749181403271';
    load([item({ authorId: id, author: id, authorAvatar: null, authorLookup: 'missing' })]);
    renderAtGuild(<Suggestions />, GUILD);
    await screen.findByText(/#7 · Movie night/);
    const name = document.querySelector('.v2-sug-meta .v2-sug-author-name');
    expect(name.getAttribute('title')).toMatch(/No account with this id was found/);
  });

  it('says "author removed" when the server sends no author', async () => {
    load([item({ authorId: null, author: null })]);
    renderAtGuild(<Suggestions />, GUILD);
    await screen.findByText(/#7 · Movie night/);
    expect(document.querySelector('.v2-sug-meta').textContent).toMatch(/by author removed/);
  });
});

describe('Suggestions form', () => {
  it('lists suggestions with votes, status and author; an anonymous one is marked as hidden from members', async () => {
    renderAtGuild(<Suggestions />, GUILD);
    expect(await screen.findByRole('heading', { name: 'Suggestions' })).toBeTruthy();
    expect(screen.getByText(/#7 · Movie night/)).toBeTruthy();
    expect(screen.getByText('Add a movie night on Fridays')).toBeTruthy();
    expect(screen.getByText('👍 3')).toBeTruthy();
    expect(screen.getByText('👎 1')).toBeTruthy();
    const authors = [...document.querySelectorAll('.v2-sug-author')];
    expect(authors.map((a) => a.querySelector('.v2-sug-author-name').textContent)).toEqual([
      'Alice',
      'Alice',
    ]);
    expect(authors[0].textContent).not.toMatch(/hidden from members/);
    expect(authors[1].textContent).toMatch(/\(hidden from members\)$/);
    // the pill says the word once, with its coloured dot (no emoji on top)
    const pills = [...document.querySelectorAll('.v2-status-pill')].map((p) => p.textContent);
    expect(pills).toEqual(['Open', 'Approved']);
    expect(getModuleConfig).toHaveBeenCalledWith(GUILD, 'suggestions');
  });

  it('opens on the queue with the open count on its tab, and the settings come only with "?tab=settings"', async () => {
    getModuleConfig.mockResolvedValue({ ...(await getModuleConfig()), openCount: 4 });
    const { router } = renderAtGuild(<Suggestions />, GUILD);
    const queue = await screen.findByRole('tab', { name: 'Suggestions · 4 open' });
    expect(queue.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText(/#7 · Movie night/)).toBeTruthy();
    expect(screen.queryByLabelText(/Cooldown/)).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    await waitFor(() => expect(router.state.location.search).toBe('?tab=settings'));
    expect(await screen.findByLabelText(/Cooldown/)).toBeTruthy();
    expect(screen.queryByText(/#7 · Movie night/)).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Suggestions · 4 open' }));
    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(await screen.findByText(/#7 · Movie night/)).toBeTruthy();
  });

  it('counts the open ones from the list when the server sends no count,', async () => {
    renderAtGuild(<Suggestions />, GUILD);
    expect(await screen.findByRole('tab', { name: 'Suggestions · 1 open' })).toBeTruthy();
  });

  it('shows a plain tab label when nothing is waiting', async () => {
    load([item({ status: 'approved' })]);
    renderAtGuild(<Suggestions />, GUILD);
    expect(await screen.findByRole('tab', { name: 'Suggestions' })).toBeTruthy();
  });

  it('the settings take their limits from the server', async () => {
    const { router } = renderAtGuild(<Suggestions />, GUILD);
    await router.navigate(`/g/${GUILD}?tab=settings`);
    const cooldown = await screen.findByLabelText(/Cooldown/);
    await waitFor(() => expect(cooldown.max).toBe('3600'));
    expect(cooldown.min).toBe('0');
    expect(cooldown.value).toBe('60');
    expect(screen.getByLabelText(/DM the author/).checked).toBe(true);
    expect(screen.getByLabelText(/Anonymous suggestions/).checked).toBe(false);
    expect(screen.getByLabelText(/Turn messages in the channel into suggestions/).checked).toBe(false);
  });

  it('filters with chips that carry the counts, and asks the server again for the order', async () => {
    getModuleConfig.mockResolvedValue({
      ...(await getModuleConfig()),
      counts: { all: 6, open: 2, considering: 1, approved: 2, denied: 1, implemented: 0 },
    });
    renderAtGuild(<Suggestions />, GUILD);
    await screen.findByText(/#7 · Movie night/);
    const group = screen.getByRole('group', { name: 'Show suggestions by status' });
    // "Open" is open + considering; the order of the chips is the one of the review
    expect(
      within(group)
        .getAllByRole('button')
        .map((b) => b.textContent)
    ).toEqual(['Open 3', 'Approved 2', 'Denied 1', 'Implemented 0', 'All 6']);
    expect(screen.getByRole('button', { name: /^All/ }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(group).getByRole('button', { name: /^Open/ }));
    await waitFor(() => expect(getSuggestions).toHaveBeenCalledWith(GUILD, { status: 'open', sort: 'new' }));
    expect(within(group).getByRole('button', { name: /^Open/ }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(screen.getByLabelText('Order'), { target: { value: 'top' } });
    await waitFor(() => expect(getSuggestions).toHaveBeenCalledWith(GUILD, { status: 'open', sort: 'top' }));
    await waitFor(() => expect(screen.queryByText(/#6/)).toBeNull());
  });

  it('shows the chips without numbers when an older server sends no counts', async () => {
    renderAtGuild(<Suggestions />, GUILD);
    await screen.findByText(/#7 · Movie night/);
    const group = screen.getByRole('group', { name: 'Show suggestions by status' });
    expect(
      within(group)
        .getAllByRole('button')
        .map((b) => b.textContent)
    ).toEqual(['Open', 'Approved', 'Denied', 'Implemented', 'All']);
  });

  it('approves with a reason from the quick button, through the same call the command uses, then reloads', async () => {
    decideSuggestion.mockResolvedValue({ suggestion: item({ status: 'approved' }) });
    getSuggestions.mockResolvedValue({ suggestions: [item({ status: 'approved', reason: 'Planned' })] });
    renderAtGuild(<Suggestions />, GUILD);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve suggestion #7' }));
    const reason = screen.getByLabelText(/Reason/);
    // the reason form opens with the status already chosen, and takes the focus
    expect(document.activeElement).toBe(reason);
    await waitFor(() => expect(reason.maxLength).toBe(500));
    fireEvent.change(reason, { target: { value: 'Planned' } });
    fireEvent.click(within(reason.closest('form')).getByRole('button', { name: 'Set to Approved' }));
    await waitFor(() => expect(decideSuggestion).toHaveBeenCalledWith(GUILD, 7, 'approve', 'Planned'));
    expect(await screen.findByText('Reason: Planned')).toBeTruthy();
    expect(screen.queryByLabelText(/Reason/)).toBeNull();
  });

  it('quick Approve and Deny are only on suggestions that wait for a decision', async () => {
    renderAtGuild(<Suggestions />, GUILD);
    await screen.findByText(/#7 · Movie night/);
    // #7 is open, #6 is approved
    expect(screen.getAllByRole('button', { name: /^Approve suggestion/ })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /^Deny suggestion/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Deny suggestion #7' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Deny suggestion #6' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Deny suggestion #7' }));
    const form = screen.getByLabelText(/Reason/).closest('form');
    fireEvent.click(within(form).getByRole('button', { name: 'Set to Denied' }));
    await waitFor(() => expect(decideSuggestion).toHaveBeenCalledWith(GUILD, 7, 'deny', ''));
  });

  it('has one "Set status" menu button per row with all the decisions except the current status, and one Delete', async () => {
    renderAtGuild(<Suggestions />, GUILD);
    await screen.findByText(/#7 · Movie night/);
    const buttons = screen.getAllByRole('button', { name: /^Set status of suggestion/ });
    expect(buttons).toHaveLength(2);
    expect(buttons[0].textContent).toBe('Set status ▾');
    // no select and no second "Set status" button on a row; Delete is behind the row's "⋯" menu
    expect(screen.queryByRole('combobox', { name: /Set status/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(screen.getAllByRole('button', { name: /More actions for suggestion/ })).toHaveLength(2);
    const labels = () => screen.getAllByRole('menuitem').map((m) => m.textContent);
    // the open suggestion offers all four
    fireEvent.click(buttons[0]);
    expect(labels()).toEqual(['Approved', 'Denied', 'Implemented', 'Considering']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Implemented' }));
    // the menu opens the reason form, with the status prefilled
    const form = screen.getByLabelText(/Reason/).closest('form');
    expect(within(form).getByRole('button', { name: 'Set to Implemented' })).toBeTruthy();
    fireEvent.click(within(form).getByRole('button', { name: 'Close' }));
    // the approved one does not offer "Approved" again
    fireEvent.click(screen.getAllByRole('button', { name: /^Set status of suggestion/ })[1]);
    expect(labels()).toEqual(['Denied', 'Implemented', 'Considering']);
  });

  it('closing the reason form puts the focus back on the row', async () => {
    renderAtGuild(<Suggestions />, GUILD);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve suggestion #7' }));
    expect(document.activeElement).toBe(screen.getByLabelText(/Reason/));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByLabelText(/Reason/)).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Approve suggestion #7' }));
  });

  it('deletes after confirming', async () => {
    deleteSuggestion.mockResolvedValue({ ok: true });
    getSuggestions.mockResolvedValue({ suggestions: [] });
    renderAtGuild(<Suggestions />, GUILD);
    await deleteFirst();
    await waitFor(() => expect(deleteSuggestion).toHaveBeenCalledWith(GUILD, 7));
    expect(confirmDialog).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Nothing here yet.')).toBeTruthy();
  });

  it('does nothing when the confirmation is declined', async () => {
    confirmDialog.mockResolvedValue(false);
    renderAtGuild(<Suggestions />, GUILD);
    await deleteFirst();
    await waitFor(() => expect(confirmDialog).toHaveBeenCalled());
    expect(deleteSuggestion).not.toHaveBeenCalled();
  });
});
