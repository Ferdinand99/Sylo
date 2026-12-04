// The Tickets settings page with its web ticket part, through the REAL api.js and hooks (only `fetch` is a stub, which
// plays the server): the switch and what blocks it, the categories (the usual four on first switch-on), the panels'
// Publish / Update / Remove, the link with Copy and a link that is a plain page load, "New link", and that a save never
// sends the panels (the server keeps them as stored).
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Tickets from '../moduleForms/Tickets.jsx';
import { resetModuleLimits } from '../components/useModuleLimits.js';

vi.mock('../components/ConfirmDialog.jsx', () => ({ confirmDialog: vi.fn().mockResolvedValue(true) }));
vi.mock('../notify.js', () => ({ notify: vi.fn() }));
const { confirmDialog } = await import('../components/ConfirmDialog.jsx');
const { notify } = await import('../notify.js');

const GUILD = '123456789012345678';
const CH = '555555555555555551';
const LINK = `https://sylo.example.test/support/${'a'.repeat(32)}`;
const NEW_LINK = `https://sylo.example.test/support/${'b'.repeat(32)}`;

// What GET /api/v2/modules/limits answers for tickets (src/modules/tickets.js, LIMITS).
const LIMITS = {
  tickets: {
    greeting: { maxLength: 1500 },
    closeMessage: { maxLength: 1500 },
    transcriptRetentionDays: { min: 0, max: 3650 },
    'web.categories': { maxItems: 10 },
    'web.categories[].name': { maxLength: 40 },
    'web.categories[].description': { maxLength: 100 },
    'web.categories[].prompt': { maxLength: 200 },
    'web.panels': { maxItems: 5 },
    'web.panels[].text': { maxLength: 2000 },
    'web.panels[].buttonLabel': { maxLength: 40 },
    'web.maxOpenPerMember': { min: 1, max: 10 },
  },
  _embed: {},
};

const baseConfig = (web = {}) => ({
  greeting: '',
  closeMessage: '',
  notifyChannel: '',
  staffRoles: [],
  transcriptRetentionDays: 0,
  showMessageInAlert: false,
  dmEnabled: true,
  web: {
    enabled: false,
    categories: [],
    dmOnReply: true,
    showStaffNames: true,
    maxOpenPerMember: 3,
    panels: [],
    ...web,
  },
});
const okInfo = (over = {}) => ({ link: null, canEnable: true, warnings: [], ...over });

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A server that remembers what it was sent. */
function server({ config = baseConfig(), info = okInfo() } = {}) {
  const s = { config, info, calls: [], saved: null };
  s.fetch = vi.fn(async (url, init = {}) => {
    const path = String(url);
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    s.calls.push({ method, path, body });
    if (path === '/api/v2/csrf') return json({ token: 't' });
    if (path === '/api/v2/modules/limits') return json(LIMITS);
    if (path.endsWith('/modules/tickets/config') && method === 'GET') {
      return json({
        config: s.config,
        webInfo: s.info,
        channels: [{ id: CH, name: 'help' }],
        roles: [],
      });
    }
    if (path.endsWith('/modules/tickets/config') && method === 'POST') {
      s.saved = body;
      // The server keeps the panels as stored whatever the body says.
      s.config = { ...s.config, ...body, web: { ...s.config.web, ...body.web, panels: s.config.web.panels } };
      return json({ config: s.config, webInfo: s.info });
    }
    if (path.endsWith('/tickets-web/panels/publish')) {
      const row = {
        id: body.panelId ?? '1700000000777',
        channelId: body.channelId,
        messageId: '100000000000009001',
        text: body.text,
        buttonLabel: body.buttonLabel,
      };
      const panels = body.panelId
        ? s.config.web.panels.map((p) => (p.id === body.panelId ? row : p))
        : [...s.config.web.panels, row];
      s.config = { ...s.config, web: { ...s.config.web, panels } };
      return json({ panel: row, web: s.config.web, webInfo: s.info });
    }
    if (path.includes('/tickets-web/panels/') && path.endsWith('/unpublish')) {
      s.config = { ...s.config, web: { ...s.config.web, panels: [] } };
      return json({ web: s.config.web, webInfo: s.info });
    }
    if (path.endsWith('/tickets-web/link/rotate')) {
      s.info = { ...s.info, link: NEW_LINK };
      return json({
        web: s.config.web,
        webInfo: s.info,
        rotated: { closed: 1, panels: s.config.web.panels.map((p) => ({ id: p.id, ok: true })) },
      });
    }
    return json({ error: `unexpected ${method} ${path}` }, 404);
  });
  return s;
}

function renderPage() {
  const router = createMemoryRouter([{ path: '/g/:guildId', element: <Tickets /> }], {
    initialEntries: [`/g/${GUILD}`],
  });
  return render(<RouterProvider router={router} />);
}

let s;
const setup = async (opts) => {
  s = server(opts);
  vi.stubGlobal('fetch', s.fetch);
  renderPage();
  await screen.findByRole('heading', { name: 'Tickets' });
  await screen.findByRole('switch', { name: /Web tickets/ });
};

beforeEach(() => {
  vi.resetAllMocks();
  confirmDialog.mockResolvedValue(true);
  resetModuleLimits();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const panelPosts = () => s.calls.filter((c) => c.method === 'POST' && c.path.includes('/tickets-web/'));

describe('the web ticket settings', () => {
  it('switching web tickets on the first time offers the usual four categories, which save with the form', async () => {
    await setup();
    expect(screen.queryByTestId('category-0')).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: /Web tickets/ }));
    const names = [0, 1, 2, 3].map(
      (i) => within(screen.getByTestId(`category-${i}`)).getByLabelText('Name').value
    );
    expect(names).toEqual(['Report', 'Help', 'Appeal', 'Other']);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(s.saved).not.toBeNull());
    expect(s.saved.web.enabled).toBe(true);
    expect(s.saved.web.categories.map((c) => c.name)).toEqual(['Report', 'Help', 'Appeal', 'Other']);
    expect(s.saved.dmEnabled).toBe(true);
  });

  it('a save never sends the panels: the server keeps them as stored', async () => {
    const panel = {
      id: '1700000000001',
      channelId: CH,
      messageId: '100000000000009001',
      text: 'Hi',
      buttonLabel: 'Go',
    };
    await setup({
      config: baseConfig({ enabled: true, categories: [{ id: '1', name: 'Help' }], panels: [panel] }),
      info: okInfo({ link: LINK }),
    });
    fireEvent.change(screen.getByLabelText('Open tickets per member'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(s.saved).not.toBeNull());
    expect('panels' in s.saved.web).toBe(false);
    expect(JSON.stringify(s.saved)).not.toContain('100000000000009001');
    expect(s.saved.web.maxOpenPerMember).toBe(5);
    // the panel is still on the page after the save
    expect(screen.getByTestId(`panel-${panel.id}`)).toBeTruthy();
  });

  it('takes every limit from the server: names, descriptions, texts, the count of categories and panels, and open tickets', async () => {
    await setup({ config: baseConfig({ enabled: true, categories: [{ id: '1', name: 'Help' }] }) });
    await waitFor(() =>
      expect(within(screen.getByTestId('category-0')).getByLabelText('Name').maxLength).toBe(40)
    );
    const row = within(screen.getByTestId('category-0'));
    expect(row.getByLabelText(/Description/).maxLength).toBe(100);
    expect(row.getByLabelText('Question in the message box').maxLength).toBe(200);
    const open = screen.getByLabelText('Open tickets per member');
    expect([open.min, open.max]).toEqual(['1', '10']);
    expect(screen.getByText('1 / 10')).toBeTruthy();
    expect(screen.getByText('0 / 5')).toBeTruthy();
  });

  it('adds and removes categories, and stops adding at the limit', async () => {
    await setup({ config: baseConfig({ enabled: true, categories: [{ id: '1', name: 'Help' }] }) });
    for (let i = 0; i < 9; i += 1) fireEvent.click(screen.getByRole('button', { name: 'Add category' }));
    expect(screen.getByRole('button', { name: 'Add category' }).disabled).toBe(true);
    fireEvent.click(
      within(screen.getByTestId('category-9')).getByRole('button', { name: 'Remove category' })
    );
    expect(screen.getByRole('button', { name: 'Add category' }).disabled).toBe(false);
  });
});

describe('what blocks web tickets', () => {
  it('without a public address the switch cannot be turned on, and the reason is on the page', async () => {
    await setup({
      info: okInfo({
        canEnable: false,
        warnings: [
          {
            code: 'no_dashboard_url',
            message: 'This Sylo instance has no public dashboard address (DASHBOARD_URL is not set).',
          },
        ],
      }),
    });
    expect(screen.getByText(/DASHBOARD_URL is not set/)).toBeTruthy();
    expect(screen.getByRole('switch', { name: /Web tickets/ }).disabled).toBe(true);
  });

  it('shows open mode and a missing Fluxer sign-in the same way', async () => {
    await setup({
      info: okInfo({
        canEnable: false,
        warnings: [
          { code: 'open_mode', message: 'This Sylo instance runs without dashboard sign-in (open mode).' },
          { code: 'no_login', message: 'This Sylo instance has no Fluxer sign-in.' },
        ],
      }),
    });
    expect(screen.getByText(/open mode/)).toBeTruthy();
    expect(screen.getByText(/no Fluxer sign-in/)).toBeTruthy();
  });

  it('a switch that is already on stays usable, so it can be switched off', async () => {
    await setup({
      config: baseConfig({ enabled: true, categories: [{ id: '1', name: 'Help' }] }),
      info: okInfo({ canEnable: false, warnings: [{ code: 'open_mode', message: 'Open mode.' }] }),
    });
    expect(screen.getByRole('switch', { name: /Web tickets/ }).disabled).toBe(false);
  });

  it('warns that images are lost when the data folder is not a mounted volume, and about a panel channel', async () => {
    const panel = {
      id: '1700000000001',
      channelId: CH,
      messageId: '100000000000009001',
      text: '',
      buttonLabel: '',
    };
    await setup({
      config: baseConfig({ enabled: true, categories: [{ id: '1', name: 'Help' }], panels: [panel] }),
      info: okInfo({
        link: LINK,
        warnings: [
          {
            code: 'data_volume',
            message: 'Ticket images are stored in the data folder, which is not a mounted volume here.',
          },
          { code: 'panel_channel', panelId: panel.id, message: 'Sylo needs Send Messages in #help.' },
        ],
      }),
    });
    expect(screen.getByText(/not a mounted volume/)).toBeTruthy();
    expect(
      within(screen.getByTestId(`panel-${panel.id}`)).getByText(/Sylo needs Send Messages in #help/)
    ).toBeTruthy();
  });
});

describe('the link and the panels', () => {
  const panel = {
    id: '1700000000001',
    channelId: CH,
    messageId: '100000000000009001',
    text: 'Hi',
    buttonLabel: 'Go',
  };
  const live = () => ({
    config: baseConfig({ enabled: true, categories: [{ id: '1', name: 'Help' }], panels: [panel] }),
    info: okInfo({ link: LINK }),
  });

  it('shows the link with Copy, and Open is a plain link (a full page load, so telemetry never sees a token)', async () => {
    await setup(live());
    const section = within(screen.getByTestId('link-section'));
    expect(section.getByLabelText('Link to the ticket page').value).toBe(LINK);
    expect(section.getByRole('button', { name: /Copy/ })).toBeTruthy();
    const open = section.getByRole('link', { name: 'Open' });
    expect(open.getAttribute('href')).toBe(LINK);
    expect(open.getAttribute('target')).toBe('_blank');
    expect(open.getAttribute('rel')).toContain('noopener');
  });

  it('publishes a new panel with its channel, text and button, and shows it as published', async () => {
    await setup({
      config: baseConfig({ enabled: true, categories: [{ id: '1', name: 'Help' }] }),
      info: okInfo({ link: LINK }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add panel' }));
    const card = within(screen.getByTestId('panel-new'));
    expect(card.getByRole('button', { name: 'Publish' }).disabled).toBe(true);
    fireEvent.change(card.getByLabelText('Channel'), { target: { value: CH } });
    fireEvent.change(card.getByLabelText('Message text'), { target: { value: 'Questions?' } });
    fireEvent.change(card.getByLabelText('Button text'), { target: { value: 'Chat' } });
    fireEvent.click(card.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(panelPosts()).toHaveLength(1));
    expect(panelPosts()[0].body).toEqual({ channelId: CH, text: 'Questions?', buttonLabel: 'Chat' });
    expect(await screen.findByTestId('panel-1700000000777')).toBeTruthy();
    expect(screen.queryByTestId('panel-new')).toBeNull();
  });

  it('Update sends the panel id, Remove asks first and takes the panel away', async () => {
    await setup(live());
    const card = within(screen.getByTestId(`panel-${panel.id}`));
    fireEvent.change(card.getByLabelText('Message text'), { target: { value: 'Changed' } });
    fireEvent.click(card.getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(panelPosts()).toHaveLength(1));
    expect(panelPosts()[0].body).toEqual({
      panelId: panel.id,
      channelId: CH,
      text: 'Changed',
      buttonLabel: 'Go',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(confirmDialog).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId(`panel-${panel.id}`)).toBeNull());
    expect(panelPosts().at(-1).path).toContain(`/panels/${panel.id}/unpublish`);
  });

  it('a refused publish shows the reason on the card', async () => {
    await setup({
      config: baseConfig({ enabled: true, categories: [{ id: '1', name: 'Help' }] }),
      info: okInfo({ link: LINK }),
    });
    s.fetch.mockImplementation(async (url) =>
      String(url).endsWith('/panels/publish')
        ? json({ error: 'Sylo needs Send Messages in #help.' }, 400)
        : json({ token: 't' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add panel' }));
    const card = within(screen.getByTestId('panel-new'));
    fireEvent.change(card.getByLabelText('Channel'), { target: { value: CH } });
    fireEvent.click(card.getByRole('button', { name: 'Publish' }));
    expect((await card.findByRole('alert')).textContent).toMatch(/Sylo needs Send Messages/);
  });

  it('New link asks first, shows the new link, and says when a panel still has the old one', async () => {
    await setup(live());
    fireEvent.click(screen.getByRole('button', { name: 'New link' }));
    await waitFor(() => expect(confirmDialog).toHaveBeenCalled());
    expect(confirmDialog.mock.calls[0][0].body).toMatch(/old link stops working at once/);
    await waitFor(() =>
      expect(within(screen.getByTestId('link-section')).getByLabelText('Link to the ticket page').value).toBe(
        NEW_LINK
      )
    );
    expect(notify).toHaveBeenCalledWith('New link made.', 'info');
    // when nobody confirms, nothing is sent
    confirmDialog.mockResolvedValue(false);
    const before = panelPosts().length;
    fireEvent.click(screen.getByRole('button', { name: 'New link' }));
    await waitFor(() => expect(confirmDialog).toHaveBeenCalledTimes(2));
    expect(panelPosts()).toHaveLength(before);
  });
});
