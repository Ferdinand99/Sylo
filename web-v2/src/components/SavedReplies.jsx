import { useCallback, useEffect, useId, useState } from 'react';
import { createSavedReply, deleteSavedReply, getSavedReplies, updateSavedReply } from '../api.js';
import { notify } from '../notify.js';
import { confirmDialog } from './ConfirmDialog.jsx';

// The conversation page shows the list twice (the Saved replies tab and the short list in the side panel).
// A change made in one is announced here so the other reloads at once, not only after a page reload.
const CHANGED = 'sylo:saved-replies-changed';
const announceChange = (guildId) => window.dispatchEvent(new CustomEvent(CHANGED, { detail: { guildId } }));

/**
 * A server's saved replies in the ticket inbox. `compact` is the short list beside a conversation (a button inserts
 * the text); without it the same list can also be created, edited and deleted. Inserting calls `onInsert(body)`: the
 * conversation puts it in the reply box, where it can still be changed before it is sent.
 * `limits` comes from the server (`savedRepliesMax`, `savedTitleMaxLength`, `savedBodyMaxLength`), never a literal here.
 */
export default function SavedReplies({ guildId, limits, onInsert, compact = false }) {
  const [replies, setReplies] = useState(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null); // { id | null, title, body } while the form is open
  const [busy, setBusy] = useState(false);
  const titleId = useId();
  const bodyId = useId();

  const load = useCallback(async () => {
    try {
      const out = await getSavedReplies(guildId);
      setReplies(out.replies);
      setError('');
    } catch (err) {
      setError(err.message || 'Could not load the saved replies.');
    }
  }, [guildId]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const onChanged = (e) => {
      if (e.detail?.guildId === guildId) load();
    };
    window.addEventListener(CHANGED, onChanged);
    return () => window.removeEventListener(CHANGED, onChanged);
  }, [guildId, load]);

  const max = limits?.savedRepliesMax;
  const full = max != null && replies && replies.length >= max;

  async function save(e) {
    e.preventDefault();
    if (!editing || busy) return;
    setBusy(true);
    try {
      const fields = { title: editing.title, body: editing.body };
      if (editing.id) await updateSavedReply(guildId, editing.id, fields);
      else await createSavedReply(guildId, fields);
      setEditing(null);
      announceChange(guildId);
      await load();
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(reply) {
    const ok = await confirmDialog({
      title: `Delete "${reply.title}"?`,
      body: 'It is removed for everyone on the staff. Replies already sent are not changed.',
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await deleteSavedReply(guildId, reply.id);
      announceChange(guildId);
      await load();
    } catch (err) {
      notify(err.message);
    }
  }

  if (error && !replies) {
    return (
      <p className="v2-field-hint" role="alert">
        {error}{' '}
        <button type="button" className="v2-btn-ghost inb-small" onClick={load}>
          Try again
        </button>
      </p>
    );
  }
  if (!replies) return <p className="v2-field-hint">Loading…</p>;

  return (
    <div className="inb-saved">
      {replies.length === 0 ? (
        <p className="v2-field-hint">
          {compact ? 'No saved replies yet.' : 'No saved replies yet. Save the answers you give often.'}
        </p>
      ) : (
        <ul className="inb-saved-list">
          {replies.map((r) => (
            <li key={r.id} className="inb-saved-item">
              <button
                type="button"
                className="inb-saved-insert"
                onClick={() => onInsert?.(r.body)}
                title={r.body}
                aria-label={`Insert saved reply: ${r.title}`}
              >
                <span className="inb-saved-title">{r.title}</span>
                {compact ? null : <span className="inb-saved-body">{r.body}</span>}
              </button>
              {compact ? null : (
                <span className="inb-saved-actions">
                  <button
                    type="button"
                    className="v2-btn-ghost inb-small"
                    onClick={() => setEditing({ id: r.id, title: r.title, body: r.body })}
                    aria-label={`Edit saved reply: ${r.title}`}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="v2-btn-ghost inb-small"
                    onClick={() => remove(r)}
                    aria-label={`Delete saved reply: ${r.title}`}
                  >
                    Delete
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {compact ? null : editing ? (
        <form className="inb-saved-form" onSubmit={save}>
          <label htmlFor={titleId}>Title</label>
          <input
            id={titleId}
            type="text"
            value={editing.title}
            maxLength={limits?.savedTitleMaxLength}
            onChange={(e) => setEditing({ ...editing, title: e.target.value })}
            required
          />
          <label htmlFor={bodyId}>Text</label>
          <textarea
            id={bodyId}
            rows={4}
            value={editing.body}
            maxLength={limits?.savedBodyMaxLength}
            onChange={(e) => setEditing({ ...editing, body: e.target.value })}
            required
          />
          <div className="v2-field-row v2-wrap-row">
            <button
              type="submit"
              className="v2-btn-primary"
              disabled={busy || !editing.title.trim() || !editing.body.trim()}
            >
              {editing.id ? 'Save changes' : 'Save reply'}
            </button>
            <button type="button" className="v2-btn-ghost" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <>
          <button
            type="button"
            className="v2-btn-ghost"
            disabled={full}
            onClick={() => setEditing({ id: null, title: '', body: '' })}
          >
            New saved reply
          </button>
          {full ? (
            <p className="v2-field-hint">
              A server can keep {max} saved replies. Delete one to make room for another.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
