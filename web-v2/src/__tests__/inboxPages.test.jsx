import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Suspense } from 'react';
import {
  MemoryRouter,
  Route,
  RouterProvider,
  Routes,
  createMemoryRouter,
  createRoutesFromElements,
} from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { appRoutes } from '../App.jsx';
import AppealsReview from '../pages/AppealsReview.jsx';
import { AccessProvider } from '../access.jsx';

vi.mock('../api.js', () => ({
  ApiError: class ApiError extends Error {
    constructor(message, { status, body } = {}) {
      super(message);
      this.status = status;
      this.required = body?.required;
      this.messages = body?.messages;
      this.current = body?.current;
    }
  },
  getTickets: vi.fn(),
  getTicket: vi.fn(),
  pollTicket: vi.fn(),
  replyToTicket: vi.fn(),
  closeTicket: vi.fn(),
  addTicketNote: vi.fn(),
  assignTicket: vi.fn(),
  setTicketStatus: vi.fn(),
  setTicketCategory: vi.fn(),
  sendTicketTyping: vi.fn(),
  getSavedReplies: vi.fn(),
  createSavedReply: vi.fn(),
  updateSavedReply: vi.fn(),
  deleteSavedReply: vi.fn(),
  ticketStreamUrl: (g) => `/api/v2/guilds/${g}/tickets/stream`,
  ticketTranscriptUrl: (g, id) => `/api/v2/guilds/${g}/tickets/${id}/transcript`,
  getAppealsReview: vi.fn(),
  decideAppeal: vi.fn(),
  getGuildAccess: vi.fn(),
}));
vi.mock('../supportStream.js', () => ({ openSupportStream: vi.fn(() => () => {}) }));
vi.mock('../notify.js', () => ({ notify: vi.fn() }));
vi.mock('../components/ConfirmDialog.jsx', () => ({ confirmDialog: vi.fn().mockResolvedValue(true) }));
const api = await import('../api.js');
const { notify } = await import('../notify.js');
const { openSupportStream } = await import('../supportStream.js');
const { confirmDialog } = await import('../components/ConfirmDialog.jsx');

const GUILD = '123456789012345678';
const USER_ID = '800000000000000006';
const AT = Date.UTC(2030, 0, 5, 14, 2);

/** The route of the inbox exactly as App.jsx declares it (not one this test makes up: the child path once did not match). */
const findRoute = (list, id) => {
  for (const r of list) {
    if (r.id === id) return r;
    const inner = r.children ? findRoute(r.children, id) : null;
    if (inner) return inner;
  }
  return null;
};
const inboxRoute = findRoute(createRoutesFromElements(appRoutes), 'inbox');

/** The inbox as the app mounts it: the list is the layout, the conversation (or the empty pane) is beside it. */
function renderInbox(path = `/guilds/${GUILD}/tickets`, { level = null } = {}) {
  const router = createMemoryRouter([inboxRoute], { initialEntries: [path] });
  const tree = (
    <Suspense fallback={<p>Loading page…</p>}>
      <RouterProvider router={router} />
    </Suspense>
  );
  return render(
    level ? (
      <AccessProvider guildId={GUILD} hint={level}>
        {tree}
      </AccessProvider>
    ) : (
      tree
    )
  );
}

const row = (over = {}) => ({
  id: 42,
  user: 'Mira',
  userId: USER_ID,
  preview: 'Someone sends scam links',
  previewKind: 'user',
  ago: '2m ago',
  lastAt: AT,
  unread: false,
  source: 'web',
  status: 'open',
  state: 'open',
  waitingOn: 'staff',
  category: { id: 'c1', label: '🚨 Report' },
  assignee: null,
  ...over,
});
const list = (over = {}) => ({
  open: [
    row(),
    row({
      id: 40,
      source: 'dm',
      category: null,
      user: 'Jonas',
      userId: '800000000000000007',
      preview: 'The music bot left',
    }),
  ],
  closed: [
    row({
      id: 38,
      status: 'closed',
      state: 'solved',
      user: 'Sara',
      userId: '800000000000000008',
      preview: 'Thank you',
    }),
  ],
  contentHidden: false,
  counts: { mine: 3, unassigned: 2, all: 7 },
  me: { id: '900000000000000001', name: 'Nova' },
  categories: [
    { id: 'c1', name: 'Report', emoji: '🚨' },
    { id: 'c2', name: 'Help', emoji: '❓' },
  ],
  webOn: true,
  limits: {},
  ...over,
});

const LIMITS = {
  webMessageMaxLength: 4000,
  dmMessageMaxLength: 2000,
  noteMaxLength: 2000,
  imageMaxBytes: 8 * 1024 * 1024,
  savedRepliesMax: 50,
  savedTitleMaxLength: 80,
  savedBodyMaxLength: 2000,
};
const message = (over = {}) => ({
  id: 1,
  kind: 'user',
  who: 'Mira',
  content: 'Hi! Someone in #general sends scam links.',
  attachments: [],
  delivered: false,
  ago: '1m ago',
  at: AT,
  author: 'Mira',
  authorId: null,
  files: [],
  ...over,
});
const ticket = (over = {}) => ({
  ticket: {
    id: 42,
    user: 'Mira',
    userId: USER_ID,
    status: 'open',
    state: 'open',
    waitingOn: 'staff',
    source: 'web',
    openedAt: AT,
    openedAgo: '2h ago',
    category: { id: 'c1', label: '🚨 Report' },
    assignee: null,
    ...over,
  },
  messages: [message()],
  notes: [],
  lastId: 1,
  lastNoteId: 0,
  member: { id: USER_ID, name: 'Mira', tag: 'mira#0001', avatar: null, since: AT, earlierTickets: 2 },
  assignable: [
    { id: '900000000000000001', name: 'Nova', avatar: null },
    { id: '900000000000000002', name: 'Bolt', avatar: null },
  ],
  categories: [
    { id: 'c1', name: 'Report', emoji: '🚨' },
    { id: 'c2', name: 'Help', emoji: '❓' },
  ],
  limits: LIMITS,
});

beforeEach(() => {
  vi.resetAllMocks();
  confirmDialog.mockResolvedValue(true);
  openSupportStream.mockImplementation(() => () => {});
  api.getTickets.mockResolvedValue(list());
  api.getTicket.mockResolvedValue(ticket());
  api.pollTicket.mockResolvedValue({ messages: [], notes: [], status: 'open' });
  api.sendTicketTyping.mockResolvedValue({ ok: true, sent: true });
  api.getSavedReplies.mockResolvedValue({
    replies: [
      { id: 1, title: 'Thanks', body: "Thanks, we're looking into it" },
      { id: 2, title: 'Screenshot', body: 'Can you send a screenshot?' },
    ],
    max: 50,
  });
});

describe('TicketsInbox', () => {
  it('links to the ticket settings, like Appeals links to its settings', async () => {
    renderInbox();
    const link = await screen.findByRole('link', { name: /settings/i });
    expect(link.getAttribute('href')).toBe(`/guilds/${GUILD}/m/tickets`);
  });

  it('has no link to the ticket settings for Inbox access: that page is locked for them', async () => {
    api.getGuildAccess.mockResolvedValue({ level: 'inbox' });
    renderInbox(`/guilds/${GUILD}/tickets`, { level: 'inbox' });
    await screen.findByRole('heading', { name: 'Tickets' });
    await waitFor(() => expect(api.getGuildAccess).toHaveBeenCalled());
    expect(screen.queryByRole('link', { name: /settings/i })).toBeNull();
  });

  it('shows DM and web tickets together, each with its type badge, topic, assignee and a dot for unread', async () => {
    api.getTickets.mockResolvedValue(
      list({
        open: [
          row({ unread: true, assignee: { id: '900000000000000001', name: 'Nova' } }),
          row({
            id: 40,
            source: 'dm',
            category: null,
            user: 'Jonas',
            userId: '800000000000000007',
            preview: 'The music bot left',
          }),
        ],
        closed: [],
      })
    );
    renderInbox();
    const web = (await screen.findByText('Mira')).closest('a');
    expect(within(web).getByText('Web')).toBeTruthy();
    expect(within(web).getByText('🚨 Report')).toBeTruthy();
    expect(web.textContent).toMatch(/#42 · Nova/);
    expect(within(web).getByRole('img', { name: 'New messages' })).toBeTruthy();
    const dm = screen.getByText('Jonas').closest('a');
    expect(within(dm).getByText('DM')).toBeTruthy();
    expect(within(dm).queryByText('🚨 Report')).toBeNull();
    expect(dm.getAttribute('href')).toBe(`/guilds/${GUILD}/tickets/40`);
  });

  it('counts what the list holds (a solved ticket included), when the server says so', async () => {
    api.getTickets.mockResolvedValue({
      ...list(),
      counts: { mine: 0, unassigned: 0, all: 0 },
      listCounts: { mine: 0, unassigned: 1, all: 1 },
    });
    renderInbox();
    expect(await screen.findByRole('button', { name: 'All · 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Unassigned · 1' })).toBeTruthy();
  });

  it('has Mine, Unassigned and All with their numbers, and asks the server for the one chosen', async () => {
    renderInbox();
    expect(await screen.findByRole('button', { name: 'Mine · 3' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Unassigned · 2' })).toBeTruthy();
    const all = screen.getByRole('button', { name: 'All · 7' });
    expect(all.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Mine · 3' }));
    await waitFor(() =>
      expect(api.getTickets).toHaveBeenLastCalledWith(GUILD, expect.objectContaining({ view: 'mine' }))
    );
    expect(screen.getByRole('button', { name: 'Mine · 3' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('filters by status and topic, and searches after the typing stops', async () => {
    renderInbox();
    await screen.findByText('Mira');
    fireEvent.click(screen.getByRole('button', { name: 'Waiting on member' }));
    await waitFor(() =>
      expect(api.getTickets).toHaveBeenLastCalledWith(GUILD, expect.objectContaining({ status: 'waiting' }))
    );
    fireEvent.change(screen.getByLabelText('Topic'), { target: { value: 'c2' } });
    await waitFor(() =>
      expect(api.getTickets).toHaveBeenLastCalledWith(GUILD, expect.objectContaining({ category: 'c2' }))
    );
    const calls = api.getTickets.mock.calls.length;
    fireEvent.change(screen.getByLabelText('Search tickets'), { target: { value: 'scam' } });
    expect(api.getTickets.mock.calls.length).toBe(calls);
    await waitFor(() =>
      expect(api.getTickets).toHaveBeenLastCalledWith(GUILD, expect.objectContaining({ q: 'scam' }))
    );
  });

  it('tells View access that the content is hidden, and shows no text', async () => {
    api.getTickets.mockResolvedValue(
      list({ contentHidden: true, open: [row({ preview: null, previewKind: null })], closed: [] })
    );
    renderInbox();
    expect(await screen.findByText(/you see the tickets, not what they say/)).toBeTruthy();
  });

  it('opens its one live stream after the list is in, and reads the list again when something moved', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderInbox();
      await screen.findByText('Mira');
      await waitFor(() => expect(openSupportStream).toHaveBeenCalledTimes(1));
      expect(openSupportStream.mock.calls[0][0]).toBe(`/api/v2/guilds/${GUILD}/tickets/stream`);
      const before = api.getTickets.mock.calls.length;
      openSupportStream.mock.calls[0][1].onEvent('ticket', { ticketId: 42, change: 'created' });
      await vi.advanceTimersByTimeAsync(600);
      expect(api.getTickets.mock.calls.length).toBe(before + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('puts the list and the conversation side by side, and marks the open one', async () => {
    renderInbox(`/guilds/${GUILD}/tickets/42`);
    await screen.findByRole('log', { name: 'Conversation' });
    const current = (await screen.findAllByRole('link', { current: 'page' }))[0];
    expect(current.getAttribute('href')).toBe(`/guilds/${GUILD}/tickets/42`);
    expect(document.querySelector('.inb.has-selected')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Tickets' }).getAttribute('href')).toBe(
      `/guilds/${GUILD}/tickets`
    );
  });

  it('opens the details from the header where they do not fit beside the conversation, and closes them again', async () => {
    renderInbox(`/guilds/${GUILD}/tickets/42`);
    await screen.findByRole('log', { name: 'Conversation' });
    const toggle = screen.getByRole('button', { name: 'Details' });
    const side = screen.getByRole('complementary', { name: 'Ticket details' });
    expect(toggle.getAttribute('aria-controls')).toBe(side.id);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('.inb-conv.is-side-open')).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('.inb-conv.is-side-open')).toBeTruthy();
    fireEvent.keyDown(within(side).getByRole('combobox', { name: 'Status' }), { key: 'Escape' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
    fireEvent.click(toggle);
    fireEvent.click(within(side).getByRole('button', { name: 'Close details' }));
    expect(document.querySelector('.inb-conv.is-side-open')).toBeNull();
  });

  it('shows a prompt on the empty side when no ticket is chosen', async () => {
    renderInbox();
    expect(await screen.findByText('Choose a ticket')).toBeTruthy();
    expect(document.querySelector('.inb.has-selected')).toBeNull();
  });
});

describe('TicketConversation', () => {
  const open = (path = `/guilds/${GUILD}/tickets/42`) => renderInbox(path);

  it('shows the member first, with the type, the topic and the status; Copy user ID is in the menu', async () => {
    const writeText = vi.fn().mockResolvedValue();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    open();
    const title = await screen.findByRole('heading', { level: 2, name: /Mira/ });
    expect(title.textContent).toMatch(/Open/);
    expect(screen.getByText(/🚨 Report · #42 · Web/)).toBeTruthy();
    expect(screen.queryByText(new RegExp(USER_ID))).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /More actions for ticket #42/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy user ID' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(USER_ID));
    expect(screen.getByText(/Member since/)).toBeTruthy();
    expect(screen.getByText(/2 earlier tickets/)).toBeTruthy();
  });

  it('shows an internal note in the yellow style with its label, between the messages', async () => {
    api.getTicket.mockResolvedValue({
      ...ticket(),
      messages: [
        message(),
        message({
          id: 2,
          kind: 'staff',
          who: 'Staff',
          content: 'Thanks for telling us',
          author: 'Nova',
          authorId: '900000000000000001',
          at: AT + 60000,
        }),
      ],
      notes: [
        {
          id: 5,
          authorId: '900000000000000002',
          author: 'Bolt',
          content: 'Same account was warned last week.',
          at: AT + 120000,
          ago: '1m ago',
        },
      ],
    });
    open();
    const note = (await screen.findByText('Same account was warned last week.')).closest('.inb-note');
    expect(note).toBeTruthy();
    expect(note.textContent).toMatch(/Internal note · Bolt · only staff can see this/);
    expect(screen.getByText('Thanks for telling us').className).toContain('inb-bubble');
    // The staff message carries the author's name.
    expect(screen.getByText('Thanks for telling us').closest('.inb-msg').className).toContain('is-staff');
  });

  it('reads a system line as the sentence the server made, and shows a picture or a gone file', async () => {
    api.getTicket.mockResolvedValue({
      ...ticket(),
      messages: [
        message({
          files: [{ id: 'a'.repeat(32), url: '/api/x/img', width: 40, height: 30, mime: 'image/webp' }],
          content: '',
        }),
        message({ id: 2, kind: 'system', content: 'Nova joined the conversation', author: 'Nova' }),
      ],
    });
    open();
    expect(await screen.findByText('Nova joined the conversation')).toBeTruthy();
    const img = screen.getByAltText('Image sent by Mira');
    expect(img.getAttribute('src')).toBe('/api/x/img');
    fireEvent.error(img);
    expect(await screen.findByText('Image no longer available')).toBeTruthy();
  });

  it('fills a saved reply into the reply box, after what is already written', async () => {
    open();
    const box = await screen.findByLabelText('Reply to Mira');
    fireEvent.click(await screen.findByRole('button', { name: 'Insert saved reply: Thanks' }));
    expect(box.value).toBe("Thanks, we're looking into it");
    fireEvent.change(box, { target: { value: 'Hi Mira,' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Insert saved reply: Screenshot' })[0]);
    await waitFor(() => expect(box.value).toBe('Hi Mira,\nCan you send a screenshot?'));
  });

  it('creates, edits and deletes a saved reply from the Saved replies tab, within the limits', async () => {
    api.createSavedReply.mockResolvedValue({ ok: true });
    api.updateSavedReply.mockResolvedValue({ ok: true });
    api.deleteSavedReply.mockResolvedValue({ ok: true });
    open();
    fireEvent.click(await screen.findByRole('tab', { name: 'Saved replies' }));
    fireEvent.click(await screen.findByRole('button', { name: 'New saved reply' }));
    expect(screen.getByLabelText('Title').getAttribute('maxlength')).toBe('80');
    expect(screen.getByLabelText('Text').getAttribute('maxlength')).toBe('2000');
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Handled' } });
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'This has been handled' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save reply' }));
    await waitFor(() =>
      expect(api.createSavedReply).toHaveBeenCalledWith(GUILD, {
        title: 'Handled',
        body: 'This has been handled',
      })
    );
    fireEvent.click((await screen.findAllByRole('button', { name: 'Edit saved reply: Thanks' }))[0]);
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Edited' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(api.updateSavedReply).toHaveBeenCalledWith(GUILD, 1, { title: 'Thanks', body: 'Edited' })
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete saved reply: Screenshot' })[0]);
    await waitFor(() => expect(api.deleteSavedReply).toHaveBeenCalledWith(GUILD, 2));
  });

  it('shows a new saved reply in the side panel at once, without a page reload', async () => {
    api.getSavedReplies.mockResolvedValue({ replies: [], max: 50 });
    api.createSavedReply.mockResolvedValue({ ok: true });
    open();
    expect(await screen.findByText('No saved replies yet.')).toBeTruthy();
    fireEvent.click(await screen.findByRole('tab', { name: 'Saved replies' }));
    fireEvent.click(await screen.findByRole('button', { name: 'New saved reply' }));
    api.getSavedReplies.mockResolvedValue({
      replies: [{ id: 9, title: 'Handled', body: 'This has been handled' }],
      max: 50,
    });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Handled' } });
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'This has been handled' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save reply' }));
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Insert saved reply: Handled' })).toHaveLength(2)
    );
    expect(screen.queryByText('No saved replies yet.')).toBeNull();
  });

  it('keeps the typed text and offers Send anyway when somebody else answered first', async () => {
    const { ApiError } = await import('../api.js');
    api.replyToTicket.mockRejectedValueOnce(
      new ApiError('Someone from staff replied while you were writing.', {
        status: 409,
        body: {
          reason: 'conflict',
          messages: [
            message({
              id: 2,
              kind: 'staff',
              who: 'Staff',
              content: 'Bolt answered',
              author: 'Bolt',
              authorId: '900000000000000002',
              at: AT + 1000,
            }),
          ],
        },
      })
    );
    api.replyToTicket.mockResolvedValueOnce({ ok: true, delivered: true, id: 3 });
    open();
    const box = await screen.findByLabelText('Reply to Mira');
    fireEvent.change(box, { target: { value: 'Nova answers' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toMatch(/Bolt replied while you were writing/);
    expect(screen.getByText('Bolt answered')).toBeTruthy();
    expect(box.value).toBe('Nova answers');
    expect(api.replyToTicket).toHaveBeenCalledWith(
      GUILD,
      42,
      expect.objectContaining({ content: 'Nova answers', seenUpTo: 1 })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send anyway' }));
    await waitFor(() => expect(api.replyToTicket).toHaveBeenCalledTimes(2));
    expect(api.replyToTicket.mock.calls[1][2]).toEqual(
      expect.objectContaining({ content: 'Nova answers', force: true, seenUpTo: 2 })
    );
    await waitFor(() => expect(box.value).toBe(''));
    expect(screen.queryByText(/replied while you were writing/)).toBeNull();
  });

  it('says who has the ticket when an assignment lost, and changes nothing', async () => {
    const { ApiError } = await import('../api.js');
    api.assignTicket.mockRejectedValueOnce(
      new ApiError('Someone else changed who has this ticket first.', {
        status: 409,
        body: { reason: 'assignee', current: { id: '900000000000000002', name: 'Bolt' } },
      })
    );
    open();
    const select = await screen.findByLabelText('Assigned to');
    fireEvent.change(select, { target: { value: '900000000000000001' } });
    const alert = await screen.findByText(/Bolt has this ticket now/);
    expect(alert).toBeTruthy();
    expect(api.assignTicket).toHaveBeenCalledWith(GUILD, 42, {
      assigneeId: '900000000000000001',
      expected: null,
    });
    await waitFor(() => expect(screen.getByLabelText('Assigned to').value).toBe('900000000000000002'));
  });

  it('sends the person who has it as "expected" the next time', async () => {
    api.getTicket.mockResolvedValue(ticket({ assignee: { id: '900000000000000002', name: 'Bolt' } }));
    api.assignTicket.mockResolvedValue({ ok: true, ticket: ticket({ assignee: null }).ticket });
    open();
    fireEvent.change(await screen.findByLabelText('Assigned to'), { target: { value: '' } });
    await waitFor(() =>
      expect(api.assignTicket).toHaveBeenCalledWith(GUILD, 42, {
        assigneeId: null,
        expected: '900000000000000002',
      })
    );
  });

  it('writes an internal note, and the note appears at once', async () => {
    api.addTicketNote.mockResolvedValue({
      ok: true,
      note: {
        id: 9,
        authorId: '900000000000000001',
        author: 'Nova',
        content: 'Will ban',
        at: AT + 5000,
        ago: 'now',
      },
    });
    open();
    fireEvent.click(await screen.findByRole('tab', { name: 'Internal note' }));
    fireEvent.change(screen.getByLabelText(/Internal note · only staff can see this/), {
      target: { value: 'Will ban' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    await waitFor(() => expect(api.addTicketNote).toHaveBeenCalledWith(GUILD, 42, 'Will ban'));
    expect((await screen.findByText('Will ban')).closest('.inb-note')).toBeTruthy();
  });

  it('only a web ticket can take a picture; a DM ticket carries text', async () => {
    open();
    expect(await screen.findByRole('button', { name: 'Add a picture' })).toBeTruthy();
  });

  it('has no picture button on a DM ticket, and no topic', async () => {
    api.getTicket.mockResolvedValue({
      ...ticket({ source: 'dm', category: null }),
      categories: [],
    });
    open(`/guilds/${GUILD}/tickets/40`);
    await screen.findByLabelText('Reply to Mira');
    expect(screen.queryByRole('button', { name: 'Add a picture' })).toBeNull();
    expect(screen.getByText(/The member gets your reply as a DM/)).toBeTruthy();
    expect(document.querySelectorAll('.inb-side select').length).toBe(2);
  });

  it('shows who is typing, from the live stream, and sends your own typing signal at a calm pace', async () => {
    open();
    const box = await screen.findByLabelText('Reply to Mira');
    await waitFor(() => expect(openSupportStream).toHaveBeenCalled());
    const { onEvent } = openSupportStream.mock.calls[0][1];
    onEvent('typing', { ticketId: 42, side: 'member', name: 'Mira' });
    expect(await screen.findByText('Mira is typing…')).toBeTruthy();
    onEvent('typing', { ticketId: 41, side: 'member', name: 'Someone else' });
    expect(screen.queryByText('Someone else is typing…')).toBeNull();
    fireEvent.change(box, { target: { value: 'a' } });
    fireEvent.change(box, { target: { value: 'ab' } });
    expect(api.sendTicketTyping).toHaveBeenCalledTimes(1);
  });

  it('fetches what is new after a push for this ticket, and not after one for another', async () => {
    open();
    await screen.findByRole('log', { name: 'Conversation' });
    await waitFor(() => expect(openSupportStream).toHaveBeenCalled());
    const { onEvent } = openSupportStream.mock.calls[0][1];
    api.pollTicket.mockResolvedValue({
      status: 'open',
      messages: [message({ id: 2, kind: 'staff', content: 'Bolt wrote', author: 'Bolt', at: AT + 9000 })],
      notes: [],
      ticket: ticket().ticket,
    });
    onEvent('message', { ticketId: 7, id: 99 });
    await new Promise((r) => setTimeout(r, 30));
    expect(api.pollTicket).not.toHaveBeenCalled();
    onEvent('message', { ticketId: 42, id: 2 });
    expect(await screen.findByText('Bolt wrote')).toBeTruthy();
    expect(api.pollTicket).toHaveBeenCalledWith(GUILD, 42, 1, 0);
  });

  it('changes the status, asks before solving, and reopens a solved web ticket', async () => {
    api.setTicketStatus.mockResolvedValue({
      ok: true,
      ticket: ticket({ status: 'closed', state: 'solved' }).ticket,
    });
    open();
    fireEvent.change(await screen.findByRole('combobox', { name: 'Status' }), {
      target: { value: 'solved' },
    });
    await waitFor(() => expect(api.setTicketStatus).toHaveBeenCalledWith(GUILD, 42, 'solved', ''));
    expect(await screen.findByText(/This ticket is solved/)).toBeTruthy();
    api.setTicketStatus.mockResolvedValue({ ok: true, ticket: ticket().ticket });
    fireEvent.click(screen.getByRole('button', { name: 'Open it again' }));
    await waitFor(() => expect(api.setTicketStatus).toHaveBeenLastCalledWith(GUILD, 42, 'open'));
  });

  it('does not send a closing message that is over the limit of this kind of ticket, and asks nothing first', async () => {
    open();
    const box = await screen.findByLabelText('Reply to Mira');
    fireEvent.change(box, { target: { value: 'x'.repeat(4001) } });
    fireEvent.click(screen.getByRole('button', { name: 'Mark solved' }));
    expect(
      await screen.findByText(/A closing message can be at most 4000 characters. This one has 4001./)
    ).toBeTruthy();
    expect(confirmDialog).not.toHaveBeenCalled();
    expect(api.setTicketStatus).not.toHaveBeenCalled();
  });

  it('applies the shorter limit of a DM ticket to the closing message too', async () => {
    api.getTicket.mockResolvedValue(ticket({ source: 'dm', category: null }));
    open();
    const box = await screen.findByLabelText('Reply to Mira');
    fireEvent.change(box, { target: { value: 'x'.repeat(2001) } });
    fireEvent.click(screen.getByRole('button', { name: 'Mark solved' }));
    expect(await screen.findByText(/A closing message can be at most 2000 characters/)).toBeTruthy();
    expect(api.setTicketStatus).not.toHaveBeenCalled();
  });

  it('hides your own typing by your id, and shows a colleague who has the same name', async () => {
    open();
    await screen.findByLabelText('Reply to Mira');
    await waitFor(() => expect(openSupportStream).toHaveBeenCalled());
    const { onEvent } = openSupportStream.mock.calls[0][1];
    // you are Nova (900000000000000001)
    onEvent('typing', { ticketId: 42, side: 'staff', name: 'Nova', staffId: '900000000000000001' });
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText('Nova is typing…')).toBeNull();
    onEvent('typing', { ticketId: 42, side: 'staff', name: 'Nova', staffId: '900000000000000077' });
    expect(await screen.findByText('Nova is typing…')).toBeTruthy();
  });

  it('says that reading needs Inbox access when the server refuses a View person', async () => {
    const { ApiError } = await import('../api.js');
    api.getTicket.mockRejectedValue(new ApiError('no', { status: 403, body: { required: 'inbox' } }));
    open();
    expect(await screen.findByText(/Reading tickets needs Inbox access/)).toBeTruthy();
  });

  it('lets people tell the textbox and the tabs apart for a screen reader', async () => {
    open();
    const tablist = await screen.findByRole('tablist', { name: 'Write' });
    const tabs = within(tablist).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Reply', 'Internal note', 'Saved replies']);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(tabs[0].id);
    expect(screen.getByRole('log', { name: 'Conversation' }).getAttribute('aria-live')).toBe('polite');
    expect(notify).not.toHaveBeenCalled();
  });
});

function renderAt(path, pattern, element) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={pattern} element={element} />
      </Routes>
    </MemoryRouter>
  );
}

describe('AppealsReview', () => {
  it('Deny is a danger outline button, like Deny on an application', async () => {
    api.getAppealsReview.mockResolvedValue({
      moduleEnabled: true,
      configured: true,
      open: 1,
      appeals: [
        {
          id: 1,
          user: 'Kai',
          status: 'open',
          at: Date.UTC(2030, 0, 5),
          ago: '1h ago',
          banReason: 'spam',
          answers: [{ q: 'Why?', a: 'Sorry' }],
        },
      ],
    });
    renderAt(`/guilds/${GUILD}/appeals`, 'guilds/:guildId/appeals', <AppealsReview />);
    const deny = await screen.findByRole('button', { name: 'Deny' });
    expect(deny.className).toContain('v2-btn-danger-ghost');
    expect(screen.getByRole('link', { name: /Appeal settings/ }).getAttribute('href')).toBe(
      `/guilds/${GUILD}/m/appeals`
    );
  });

  it('has no link to the appeal settings for Inbox access, and tells them who can set it up', async () => {
    api.getGuildAccess.mockResolvedValue({ level: 'inbox' });
    api.getAppealsReview.mockResolvedValue({
      moduleEnabled: true,
      configured: false,
      open: 0,
      appeals: [],
    });
    renderAt(
      `/guilds/${GUILD}/appeals`,
      'guilds/:guildId/appeals',
      <AccessProvider guildId={GUILD} hint="inbox">
        <AppealsReview />
      </AccessProvider>
    );
    await screen.findByText(/No appeal questions are set up yet/);
    await waitFor(() => expect(api.getGuildAccess).toHaveBeenCalled());
    expect(screen.queryByRole('link', { name: /Appeal settings/ })).toBeNull();
    expect(screen.getByText(/Ask a server admin to set it up\./)).toBeTruthy();
  });
});
