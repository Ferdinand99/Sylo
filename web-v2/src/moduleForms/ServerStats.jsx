import { useContext } from 'react';
import { PlatformContext } from '../platformContext.jsx';
import PlaceholderBar from '../components/PlaceholderBar.jsx';
import PlaceholderHint from '../components/PlaceholderHint.jsx';
import LoadError from '../components/LoadError.jsx';
import SaveBar from '../components/SaveBar.jsx';
import EmptyList from '../components/EmptyList.jsx';
import { useModuleForm } from '../components/useModuleForm.js';
import { limitOf, useModuleLimits } from '../components/useModuleLimits.js';
import UnitInput from '../components/UnitInput.jsx';
import { tokensFor } from '../placeholders.js';

function newKey() {
  return typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Math.random());
}

/** The name a stat channel starts with, per stat. Changing the stat swaps the name too, until it is edited. */
export const DEFAULT_TEMPLATES = {
  members: 'Members: {count}',
  humans: 'Humans: {count}',
  bots: 'Bots: {count}',
  roles: 'Roles: {count}',
  channels: 'Channels: {count}',
  boosts: 'Boosts: {count}',
  online: 'Online: {count}',
};
const defaultTemplate = (type) => DEFAULT_TEMPLATES[type] || 'Members: {count}';

/** The name after the stat changes: a name nobody edited (still the old stat's default) follows the new stat. */
export function templateAfterTypeChange(oldType, newType, template) {
  return !template || template === defaultTemplate(oldType) ? defaultTemplate(newType) : template;
}

function toFormRow(c = {}) {
  const type = c.type || 'members';
  return {
    key: newKey(),
    channelId: c.channelId || '',
    type,
    template: c.template || defaultTemplate(type),
  };
}

const toForm = (config) => ({
  refreshMinutes: config.refreshMinutes,
  channels: config.channels.map(toFormRow),
});
const fromForm = (form) => ({
  refreshMinutes: form.refreshMinutes,
  channels: form.channels.map((c) => ({ channelId: c.channelId, type: c.type, template: c.template })),
});

export default function ServerStats() {
  const { platform } = useContext(PlatformContext);
  const limits = useModuleLimits('server-stats');
  const { data, form, setForm, status, error, dirty, saving, save, reset } = useModuleForm('server-stats', {
    toForm,
    fromForm,
  });

  // Only Discord is known to rename-limit channels this way; any other platform gets neutral wording.
  const renameLimitOwner = platform === 'discord' ? "Discord's" : "the platform's";

  if (status === 'error') return <LoadError error={error} what="Server statistics settings" />;
  if (status === 'loading') return <p className="v2-state">Loading…</p>;

  const updateRow = (key, patch) =>
    setForm((f) => ({ ...f, channels: f.channels.map((c) => (c.key === key ? { ...c, ...patch } : c)) }));
  const addRow = () => setForm((f) => ({ ...f, channels: [...f.channels, toFormRow()] }));
  const removeRow = (key) => setForm((f) => ({ ...f, channels: f.channels.filter((c) => c.key !== key) }));

  return (
    <>
      <h1 className="v2-section-title">Server statistics</h1>
      <p className="v2-field-hint">
        Pick a voice channel (make one, lock it so nobody can join) and Sylo renames it to show a live count,
        e.g. "Members: 1,284". Sylo needs Manage Channels on each one.
      </p>

      <form onSubmit={save} data-savebar>
        {form.channels.length === 0 ? (
          <EmptyList start={{ label: 'Add your first stat channel', onClick: addRow }}>
            Show live numbers, such as the member count, in the name of a channel.
          </EmptyList>
        ) : null}
        {form.channels.map((c) => (
          <div className="v2-rule-card" key={c.key}>
            <div className="v2-rule-head">
              <span className="v2-rule-title">
                {[
                  data.statTypes.find(([t]) => t === c.type)?.[1],
                  data.voiceChannels.find((vc) => vc.id === c.channelId)?.name,
                ]
                  .filter(Boolean)
                  .join(' · ') || 'Stat channel'}
              </span>
              <button type="button" className="v2-btn-danger-ghost" onClick={() => removeRow(c.key)}>
                Remove
              </button>
            </div>

            <div className="v2-field-row">
              <div className="v2-field">
                <label htmlFor={`ss-channel-${c.key}`}>Voice channel</label>
                <select
                  id={`ss-channel-${c.key}`}
                  value={c.channelId}
                  onChange={(e) => updateRow(c.key, { channelId: e.target.value })}
                >
                  <option value="">— voice channel —</option>
                  {data.voiceChannels.map((vc) => (
                    <option key={vc.id} value={vc.id}>
                      🔊 {vc.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="v2-field">
                <label htmlFor={`ss-stat-${c.key}`}>Stat</label>
                <select
                  id={`ss-stat-${c.key}`}
                  value={c.type}
                  onChange={(e) =>
                    updateRow(c.key, {
                      type: e.target.value,
                      template: templateAfterTypeChange(c.type, e.target.value, c.template),
                    })
                  }
                >
                  {data.statTypes.map(([t, label]) => (
                    <option key={t} value={t}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {/* Below the row, not inside it: a hint in one column would change the widths of both. */}
            {c.type === 'online' ? (
              <p className="v2-field-hint">
                Members who are online, idle or on do not disturb. Needs the Presence Intent; Sylo stores
                nothing about anyone's status.
              </p>
            ) : null}

            <PlaceholderBar
              fields={[{ id: `ss-name-${c.key}`, label: 'Channel name', tokens: tokensFor('serverStats') }]}
            />
            <div className="v2-field">
              <label htmlFor={`ss-name-${c.key}`}>
                Channel name{' '}
                <span className="v2-field-hint">— include {'{count}'} where the number goes</span>
              </label>
              <input
                id={`ss-name-${c.key}`}
                type="text"
                maxLength={limitOf(limits, 'channels[].template').maxLength}
                placeholder={defaultTemplate(c.type)}
                value={c.template}
                onChange={(e) => updateRow(c.key, { template: e.target.value })}
              />
              <PlaceholderHint
                fieldId={`ss-name-${c.key}`}
                chips={false}
                tokens={tokensFor('serverStats')}
                value={c.template}
                onChange={(template) => updateRow(c.key, { template })}
              />
              <p className="v2-field-hint">Preview: {c.template.replaceAll('{count}', '1,284')}</p>
            </div>
          </div>
        ))}
        {/* With no channel yet the empty state above already has the button that adds the first one. */}
        {form.channels.length > 0 ? (
          <button
            type="button"
            className="v2-btn-ghost"
            onClick={addRow}
            disabled={form.channels.length >= (limitOf(limits, 'channels').maxItems ?? Infinity)}
          >
            + Add stat channel
          </button>
        ) : null}

        <div className="v2-field v2-section-gap-sm">
          <label htmlFor="refreshMinutes">Refresh every</label>
          <UnitInput
            id="refreshMinutes"
            unit="minutes"
            min={limitOf(limits, 'refreshMinutes').min}
            max={limitOf(limits, 'refreshMinutes').max}
            value={form.refreshMinutes}
            onChange={(e) => setForm((f) => ({ ...f, refreshMinutes: Number(e.target.value) }))}
          />
          <p className="v2-field-hint">
            5–60. Lower is more current but closer to {renameLimitOwner} rename limit.
          </p>
        </div>
      </form>
      <SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />
    </>
  );
}
