import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useCmd } from '../platformContext.jsx';
import PickerHealth from '../components/PickerHealth.jsx';
import LoadError from '../components/LoadError.jsx';
import SaveBar from '../components/SaveBar.jsx';
import { useModuleForm } from '../components/useModuleForm.js';
import { createLiveRole } from '../api.js';
import { notify } from '../notify.js';

const INTENT_NAMES = { GuildPresences: 'Presence', GuildMembers: 'Server Members' };
const UNSAFE = {
  permissions:
    'the live role has a powerful permission (such as Administrator, Manage Roles, Ban Members or Mention Everyone)',
  rank: 'the live role was moved above a role with a powerful permission (move it back to the bottom)',
  overwrites: 'a channel override gives the live role a powerful permission (such as Manage Messages)',
};

// Live role (src/modules/liveRole.js): a role Sylo creates and gives while a member streams, an optional required
// role, and an optional channel for "X is live" posts. Discord only: on Fluxer the server answers `available: false`.
export default function LiveRole() {
  const cmd = useCmd();
  const { guildId } = useParams();
  const { data, setData, form, setForm, status, error, dirty, saving, save, reset } = useModuleForm(
    'live-role',
    {
      fromForm: (f) => ({
        roleId: f.roleId,
        requiredRoleId: f.requiredRoleId,
        announceChannelId: f.announceChannelId,
      }),
      // The answer is the whole page (the role's name, a resumed pause): the form is rebuilt from it.
      afterSave: (result) => {
        setData(result);
        return undefined;
      },
    }
  );
  const [creating, setCreating] = useState(false);

  if (status === 'error') return <LoadError error={error} what="Live role settings" />;
  if (status === 'loading') return <p className="v2-state">Loading…</p>;

  if (data.available === false) {
    return (
      <>
        <h1 className="v2-section-title">Live role</h1>
        <p className="v2-note">
          The live role only works on Discord: Fluxer does not tell bots who is streaming.
        </p>
      </>
    );
  }

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const roles = data.roles ?? [];
  const channels = data.channels ?? [];
  const role = data.role;
  const missing = (data.missingIntents ?? []).map((i) => INTENT_NAMES[i] ?? i);

  async function create() {
    if (creating) return;
    setCreating(true);
    try {
      const result = await createLiveRole(guildId);
      setData(result);
      notify(['The live role was created.', result.note].filter(Boolean).join(' '), 'info');
    } catch (err) {
      notify(err.message || 'Sylo could not create the role.');
    } finally {
      setCreating(false);
    }
  }

  return (
    <>
      <h1 className="v2-section-title">Live role</h1>
      <p className="v2-field-hint">
        While a member streams (Discord shows them as "Streaming", for example when they go live on Twitch or
        YouTube with the account connected to Discord), Sylo gives them the live role, and takes it off when
        they stop. Sylo does not store what anyone streams or their status: only the list of members who opted
        out. Members opt out with <code>{cmd('/live optout')}</code> and back in with{' '}
        <code>{cmd('/live optin')}</code>.
      </p>
      {missing.length ? (
        <p className="v2-note v2-row-warn">
          Needs the {missing.join(' and ')} intent{missing.length === 1 ? '' : 's'}. Until they are switched
          on for the bot, Sylo does not touch the role.
        </p>
      ) : null}
      {form.paused === 'mass-removal' ? (
        <p className="v2-note v2-row-warn">
          Paused: one check would have taken the live role from {form.pausedCount} members at once, so Sylo
          changed nothing. Check who has the role, then save the settings to resume. Switching the module off
          takes the role off everyone.
        </p>
      ) : null}
      {form.paused === 'unsafe-role' ? (
        <p className="v2-note v2-row-warn">
          Paused: {UNSAFE[form.pausedDetail] ?? UNSAFE.permissions}, so Sylo gives it to nobody
          {form.pausedCount
            ? ` (and ${form.pausedCount} members still have it, too many to take it off at once: remove its powerful permissions first)`
            : ' and took it off the members who had it'}
          . Anyone who streams gets this role, so it must not carry power. Fix it in Discord, then save the
          settings to resume.
        </p>
      ) : null}

      <form onSubmit={save} data-savebar>
        <div className="v2-field">
          <strong className="v2-field-name">Live role</strong>
          {role && !role.deleted ? (
            <p data-testid="lr-role">
              <strong>@{role.name}</strong>
            </p>
          ) : role?.deleted ? (
            <p className="v2-row-warn" data-testid="lr-role">
              The live role was deleted. The module is paused until you create a new one.
            </p>
          ) : (
            <p data-testid="lr-role">No live role yet.</p>
          )}
          <PickerHealth kind="role" value={role && !role.deleted ? role.id : ''} />
          <button
            id="lr-create"
            type="button"
            className="v2-btn-ghost"
            onClick={create}
            disabled={creating || dirty}
          >
            {role && !role.deleted ? 'Create a new live role' : 'Create live role'}
          </button>
          <p className="v2-field-hint">
            Sylo makes a role called "🔴 Live" at the bottom of the role list, with no permissions and shown
            separately in the member list, and only uses a role it made: anyone who has it and is not
            streaming loses it. Keep it at the bottom and without permissions or channel overrides that give
            power: otherwise Sylo pauses the module. A new role replaces the old one (the old one is deleted
            when nobody has it). You can rename or recolour it in Discord. Sylo needs{' '}
            <strong>Manage Roles</strong>.
          </p>
        </div>

        <div className="v2-field">
          <label htmlFor="lr-required">
            Only for members with <span className="v2-field-hint">(optional)</span>
          </label>
          <select
            id="lr-required"
            value={form.requiredRoleId}
            onChange={(e) => set({ requiredRoleId: e.target.value })}
          >
            <option value="">— everyone —</option>
            {roles
              .filter((r) => r.id !== form.roleId)
              .map((r) => (
                <option key={r.id} value={r.id}>
                  @{r.name}
                </option>
              ))}
          </select>
          <p className="v2-field-hint">
            For example a "Streamer" role you hand out yourself: then only those members get the live role.
          </p>
        </div>

        <div className="v2-field">
          <label htmlFor="lr-channel">
            Post when someone goes live <span className="v2-field-hint">(optional)</span>
          </label>
          <select
            id="lr-channel"
            value={form.announceChannelId}
            onChange={(e) => set({ announceChannelId: e.target.value })}
          >
            <option value="">— off (no posts) —</option>
            {channels.map((c) => (
              <option key={c.id} value={c.id}>
                #{c.name}
              </option>
            ))}
          </select>
          <PickerHealth kind="channel" value={form.announceChannelId} />
          <p className="v2-field-hint">
            Sylo posts "<strong>Name</strong> is live: title" with the link to the stream when it gives the
            role, at most once every 30 minutes per member. Nobody is pinged.
          </p>
        </div>
      </form>
      <SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />
    </>
  );
}
