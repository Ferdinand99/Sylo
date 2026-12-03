import { useState } from 'react';
import { useCmd } from '../platformContext.jsx';
import { useParams, useSearchParams } from 'react-router-dom';
import {
  deleteApplicationsPanel,
  getModuleConfig,
  publishApplicationsPanel,
  saveApplicationsPanel,
  saveModuleConfig,
  unpublishApplicationsPanel,
} from '../api.js';
import { useApiData } from '../useApiData.js';
import { notify } from '../notify.js';
import ApplicationsFormEditor, { newDraft, toDraft } from '../components/ApplicationsFormEditor.jsx';
import ApplicationsSubmissions from '../components/ApplicationsSubmissions.jsx';
import EmptyList from '../components/EmptyList.jsx';
import Badge from '../components/Badge.jsx';
import HowItWorks from '../components/HowItWorks.jsx';
import LoadError from '../components/LoadError.jsx';
import Meta from '../components/Meta.jsx';
import TabRow from '../components/TabRow.jsx';
import { AccessLock } from '../access.jsx';
import { confirmDialog } from '../components/ConfirmDialog.jsx';
import { limitOf, useModuleLimits } from '../components/useModuleLimits.js';

const TABS = [
  ['forms', 'Forms'],
  ['submissions', 'Submissions'],
  ['panel', 'Panels and settings'],
];

/** The label of a tab; the queue says how many applications wait for a decision. */
const tabLabel = (key, label, pending) =>
  key === 'submissions' && pending > 0 ? `${label} · ${pending} waiting` : label;

const MODE_TEXT = { both: 'DM or web', discord: 'DM only', web: 'Web only' };

/** A panel's settings as the editor holds them. */
const panelDraft = (panel) => ({
  title: panel.title ?? '',
  description: panel.description ?? '',
  channelId: panel.channelId ?? '',
  allForms: panel.allForms ?? !(panel.formIds ?? []).length,
  formIds: panel.formIds ?? [],
});

/**
 * One panel: its channel, title, text and forms, and its own publish, republish, remove-message and delete.
 * Publishing saves what is on the card first.
 */
function PanelCard({ guildId, panel, index, data, limits, onChanged, onDeleted }) {
  const [draft, setDraft] = useState(() => panelDraft(panel));
  const [busy, setBusy] = useState(false);
  // What went wrong last on this panel (Discord refusing a form's icon, a missing channel ...), shown on the card.
  const [problem, setProblem] = useState('');
  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));
  const label = panel.title || `Panel ${index + 1}`;
  const channelName = (id) => {
    const found = data.channels.find((c) => c.id === id);
    return found ? `#${found.name}` : 'a channel that is gone';
  };
  const idp = `ap-${panel.id}`;
  const body = () => ({ ...draft, formIds: draft.allForms ? [] : draft.formIds });

  async function run(fn, done) {
    setBusy(true);
    setProblem('');
    try {
      const out = await fn();
      if (out.panel) {
        onChanged(out.panel);
        setDraft(panelDraft(out.panel));
      }
      if (out.warning) notify(out.warning);
      notify(done, 'info');
    } catch (err) {
      setProblem(err.message);
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function onUnpublish() {
    const ok = await confirmDialog({
      title: `Remove the message of ${label}?`,
      body: 'The message is deleted from the channel. The panel stays here and can be published again. Members can still use /apply.',
      confirmLabel: 'Remove message',
    });
    if (ok) await run(() => unpublishApplicationsPanel(guildId, panel.id), 'Panel message removed.');
  }

  async function onDelete() {
    const ok = await confirmDialog({
      title: `Delete ${label}?`,
      body: 'Its message is deleted from the channel, and the panel is removed from this list. The forms stay.',
      confirmLabel: 'Delete panel',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await deleteApplicationsPanel(guildId, panel.id);
      onDeleted(panel.id);
      notify('Panel deleted.', 'info');
    } catch (err) {
      notify(err.message);
      setBusy(false);
    }
  }

  const toggleForm = (id, on) =>
    set({
      formIds: on ? [...draft.formIds.filter((x) => x !== id), id] : draft.formIds.filter((x) => x !== id),
    });

  return (
    <div className="v2-rule-card" data-testid={`panel-${panel.id}`}>
      <div className="v2-rule-head">
        <span className="v2-rule-title">
          {label}{' '}
          <Badge tone={panel.published ? 'success' : 'neutral'} inline>
            {panel.published ? 'Published' : 'Not published'}
          </Badge>
        </span>
      </div>
      {problem ? (
        <p className="v2-note v2-row-warn" role="alert">
          {problem}
        </p>
      ) : null}
      {panel.published ? (
        <p className="v2-field-hint" data-testid={`panel-${panel.id}-where`}>
          The message is in {channelName(panel.messageChannelId || panel.channelId)}.
        </p>
      ) : null}
      {panel.published && panel.messageChannelId && draft.channelId !== panel.messageChannelId ? (
        <p className="v2-note v2-row-warn">
          {draft.channelId
            ? `The channel was changed: the message is still in ${channelName(panel.messageChannelId)}. Republish to move it to ${channelName(draft.channelId)}.`
            : `The message is still in ${channelName(panel.messageChannelId)}. Pick a channel and republish to move it.`}
        </p>
      ) : null}
      <div className="v2-field">
        <label htmlFor={`${idp}-channel`}>Channel</label>
        <select
          id={`${idp}-channel`}
          value={draft.channelId}
          onChange={(e) => set({ channelId: e.target.value })}
        >
          <option value="">— select a channel —</option>
          {data.channels.map((c) => (
            <option key={c.id} value={c.id}>
              #{c.name}
            </option>
          ))}
        </select>
      </div>
      <div className="v2-field">
        <label htmlFor={`${idp}-title`}>Title (optional)</label>
        <input
          id={`${idp}-title`}
          type="text"
          maxLength={limitOf(limits, 'panelTitle').maxLength}
          value={draft.title}
          onChange={(e) => set({ title: e.target.value })}
        />
      </div>
      <div className="v2-field">
        <label htmlFor={`${idp}-text`}>Message text</label>
        <textarea
          id={`${idp}-text`}
          rows={2}
          maxLength={limitOf(limits, 'panelText').maxLength}
          placeholder={data.defaultPanelText}
          value={draft.description}
          onChange={(e) => set({ description: e.target.value })}
        />
      </div>
      <div className="v2-field">
        <span className="v2-field-label">Forms on this panel</span>
        <label className="v2-check">
          <input
            type="radio"
            name={`${idp}-forms`}
            checked={draft.allForms}
            onChange={() => set({ allForms: true })}
          />
          Every open form (also forms made later)
        </label>
        <label className="v2-check">
          <input
            type="radio"
            name={`${idp}-forms`}
            checked={!draft.allForms}
            onChange={() => set({ allForms: false })}
          />
          Only the forms I choose
        </label>
        {!draft.allForms ? (
          <div className="v2-field" role="group" aria-label={`Forms on ${label}`}>
            {data.forms.map((f) => (
              <label className="v2-check" key={f.id}>
                <input
                  type="checkbox"
                  checked={draft.formIds.includes(f.id)}
                  onChange={(e) => toggleForm(f.id, e.target.checked)}
                />
                {f.name}
                {f.enabled ? '' : ' (closed)'}
              </label>
            ))}
            {data.forms.length === 0 ? <p className="v2-field-hint">There are no forms yet.</p> : null}
          </div>
        ) : null}
      </div>
      <div className="v2-field-row">
        <button
          type="button"
          className="v2-btn-primary"
          disabled={busy || !draft.channelId}
          onClick={() =>
            run(
              () => publishApplicationsPanel(guildId, panel.id, body()),
              panel.published ? 'Panel republished.' : 'Panel published.'
            )
          }
        >
          {panel.published ? 'Republish panel' : 'Publish panel'}
        </button>
        <button
          type="button"
          className="v2-btn-ghost"
          disabled={busy}
          onClick={() => run(() => saveApplicationsPanel(guildId, panel.id, body()), 'Panel saved.')}
        >
          Save without publishing
        </button>
        {panel.published ? (
          <button type="button" className="v2-btn-danger-ghost" disabled={busy} onClick={onUnpublish}>
            Remove message
          </button>
        ) : null}
        <button type="button" className="v2-btn-danger-ghost" disabled={busy} onClick={onDelete}>
          Delete panel
        </button>
      </div>
    </div>
  );
}

/** The module's settings that are not one form: the panels, and how long decided applications are kept. */
function PanelAndSettings({ guildId, data, setData, limits }) {
  const [retention, setRetention] = useState(data.config.retentionDays);
  const [busy, setBusy] = useState(false);
  const retentionLimit = limitOf(limits, 'retentionDays');
  const panels = data.panels ?? [];
  const maxPanels = data.maxPanels ?? 10;

  const replacePanel = (panel) =>
    setData((d) => ({ ...d, panels: (d.panels ?? []).map((x) => (x.id === panel.id ? panel : x)) }));

  async function addPanel() {
    setBusy(true);
    try {
      const out = await saveApplicationsPanel(guildId, null, { allForms: true });
      setData((d) => ({ ...d, panels: [...(d.panels ?? []), out.panel] }));
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function saveSettings() {
    setBusy(true);
    try {
      const out = await saveModuleConfig(guildId, 'applications', { retentionDays: retention });
      setData((d) => ({ ...d, config: out.config }));
      notify('Settings saved.', 'info');
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="v2-section-gap">
      <div className="v2-group">
        <h2 className="v2-group-title">Panels</h2>
        <p className="v2-field-hint">
          A panel is a message in a channel with one button for each of its forms (a menu when there are more
          than 5). Each panel has its own channel, title, text and forms, so you can sort applications, for
          example staff jobs in one channel and event sign-ups in another. On Fluxer the buttons are shown as
          reactions. Publishing again sends a new message and deletes the old one.
        </p>
        {panels.length === 0 ? (
          <EmptyList start={{ label: 'Add a panel', onClick: addPanel }}>
            No panel yet. Members can still apply with the command or the web form.
          </EmptyList>
        ) : null}
        <div className="v2-section-gap">
          {panels.map((panel, i) => (
            <PanelCard
              key={panel.id}
              guildId={guildId}
              panel={panel}
              index={i}
              data={data}
              limits={limits}
              onChanged={replacePanel}
              onDeleted={(id) =>
                setData((d) => ({ ...d, panels: (d.panels ?? []).filter((x) => x.id !== id) }))
              }
            />
          ))}
        </div>
        {panels.length > 0 ? (
          <button
            type="button"
            className="v2-btn-ghost"
            disabled={busy || panels.length >= maxPanels}
            onClick={addPanel}
          >
            + Add panel
          </button>
        ) : null}
        {panels.length >= maxPanels ? (
          <p className="v2-field-hint">A server can have at most {maxPanels} panels.</p>
        ) : null}
      </div>

      <div className="v2-group v2-section-gap">
        <h2 className="v2-group-title">Keeping applications</h2>
        <div className="v2-field">
          <label htmlFor="ap-retention">Delete decided applications after (days)</label>
          <input
            id="ap-retention"
            type="number"
            min={retentionLimit.min}
            max={retentionLimit.max}
            value={retention}
            onChange={(e) => setRetention(Number(e.target.value))}
          />
          <p className="v2-field-hint">
            Answers are personal data. Accepted, denied and withdrawn applications are deleted with their
            posts after this many days. Applications waiting for a decision are kept.
          </p>
        </div>
        <button type="button" className="v2-btn-primary" disabled={busy} onClick={saveSettings}>
          Save settings
        </button>
      </div>
    </div>
  );
}

/**
 * Applications: forms members fill in, in DM or on the web, for staff to accept or deny. Three tabs: the
 * forms (with an editor and a preview), the received applications (list, filters, export), and the panel
 * message with the retention.
 */
export default function Applications() {
  const cmd = useCmd();
  const { guildId } = useParams();
  const limits = useModuleLimits('applications');
  const { data, error, setData } = useApiData(() => getModuleConfig(guildId, 'applications'), [guildId]);
  const [params, setParams] = useSearchParams();
  // The form being edited: null (the list), a draft, or a new draft.
  const [editing, setEditing] = useState(null);

  if (error) return <LoadError error={error} what="Applications" />;
  if (!data) return <p className="v2-state">Loading…</p>;

  // "?tab=" says which tab; without it the page opens on the queue when applications wait, else on the forms.
  const asked = params.get('tab');
  const tab = TABS.some(([key]) => key === asked) ? asked : data.pending > 0 ? 'submissions' : 'forms';
  const setTab = (key) => setParams({ tab: key }, { replace: true, preventScrollReset: true });

  const upsert = (form) =>
    setData((d) => {
      const has = d.forms.some((f) => f.id === form.id);
      return { ...d, forms: has ? d.forms.map((f) => (f.id === form.id ? form : f)) : [...d.forms, form] };
    });

  return (
    <>
      <h1 className="v2-section-title">Applications</h1>
      <p className="v2-field-hint">
        Members apply with <code>{cmd('/apply start')}</code>, the panel message, or the web form. Staff
        accept or deny from the post, with <code>{cmd('/application accept')}</code> or{' '}
        <code>{cmd('/application deny')}</code> when they want to give a reason, or here.
      </p>
      <HowItWorks>
        <p>
          Each form has its own questions, requirements, channels and roles. Sylo asks the questions one at a
          time in DM (choices as numbered options), or the member fills in the web form. Staff see every
          submission as a post with Accept and Deny. A decision is made once, even if two people press at the
          same time; if a role change fails, the decision stands and you can retry the roles from the
          application.
        </p>
      </HowItWorks>

      <TabRow role="tablist" activeKey={tab}>
        {TABS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={`v2-tab${tab === key ? ' is-active' : ''}`}
            onClick={() => setTab(key)}
          >
            {tabLabel(key, label, data.pending)}
          </button>
        ))}
      </TabRow>

      {tab === 'forms' ? (
        <AccessLock need="edit" note>
          {editing ? (
            <ApplicationsFormEditor
              key={editing.id ?? 'new'}
              guildId={guildId}
              initial={editing}
              data={data}
              limits={limits}
              onSaved={(form) => {
                upsert(form);
                setEditing(toDraft(form));
              }}
              onDeleted={(id) => {
                setData((d) => ({ ...d, forms: d.forms.filter((f) => f.id !== id) }));
                setEditing(null);
              }}
              onCancel={() => setEditing(null)}
            />
          ) : (
            <div className="v2-section-gap">
              {data.forms.length === 0 ? (
                <EmptyList
                  start={{ label: 'Create your first form', onClick: () => setEditing(newDraft(data)) }}
                >
                  Let members apply for a role or a position with the questions you choose, and review the
                  answers here.
                </EmptyList>
              ) : null}
              <div className="v2-list">
                {data.forms.map((f) => (
                  <div className="v2-row" key={f.id}>
                    <div className="v2-row-main">
                      <h3>
                        {f.name}{' '}
                        <Badge tone={f.enabled ? 'success' : 'neutral'} inline>
                          {f.enabled ? 'Open' : 'Closed'}
                        </Badge>
                      </h3>
                      <p className="v2-field-hint">
                        <Meta
                          items={[
                            MODE_TEXT[f.fillMode],
                            `${f.questions.length} question${f.questions.length === 1 ? '' : 's'}`,
                            f.problems.setup && `Not ready: ${f.problems.setup}`,
                            f.problems.roles && `Roles: ${f.problems.roles}`,
                          ]}
                        />
                      </p>
                    </div>
                    <div className="v2-row-actions">
                      <button type="button" className="v2-btn-ghost" onClick={() => setEditing(toDraft(f))}>
                        Edit
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              {/* With no form yet the empty state above carries the one accent button. */}
              {data.forms.length > 0 ? (
                <button
                  type="button"
                  className="v2-btn-primary"
                  disabled={data.forms.length >= data.maxForms}
                  onClick={() => setEditing(newDraft(data))}
                >
                  New form
                </button>
              ) : null}
              {data.forms.length >= data.maxForms ? (
                <p className="v2-field-hint">A server can have at most {data.maxForms} forms.</p>
              ) : null}
            </div>
          )}
        </AccessLock>
      ) : null}

      {tab === 'submissions' ? <ApplicationsSubmissions guildId={guildId} forms={data.forms} /> : null}
      {tab === 'panel' ? (
        <AccessLock need="edit" note>
          <PanelAndSettings guildId={guildId} data={data} setData={setData} limits={limits} />
        </AccessLock>
      ) : null}
    </>
  );
}
