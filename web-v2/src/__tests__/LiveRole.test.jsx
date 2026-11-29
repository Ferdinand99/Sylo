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
}));
const { getModuleConfig, saveModuleConfig, getModuleLimits } = await import('../api.js');

const GUILD = '123456789012345678';
const LIVE = '777777777777777771';
const STREAMER = '777777777777777772';
const CHANNEL = '555555555555555555';

const roles = [
  { id: LIVE, name: 'Live now' },
  { id: STREAMER, name: 'Streamer' },
];
const channels = [{ id: CHANNEL, name: 'go-live' }];

beforeEach(() => {
  vi.resetAllMocks();
  getModuleLimits.mockResolvedValue({ _embed: {} });
  getModuleConfig.mockResolvedValue({
    config: { roleId: LIVE, requiredRoleId: '', announceChannelId: '' },
    channels,
    roles,
    available: true,
  });
});

describe('Live role form', () => {
  it('is registered as the page of the live-role module', () => {
    expect(MODULE_FORMS['live-role']).toBeTruthy();
  });

  it('shows the saved role, says nothing is stored, and names the opt-out commands', async () => {
    renderAtGuild(<LiveRole />, GUILD);
    expect(await screen.findByRole('heading', { name: 'Live role' })).toBeTruthy();
    expect(getModuleConfig).toHaveBeenCalledWith(GUILD, 'live-role');
    expect(screen.getByLabelText('Live role').value).toBe(LIVE);
    expect(screen.getByText(/does not store what anyone streams/)).toBeTruthy();
    expect(screen.getByText('/live optout')).toBeTruthy();
    expect(screen.getByLabelText(/Post when someone goes live/).value).toBe('');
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

  it('saves the three settings', async () => {
    saveModuleConfig.mockResolvedValue({
      config: { roleId: LIVE, requiredRoleId: STREAMER, announceChannelId: CHANNEL },
    });
    renderAtGuild(<LiveRole />, GUILD);
    await screen.findByLabelText('Live role');
    fireEvent.change(screen.getByLabelText(/Only for members with/), { target: { value: STREAMER } });
    fireEvent.change(screen.getByLabelText(/Post when someone goes live/), { target: { value: CHANNEL } });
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
    getModuleConfig.mockResolvedValue({
      config: { roleId: '', requiredRoleId: '', announceChannelId: '' },
      channels,
      roles,
      available: false,
    });
    renderAtGuild(<LiveRole />, GUILD);
    expect(await screen.findByText(/only works on Discord/)).toBeTruthy();
    expect(screen.queryByLabelText('Live role')).toBeNull();
  });
});
