import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { act, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SupportShell from '../components/SupportShell.jsx';
import Support from '../pages/Support.jsx';
import SupportChat from '../pages/SupportChat.jsx';
import { dayText, timeText } from '../components/ChatBubble.jsx';
import { ago } from '../pages/Support.jsx';

// the whole suite runs on two busy CPUs in CI: a 1 s wait for a role query can run out in jsdom
configure({ asyncUtilTimeout: 5000 });
// and give each test more time than one such wait
vi.setConfig({ testTimeout: 20000 });

vi.mock('../api.js', () => {
  class ApiError extends Error {
    constructor(message, { status, notAuthenticated = false, body } = {}) {
      super(message);
      this.status = status;
      this.notAuthenticated = notAuthenticated;
      this.reason = body?.reason;
    }
  }
  return {
    ApiError,
    getSupport: vi.fn(),
    startSupportTicket: vi.fn(),
    getSupportTicket: vi.fn(),
    getSupportMessages: vi.fn(),
    sendSupportMessage: vi.fn(),
    sendSupportTyping: vi.fn(),
    supportStreamUrl: (token) => `/api/v2/support/${token}/stream`,
  };
});
// The stream is the server's business (supportStream.test.js): here the test plays the part of the server.
const stream = vi.hoisted(() => ({ handlers: null, close: null }));
vi.mock('../supportStream.js', () => ({
  openSupportStream: vi.fn((url, handlers) => {
    stream.handlers = handlers;
    stream.close = vi.fn();
    return stream.close;
  }),
}));
const api = await import('../api.js');

const TOKEN = '0123456789abcdef0123456789abcdef';
const NOW = Date.now();

const overview = (over = {}) => ({
  guild: { name: 'Pixel Harbor', icon: `/support/${TOKEN}/icon` },
  look: null,
  viewer: { id: '700000000000000010', name: 'Ferdinand', avatar: null },
  categories: [
    {
      id: '11',
      name: 'Report',
      emoji: '🚨',
      description: 'Report a member, a message or a scam.',
      prompt: 'What happened?',
    },
    { id: '12', name: 'Help', emoji: '❓', description: '', prompt: '' },
  ],
  tickets: [
    {
      id: 42,
      categoryLabel: '🚨 Report',
      status: 'open',
      waitingOn: 'member',
      state: 'waiting',
      unread: true,
      preview: 'Thanks, we are looking into it.',
      lastAt: NOW - 120_000,
      createdAt: NOW - 3_600_000,
      closedAt: null,
    },
    {
      id: 37,
      categoryLabel: '❓ Help',
      status: 'closed',
      waitingOn: 'staff',
      state: 'solved',
      unread: false,
      preview: 'Done!',
      lastAt: NOW - 3 * 86_400_000,
      createdAt: NOW - 4 * 86_400_000,
      closedAt: NOW - 3 * 86_400_000,
    },
  ],
  dmOnReply: true,
  limits: {
    messageMaxLength: 4000,
    imageMaxBytes: 8 * 1024 * 1024,
    imageMaxSide: 2560,
    maxOpenPerMember: 3,
    openNow: 1,
  },
  ...over,
});

const msg = (id, kind, text, over = {}) => ({
  id,
  kind,
  text,
  createdAt: NOW - (10 - id) * 60_000,
  files: [],
  ...over,
});
const conversation = (over = {}) => ({
  ticket: {
    id: 42,
    categoryLabel: '🚨 Report',
    status: 'open',
    waitingOn: 'member',
    state: 'waiting',
    createdAt: NOW - 3_600_000,
    lastAt: NOW,
    closedAt: null,
  },
  messages: [
    msg(1, 'me', 'Hi! Someone in #general keeps sending scam links.'),
    msg(2, 'system', 'Nova joined the conversation'),
    msg(3, 'staff', 'Thanks for telling us!', { name: 'Nova', avatar: null }),
  ],
  staff: [{ name: 'Nova', avatar: null }],
  ...over,
});

function mount(path) {
  const router = createMemoryRouter(
    [
      {
        path: 'support/:token',
        element: <SupportShell />,
        children: [
          { index: true, element: <Support /> },
          { path: 't/:ticketId', element: <SupportChat /> },
          { path: 'new/:categoryId', element: <SupportChat /> },
        ],
      },
    ],
    { initialEntries: [path] }
  );
  const view = render(<RouterProvider router={router} />);
  return { ...view, router };
}

beforeEach(() => {
  vi.clearAllMocks();
  stream.handlers = null;
  api.getSupport.mockResolvedValue(overview());
  api.getSupportTicket.mockResolvedValue(conversation());
  api.getSupportMessages.mockResolvedValue({
    messages: [],
    ticket: conversation().ticket,
    staff: conversation().staff,
  });
  api.sendSupportTyping.mockResolvedValue({ ok: true, sent: true });
});
afterEach(() => {
  document.documentElement.removeAttribute('data-theme');
  document.head.querySelectorAll('link[rel=stylesheet]').forEach((l) => l.remove());
  document.body.className = '';
});

describe('the start page', () => {
  it('greets the member, shows the categories with their descriptions, and lists their tickets', async () => {
    mount(`/support/${TOKEN}`);
    expect(await screen.findByRole('heading', { name: 'Hi Ferdinand' })).toBeTruthy();
    const report = screen.getByText('Report', { selector: '.sup-cat-name' }).closest('a');
    expect(report.getAttribute('href')).toBe(`/support/${TOKEN}/new/11`);
    expect(within(report).getByText('Report a member, a message or a scam.')).toBeTruthy();
    expect(screen.getByText('Help', { selector: '.sup-cat-name' }).closest('a').getAttribute('href')).toBe(
      `/support/${TOKEN}/new/12`
    );
    expect(screen.getByText('The admins of Pixel Harbor choose these topics.')).toBeTruthy();
    const list = screen.getByRole('heading', { name: 'Your tickets' }).closest('section');
    expect(within(list).getByText('New reply')).toBeTruthy();
    expect(within(list).getByText('Waiting for you')).toBeTruthy();
    expect(within(list).getByText('Solved')).toBeTruthy();
    expect(
      within(list)
        .getByRole('link', { name: /Report · #42/ })
        .getAttribute('href')
    ).toBe(`/support/${TOKEN}/t/42`);
  });

  it('names the page in the browser tab, and puts the old title back when it closes', async () => {
    document.title = 'Sylo — Dashboard';
    const { unmount } = mount(`/support/${TOKEN}`);
    await screen.findByRole('heading', { name: 'Hi Ferdinand' });
    // the title is set in an effect, which can run after the heading is on screen
    await waitFor(() => expect(document.title).toBe('Contact the staff — Pixel Harbor'));
    unmount();
    expect(document.title).toBe('Sylo — Dashboard');
  });

  it('says so when the member has no conversations, and when the staff set up no topics', async () => {
    api.getSupport.mockResolvedValue(overview({ tickets: [], categories: [] }));
    mount(`/support/${TOKEN}`);
    expect(await screen.findByText('You have no conversations yet.')).toBeTruthy();
    expect(screen.getByText('The staff have not set up any topics yet.')).toBeTruthy();
  });

  it('turns the categories off, with the reason, when the member has the most open conversations at once', async () => {
    api.getSupport.mockResolvedValue(overview({ limits: { ...overview().limits, openNow: 3 } }));
    mount(`/support/${TOKEN}`);
    expect(await screen.findByText(/You have 3 open conversations here/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Report a member/ })).toBeNull();
    expect(document.querySelectorAll('.sup-cat-off').length).toBe(2);
  });

  it('shows one "nothing here" for every refusal, with a way to sign in again', async () => {
    const { ApiError } = api;
    api.getSupport.mockRejectedValue(new ApiError('Not found', { status: 404 }));
    mount(`/support/${TOKEN}`);
    expect(await screen.findByText('Nothing here')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sign in again' }).getAttribute('href')).toBe(
      `/support/${TOKEN}`
    );
    // the page's live stream is not opened for someone who has no access
    expect(stream.handlers).toBeNull();
  });
});

describe('dates on the ticket pages', () => {
  it('are written in English whatever language the browser has', () => {
    const day = new Date(2026, 10, 7, 14, 2).getTime(); // Sat 7 Nov 2026, 14:02
    const later = new Date(2026, 11, 20).getTime();
    expect(dayText(day, later)).toMatch(/^Sat,? 7 Nov$/);
    expect(timeText(day)).toBe('14:02');
    expect(ago(day, later)).toBe('7 Nov');
  });
});

describe('a link that stops working under an open page', () => {
  it('says the link was replaced, instead of asking to sign in again', async () => {
    const { ApiError } = api;
    mount(`/support/${TOKEN}`);
    await screen.findByRole('heading', { name: 'Hi Ferdinand' });
    // the page subscribes in an effect after the first paint: wait for it before polling
    await waitFor(() => expect(stream.handlers).toBeTruthy());
    api.getSupport.mockRejectedValue(new ApiError('Not found', { status: 404 }));
    act(() => stream.handlers.onPoll());
    expect(await screen.findByText('This link has been replaced')).toBeTruthy();
    expect(screen.getByText(/ask\s+the staff for the new link/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Sign in again' })).toBeNull();
  });
});

describe('the server look and the dark panel', () => {
  it('puts the page on a dark panel, with the dashboard in its dark theme while it is open', async () => {
    document.documentElement.setAttribute('data-theme', 'light');
    const { unmount } = mount(`/support/${TOKEN}`);
    await screen.findByRole('heading', { name: 'Hi Ferdinand' });
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('dark'));
    expect(document.querySelector('main.sup-panel')).toBeTruthy();
    expect(document.querySelector('.sup-panel .sup-cats')).toBeTruthy();
    unmount();
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  it("loads the server's style sheet and background, and marks the page, when the server chose a look", async () => {
    api.getSupport.mockResolvedValue(
      overview({ look: { css: '/look/pixel.0123456789abcdef.css', image: true } })
    );
    const { unmount } = mount(`/support/${TOKEN}`);
    await screen.findByRole('heading', { name: 'Hi Ferdinand' });
    // the look is applied in an effect, which can run after the heading is on screen
    await waitFor(() =>
      expect(document.head.querySelector('link[href="/look/pixel.0123456789abcdef.css"]')).toBeTruthy()
    );
    await waitFor(() => expect(document.body.classList.contains('has-look')).toBe(true));
    await waitFor(() => expect(document.body.classList.contains('has-look-image')).toBe(true));
    unmount();
    expect(document.body.classList.contains('has-look-image')).toBe(false);
  });

  it("never loads a style sheet that is not one of the server's own look files", async () => {
    api.getSupport.mockResolvedValue(overview({ look: { css: 'https://evil.example/x.css', image: false } }));
    mount(`/support/${TOKEN}`);
    await screen.findByRole('heading', { name: 'Hi Ferdinand' });
    expect(document.head.querySelector('link[href^="https://evil"]')).toBeNull();
  });
});

describe('the chat', () => {
  it('shows the bubbles with names, the system line, the staff in the header and "Delivered"', async () => {
    api.getSupportTicket.mockResolvedValue(
      conversation({
        messages: [
          msg(1, 'me', 'First'),
          msg(2, 'system', 'Nova joined the conversation'),
          msg(3, 'staff', 'Reply', { name: 'Nova', avatar: null }),
          msg(4, 'me', 'Last one'),
        ],
      })
    );
    mount(`/support/${TOKEN}/t/42`);
    await screen.findByText('First');
    const log = screen.getByRole('log', { name: 'Messages' });
    expect(within(log).getByText('First')).toBeTruthy();
    expect(within(log).getByText('Nova joined the conversation')).toBeTruthy();
    expect(within(log).getByText('Nova')).toBeTruthy();
    expect(within(log).getAllByText(/Delivered/).length).toBe(1); // only under the very last message
    expect(screen.getByRole('heading', { name: 'Pixel Harbor staff' })).toBeTruthy();
    expect(screen.getByText(/🚨 Report · #42 · Nova/)).toBeTruthy();
    // the live region for new messages
    expect(log.getAttribute('aria-live')).toBe('polite');
    // the tickets are listed beside the chat, the open one marked
    const side = screen.getByRole('complementary', { name: 'Your tickets' });
    expect(
      within(side)
        .getByRole('link', { name: /Report · #42/ })
        .getAttribute('aria-current')
    ).toBe('page');
  });

  it('shows what a member or staff wrote as text, never as HTML, and keeps long words whole', async () => {
    const html = '<img src=x onerror=alert(1)> **bold** <script>alert(2)</script>';
    const long = 'x'.repeat(4000);
    api.getSupportTicket.mockResolvedValue(
      conversation({ messages: [msg(1, 'me', html), msg(2, 'staff', long, { name: 'Nova', avatar: null })] })
    );
    mount(`/support/${TOKEN}/t/42`);
    await screen.findByText(html);
    const log = screen.getByRole('log', { name: 'Messages' });
    expect(within(log).getByText(html)).toBeTruthy();
    expect(log.querySelector('img[src="x"]')).toBeNull();
    expect(log.querySelector('script')).toBeNull();
    expect(within(log).getByText(long).textContent.length).toBe(4000);
  });

  it('shows a picture with a way to open it, and a sentence when the file is gone', async () => {
    api.getSupportTicket.mockResolvedValue(
      conversation({
        messages: [
          msg(1, 'me', 'a screenshot', {
            files: [
              {
                id: 'f'.repeat(32),
                url: `/api/v2/support/${TOKEN}/tickets/42/files/${'f'.repeat(32)}`,
                width: 60,
                height: 40,
                mime: 'image/webp',
              },
            ],
          }),
        ],
      })
    );
    mount(`/support/${TOKEN}/t/42`);
    const img = await screen.findByAltText('Image sent by you');
    expect(img.closest('a').getAttribute('target')).toBe('_blank');
    expect(img.closest('a').getAttribute('rel')).toContain('noopener');
    fireEvent.error(img);
    expect(await screen.findByText('Image no longer available')).toBeTruthy();
  });

  it('makes a solved conversation read-only, with a way to start a new one', async () => {
    api.getSupportTicket.mockResolvedValue(
      conversation({ ticket: { ...conversation().ticket, status: 'closed', state: 'solved' } })
    );
    mount(`/support/${TOKEN}/t/42`);
    expect(await screen.findByText(/This conversation is solved, so it is read-only/)).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Start a new conversation' }).getAttribute('href')).toBe(
      `/support/${TOKEN}`
    );
    expect(screen.getAllByText('Solved').length).toBeGreaterThan(0);
  });

  it('sends with Enter, not with Shift+Enter, and puts the answer in the conversation', async () => {
    api.sendSupportMessage.mockResolvedValue({
      ok: true,
      ...conversation({ messages: [msg(9, 'me', 'My answer')] }),
    });
    mount(`/support/${TOKEN}/t/42`);
    const box = await screen.findByRole('textbox', { name: 'Message' });
    fireEvent.change(box, { target: { value: 'My answer' } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(api.sendSupportMessage).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
    expect(api.sendSupportMessage).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(api.sendSupportMessage).toHaveBeenCalledTimes(1));
    expect(api.sendSupportMessage).toHaveBeenCalledWith(TOKEN, 42, { content: 'My answer', file: null });
    expect(await screen.findByText('My answer')).toBeTruthy();
    await waitFor(() => expect(box.value).toBe(''));
  });

  it('shows no scroll arrows in the reply box until its text outgrows the largest size', async () => {
    let height = 44; // what Windows Chrome measured for the empty box (its border is not counted)
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => height });
    try {
      mount(`/support/${TOKEN}/t/42`);
      const box = await screen.findByRole('textbox', { name: 'Message' });
      expect(box.style.overflowY).toBe('hidden');
      expect(box.style.height).toBe('44px');
      height = 400;
      fireEvent.change(box, { target: { value: 'a long text' } });
      await waitFor(() => expect(box.style.overflowY).toBe('auto'));
      expect(box.style.height).toBe('160px');
    } finally {
      delete HTMLElement.prototype.scrollHeight; // back to the one jsdom has on Element
    }
  });

  it('labels the field and the buttons for a screen reader', async () => {
    mount(`/support/${TOKEN}/t/42`);
    await screen.findByRole('textbox', { name: 'Message' });
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add a picture' })).toBeTruthy();
    expect(screen.getByLabelText('Choose a picture')).toBeTruthy();
  });

  it('tells the person where the limit is for a message that is too long, and sends nothing', async () => {
    mount(`/support/${TOKEN}/t/42`);
    const box = await screen.findByRole('textbox', { name: 'Message' });
    fireEvent.change(box, { target: { value: 'x'.repeat(4001) } });
    expect(screen.getByText('4001 of 4000 characters')).toBeTruthy();
    expect(box.getAttribute('aria-invalid')).toBe('true');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'A message can be at most 4000 characters. This one has 4001.'
    );
    expect(api.sendSupportMessage).not.toHaveBeenCalled();
  });

  it("shows the server's reason when a send is refused, and keeps the text", async () => {
    const { ApiError } = api;
    api.sendSupportMessage.mockRejectedValue(
      new ApiError('You are sending too fast. Wait a moment and try again.', { status: 429 })
    );
    mount(`/support/${TOKEN}/t/42`);
    const box = await screen.findByRole('textbox', { name: 'Message' });
    fireEvent.change(box, { target: { value: 'hello' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect((await screen.findByRole('alert')).textContent).toBe(
      'You are sending too fast. Wait a moment and try again.'
    );
    expect(box.value).toBe('hello');
  });

  it('opens a draft for a category with its prompt, and the first message makes the conversation', async () => {
    const made = conversation({
      ticket: { ...conversation().ticket, id: 77 },
      messages: [msg(5, 'me', 'It started today')],
    });
    api.startSupportTicket.mockResolvedValue({ ok: true, ...made });
    api.getSupportTicket.mockResolvedValue(made);
    const { router } = mount(`/support/${TOKEN}/new/11`);
    const box = await screen.findByRole('textbox', { name: 'Message' });
    expect(box.getAttribute('placeholder')).toBe('What happened?');
    expect(screen.getByRole('heading', { name: 'Pixel Harbor staff' })).toBeTruthy();
    fireEvent.change(box, { target: { value: 'It started today' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() =>
      expect(api.startSupportTicket).toHaveBeenCalledWith(TOKEN, {
        categoryId: '11',
        content: 'It started today',
        file: null,
      })
    );
    await waitFor(() => expect(router.state.location.pathname).toBe(`/support/${TOKEN}/t/77`));
    // the answer of the post is shown at once, and the server is asked too (it is only a snapshot)
    expect(await screen.findByText('It started today')).toBeTruthy();
    await waitFor(() => expect(api.getSupportTicket).toHaveBeenCalledWith(TOKEN, 77));
  });

  it('goes back to the start page for a category that does not exist', async () => {
    const { router } = mount(`/support/${TOKEN}/new/999`);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/support/${TOKEN}`));
  });

  it('shows "Nothing here" when the conversation is not the member\'s', async () => {
    const { ApiError } = api;
    api.getSupportTicket.mockRejectedValue(new ApiError('Not found', { status: 404 }));
    mount(`/support/${TOKEN}/t/41`);
    expect(await screen.findByText('Nothing here')).toBeTruthy();
  });
});

// a picture test can take seconds on a slow runner: room for the 5 s query waits
describe('a picture', { timeout: 20000 }, () => {
  const pick = (file) =>
    fireEvent.change(screen.getByLabelText('Choose a picture'), { target: { files: [file] } });
  const big = (name, type) => {
    const file = new File([new Uint8Array(8)], name, { type });
    Object.defineProperty(file, 'size', { value: 8 * 1024 * 1024 + 1 });
    return file;
  };

  it('is refused in the browser when it is over 8 MB, and nothing is sent', async () => {
    mount(`/support/${TOKEN}/t/42`);
    await screen.findByRole('textbox', { name: 'Message' });
    // the box is there before the conversation: let its first load (which clears any problem) land
    await screen.findByText('Thanks for telling us!');
    pick(big('huge.gif', 'image/gif'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/larger than 8 MB/);
    expect(document.querySelector('.sup-attached')).toBeNull();
    expect(api.sendSupportMessage).not.toHaveBeenCalled();
  });

  it('is refused when it is not a picture the server takes', async () => {
    mount(`/support/${TOKEN}/t/42`);
    await screen.findByRole('textbox', { name: 'Message' });
    // the box is there before the conversation: let its first load (which clears any problem) land
    await screen.findByText('Thanks for telling us!');
    pick(new File(['%PDF'], 'doc.pdf', { type: 'application/pdf' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Use a PNG, JPEG, WebP or GIF image.');
  });

  it('is attached, sent with the text, and removed from the composer afterwards', async () => {
    api.sendSupportMessage.mockResolvedValue({
      ok: true,
      ...conversation({ messages: [msg(9, 'me', 'look')] }),
    });
    mount(`/support/${TOKEN}/t/42`);
    const box = await screen.findByRole('textbox', { name: 'Message' });
    // the box is there before the conversation: let its first load (which clears any problem) land
    await screen.findByText('Thanks for telling us!');
    const file = new File([new Uint8Array(100)], 'shot.gif', { type: 'image/gif' });
    pick(file);
    expect(await screen.findByRole('button', { name: 'Remove picture' })).toBeTruthy();
    fireEvent.change(box, { target: { value: 'look' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() =>
      expect(api.sendSupportMessage).toHaveBeenCalledWith(TOKEN, 42, { content: 'look', file })
    );
    await waitFor(() => expect(document.querySelector('.sup-attached')).toBeNull());
  });

  it('asks to try again, and keeps the text and the picture, when the connection drops during the upload', async () => {
    api.sendSupportMessage.mockRejectedValue(new TypeError('Failed to fetch'));
    mount(`/support/${TOKEN}/t/42`);
    const box = await screen.findByRole('textbox', { name: 'Message' });
    // the box is there before the conversation: let its first load (which clears any problem) land
    await screen.findByText('Thanks for telling us!');
    pick(new File([new Uint8Array(100)], 'shot.gif', { type: 'image/gif' }));
    await screen.findByRole('button', { name: 'Remove picture' });
    fireEvent.change(box, { target: { value: 'look' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect((await screen.findByRole('alert')).textContent).toMatch(/upload did not go through.*try again/i);
    expect(box.value).toBe('look');
    expect(screen.getByRole('button', { name: 'Remove picture' })).toBeTruthy();
    // and the person can try again
    api.sendSupportMessage.mockResolvedValue({
      ok: true,
      ...conversation({ messages: [msg(9, 'me', 'look')] }),
    });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(api.sendSupportMessage).toHaveBeenCalledTimes(2));
  });
});

describe('live updates', () => {
  it('fetches what came after the last message when the stream says a message arrived, and shows who is typing', async () => {
    mount(`/support/${TOKEN}/t/42`);
    await screen.findByText('Thanks for telling us!');
    await waitFor(() => expect(stream.handlers).toBeTruthy());
    api.getSupportMessages.mockResolvedValue({
      messages: [msg(4, 'staff', 'A new answer', { name: 'Nova', avatar: null })],
      ticket: conversation().ticket,
      staff: conversation().staff,
    });
    act(() => stream.handlers.onEvent('message', { ticketId: 42, id: 4 }));
    expect(await screen.findByText('A new answer')).toBeTruthy();
    expect(api.getSupportMessages).toHaveBeenCalledWith(TOKEN, 42, 3);
    // a message of another ticket changes nothing here
    api.getSupportMessages.mockClear();
    act(() => stream.handlers.onEvent('message', { ticketId: 99, id: 50 }));
    expect(api.getSupportMessages).not.toHaveBeenCalled();

    act(() => stream.handlers.onEvent('typing', { ticketId: 42, name: 'Nova' }));
    expect(await screen.findByText('Nova is typing')).toBeTruthy();
    act(() => stream.handlers.onEvent('typing', { ticketId: 99, name: 'Bolt' }));
    expect(screen.queryByText('Bolt is typing')).toBeNull();
  });

  it('does not show a message twice when the same one comes back', async () => {
    mount(`/support/${TOKEN}/t/42`);
    await screen.findByRole('log', { name: 'Messages' });
    await waitFor(() => expect(stream.handlers).toBeTruthy());
    api.getSupportMessages.mockResolvedValue({
      messages: [msg(3, 'staff', 'Thanks for telling us!', { name: 'Nova', avatar: null })],
      ticket: conversation().ticket,
      staff: conversation().staff,
    });
    act(() => stream.handlers.onEvent('message', { ticketId: 42, id: 3 }));
    await waitFor(() => expect(api.getSupportMessages).toHaveBeenCalled());
    expect(screen.getAllByText('Thanks for telling us!').length).toBe(1);
  });

  it('fetches when the stream opens and on every poll, and says when it only polls', async () => {
    mount(`/support/${TOKEN}/t/42`);
    await screen.findByRole('log', { name: 'Messages' });
    await waitFor(() => expect(stream.handlers).toBeTruthy());
    act(() => stream.handlers.onOpen());
    await waitFor(() => expect(api.getSupportMessages).toHaveBeenCalledTimes(1));
    act(() => stream.handlers.onMode('poll'));
    act(() => stream.handlers.onPoll());
    await waitFor(() => expect(api.getSupportMessages).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/Live updates are off/)).toBeTruthy();
  });

  it('turns to "Nothing here" when a fetch says the access is gone', async () => {
    mount(`/support/${TOKEN}/t/42`);
    await screen.findByText('Thanks for telling us!');
    await waitFor(() => expect(stream.handlers).toBeTruthy());
    const { ApiError } = api;
    api.getSupportMessages.mockRejectedValue(new ApiError('Not found', { status: 404 }));
    act(() => stream.handlers.onPoll());
    expect(await screen.findByText('Nothing here')).toBeTruthy();
  });

  it('asks again once the first load has landed when a push came before it did', async () => {
    let release;
    api.getSupportTicket.mockReturnValue(new Promise((resolve) => (release = resolve)));
    mount(`/support/${TOKEN}/t/42`);
    await waitFor(() => expect(stream.handlers).toBeTruthy());
    api.getSupportMessages.mockResolvedValue({
      messages: [msg(4, 'staff', 'Came in while loading', { name: 'Nova', avatar: null })],
      ticket: conversation().ticket,
      staff: conversation().staff,
    });
    act(() => stream.handlers.onEvent('message', { ticketId: 42, id: 4 }));
    expect(api.getSupportMessages).not.toHaveBeenCalled(); // nothing to merge into yet
    await act(async () => release(conversation()));
    expect(await screen.findByText('Came in while loading')).toBeTruthy();
    expect(api.getSupportMessages).toHaveBeenCalledWith(TOKEN, 42, 3);
  });

  it('tells staff the member is typing, at most every 3 seconds', async () => {
    mount(`/support/${TOKEN}/t/42`);
    const box = await screen.findByRole('textbox', { name: 'Message' });
    fireEvent.change(box, { target: { value: 'h' } });
    fireEvent.change(box, { target: { value: 'he' } });
    fireEvent.change(box, { target: { value: 'hel' } });
    expect(api.sendSupportTyping).toHaveBeenCalledTimes(1);
    expect(api.sendSupportTyping).toHaveBeenCalledWith(TOKEN, 42);
  });
});
