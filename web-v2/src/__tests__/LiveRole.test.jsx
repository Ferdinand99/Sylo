import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LiveRole from '../moduleForms/LiveRole.jsx';
import { MODULE_FORMS } from '../moduleForms/index.js';
import { renderAtGuild } from './routerHarness.jsx';

vi.mock('../api.js', () => ({
  ApiError: class ApiError extends Error {},
  getModuleConfig: vi.fn(),
  saveModuleConfig: vi.fn(),
  getModuleLimits: vi.fn(),
  createLiveRole: vi.fn(),
}));
const { getModuleConfig, saveModuleConfig, getModuleLimits, createLiveRole } = await import('../api.js');

const GUILD = '123456789012345678';
const LIVE = '777777777777777771';
const STREAMER = '777777777777777772';
const CHANNEL = '555555555555555555';

const roles = [
  { id: LIVE, name: '🔴 Live' },
  { id: STREAMER, name: 'Streamer' },
];
const channels = [{ id: CHANNEL, name: 'go-live' }];
const config = (over = {}) => ({
  roleId: LIVE,
  requiredRoleId: '',
  announceChannelId: '',
  createdRoleIds: [LIVE],
  paused: '',
  pausedCount: 0,
  ...over,
});
const page = (over = {}) => ({
  config: config(),
  role: { id: LIVE, name: '🔴 Live', deleted: false },
  channels,
  roles,
  available: true,
  missingIntents: [],
  ...over,
});

beforeEach(() => {
  vi.resetAllMocks();
  getModuleLimits.mockResolvedValue({ _embed: {} });
  getModuleConfig.mockResolvedValue(page());
});

describe('Live role form', () => {
  it('is registered as the page of the live-role module', () => {
    expect(MODULE_FORMS['live-role']).toBeTruthy();
  });

  it('shows the role Sylo made, says nothing is stored, and names the opt-out commands', async () => {
    renderAtGuild(<LiveRole />, GUILD);
    expect(await screen.findByRole('heading', { name: 'Live role' })).toBeTruthy();
    expect(getModuleConfig).toHaveBeenCalledWith(GUILD, 'live-role');
    expect(screen.getByTestId('lr-role').textContent).toBe('@🔴 Live');
    expect(screen.getByRole('button', { name: 'Create a new live role' })).toBeTruthy();
    expect(screen.getByText(/does not store what anyone streams/)).toBeTruthy();
    expect(screen.getByText('/live optout')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Live role' })).toBeNull();
  });

  it('without a role it offers "Create live role" and shows what the server answers', async () => {
    getModuleConfig.mockResolvedValue(
      page({ config: config({ roleId: '', createdRoleIds: [] }), role: null })
    );
    createLiveRole.mockResolvedValue(page());
    renderAtGuild(<LiveRole />, GUILD);
    expect((await screen.findByTestId('lr-role')).textContent).toBe('No live role yet.');
    fireEvent.click(screen.getByRole('button', { name: 'Create live role' }));
    await waitFor(() => expect(createLiveRole).toHaveBeenCalledWith(GUILD));
    await waitFor(() => expect(screen.getByTestId('lr-role').textContent).toBe('@🔴 Live'));
  });

  it('a deleted role, a pause and missing intents are each explained', async () => {
    getModuleConfig.mockResolvedValue(
      page({
        config: config({ paused: 'mass-removal', pausedCount: 31 }),
        role: { id: LIVE, name: '', deleted: true },
        missingIntents: ['GuildPresences'],
      })
    );
    renderAtGuild(<LiveRole />, GUILD);
    expect((await screen.findByTestId('lr-role')).textContent).toMatch(/was deleted/);
    expect(screen.getByText(/taken the live role from 31 members at once/)).toBeTruthy();
    // Said once, by the module page around the form (BlockedNote), not again in the form.
    expect(screen.queryByText(/Needs the Presence Intent/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Create live role' })).toBeTruthy();
  });

  it('a role that gained power is explained', async () => {
    getModuleConfig.mockResolvedValue(
      page({ config: config({ paused: 'unsafe-role', pausedDetail: 'rank' }) })
    );
    renderAtGuild(<LiveRole />, GUILD);
    expect(await screen.findByText(/moved above a role with a powerful permission/)).toBeTruthy();
  });

  it('does not offer the live role itself as the required role', async () => {
    renderAtGuild(<LiveRole />, GUILD);
    const required = await screen.findByLabelText(/Only for members with/);
    expect(
      within(required)
        .getAllByRole('option')
        .map((o) => o.textContent)
    ).toEqual(['— everyone —', '@Streamer']);
  });

  it('saves the role it has with the two other settings, nothing the bot keeps', async () => {
    saveModuleConfig.mockResolvedValue(
      page({ config: config({ requiredRoleId: STREAMER, announceChannelId: CHANNEL }) })
    );
    renderAtGuild(<LiveRole />, GUILD);
    await screen.findByTestId('lr-role');
    fireEvent.change(screen.getByLabelText(/Only for members with/), { target: { value: STREAMER } });
    fireEvent.change(screen.getByLabelText(/Post when someone goes live/), { target: { value: CHANNEL } });
    expect(screen.getByRole('button', { name: 'Create a new live role' }).disabled).toBe(true);
    const save = screen.getByRole('button', { name: 'Save' });
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(saveModuleConfig).toHaveBeenCalledTimes(1));
    expect(saveModuleConfig).toHaveBeenCalledWith(GUILD, 'live-role', {
      roleId: LIVE,
      requiredRoleId: STREAMER,
      announceChannelId: CHANNEL,
    });
  });

  it('on a server where the module cannot run it says so and offers no settings', async () => {
    getModuleConfig.mockResolvedValue(page({ available: false }));
    renderAtGuild(<LiveRole />, GUILD);
    expect(await screen.findByText(/only works on Discord/)).toBeTruthy();
    expect(screen.queryByTestId('lr-role')).toBeNull();
  });
});
