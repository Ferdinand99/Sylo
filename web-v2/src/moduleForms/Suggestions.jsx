import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import '../styles/wp4-inbox.css';
import { useCmd } from '../platformContext.jsx';
import {
  decideSuggestion,
  deleteSuggestion,
  getSuggestions,
  moveAllSuggestionsBack,
  moveSuggestionBack,
} from '../api.js';
import { notify } from '../notify.js';
import LoadError from '../components/LoadError.jsx';
import SaveBar from '../components/SaveBar.jsx';
import ChipPicker from '../components/ChipPicker.jsx';
import { useModuleForm } from '../components/useModuleForm.js';
import { limitOf, useModuleLimits } from '../components/useModuleLimits.js';
import { confirmDialog } from '../components/ConfirmDialog.jsx';
import Badge from '../components/Badge.jsx';
import UnitInput from '../components/UnitInput.jsx';
import Time from '../components/Time.jsx';
import OverflowMenu from '../components/OverflowMenu.jsx';
import TabRow from '../components/TabRow.jsx';
import PickerHealth from '../components/PickerHealth.jsx';
import { AccessLock, useAccess } from '../access.jsx';
import { useOverview } from '../OverviewContext.jsx';

// The pill shows a coloured dot and the word; an emoji on top would say it a third time.
const STATUS_LABEL = {
  open: 'Open',
  considering: 'Considering',
  approved: 'Approved',
  denied: 'Denied',
  implemented: 'Implemented',
};

// Colour follows meaning; the label always carries the word too.
const STATUS_TONE = {
  open: 'neutral',
  considering: 'warning',
  approved: 'success',
  denied: 'danger',
  implemented: 'success',
};

const TABS = ['queue', 'settings'];

// The filter chips, with the number of suggestions each one shows (the server counts per status;
// "Open" is the ones still waiting for a decision: open and considering).
const FILTERS = [
  ['open', 'Open'],
  ['approved', 'Approved'],
  ['denied', 'Denied'],
  ['implemented', 'Implemented'],
  ['all', 'All'],
];

/** How many suggestions a chip shows, or null when the server sent no counts (an older one). */
export function filterCount(counts, key) {
  if (!counts) return null;
  if (key === 'open') return (counts.open ?? 0) + (counts.considering ?? 0);
  return counts[key] ?? 0;
}

// Staff can decide these at once, from the row; a decided one is changed from "Set status".
const AWAITING = new Set(['open', 'considering']);

// The staff actions, in the order of the "Set status" list: [action, status it sets, label].
const ACTIONS = [
  ['approve', 'approved', 'Approved'],
  ['deny', 'denied', 'Denied'],
  ['implement', 'implemented', 'Implemented'],
  ['consider', 'considering', 'Considering'],
];

/** The page's data with a fresh answer of the list call. */
const withList = (d, { suggestions, outside, openCount, counts }) => ({
  ...d,
  suggestions,
  outside,
  openCount,
  counts: counts ?? d.counts,
});

/** What the id means when the name is missing: the account is gone, or it could not be looked up just now. */
const unresolvedHint = (lookup) =>
  lookup === 'missing'
    ? 'No account with this id was found'
    : 'The name could not be loaded just now; it is shown as an id for now';

/**
 * Is the text of a preview cut by its line clamp? Measured, and measured again when the box changes size (a
 * phone turned around, a window resized). Where nothing can be measured (no layout, an old browser) it says
 * yes, so the full text is always offered there.
 */
function useIsCut(ref, watch) {
  const [cut, setCut] = useState(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => setCut(el.clientHeight === 0 ? true : el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
    // `watch` is the text the box shows
  }, [ref, watch]);
  return cut;
}

/**
 * Who wrote it: the display name with the avatar. A name equal to the id means the server could not
 * find the account (deleted), so the id is shown as it is, as a last resort.
 */
export function Author({ item }) {
  const [broken, setBroken] = useState(false);
  if (!item.author) return <span>author removed</span>;
  const named = item.author !== item.authorId;
  return (
    <span className="v2-sug-author">
      {item.authorAvatar && !broken ? (
        <img
          className="v2-sug-avatar"
          src={item.authorAvatar}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
        />
      ) : named ? (
        <span className="v2-sug-avatar is-initial" aria-hidden="true">
          {Array.from(item.author)[0]?.toUpperCase()}
        </span>
      ) : null}
      <span className="v2-sug-author-name" title={named ? undefined : unresolvedHint(item.authorLookup)}>
        {item.author}
      </span>
      {item.anonymous ? <span> (hidden from members)</span> : null}
    </span>
  );
}

function Item({ item, busy, limits, onDecide, onMoveBack, onDelete }) {
  const [action, setAction] = useState(null);
  const [reason, setReason] = useState('');
  // The whole suggestion (text, reason, status, votes, author, date) opens in place under the row.
  const [open, setOpen] = useState(false);
  const detailId = `sug-detail-${item.number}`;
  const textRef = useRef(null);
  const reasonRef = useRef(null);
  const textCut = useIsCut(textRef, `${open}|${item.text}`);
  const reasonCut = useIsCut(reasonRef, `${open}|${item.reason}`);
  // "Show full text" only when a preview is really cut; otherwise the same button opens the details (status,
  // votes, author, date), which the preview does not show in full.
  const cut = textCut || (Boolean(item.reason) && reasonCut);
  const actionsRef = useRef(null);
  // Which control opened the reason form: 'approve', 'deny' or 'menu' (the "Set status" button). The buttons
  // are gone while the form is open, so it is the new one of the same kind that gets the focus back.
  const opener = useRef(null);
  const returnFocus = useRef(false);

  useEffect(() => {
    if (!action && returnFocus.current) {
      returnFocus.current = false;
      const row = actionsRef.current;
      const target =
        opener.current === 'menu'
          ? row?.querySelector('[aria-haspopup="menu"]')
          : row?.querySelector(`[data-opener="${opener.current}"]`);
      (target ?? row?.querySelector('button'))?.focus();
    }
  }, [action]);

  function openPanel(next, from) {
    opener.current = from;
    setAction(next);
  }

  function closePanel() {
    returnFocus.current = true;
    setAction(null);
  }

  const awaiting = AWAITING.has(item.status);

  return (
    <div className="v2-row v2-row-stack">
      <div className="v2-row-main">
        <h3>
          #{item.number}
          {item.title ? ` · ${item.title}` : ''}
          <Badge tone={STATUS_TONE[item.status] ?? 'neutral'} inline raw>
            {STATUS_LABEL[item.status] ?? item.status}
          </Badge>
        </h3>
        {open ? null : (
          <p className="v2-sug-text is-clamped" ref={textRef}>
            {item.text}
          </p>
        )}
        {open ? null : item.reason ? (
          <p className="v2-field-hint v2-sug-text is-clamped is-reason" ref={reasonRef}>
            Reason: {item.reason}
          </p>
        ) : null}
        {/* Open: the list below shows votes, author and date, so they are not repeated here. */}
        {open ? null : (
          <p className="v2-field-hint v2-sug-meta">
            <span>👍 {item.up}</span>
            <span>👎 {item.down}</span>
            <Time value={item.createdAt} />
            <span>
              by <Author item={item} />
            </span>
          </p>
        )}
        <button
          type="button"
          className="v2-btn-ghost v2-sug-toggle"
          aria-expanded={open}
          aria-controls={open ? detailId : undefined}
          aria-label={`${open ? 'Hide details of' : cut ? 'Show full text of' : 'Show details of'} suggestion #${item.number}`}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? 'Hide details' : cut ? 'Show full text' : 'Show details'}
        </button>
        {open ? (
          <dl className="v2-sug-detail" id={detailId}>
            <dt>Suggestion</dt>
            <dd className="v2-sug-full">{item.text}</dd>
            {item.reason ? (
              <>
                <dt>Reason</dt>
                <dd className="v2-sug-full">{item.reason}</dd>
              </>
            ) : null}
            <dt>Status</dt>
            <dd>{STATUS_LABEL[item.status] ?? item.status}</dd>
            <dt>Votes</dt>
            <dd>
              👍 {item.up} · 👎 {item.down}
            </dd>
            <dt>Author</dt>
            <dd>
              <Author item={item} />
            </dd>
            <dt>Posted</dt>
            <dd>
              <Time value={item.createdAt} />
            </dd>
          </dl>
        ) : null}
        {action ? (
          <form
            className="v2-field-row"
            onSubmit={(e) => {
              e.preventDefault();
              onDecide(item, action, reason).then((ok) => {
                if (ok) {
                  closePanel();
                  setReason('');
                }
              });
            }}
          >
            <div className="v2-field">
              <label htmlFor={`reason-${item.number}`}>
                Reason{' '}
                <span className="v2-field-hint">— optional, shown on the post and sent to the author</span>
              </label>
              <input
                id={`reason-${item.number}`}
                type="text"
                maxLength={limitOf(limits, 'reason').maxLength}
                autoFocus
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
            <button type="submit" className="v2-btn-primary" disabled={busy}>
              Set to {ACTIONS.find(([a]) => a === action)[2]}
            </button>
            <button type="button" className="v2-btn-ghost" onClick={closePanel}>
              Close
            </button>
          </form>
        ) : null}
      </div>
      {action ? null : (
        <AccessLock need="inbox">
          <div className="v2-row-actions" ref={actionsRef}>
            {/* A suggestion that still waits for a decision gets the two usual answers as buttons; both open the
                reason form (optional), so a decision is never made by a single stray click. */}
            {awaiting ? (
              <>
                <button
                  type="button"
                  className="v2-btn-ghost"
                  disabled={busy}
                  aria-label={`Approve suggestion #${item.number}`}
                  data-opener="approve"
                  onClick={() => openPanel('approve', 'approve')}
                >
                  Approve
                </button>
                <button
                  type="button"
                  className="v2-btn-ghost"
                  disabled={busy}
                  aria-label={`Deny suggestion #${item.number}`}
                  data-opener="deny"
                  onClick={() => openPanel('deny', 'deny')}
                >
                  Deny
                </button>
              </>
            ) : null}
            <OverflowMenu
              text="Set status"
              disabled={busy}
              label={`Set status of suggestion #${item.number}`}
              items={ACTIONS.filter(([, status]) => status !== item.status).map(([a, , label]) => ({
                label,
                onClick: () => openPanel(a, 'menu'),
                disabled: busy,
              }))}
            />
            <OverflowMenu
              label={`More actions for suggestion #${item.number}`}
              items={[
                ...(item.canMoveBack
                  ? [
                      {
                        label: 'Move back to the suggestions channel',
                        onClick: () => onMoveBack(item),
                        disabled: busy,
                      },
                    ]
                  : []),
                { label: 'Delete', danger: true, onClick: () => onDelete(item), disabled: busy },
              ]}
            />
          </div>
        </AccessLock>
      )}
    </div>
  );
}

export default function Suggestions() {
  const cmd = useCmd();
  const { can } = useAccess();
  const limits = useModuleLimits('suggestions');
  // Saving can change which suggestions count as "outside" (a new suggestions channel): the list is
  // fetched again after a save, so the banner and the Move back buttons are right without a reload.
  const [savedTick, setSavedTick] = useState(0);
  const { guildId, data, setData, form, set, status, error, dirty, saving, save, reset } = useModuleForm(
    'suggestions',
    { onSaved: () => setSavedTick((n) => n + 1) }
  );
  const [params, setParams] = useSearchParams();
  // The queue is what the Inbox entry is for, so it comes first; "?tab=settings" opens the settings.
  const tab = TABS.includes(params.get('tab')) ? params.get('tab') : 'queue';
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('new');
  const [busy, setBusy] = useState(false);
  const overview = useOverview();
  const handledSave = useRef(0);
  // The filter the list on screen was fetched with; the config answer comes with the default one.
  const shown = useRef('all/new');

  useEffect(() => {
    if (shown.current === `${filter}/${sort}`) return;
    shown.current = `${filter}/${sort}`;
    let live = true;
    getSuggestions(guildId, { status: filter, sort })
      .then((list) => live && setData((d) => withList(d, list)))
      .catch((err) => notify(err.message));
    return () => {
      live = false;
    };
  }, [guildId, filter, sort, setData]);

  useEffect(() => {
    if (handledSave.current === savedTick) return undefined;
    handledSave.current = savedTick;
    let live = true;
    getSuggestions(guildId, { status: filter, sort })
      .then((list) => live && setData((d) => withList(d, list)))
      .catch((err) => notify(err.message));
    return () => {
      live = false;
    };
  }, [savedTick, guildId, filter, sort, setData]);

  if (status === 'error') return <LoadError error={error} what="Suggestions" />;
  if (status === 'loading') return <p className="v2-state">Loading…</p>;

  async function refetch() {
    const list = await getSuggestions(guildId, { status: filter, sort });
    setData((d) => withList(d, list));
  }

  async function onDecide(item, action, reason) {
    setBusy(true);
    try {
      await decideSuggestion(guildId, item.number, action, reason);
      await refetch();
      overview?.reload?.(); // the count beside Suggestions in the sidebar
      return true;
    } catch (err) {
      notify(err.message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function onMoveBack(item) {
    setBusy(true);
    try {
      await moveSuggestionBack(guildId, item.number);
      await refetch();
      notify(`Suggestion #${item.number} is back in the suggestions channel.`, 'info');
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function onMoveAllBack() {
    const ok = await confirmDialog({
      title: `Move ${data.outside} ${data.outside === 1 ? 'suggestion' : 'suggestions'} back?`,
      body: 'Sylo posts each one again in the suggestions channel, oldest first, and removes the old post (with a log channel in "copy" mode, a decided suggestion keeps the old post as its log copy). A suggestion whose old post Sylo cannot reach is skipped and listed afterwards (on Discord, a missing Read Message History permission in the old channel causes this). A temporary error stops the run. This can take a while.',
      confirmLabel: 'Move all back',
    });
    if (!ok) return;
    setBusy(true);
    let total = 0;
    let after = 0;
    const failed = [];
    const skippedText = () =>
      failed.length
        ? ` ${failed.length} could not be moved and stay where they are: ${failed
            .map((f) => `#${f.number}`)
            .join(', ')}. ${failed[0].error}`
        : '';
    try {
      // The server moves a batch at a time; ask again (after the last one it looked at) until
      // nothing is left or it stops.
      for (;;) {
        const result = await moveAllSuggestionsBack(guildId, after);
        total += result.moved;
        failed.push(...(result.failed ?? []));
        if (result.error) {
          notify(`${result.error} ${total} moved back, ${result.remaining} left.${skippedText()}`);
          break;
        }
        if (!result.remaining || !(result.next > after)) {
          notify(
            `${total} ${total === 1 ? 'suggestion' : 'suggestions'} moved back.${skippedText()}`,
            failed.length ? 'error' : 'info'
          );
          break;
        }
        after = result.next;
      }
    } catch (err) {
      notify(`${err.message} ${total} moved back before that.`);
    } finally {
      await refetch().catch((err) => notify(err.message));
      setBusy(false);
    }
  }

  async function onDelete(item) {
    const ok = await confirmDialog({
      title: `Delete suggestion #${item.number}?`,
      body: 'The suggestion, its votes and its post are removed. This cannot be undone.',
      confirmLabel: 'Delete',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await deleteSuggestion(guildId, item.number);
      await refetch();
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  const cooldown = limitOf(limits, 'cooldownSeconds');
  // How many are waiting in the whole server; an older server does not send it, then the shown list counts.
  const waiting =
    data.openCount ??
    data.suggestions.filter((i) => i.status === 'open' || i.status === 'considering').length;

  function openTab(next) {
    setParams(next === 'queue' ? {} : { tab: next }, { replace: true, preventScrollReset: true });
  }

  return (
    <>
      <h1 className="v2-section-title">Suggestions</h1>
      <p className="v2-field-hint">
        Members post ideas with <code>{cmd('/suggest')}</code>; everyone votes with 👍 and 👎. Staff decide
        with <code>{cmd('/suggestion approve')}</code>, <code>{cmd('/suggestion deny')}</code>,{' '}
        <code>{cmd('/suggestion implement')}</code> and <code>{cmd('/suggestion consider')}</code>, or below.
      </p>

      <TabRow role="tablist" aria-label="Suggestions" activeKey={tab} panelId="sug-panel">
        {TABS.map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            id={`sug-tab-${key}`}
            aria-selected={tab === key}
            className={`v2-tab${tab === key ? ' is-active' : ''}`}
            onClick={() => openTab(key)}
          >
            {key === 'queue' ? (waiting > 0 ? `Suggestions · ${waiting} open` : 'Suggestions') : 'Settings'}
          </button>
        ))}
      </TabRow>

      <div id="sug-panel" role="tabpanel" aria-labelledby={`sug-tab-${tab}`}>
        {tab === 'settings' ? (
          <AccessLock need="edit" note>
            <form onSubmit={save} data-savebar>
              <div className="v2-field">
                <label htmlFor="channel">Suggestions channel</label>
                <select id="channel" value={form.channel} onChange={(e) => set({ channel: e.target.value })}>
                  <option value="">— the channel the command is used in —</option>
                  {data.channels.map((c) => (
                    <option key={c.id} value={c.id}>
                      #{c.name}
                    </option>
                  ))}
                </select>
                <PickerHealth kind="channel" value={form.channel} embed />
              </div>

              <div className="v2-field">
                <label htmlFor="logChannel">
                  Log channel <span className="v2-field-hint">— optional</span>
                </label>
                <select
                  id="logChannel"
                  value={form.logChannel}
                  onChange={(e) => set({ logChannel: e.target.value })}
                >
                  <option value="">— decided suggestions only change status where they are —</option>
                  {data.channels.map((c) => (
                    <option key={c.id} value={c.id}>
                      #{c.name}
                    </option>
                  ))}
                </select>
                <PickerHealth kind="channel" value={form.logChannel} embed />
                <p className="v2-field-hint">
                  Where a suggestion that is approved, denied or implemented is also posted. Pick how below.
                </p>
                <fieldset className="v2-field wp4-log-mode" disabled={!form.logChannel}>
                  <legend className="v2-field-hint">When a suggestion is decided</legend>
                  <label className="v2-check">
                    <input
                      type="radio"
                      name="logMode"
                      checked={form.logMode === 'copy'}
                      onChange={() => set({ logMode: 'copy' })}
                    />
                    Copy to the log channel and keep the original
                  </label>
                  <label className="v2-check">
                    <input
                      type="radio"
                      name="logMode"
                      checked={form.logMode === 'move'}
                      onChange={() => set({ logMode: 'move' })}
                    />
                    Move to the log channel (delete the original)
                  </label>
                </fieldset>
                {form.logChannel ? (
                  <p className="v2-field-hint">
                    {form.logMode === 'move'
                      ? 'The original is deleted and the suggestion lives in the log channel from then on.'
                      : 'The original stays in the suggestions channel and shows its status. The copy in the log channel is updated if the status changes again and removed if the suggestion is reopened.'}
                  </p>
                ) : null}
              </div>

              <div className="v2-field">
                <label className="v2-check">
                  <input
                    type="checkbox"
                    checked={form.anonymous}
                    onChange={(e) => set({ anonymous: e.target.checked })}
                  />
                  Anonymous suggestions
                </label>
                <p className="v2-field-hint">
                  New posts do not show who wrote them. Staff still see the author on this page.
                </p>
              </div>

              <div className="v2-field">
                <label className="v2-check">
                  <input
                    type="checkbox"
                    checked={form.dmAuthor}
                    onChange={(e) => set({ dmAuthor: e.target.checked })}
                  />
                  DM the author when staff decide
                </label>
                <p className="v2-field-hint">Members with DMs closed are skipped quietly.</p>
              </div>

              <div className="v2-field">
                <label className="v2-check">
                  <input
                    type="checkbox"
                    checked={form.messagesToSuggestions}
                    onChange={(e) => set({ messagesToSuggestions: e.target.checked })}
                  />
                  Turn messages in the channel into suggestions
                </label>
                <p className="v2-field-hint">
                  Sylo deletes the message and posts it as a suggestion. Needs the suggestions channel above
                  and the Manage Messages permission. It also has to be allowed to read message text, which
                  only the bot owner can switch on. Messages with attachments are left alone.
                </p>
              </div>

              <div className="v2-field">
                <label htmlFor="cooldownSeconds">Cooldown between suggestions</label>
                <UnitInput
                  id="cooldownSeconds"
                  unit="seconds"
                  min={cooldown.min}
                  max={cooldown.max}
                  value={form.cooldownSeconds}
                  onChange={(e) =>
                    set({ cooldownSeconds: e.target.value === '' ? '' : Number(e.target.value) })
                  }
                />
                <p className="v2-field-hint">Per member. 0 turns it off.</p>
              </div>

              <div className="v2-field">
                <label>
                  Staff roles <span className="v2-field-hint">— may decide without Manage Server</span>
                </label>
                <ChipPicker
                  kind="role"
                  items={data.roles}
                  value={form.staffRoles}
                  onChange={(staffRoles) => set({ staffRoles })}
                />
              </div>
            </form>
          </AccessLock>
        ) : (
          <div className="v2-group">
            <h2 className="v2-group-title">Suggestions ({data.suggestions.length})</h2>
            {data.outside > 0 ? (
              <div className="v2-field-row">
                <p className="v2-field-hint">
                  {data.outside} {data.outside === 1 ? 'suggestion is' : 'suggestions are'} not in the
                  suggestions channel (for example after an earlier move to the log channel).
                </p>
                <button
                  type="button"
                  className="v2-btn-ghost"
                  disabled={busy || !can('inbox')}
                  onClick={onMoveAllBack}
                >
                  Move all back
                </button>
              </div>
            ) : null}
            <div className="v2-sug-filters">
              <div className="v2-status-filter" role="group" aria-label="Show suggestions by status">
                {FILTERS.map(([value, label]) => {
                  const n = filterCount(data.counts, value);
                  return (
                    <button
                      key={value}
                      type="button"
                      className={`v2-status-chip${filter === value ? ' is-active' : ''}`}
                      aria-pressed={filter === value}
                      onClick={() => setFilter(value)}
                    >
                      {label}
                      {n === null ? null : (
                        <>
                          {' '}
                          <span className="v2-status-chip-count">{n}</span>
                        </>
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="v2-field v2-sug-order">
                <label htmlFor="sug-sort">Order</label>
                <select id="sug-sort" value={sort} onChange={(e) => setSort(e.target.value)}>
                  <option value="new">Newest first</option>
                  <option value="top">Most votes first</option>
                </select>
              </div>
            </div>
            {data.suggestions.length === 0 ? <p className="v2-note">Nothing here yet.</p> : null}
            <div className="v2-list">
              {data.suggestions.map((item) => (
                <Item
                  key={item.id}
                  item={item}
                  busy={busy}
                  limits={limits}
                  onDecide={onDecide}
                  onMoveBack={onMoveBack}
                  onDelete={onDelete}
                />
              ))}
            </div>
          </div>
        )}
      </div>
      <SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />
    </>
  );
}
