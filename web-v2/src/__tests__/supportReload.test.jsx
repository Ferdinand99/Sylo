// The member's chat through the REAL api.js and the app's own route tree (only `fetch` and the live stream are stubs, and
// they play the server): a chat opened from the draft is first painted from the hand-over state of the router, but a
// reload keeps that state in the browser's history, so the page must always ask the server and show what is true now
// (a solved ticket is read-only, with the staff's later replies). Also the picture preview: an object URL is made for the
// chosen file and freed when the picture is removed or sent.
import { Suspense } from 'react';
import { RouterProvider, createMemoryRouter, createRoutesFromElements } from 'react-router-dom';
import { cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appRoutes } from '../App.jsx';

// the whole suite runs on two busy CPUs in CI: a 1 s wait for a role query can run out in jsdom
configure({ asyncUtilTimeout: 5000 });
// and give each test more time than one such wait
vi.setConfig({ testTimeout: 20000 });

vi.mock('../supportStream.js', () => ({ openSupportStream: vi.fn(() => vi.fn()) }));

const TOKEN = '0123456789abcdef0123456789abcdef';
const NOW = Date.now();
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const msg = (id, kind, text, over = {}) => ({
  id,
  kind,
  text,
  createdAt: NOW - (10 - id) * 60_000,
  files: [],
  ...over,
});
const ticketOf = (over = {}) => ({
  id: 77,
  categoryLabel: '🚨 Report',
  status: 'open',
  waitingOn: 'staff',
  state: 'open',
  createdAt: NOW - 3_600_000,
  lastAt: NOW,
  closedAt: null,
  ...over,
});

/** A server with one ticket that remembers its state; `answer` is what GET /tickets/77 gives next (or a promise). */
function server() {
  const s = {
    ticket: ticketOf(),
    messages: [msg(1, 'me', 'It started today')],
    staff: [],
    calls: [],
    hold: null,
    gone: false,
  };
  const overview = () => ({
    guild: { name: 'Pixel Harbor', icon: null },
    look: null,
    viewer: { id: '700000000000000010', name: 'Maya', avatar: null },
    categories: [{ id: '11', name: 'Report', emoji: '🚨', description: '', prompt: 'What happened?' }],
    tickets: [{ ...s.ticket, unread: false, preview: s.messages.at(-1)?.text ?? '', closedAt: null }],
    dmOnReply: true,
    limits: {
      messageMaxLength: 4000,
      imageMaxBytes: 8 * 1024 * 1024,
      imageMaxSide: 2560,
      maxOpenPerMember: 3,
      openNow: s.ticket.status === 'open' ? 1 : 0,
    },
  });
  const conversation = () => ({ ticket: s.ticket, messages: s.messages, staff: s.staff });
  s.fetch = vi.fn(async (url, init = {}) => {
    const path = String(url);
    const method = init.method ?? 'GET';
    s.calls.push(`${method} ${path}`);
    if (path === '/api/v2/csrf') return json({ token: 't' });
    if (path === `/api/v2/support/${TOKEN}`) return json(overview());
    if (path.startsWith(`/api/v2/support/${TOKEN}/tickets?`) && method === 'POST') {
      return json({ ok: true, ...conversation() });
    }
    if (path === `/api/v2/support/${TOKEN}/tickets/77` && method === 'GET') {
      if (s.hold) await s.hold;
      if (s.gone) return json({ error: 'Not found' }, 404);
      return json({ ok: true, ...conversation() });
    }
    if (path.startsWith(`/api/v2/support/${TOKEN}/tickets/77/messages?`)) {
      return json({ ok: true, ...conversation() });
    }
    if (path === `/api/v2/support/${TOKEN}/tickets/77/messages` && method === 'POST') {
      s.messages = [...s.messages, msg(9, 'me', 'a picture')];
      return json({ ok: true, ...conversation() });
    }
    return json({ error: 'Not found' }, 404);
  });
  return s;
}

/** The app's route tree (the real one), at an address, with the hand-over state a browser keeps across a reload. */
function open(path, state = null) {
  const router = createMemoryRouter(createRoutesFromElements(appRoutes), {
    initialEntries: [{ pathname: path, state }],
  });
  const view = render(
    <Suspense fallback={<p>Loading page…</p>}>
      <RouterProvider router={router} />
    </Suspense>
  );
  return { router, view };
}

let s;
beforeEach(() => {
  s = server();
  vi.stubGlobal('fetch', s.fetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute('data-theme');
});

describe('a chat opened from the draft, then reloaded', () => {
  it('shows what the server says now, and is read-only once the ticket is solved', async () => {
    // The member starts the ticket from the draft: the answer of the post is the hand-over state.
    const { router, view } = open(`/support/${TOKEN}/new/11`);
    const box = await screen.findByRole('textbox', { name: 'Message' });
    fireEvent.change(box, { target: { value: 'It started today' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(router.state.location.pathname).toBe(`/support/${TOKEN}/t/77`));
    const handOver = router.state.location.state;
    expect(handOver.initial.ticket.status).toBe('open');
    expect(await screen.findByText('It started today')).toBeTruthy();
    // The first paint is not the end: the page asks the server too.
    await waitFor(() => expect(s.calls).toContain(`GET /api/v2/support/${TOKEN}/tickets/77`));
    view.unmount();

    // Staff answer and solve it while the member is away.
    s.messages = [
      ...s.messages,
      msg(2, 'staff', 'Fixed it for you', { name: 'Nova', avatar: null }),
      msg(3, 'system', 'Ticket closed by staff.'),
    ];
    s.staff = [{ name: 'Nova', avatar: null }];
    s.ticket = ticketOf({ status: 'closed', state: 'solved', closedAt: NOW });
    s.calls.length = 0;

    // F5: the browser opens the same address with the same history state (the old snapshot).
    open(`/support/${TOKEN}/t/77`, handOver);
    expect(await screen.findByText('Fixed it for you')).toBeTruthy();
    expect(screen.getAllByText('Ticket closed by staff.').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Solved').length).toBeGreaterThan(0);
    expect(screen.getByText(/This conversation is solved, so it is read-only/)).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
    expect(s.calls).toContain(`GET /api/v2/support/${TOKEN}/tickets/77`);
  });

  it('paints the hand-over state at once, then replaces it with the answer of the server', async () => {
    let release;
    s.hold = new Promise((resolve) => {
      release = resolve;
    });
    const initial = { ticket: ticketOf(), messages: [msg(1, 'me', 'It started today')], staff: [] };
    open(`/support/${TOKEN}/t/77`, { initial });
    // Before the server has answered: the snapshot, and the request is on its way.
    expect(await screen.findByText('It started today')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeTruthy();
    expect(s.calls).toContain(`GET /api/v2/support/${TOKEN}/tickets/77`);
    s.messages = [...s.messages, msg(2, 'staff', 'Looking now', { name: 'Nova', avatar: null })];
    s.ticket = ticketOf({ status: 'closed', state: 'solved', closedAt: NOW });
    release();
    expect(await screen.findByText('Looking now')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull());
  });

  it('shows "Nothing here" when the ticket is gone, not the snapshot', async () => {
    const initial = { ticket: ticketOf(), messages: [msg(1, 'me', 'It started today')], staff: [] };
    s.gone = true;
    open(`/support/${TOKEN}/t/77`, { initial });
    expect(await screen.findByText(/Nothing here/)).toBeTruthy();
    expect(screen.queryByText('It started today')).toBeNull();
  });
});

describe('the preview of a chosen picture', () => {
  it('makes an object URL for the file and frees it when the picture is removed or sent', async () => {
    const make = vi.fn((f) => `blob:test/${f.name}`);
    const free = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: make, revokeObjectURL: free }));
    open(`/support/${TOKEN}/t/77`);
    await screen.findByRole('textbox', { name: 'Message' });
    const pick = (file) =>
      fireEvent.change(screen.getByLabelText('Choose a picture'), { target: { files: [file] } });

    pick(new File([new Uint8Array(100)], 'one.gif', { type: 'image/gif' }));
    const img = await screen.findByAltText('The picture you are about to send');
    expect(img.getAttribute('src')).toBe('blob:test/one.gif');
    fireEvent.click(screen.getByRole('button', { name: 'Remove picture' }));
    await waitFor(() => expect(free).toHaveBeenCalledWith('blob:test/one.gif'));

    pick(new File([new Uint8Array(100)], 'two.gif', { type: 'image/gif' }));
    await screen.findByAltText('The picture you are about to send');
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'a picture' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message' }), { key: 'Enter' });
    await waitFor(() => expect(free).toHaveBeenCalledWith('blob:test/two.gif'));
    expect(make).toHaveBeenCalledTimes(2);
  });
});
