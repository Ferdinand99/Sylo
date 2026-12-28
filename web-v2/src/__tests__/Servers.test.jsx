import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Servers from '../pages/Servers.jsx';
import Shell from '../components/Shell.jsx';
import { ApiError, getGuilds, getOwnerServers, leaveServer, unblockServer } from '../api.js';
import { notify } from '../notify.js';
import { navModel } from '../overviewModel.js';
import { formatDay } from '../formatTime.js';

vi.mock('../api.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getOwnerServers: vi.fn(),
  leaveServer: vi.fn(),
  unblockServer: vi.fn(),
  getGuilds: vi.fn(),
  getOverview: vi.fn().mockResolvedValue(null),
  getGuildAccess: vi.fn().mockResolvedValue({ level: 'edit' }),
  getGuildHealth: vi.fn().mockResolvedValue(null),
  getAnnouncement: vi.fn().mockResolvedValue(null),
  getAccount: vi.fn().mockResolvedValue({ open: false, operator: true }),
  getInvites: vi.fn().mockResolvedValue([]),
  getCsrfToken: vi.fn().mockResolvedValue('t'),
}));
vi.mock('../notify.js', async (importOriginal) => ({ ...(await importOriginal()), notify: vi.fn() }));

const HARBOR = {
  id: '111111111111111111',
  name: 'Pixel Harbor',
  icon: null,
  platform: 'discord',
  memberCount: 1284,
  addedAt: Date.UTC(2025, 2, 12, 12),
  mine: true,
};
const OWLS = {
  id: '222222222222222222',
  name: 'Night Owls',
  icon: '/owls.png',
  platform: 'discord',
  memberCount: 1,
  addedAt: null,
  mine: false,
};
const FLUX = {
  id: 'fluxer:333333333333333333',
  name: 'Harbor on Fluxer',
  icon: null,
  platform: 'fluxer',
  memberCount: null,
  addedAt: Date.UTC(2025, 9, 5, 12),
  mine: false,
};
const SPAM = {
  id: '444444444444444444',
  name: 'Free Giveaways',
  platform: 'discord',
  blockedAt: Date.UTC(2025, 11, 1, 12),
};

const list = (servers = [HARBOR, OWLS, FLUX], blocked = [SPAM]) => ({ servers, blocked });
const refusal = (status, code, message = 'No.') => new ApiError(message, { status, body: { code } });

async function show(data = list()) {
  if (data) getOwnerServers.mockResolvedValue(data);
  let view;
  await act(async () => {
    view = render(<Servers />);
  });
  return view;
}
const chip = (name) => screen.getByRole('button', { name: new RegExp(`^${name} \\d`) });
const names = () =>
  within(screen.getByRole('table'))
    .getAllByRole('button')
    .map((b) => b.getAttribute('aria-label').replace('Leave ', ''));
const search = (value) =>
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search servers' }), { target: { value } });
const click = async (el) => {
  await act(async () => {
    fireEvent.click(el);
  });
};
const dialog = () => document.querySelector('dialog');
const inDialog = () => within(dialog());
const confirmButton = () => inDialog().getByRole('button', { name: /^(Leave server|Leaving…)$/ });
const typeName = (value) => fireEvent.change(inDialog().getByRole('textbox'), { target: { value } });
const row = (name) => screen.getByRole('button', { name: `Leave ${name}` }).closest('tr');
// The close animation and the unmount are timers.
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 200)));

async function leaveFlow(server = OWLS, { block = false } = {}) {
  await click(screen.getByRole('button', { name: `Leave ${server.name}` }));
  if (block) await click(inDialog().getByRole('checkbox'));
  typeName(server.name);
  await click(confirmButton());
  await settle();
}

beforeEach(() => {
  vi.clearAllMocks();
  getOwnerServers.mockReset();
  getGuilds.mockReset();
  localStorage.clear();
  window.scrollTo = vi.fn();
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close() {
    this.removeAttribute('open');
  };
});
afterEach(async () => {
  // A dialog left open would stay in the document for the next test.
  if (dialog()) {
    const cancel = within(dialog()).getByRole('button', { name: 'Cancel' });
    if (!cancel.disabled) await click(cancel);
    await settle();
  }
  document.querySelectorAll('.v2-dialog-root').forEach((n) => n.remove());
});

describe('Servers: the list', () => {
  it('shows the columns, the tag, ids without the platform prefix, and dashes for unknown values', async () => {
    await show();
    for (const name of ['Server', 'Platform', 'Members', 'Bot added']) {
      expect(screen.getByRole('columnheader', { name })).toBeTruthy();
    }
    const harbor = row('Pixel Harbor');
    expect(within(harbor).getByText('You manage this')).toBeTruthy();
    expect(within(harbor).getByText((1284).toLocaleString())).toBeTruthy();
    expect(within(harbor).getByText(formatDay(HARBOR.addedAt))).toBeTruthy();
    const flux = row('Harbor on Fluxer');
    // Once for the wide table, once for the narrow one; the styles show one of them.
    expect(within(flux).getAllByText('ID 333333333333333333')).toHaveLength(2);
    expect(within(flux).getByText('—')).toBeTruthy();
    expect(within(flux).queryByText('You manage this')).toBeNull();
    const owls = row('Night Owls');
    expect(within(owls).getByText('—')).toBeTruthy();
    expect(owls.querySelector('img').getAttribute('src')).toBe('/owls.png');
  });

  it('filters with chips that carry counts', async () => {
    await show();
    expect(chip('All').textContent).toBe('All 3');
    expect(chip('Not yours').textContent).toBe('Not yours 2');
    expect(chip('Discord').textContent).toBe('Discord 2');
    expect(chip('Fluxer').textContent).toBe('Fluxer 1');
    expect(chip('Blocked').textContent).toBe('Blocked 1');
    await click(chip('Not yours'));
    expect(names()).toEqual(['Night Owls', 'Harbor on Fluxer']);
    expect(chip('Not yours').getAttribute('aria-pressed')).toBe('true');
    await click(chip('Fluxer'));
    expect(names()).toEqual(['Harbor on Fluxer']);
  });

  it('searches by name and by id, also among the blocked', async () => {
    await show();
    search('harbor');
    expect(names()).toEqual(['Pixel Harbor', 'Harbor on Fluxer']);
    search('2222');
    expect(names()).toEqual(['Night Owls']);
    search('zzz');
    expect(screen.getByText('No servers match.')).toBeTruthy();
    await click(chip('Blocked'));
    expect(screen.getByText('No servers match.')).toBeTruthy();
    search('giveaway');
    expect(screen.getByText('Free Giveaways')).toBeTruthy();
    expect(screen.getByText(new RegExp(`Blocked ${formatDay(SPAM.blockedAt)}`))).toBeTruthy();
  });

  it('leaves out platforms when there is only one', async () => {
    await show(list([HARBOR, OWLS]));
    expect(screen.queryByRole('columnheader', { name: 'Platform' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^(Discord|Fluxer) \d/ })).toBeNull();
    expect(screen.queryByText(/Discord/)).toBeNull();
  });

  it('has empty states for no servers and nothing blocked', async () => {
    await show(list([], []));
    expect(screen.getByText('The bot is not in any server.')).toBeTruthy();
    await click(chip('Blocked'));
    expect(screen.getByText('No servers are blocked.')).toBeTruthy();
  });

  it('says why a dashboard without a login has no list, with a link to the docs', async () => {
    getOwnerServers.mockRejectedValue(refusal(403, 'login_required'));
    await show(null);
    expect(screen.getByText(/This page needs a dashboard login/)).toBeTruthy();
    expect(screen.getByRole('link').getAttribute('href')).toContain('#dashboard-authentication');
  });

  it('refuses anyone else like the other owner pages', async () => {
    getOwnerServers.mockRejectedValue(refusal(403, undefined));
    await show(null);
    expect(screen.getByText("This page is restricted to Sylo's operators.")).toBeTruthy();
  });

  it('shows why the list did not load', async () => {
    getOwnerServers.mockRejectedValue(refusal(500, undefined, 'Broken'));
    await show(null);
    expect(screen.getByText("Couldn't load the servers (Broken).")).toBeTruthy();
  });

  it('is first in the Bot owner menu, and not there without a login', () => {
    const bot = navModel({ guildId: null, data: null, operator: true }).bot;
    expect(bot[0]).toMatchObject({ key: 'servers', label: 'Servers', href: '/servers' });
    const open = navModel({ guildId: null, data: null, operator: true, openMode: true }).bot;
    expect(open.map((i) => i.key)).not.toContain('servers');
  });
});

describe('Servers: leaving', () => {
  it('asks for the exact name before the button works', async () => {
    await show();
    await click(screen.getByRole('button', { name: 'Leave Pixel Harbor' }));
    expect(inDialog().getByRole('heading', { name: 'Leave Pixel Harbor?' })).toBeTruthy();
    expect(dialog().textContent).toContain(`its ${(1284).toLocaleString()} members.`);
    expect(inDialog().getByRole('checkbox').checked).toBe(false);
    expect(confirmButton().disabled).toBe(true);
    typeName('pixel harbor');
    expect(confirmButton().disabled).toBe(true);
    typeName('Pixel Harbor ');
    expect(confirmButton().disabled).toBe(true);
    typeName('Pixel Harbor');
    expect(confirmButton().disabled).toBe(false);
    await click(inDialog().getByRole('button', { name: 'Cancel' }));
    await settle();
    expect(dialog()).toBeNull();
    expect(leaveServer).not.toHaveBeenCalled();
  });

  it('says "1 member", and leaves the number out when unknown', async () => {
    await show();
    await click(screen.getByRole('button', { name: 'Leave Night Owls' }));
    expect(dialog().textContent).toContain('stops working for its 1 member.');
    await click(inDialog().getByRole('button', { name: 'Cancel' }));
    await settle();
    await click(screen.getByRole('button', { name: 'Leave Harbor on Fluxer' }));
    expect(dialog().textContent).toContain('stops working for its members.');
  });

  it('keeps extra spaces in a name visible and confirmable', async () => {
    const odd = { ...OWLS, name: ' Two  spaces ' };
    leaveServer.mockResolvedValue({ ok: true, name: odd.name });
    await show(list([odd], []));
    await click(within(screen.getByRole('table')).getByRole('button'));
    expect(dialog().querySelector('code').textContent).toBe(odd.name);
    expect(inDialog().getByText(/extra spaces/)).toBeTruthy();
    typeName('Two spaces');
    expect(confirmButton().disabled).toBe(true);
    typeName(odd.name);
    await click(confirmButton());
    await settle();
    expect(leaveServer).toHaveBeenCalledWith(odd.id, { confirmName: odd.name, block: false });
  });

  it('cannot be pressed twice or called off while it runs', async () => {
    let finish;
    leaveServer.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await show();
    await click(screen.getByRole('button', { name: 'Leave Night Owls' }));
    typeName('Night Owls');
    await click(confirmButton());
    expect(confirmButton().textContent).toBe('Leaving…');
    expect(confirmButton().disabled).toBe(true);
    await act(async () => {
      fireEvent.submit(dialog().querySelector('form'));
      fireEvent(dialog(), new Event('cancel', { cancelable: true }));
      fireEvent.mouseDown(dialog());
    });
    await settle();
    expect(dialog().hasAttribute('open')).toBe(true);
    expect(leaveServer).toHaveBeenCalledTimes(1);
    await act(async () => finish({ ok: true, name: 'Night Owls' }));
    await settle();
    expect(dialog()).toBeNull();
  });

  it('removes the row and says the data is gone', async () => {
    leaveServer.mockResolvedValue({ ok: true, name: 'Night Owls' });
    await show();
    getOwnerServers.mockResolvedValue(list([HARBOR, FLUX]));
    await leaveFlow();
    expect(leaveServer).toHaveBeenCalledWith(OWLS.id, { confirmName: 'Night Owls', block: false });
    expect(screen.queryByRole('button', { name: 'Leave Night Owls' })).toBeNull();
    expect(chip('Blocked').textContent).toBe('Blocked 1');
    expect(notify).toHaveBeenCalledWith('Sylo left Night Owls. Its data is deleted.', 'info');
    expect(document.activeElement).toBe(screen.getByRole('searchbox'));
  });

  it('sends the block choice and lists the server under Blocked', async () => {
    leaveServer.mockResolvedValue({ ok: true, name: 'Night Owls' });
    await show();
    const entry = { id: OWLS.id, name: OWLS.name, platform: 'discord', blockedAt: Date.now() };
    getOwnerServers.mockResolvedValue(list([HARBOR, FLUX], [entry, SPAM]));
    await leaveFlow(OWLS, { block: true });
    expect(leaveServer).toHaveBeenCalledWith(OWLS.id, { confirmName: 'Night Owls', block: true });
    await click(chip('Blocked'));
    expect(screen.getByRole('button', { name: 'Unblock Night Owls' })).toBeTruthy();
  });

  it.each(['name_mismatch', 'not_found', 'purge_failed'])(
    '%s: says so and reads the list again',
    async (code) => {
      leaveServer.mockRejectedValue(refusal(409, code, `Because ${code}.`));
      await show();
      await leaveFlow();
      expect(notify).toHaveBeenCalledWith(`Because ${code}.`);
      expect(getOwnerServers).toHaveBeenCalledTimes(2);
      expect(dialog()).toBeNull();
    }
  );

  it('shows the server sentence for any other error and keeps the list', async () => {
    leaveServer.mockRejectedValue(refusal(502, 'leave_failed', 'Discord refused.'));
    await show();
    await leaveFlow();
    expect(notify).toHaveBeenCalledWith('Discord refused.');
    // Read again all the same: a block that could not be taken back shows up under Blocked.
    expect(getOwnerServers).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Leave Night Owls' })).toBeTruthy();
  });

  it.each(['not_found', 'purge_failed'])(
    'drops the row after %s even when the list cannot be read again',
    async (code) => {
      await show();
      leaveServer.mockRejectedValueOnce(refusal(code === 'not_found' ? 404 : 500, code));
      getOwnerServers.mockRejectedValue(new ApiError('Broken', { status: 500 }));
      await leaveFlow(OWLS);
      expect(names()).toEqual(['Pixel Harbor', 'Harbor on Fluxer']);
    }
  );

  it('closes the dialog on the answer, without waiting for the list', async () => {
    await show();
    leaveServer.mockResolvedValueOnce({ ok: true, name: OWLS.name });
    getOwnerServers.mockReturnValue(new Promise(() => {}));
    await leaveFlow(OWLS);
    expect(dialog()).toBeNull();
    expect(names()).not.toContain('Night Owls');
  });

  it('tells servers with the same name apart by id, in the dialog and among the blocked', async () => {
    await show();
    await click(screen.getByRole('button', { name: 'Leave Harbor on Fluxer' }));
    expect(inDialog().getByText('Fluxer server, ID 333333333333333333')).toBeTruthy();
    await click(inDialog().getByRole('button', { name: 'Cancel' }));
    await settle();
    await click(chip('Blocked'));
    expect(screen.getByText('ID 444444444444444444')).toBeTruthy();
  });

  it('takes the left server out of the switcher and does not stay on it', async () => {
    const guild = (s) => ({ id: s.id, name: s.name, icon: null, platform: s.platform });
    getGuilds.mockResolvedValueOnce([guild(HARBOR), guild(OWLS)]).mockResolvedValue([guild(HARBOR)]);
    getOwnerServers.mockResolvedValueOnce(list([HARBOR, OWLS], [])).mockResolvedValue(list([HARBOR], []));
    leaveServer.mockResolvedValue({ ok: true, name: OWLS.name });
    localStorage.setItem('sylo:v2:lastGuildId', OWLS.id);
    const router = createMemoryRouter(
      [{ element: <Shell />, children: [{ path: '/servers', element: <Servers /> }] }],
      { initialEntries: ['/servers'] }
    );
    await act(async () => {
      render(<RouterProvider router={router} />);
    });
    const selected = () => document.querySelector('.v2-switch-name').textContent;
    expect(selected()).toBe('Night Owls');
    await leaveFlow();
    expect(selected()).toBe('Select a server');
    expect(getGuilds).toHaveBeenCalledTimes(2);
    expect(Object.values({ ...localStorage })).not.toContain(OWLS.id);
  });
});

describe('Servers: unblocking', () => {
  it('takes the block away', async () => {
    unblockServer.mockResolvedValue({ ok: true });
    await show();
    await click(chip('Blocked'));
    await click(screen.getByRole('button', { name: 'Unblock Free Giveaways' }));
    expect(unblockServer).toHaveBeenCalledWith(SPAM.id);
    expect(screen.getByText('No servers are blocked.')).toBeTruthy();
    expect(chip('Blocked').textContent).toBe('Blocked 0');
  });

  it('shows why it failed and keeps the row', async () => {
    unblockServer.mockRejectedValue(refusal(500, undefined, 'The database is busy.'));
    await show();
    await click(chip('Blocked'));
    await click(screen.getByRole('button', { name: 'Unblock Free Giveaways' }));
    expect(notify).toHaveBeenCalledWith('The database is busy.');
    expect(screen.getByRole('button', { name: 'Unblock Free Giveaways' }).disabled).toBe(false);
  });
});
