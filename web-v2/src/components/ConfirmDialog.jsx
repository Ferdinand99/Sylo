import { useEffect, useId, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

// A promise-based replacement for window.confirm(): call it from anywhere —
// no provider, no context — and await the answer.
//
//   if (!(await confirmDialog({ title: 'Delete this reminder?', confirmLabel: 'Delete' }))) return;
//
// Renders a native <dialog> (showModal → real focus trap, inert page, Escape
// handling) into its own container on document.body, then removes it again.
// Focus starts on Cancel so a stray Enter never confirms a destructive action.
// `typeToConfirm` keeps the confirm button disabled until that exact text is
// typed — for wipe-everything actions.
// `onConfirm` runs the action while the dialog stays open with a busy button, so it cannot be started
// twice; it is given `{ checked }`, the state of the optional `checkbox`, and reports its own errors.

const CLOSE_MS = 150;

function Dialog({
  title,
  body,
  confirmLabel,
  cancelLabel,
  tone,
  typeToConfirm,
  checkbox,
  onConfirm,
  busyLabel,
  onDone,
}) {
  const ref = useRef(null);
  const cancelRef = useRef(null);
  const settled = useRef(false);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  // A ref too: a second submit can arrive before the busy state is drawn.
  const running = useRef(false);
  const titleId = useId();
  const bodyId = useId();
  const inputId = useId();
  const needsTyping = typeof typeToConfirm === 'string' && typeToConfirm.length > 0;
  const canConfirm = !needsTyping || typed === typeToConfirm;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return undefined;
    if (!dialog.open) dialog.showModal();
    cancelRef.current?.focus();
    // Next frame so the closed styles are committed and the entry transitions.
    const raf = requestAnimationFrame(() => setOpen(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  async function confirm() {
    if (!canConfirm || running.current || settled.current) return;
    if (!onConfirm) {
      finish(true);
      return;
    }
    running.current = true;
    setBusy(true);
    try {
      await onConfirm({ checked });
    } finally {
      running.current = false;
      finish(true);
    }
  }

  // Escape, the backdrop and Cancel: not while the action runs, which cannot be called off.
  function cancel() {
    if (!running.current) finish(false);
  }

  function finish(result) {
    if (settled.current) return;
    settled.current = true;
    setOpen(false);
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    setTimeout(
      () => {
        ref.current?.close();
        onDone(result);
      },
      reduce ? 0 : CLOSE_MS
    );
  }

  return (
    <dialog
      ref={ref}
      className={`v2-dialog${open ? ' is-open' : ''}`}
      aria-labelledby={titleId}
      aria-describedby={body ? bodyId : undefined}
      onCancel={(e) => {
        // Escape: animate out instead of the browser's instant close.
        e.preventDefault();
        cancel();
      }}
      // Any other way the browser closes it still settles the promise.
      onClose={() => finish(false)}
      onMouseDown={(e) => {
        // A press on the backdrop (the dialog element itself, outside the panel).
        if (e.target === ref.current) cancel();
      }}
    >
      <form
        className="v2-dialog-panel"
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          confirm();
        }}
      >
        <h2 id={titleId} className="v2-dialog-title">
          {title}
        </h2>
        {body ? (
          <div id={bodyId} className="v2-dialog-body">
            {body}
          </div>
        ) : null}
        {checkbox ? (
          <label className="v2-check v2-dialog-check">
            <input
              type="checkbox"
              checked={checked}
              disabled={busy}
              onChange={(e) => setChecked(e.target.checked)}
            />
            <span>
              {checkbox.label}
              {checkbox.hint ? <span className="v2-dialog-check-hint">{checkbox.hint}</span> : null}
            </span>
          </label>
        ) : null}
        {needsTyping ? (
          <div className="v2-dialog-type">
            <label htmlFor={inputId}>
              Type <code>{typeToConfirm}</code> to confirm
            </label>
            <input
              id={inputId}
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={typed}
              readOnly={busy}
              onChange={(e) => setTyped(e.target.value)}
            />
          </div>
        ) : null}
        <div className="v2-dialog-actions">
          <button ref={cancelRef} type="button" className="v2-btn-ghost" disabled={busy} onClick={cancel}>
            {cancelLabel}
          </button>
          <button
            type="submit"
            className={tone === 'danger' ? 'v2-btn-danger-solid' : 'v2-btn-primary'}
            disabled={!canConfirm || busy}
            aria-busy={busy || undefined}
          >
            {busy && busyLabel ? busyLabel : confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/**
 * Ask the user to confirm something. Resolves true on confirm, false on
 * cancel / Escape / backdrop click.
 *
 * @param {{ title: string, body?: import('react').ReactNode, confirmLabel?: string,
 *   cancelLabel?: string, tone?: 'danger' | 'default', typeToConfirm?: string,
 *   checkbox?: { label: string, hint?: string }, busyLabel?: string,
 *   onConfirm?: (answer: { checked: boolean }) => unknown }} options
 * @returns {Promise<boolean>}
 */
export function confirmDialog({
  title,
  body,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'danger',
  typeToConfirm,
  checkbox,
  onConfirm,
  busyLabel,
} = {}) {
  if (typeof document === 'undefined') return Promise.resolve(false);
  return new Promise((resolve) => {
    const container = document.createElement('div');
    container.className = 'v2-dialog-root';
    document.body.appendChild(container);
    const root = createRoot(container);
    const previouslyFocused = document.activeElement;
    const onDone = (result) => {
      resolve(result);
      // Unmount after resolve so the caller's state update isn't blocked.
      setTimeout(() => {
        root.unmount();
        container.remove();
        if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
          previouslyFocused.focus();
        }
      }, 0);
    };
    root.render(
      <Dialog
        title={title}
        body={body}
        confirmLabel={confirmLabel}
        cancelLabel={cancelLabel}
        tone={tone}
        typeToConfirm={typeToConfirm}
        checkbox={checkbox}
        onConfirm={onConfirm}
        busyLabel={busyLabel}
        onDone={onDone}
      />
    );
  });
}

export default confirmDialog;
