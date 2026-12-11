import { useState } from 'react';
import { publishTicketPanel, rotateTicketLink, unpublishTicketPanel } from '../api.js';
import { notify } from '../notify.js';
import Badge from './Badge.jsx';
import Callout from './Callout.jsx';
import CopyButton from './CopyButton.jsx';
import EmojiPicker from './EmojiPicker.jsx';
import Switch from './Switch.jsx';
import PickerHealth from './PickerHealth.jsx';
import { confirmDialog } from './ConfirmDialog.jsx';
import { counter, limitOf } from './useModuleLimits.js';

// The settings of web tickets on the Tickets page: the switch (with what stands in the way), the categories a member
// chooses from, how a conversation behaves, the link with its panels in the channels, and the link's "New link". Every
// number is read from the limits the server serves (src/modules/lib/ticketsWebConfig.js), none is written here.

/** The four categories offered when web tickets are switched on for the first time. The ids are made when they are saved. */
export const SUGGESTED_CATEGORIES = [
  {
    name: 'Report',
    emoji: '🚨',
    description: 'Report a member or a problem',
    prompt: 'What happened? Say who, where and when.',
  },
  { name: 'Help', emoji: '❓', description: 'Ask the staff a question', prompt: 'How can we help?' },
  {
    name: 'Appeal',
    emoji: '⚖️',
    description: 'Appeal a decision',
    prompt: 'Which decision are you appealing, and why?',
  },
  { name: 'Other', emoji: '💬', description: 'Something else', prompt: 'What is on your mind?' },
];

/** What blocks switching web tickets on (the instance, not the server): shown above the switch. */
const BLOCKING = new Set(['no_dashboard_url', 'open_mode', 'no_login']);

function CategoryRow({ category, index, limits, onChange, onRemove }) {
  const id = `wt-cat-${index}`;
  const set = (patch) => onChange({ ...category, ...patch });
  return (
    <div className="v2-rule-card" data-testid={`category-${index}`}>
      <div className="v2-field-row v2-emoji-row">
        <div className="v2-field">
          <label htmlFor={`${id}-emoji`}>Emoji</label>
          <div className="v2-field-row v2-emoji-row">
            <input
              id={`${id}-emoji`}
              type="text"
              value={category.emoji ?? ''}
              placeholder="❓"
              onChange={(e) => set({ emoji: e.target.value.trim() })}
            />
            <EmojiPicker onPick={(emoji) => set({ emoji })} />
          </div>
        </div>
        <div className="v2-field">
          <label htmlFor={`${id}-name`}>Name</label>
          <input
            id={`${id}-name`}
            type="text"
            value={category.name}
            maxLength={limitOf(limits, 'web.categories[].name').maxLength}
            onChange={(e) => set({ name: e.target.value })}
          />
        </div>
      </div>
      <div className="v2-field">
        <label htmlFor={`${id}-description`}>Description (shown under the name)</label>
        <input
          id={`${id}-description`}
          type="text"
          value={category.description ?? ''}
          maxLength={limitOf(limits, 'web.categories[].description').maxLength}
          onChange={(e) => set({ description: e.target.value })}
        />
      </div>
      <div className="v2-field">
        <label htmlFor={`${id}-prompt`}>Question in the message box</label>
        <input
          id={`${id}-prompt`}
          type="text"
          value={category.prompt ?? ''}
          maxLength={limitOf(limits, 'web.categories[].prompt').maxLength}
          placeholder="What can we help with?"
          onChange={(e) => set({ prompt: e.target.value })}
        />
      </div>
      <div className="v2-field-row">
        <button type="button" className="v2-btn-danger-ghost" onClick={onRemove}>
          Remove category
        </button>
      </div>
    </div>
  );
}

/** One panel: its channel, text and button, and its own Publish / Update / Remove. */
function PanelCard({ guildId, panel, index, channels, limits, problem, onState }) {
  const [draft, setDraft] = useState({
    channelId: panel?.channelId ?? '',
    text: panel?.text ?? '',
    buttonLabel: panel?.buttonLabel ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));
  const id = `wt-panel-${panel?.id ?? 'new'}`;
  const published = Boolean(panel?.messageId);
  const where = channels.find((c) => c.id === panel?.channelId);

  async function run(fn, done) {
    setBusy(true);
    setError('');
    try {
      const out = await fn();
      if (out.warning) notify(out.warning);
      notify(done, 'info');
      onState(out, panel ? null : 'added');
    } catch (err) {
      setError(err.message);
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    const ok = await confirmDialog({
      title: 'Remove this panel?',
      body: 'Its message is deleted from the channel. The link stays the same and works for members who already have it.',
      confirmLabel: 'Remove panel',
    });
    if (ok) await run(() => unpublishTicketPanel(guildId, panel.id), 'Panel removed.');
  }

  return (
    <div className="v2-rule-card" data-testid={panel ? `panel-${panel.id}` : 'panel-new'}>
      <div className="v2-rule-head">
        <span className="v2-rule-title">
          {panel ? `Panel ${index + 1}` : 'New panel'}{' '}
          {panel ? (
            <Badge tone={published ? 'success' : 'neutral'} inline>
              {published ? 'Published' : 'Not published'}
            </Badge>
          ) : null}
        </span>
      </div>
      {panel && published ? (
        <p className="v2-field-hint">
          The message is in {where ? `#${where.name}` : 'a channel that is gone'}.
        </p>
      ) : null}
      {problem ? (
        <p className="v2-note v2-row-warn" role="alert">
          {problem}
        </p>
      ) : null}
      {error ? (
        <p className="v2-note v2-row-warn" role="alert">
          {error}
        </p>
      ) : null}
      <div className="v2-field">
        <label htmlFor={`${id}-channel`}>Channel</label>
        <select
          id={`${id}-channel`}
          value={draft.channelId}
          onChange={(e) => set({ channelId: e.target.value })}
        >
          <option value="">— select a channel —</option>
          {channels.map((c) => (
            <option key={c.id} value={c.id}>
              #{c.name}
            </option>
          ))}
        </select>
        <PickerHealth kind="channel" value={draft.channelId} embed />
      </div>
      <div className="v2-field">
        <label htmlFor={`${id}-text`}>Message text</label>
        <textarea
          id={`${id}-text`}
          rows={2}
          value={draft.text}
          maxLength={limitOf(limits, 'web.panels[].text').maxLength}
          placeholder="Need help or have a question? Open a conversation with the staff."
          onChange={(e) => set({ text: e.target.value })}
        />
      </div>
      <div className="v2-field">
        <label htmlFor={`${id}-button`}>Button text</label>
        <input
          id={`${id}-button`}
          type="text"
          value={draft.buttonLabel}
          maxLength={limitOf(limits, 'web.panels[].buttonLabel').maxLength}
          placeholder="Contact staff"
          onChange={(e) => set({ buttonLabel: e.target.value })}
        />
        <p className="v2-field-hint">
          The button is a link to the ticket page. On Fluxer, which has no buttons yet, it is a link under the
          text.
        </p>
      </div>
      <div className="v2-field-row">
        <button
          type="button"
          className="v2-btn-primary"
          disabled={busy || !draft.channelId}
          onClick={() =>
            run(
              () => publishTicketPanel(guildId, { ...draft, ...(panel ? { panelId: panel.id } : {}) }),
              published ? 'Panel updated.' : 'Panel published.'
            )
          }
        >
          {published ? 'Update' : 'Publish'}
        </button>
        {panel ? (
          <button type="button" className="v2-btn-danger-ghost" disabled={busy} onClick={remove}>
            Remove
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * @param {object} p
 * @param {string} p.guildId
 * @param {object} p.form  the form state (dmEnabled and web, without the panels)
 * @param {(patch: object) => void} p.set
 * @param {{ link: string | null, canEnable: boolean, warnings: Array<{ code: string, message: string, panelId?: string }> }} p.info
 * @param {object[]} p.panels  the panels as stored (the server knows which message each one is)
 * @param {object[]} p.channels
 * @param {Record<string, object>} p.limits
 * @param {(out: object) => void} p.onState  an answer of a panel or link route: the new panels and info
 */
export default function WebTicketsSettings({ guildId, form, set, info, panels, channels, limits, onState }) {
  const [adding, setAdding] = useState(false);
  const [rotating, setRotating] = useState(false);
  const web = form.web;
  const setWeb = (patch) => set({ web: { ...web, ...patch } });
  const blockers = info.warnings.filter((w) => BLOCKING.has(w.code));
  const others = info.warnings.filter((w) => !BLOCKING.has(w.code) && w.code !== 'panel_channel');
  const problemOf = (panelId) =>
    info.warnings.find((w) => w.code === 'panel_channel' && w.panelId === panelId)?.message;
  const maxCategories = limitOf(limits, 'web.categories').maxItems;
  const maxPanels = limitOf(limits, 'web.panels').maxItems;
  const open = limitOf(limits, 'web.maxOpenPerMember');
  const cannotSwitchOn = !web.enabled && !info.canEnable;

  function switchWeb() {
    const on = !web.enabled;
    // The first time: the four usual categories to start from (they can be changed or removed before saving).
    const categories =
      on && web.categories.length === 0
        ? SUGGESTED_CATEGORIES.slice(0, maxCategories ?? SUGGESTED_CATEGORIES.length).map((c) => ({ ...c }))
        : web.categories;
    setWeb({ enabled: on, categories });
  }

  const setCategory = (i, next) => setWeb({ categories: web.categories.map((c, j) => (j === i ? next : c)) });
  const addCategory = () =>
    setWeb({ categories: [...web.categories, { name: '', emoji: '', description: '', prompt: '' }] });
  const removeCategory = (i) => setWeb({ categories: web.categories.filter((_, j) => j !== i) });

  async function newLink() {
    const ok = await confirmDialog({
      title: 'Make a new link?',
      body: 'The old link stops working at once, and anyone who has it (in a bookmark or a message) gets "not found". Members who have the page open are sent away. Every panel below is edited to carry the new link.',
      confirmLabel: 'New link',
    });
    if (!ok) return;
    setRotating(true);
    try {
      const out = await rotateTicketLink(guildId);
      onState(out);
      const failed = (out.rotated?.panels ?? []).filter((p) => !p.ok);
      if (failed.length) {
        for (const p of failed) notify(p.error);
        notify('The new link is made, but some panels still have the old one.');
      } else notify('New link made.', 'info');
    } catch (err) {
      notify(err.message);
    } finally {
      setRotating(false);
    }
  }

  const handleState = (out, change) => {
    onState(out);
    if (change === 'added') setAdding(false);
  };

  return (
    <section className="v2-group" aria-labelledby="wt-title">
      <h2 className="v2-group-title" id="wt-title">
        Tickets: how members open one
      </h2>
      <div className="v2-field">
        <label className="v2-check">
          <input
            type="checkbox"
            checked={form.dmEnabled}
            onChange={(e) => set({ dmEnabled: e.target.checked })}
          />
          DM tickets: members open a ticket by sending Sylo a direct message
        </label>
        <p className="v2-field-hint">
          Turn this off to use web tickets only. A DM to Sylo then gets the link to the ticket page, and
          tickets that are already open go on as before.
        </p>
      </div>

      {blockers.map((w) => (
        <Callout key={w.code} tone="warning" title="Web tickets are not available here">
          <p>{w.message}</p>
        </Callout>
      ))}
      <div className="v2-field">
        <div className="v2-field-row">
          <Switch
            id="wt-enabled"
            checked={web.enabled}
            disabled={cannotSwitchOn}
            onChange={switchWeb}
            label="Web tickets: members chat with staff on a page, from a link in a panel"
          />
          <span aria-hidden="true">
            Web tickets: members chat with staff on a page, from a link in a panel
          </span>
        </div>
        <p className="v2-field-hint">
          Members sign in with the platform your server is on, choose a category and write. Staff answer from
          the same inbox as DM tickets.
        </p>
      </div>
      {others.map((w) => (
        <p key={w.code} className="v2-note v2-row-warn" role="note">
          {w.message}
        </p>
      ))}

      {web.enabled ? (
        <>
          <div className="v2-field">
            <span className="v2-field-label">
              Categories{' '}
              <span className="v2-field-hint">{counter(web.categories.length, maxCategories)}</span>
            </span>
            {web.categories.length === 0 ? (
              <p className="v2-field-hint">Add at least one category: members choose from them.</p>
            ) : null}
            {web.categories.map((c, i) => (
              <CategoryRow
                key={c.id ?? `new-${i}`}
                category={c}
                index={i}
                limits={limits}
                onChange={(next) => setCategory(i, next)}
                onRemove={() => removeCategory(i)}
              />
            ))}
            <div className="v2-field-row">
              <button
                type="button"
                className="v2-btn-ghost"
                disabled={Number.isFinite(maxCategories) && web.categories.length >= maxCategories}
                onClick={addCategory}
              >
                Add category
              </button>
            </div>
          </div>

          <div className="v2-field">
            <label className="v2-check">
              <input
                type="checkbox"
                checked={web.dmOnReply}
                onChange={(e) => setWeb({ dmOnReply: e.target.checked })}
              />
              DM the member when staff reply
            </label>
            <p className="v2-field-hint">
              A short message with a link and no text, at most one every 15 minutes per ticket, and none while
              the member has the page open. Members whose DMs are closed see "New reply" on the page instead.
            </p>
          </div>
          <div className="v2-field">
            <label className="v2-check">
              <input
                type="checkbox"
                checked={web.showStaffNames}
                onChange={(e) => setWeb({ showStaffNames: e.target.checked })}
              />
              Show staff names and pictures
            </label>
            <p className="v2-field-hint">Off: members see "Staff" with no picture.</p>
          </div>
          <div className="v2-field">
            <label htmlFor="wt-open">Open tickets per member</label>
            <input
              id="wt-open"
              type="number"
              min={open.min}
              max={open.max}
              value={web.maxOpenPerMember}
              onChange={(e) => setWeb({ maxOpenPerMember: Number(e.target.value) })}
            />
            <p className="v2-field-hint">
              How many web tickets one member may have open at the same time ({open.min} to {open.max}).
            </p>
          </div>

          <div className="v2-field" data-testid="link-section">
            <span className="v2-field-label">The link to the ticket page</span>
            {info.link ? (
              <>
                <div className="v2-field-row">
                  <input type="text" readOnly aria-label="Link to the ticket page" value={info.link} />
                  <CopyButton text={info.link} what="link" />
                  {/* A plain link, not a router one: the page is its own app, and it must load fresh. */}
                  <a
                    className="v2-btn-ghost v2-btn-compact"
                    href={info.link}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open
                  </a>
                </div>
                <p className="v2-field-hint">
                  Every panel uses this link. Anyone who has it can sign in and open a ticket, so treat it
                  like an invite.
                </p>
                <div className="v2-field-row">
                  <button type="button" className="v2-btn-ghost" disabled={rotating} onClick={newLink}>
                    New link
                  </button>
                </div>
              </>
            ) : (
              <p className="v2-field-hint">
                The link appears here once web tickets are saved as on, on an instance that can run them.
              </p>
            )}
          </div>

          <div className="v2-field">
            <span className="v2-field-label">
              Panels <span className="v2-field-hint">{counter(panels.length, maxPanels)}</span>
            </span>
            <p className="v2-field-hint">
              A panel is a message in a channel with a button that opens the ticket page. Save the settings
              first: a panel needs web tickets on and at least one category.
            </p>
            {panels.map((p, i) => (
              <PanelCard
                key={p.id}
                guildId={guildId}
                panel={p}
                index={i}
                channels={channels}
                limits={limits}
                problem={problemOf(p.id)}
                onState={handleState}
              />
            ))}
            {adding ? (
              <PanelCard
                guildId={guildId}
                panel={null}
                index={panels.length}
                channels={channels}
                limits={limits}
                onState={handleState}
              />
            ) : null}
            {!adding ? (
              <div className="v2-field-row">
                <button
                  type="button"
                  className="v2-btn-ghost"
                  disabled={Number.isFinite(maxPanels) && panels.length >= maxPanels}
                  onClick={() => setAdding(true)}
                >
                  Add panel
                </button>
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </section>
  );
}
