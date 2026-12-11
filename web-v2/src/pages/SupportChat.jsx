import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  ApiError,
  getSupportMessages,
  getSupportTicket,
  sendSupportMessage,
  sendSupportTyping,
  startSupportTicket,
} from '../api.js';
import { IMAGE_ACCEPT, prepareImage } from '../supportImage.js';
import { Avatar, Nothing, useSupport } from '../components/SupportShell.jsx';
import ChatBubble, { dayText } from '../components/ChatBubble.jsx';
import { CategoryEmoji, TicketList } from './Support.jsx';

const STATE_LABEL = { open: 'Open', waiting: 'Waiting for you', solved: 'Solved' };
/** The most often a "typing" signal is sent (the server allows one per 3 seconds). */
const TYPING_EVERY_MS = 3000;
/** How long "Nova is typing" stays after the last signal. */
const TYPING_SHOWN_MS = 6000;
const MAX_BOX_HEIGHT = 160; // the most the reply box grows to (px)

/** The conversation after a newer answer: messages by id (so none twice), oldest first. */
export function merge(prev, next) {
  const byId = new Map(prev.messages.map((m) => [m.id, m]));
  for (const m of next.messages ?? []) byId.set(m.id, m);
  const messages = [...byId.values()].sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
  // A poll gives the staff of the new messages only: they are added to those the header already has.
  const staff = [...prev.staff];
  for (const s of next.staff ?? []) {
    if (!staff.some((x) => x.name === s.name && x.avatar === s.avatar)) staff.push(s);
  }
  return { ticket: next.ticket ?? prev.ticket, staff, messages };
}

/** What to tell the person when a send did not work. A network error is "try again" (nothing is known about it). */
export function sendProblem(err, { hadImage = false } = {}) {
  if (err instanceof ApiError) return err.message;
  return hadImage
    ? 'The upload did not go through because the connection dropped. Check your connection and try again.'
    : 'Your message may not have been sent because the connection dropped. Check your connection and try again.';
}

/** A staff message that follows another from the same person on the same day shows no name or picture again. */
function showNameFor(messages, i) {
  const m = messages[i];
  if (m.kind !== 'staff') return true;
  const p = messages[i - 1];
  return !(p && p.kind === 'staff' && p.name === m.name && dayText(p.createdAt) === dayText(m.createdAt));
}

export default function SupportChat() {
  const { token, ticketId, categoryId } = useParams();
  const { data: overview, refresh, onLive, live } = useSupport();
  const navigate = useNavigate();
  const location = useLocation();
  const draft = !ticketId;
  const id = draft ? null : Number(ticketId);
  const category = draft ? overview.categories.find((c) => c.id === categoryId) : null;
  const { limits } = overview;

  const [conv, setConv] = useState(null);
  const [gone, setGone] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [value, setValue] = useState('');
  const [file, setFile] = useState(null);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState('');
  const [typing, setTyping] = useState('');
  const lastId = useRef(0);
  const loaded = useRef(false);
  const catchUp = useRef(false);
  const busy = useRef(false);
  const again = useRef(false);
  const typedAt = useRef(0);
  const typingTimer = useRef(null);
  const endRef = useRef(null);
  const boxRef = useRef(null);
  const fileRef = useRef(null);

  // Load the conversation. When we came from the draft, the answer of the post that made it is shown at once as a
  // first paint, but it is only a snapshot: a browser keeps the history state across a reload, so it can be old. The
  // conversation is therefore always fetched, and what comes back replaces the snapshot.
  useEffect(() => {
    setConv(null);
    setGone(false);
    setLoadError(null);
    setProblem('');
    setTyping('');
    if (draft) return undefined;
    const initial = location.state?.initial;
    if (initial?.ticket?.id === id) {
      setConv({ ticket: initial.ticket, messages: initial.messages, staff: initial.staff });
    }
    let live = true;
    getSupportTicket(token, id)
      .then(
        (out) =>
          live &&
          // What was fetched is the truth (also for the status); messages that arrived in the meantime stay.
          setConv((prev) =>
            prev && prev.ticket.id === id
              ? merge(prev, out)
              : { ticket: out.ticket, messages: out.messages, staff: out.staff }
          )
      )
      .catch((err) => {
        if (!live) return;
        // Only a 404 means "not here". A busy server (429, 503, 500) or a dropped connection is "try again".
        if (err instanceof ApiError && err.status === 404) setGone(true);
        else setLoadError(err);
      });
    return () => {
      live = false;
    };
    // location.state is only the hand-over from the draft; the conversation is reloaded when the address changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, id, draft, reloadTick]);

  // What came after the last message we know: after a push, when the stream opens, and on every poll.
  const fetchNew = useCallback(async () => {
    if (draft) return;
    // A push that comes before the first load has landed would be merged into nothing: ask again once it has.
    if (!loaded.current) {
      catchUp.current = true;
      return;
    }
    if (busy.current) {
      again.current = true;
      return;
    }
    busy.current = true;
    try {
      do {
        again.current = false;
        const out = await getSupportMessages(token, id, lastId.current);
        setConv((prev) => (prev ? merge(prev, out) : prev));
      } while (again.current);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setGone(true);
    } finally {
      busy.current = false;
    }
  }, [token, id, draft]);

  useEffect(() => {
    loaded.current = Boolean(conv);
    lastId.current = conv?.messages.reduce((m, x) => Math.max(m, x.id), 0) ?? 0;
    if (conv && catchUp.current) {
      catchUp.current = false;
      fetchNew();
    }
  }, [conv, fetchNew]);

  useEffect(() => {
    if (draft) return undefined;
    return onLive((e) => {
      if (e.type === 'typing') {
        if (e.ticketId !== id) return;
        setTyping(e.name);
        clearTimeout(typingTimer.current);
        typingTimer.current = setTimeout(() => setTyping(''), TYPING_SHOWN_MS);
      } else if (e.type === 'message' || e.type === 'ticket') {
        if (e.ticketId !== id) return;
        if (e.type === 'message') setTyping('');
        fetchNew();
      } else if (e.type === 'open' || e.type === 'poll') {
        fetchNew();
      }
    });
  }, [draft, id, onLive, fetchNew]);

  useEffect(() => () => clearTimeout(typingTimer.current), []);

  // Stay at the bottom when something new arrives (unless the person has scrolled up to read).
  const count = conv?.messages.length ?? 0;
  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [count]);

  // A preview of the chosen picture, freed when it is replaced or removed.
  const [preview, setPreview] = useState(null);
  useEffect(() => {
    if (!file || typeof URL.createObjectURL !== 'function') {
      setPreview(null);
      return undefined;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => {
      URL.revokeObjectURL?.(url);
    };
  }, [file]);

  // The textarea grows with its text, up to a few lines.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight, MAX_BOX_HEIGHT)}px`;
    // scrollHeight leaves the border out, so a border-box field is 2px short of its own content even when
    // empty, and Windows Chrome then draws scroll arrows in it. Scroll only once the text outgrows the cap.
    box.style.overflowY = box.scrollHeight > MAX_BOX_HEIGHT ? 'auto' : 'hidden';
  }, [value]);

  if (draft && !category) return <Navigate to={`/support/${token}`} replace />;
  if (gone) return <Nothing token={token} />;
  if (loadError) {
    return (
      <div className="sup-nothing" role="alert">
        <p className="sup-nothing-title">This conversation could not be opened</p>
        <p className="sup-muted">
          {loadError instanceof ApiError
            ? loadError.message
            : 'The connection dropped. Check your connection and try again.'}
        </p>
        <button type="button" className="sup-btn" onClick={() => setReloadTick((n) => n + 1)}>
          Try again
        </button>
      </div>
    );
  }

  const ticket = conv?.ticket ?? null;
  const solved = ticket?.status === 'closed';
  const length = [...value].length;
  const over = length > limits.messageMaxLength;
  const ready = draft || conv;

  async function onPickFile(e) {
    const chosen = e.target.files?.[0];
    e.target.value = '';
    if (!chosen) return;
    const out = await prepareImage(chosen, { maxBytes: limits.imageMaxBytes });
    if (!out.ok) {
      setProblem(out.error);
      return;
    }
    setProblem('');
    setFile(out.file);
  }

  async function send() {
    if (sending || solved) return;
    const text = value.trim();
    if (!text && !file) return;
    if (over) {
      setProblem(`A message can be at most ${limits.messageMaxLength} characters. This one has ${length}.`);
      return;
    }
    setSending(true);
    setProblem('');
    try {
      if (draft) {
        const out = await startSupportTicket(token, { categoryId, content: text, file });
        refresh();
        navigate(`/support/${token}/t/${out.ticket.id}`, { replace: true, state: { initial: out } });
      } else {
        const out = await sendSupportMessage(token, id, { content: text, file });
        setConv((prev) => (prev ? merge(prev, out) : prev));
        refresh();
      }
      setValue('');
      setFile(null);
    } catch (err) {
      setProblem(sendProblem(err, { hadImage: Boolean(file) }));
      // The conversation was solved or is gone in the meantime: the page shows what is true now.
      if (err instanceof ApiError && err.status === 404) setGone(true);
      else if (err instanceof ApiError && err.status === 409 && !draft) fetchNew();
    } finally {
      setSending(false);
    }
  }

  function onKeyDown(e) {
    // Enter sends, Shift+Enter is a new line; Enter that picks a word in an input method is not a send.
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing) {
      e.preventDefault();
      send();
    }
  }

  function onChange(e) {
    setValue(e.target.value);
    const now = Date.now();
    if (!draft && !solved && e.target.value && now - typedAt.current >= TYPING_EVERY_MS) {
      typedAt.current = now;
      sendSupportTyping(token, id).catch(() => {});
    }
  }

  const messages = conv?.messages ?? [];
  const lastMessage = messages.at(-1);
  const placeholder = draft
    ? category.prompt || `Message ${overview.guild.name} staff`
    : `Message ${overview.guild.name} staff`;
  const staff = conv?.staff ?? [];

  return (
    <div className="sup-chat">
      <aside className="sup-side" aria-label="Your tickets">
        {limits.openNow >= limits.maxOpenPerMember ? (
          // Not a link that only looks switched off: a disabled button cannot be followed, not even with the keyboard.
          <button
            type="button"
            className="sup-btn sup-new"
            disabled
            title="You have as many open conversations as are allowed. Write in one of them, or wait until staff solve one."
          >
            New ticket
          </button>
        ) : (
          <Link className="sup-btn sup-new" to={`/support/${token}`}>
            New ticket
          </Link>
        )}
        <h2 className="sup-h2">Your tickets</h2>
        <TicketList tickets={overview.tickets} token={token} current={id} />
      </aside>

      <section className="sup-conv" aria-label="Conversation">
        <div className="sup-conv-head">
          <Link className="sup-back" to={`/support/${token}`}>
            <span aria-hidden="true">←</span> Your tickets
          </Link>
          <div className="sup-head-people">
            {staff.length ? (
              <span className="sup-stack" aria-hidden="true">
                {staff.slice(0, 3).map((s, i) => (
                  <Avatar key={`${i}-${s.name}-${s.avatar ?? ''}`} src={s.avatar} name={s.name} size={34} />
                ))}
              </span>
            ) : draft ? (
              <CategoryEmoji emoji={category.emoji} />
            ) : (
              <Avatar src={overview.guild.icon} name={overview.guild.name} size={34} square />
            )}
            <div className="sup-head-text">
              <h1 className="sup-h1 sup-h1-small">{overview.guild.name} staff</h1>
              <p className="sup-muted sup-head-sub">
                {draft ? category.name : `${ticket?.categoryLabel || 'Conversation'} · #${id}`}
                {staff.length && staff.every((s) => s.name !== 'Staff') ? (
                  <> · {staff.map((s) => s.name).join(', ')}</>
                ) : null}
              </p>
            </div>
          </div>
          {ticket ? (
            <span className={`sup-badge sup-badge-${ticket.state}`}>
              {STATE_LABEL[ticket.state] ?? ticket.state}
            </span>
          ) : null}
        </div>

        {live === 'poll' ? (
          <p className="sup-muted sup-live-note">
            Live updates are off. New messages show up every few seconds.
          </p>
        ) : null}

        <div
          className="sup-log"
          role="log"
          aria-live="polite"
          aria-relevant="additions"
          aria-label="Messages"
        >
          {!ready ? (
            <p className="sup-muted" role="status">
              Loading…
            </p>
          ) : draft ? (
            <p className="sup-muted sup-draft-note">
              {category.description ||
                'Write your first message below. The staff are told as soon as you send it.'}
            </p>
          ) : (
            messages.map((m, i) => {
              const newDay = i === 0 || dayText(messages[i - 1].createdAt) !== dayText(m.createdAt);
              const delivered =
                m.kind === 'me' && lastMessage && (m.id === lastMessage.id || lastMessage.kind === 'system');
              return (
                <div key={m.id} className="sup-item">
                  {newDay ? (
                    <div className="sup-day">
                      <span>{dayText(m.createdAt)}</span>
                    </div>
                  ) : null}
                  <ChatBubble
                    message={m}
                    showName={showNameFor(messages, i)}
                    delivered={Boolean(delivered)}
                  />
                </div>
              );
            })
          )}
          <div ref={endRef} />
        </div>

        <p className="sup-typing sup-muted" aria-live="polite">
          {typing ? `${typing} is typing` : ''}
        </p>

        {solved ? (
          <div className="sup-closed" role="status">
            <p>This conversation is solved, so it is read-only.</p>
            <Link className="sup-btn" to={`/support/${token}`}>
              Start a new conversation
            </Link>
          </div>
        ) : (
          <form
            className="sup-compose"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            {problem ? (
              <p className="sup-error" role="alert">
                {problem}
              </p>
            ) : null}
            {file ? (
              <div className="sup-attached">
                {preview ? <img src={preview} alt="The picture you are about to send" /> : null}
                <span className="sup-muted">{file.name}</span>
                <button type="button" className="sup-btn sup-btn-ghost" onClick={() => setFile(null)}>
                  Remove picture
                </button>
              </div>
            ) : null}
            <div className="sup-compose-row">
              <input
                ref={fileRef}
                className="sup-sr"
                type="file"
                accept={IMAGE_ACCEPT}
                onChange={onPickFile}
                aria-label="Choose a picture"
                tabIndex={-1}
              />
              <button
                type="button"
                className="sup-icon-btn"
                aria-label="Add a picture"
                onClick={() => fileRef.current?.click()}
              >
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="3" y="3" width="18" height="18" rx="3" />
                  <circle cx="8.5" cy="8.5" r="1.5" />
                  <path d="M21 15l-5-5L5 21" />
                </svg>
              </button>
              <label className="sup-compose-field">
                <span className="sup-sr">Message</span>
                <textarea
                  ref={boxRef}
                  rows={1}
                  value={value}
                  placeholder={placeholder}
                  onChange={onChange}
                  onKeyDown={onKeyDown}
                  aria-describedby="sup-count"
                  aria-invalid={over || undefined}
                />
              </label>
              <button
                type="submit"
                className="sup-send"
                aria-label="Send"
                disabled={sending || (!value.trim() && !file)}
              >
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 19V5" />
                  <path d="M5 12l7-7 7 7" />
                </svg>
              </button>
            </div>
            <p id="sup-count" className={`sup-muted sup-count${over ? ' sup-count-over' : ''}`}>
              {length > limits.messageMaxLength * 0.8
                ? `${length} of ${limits.messageMaxLength} characters`
                : 'Enter sends, Shift+Enter starts a new line.'}
            </p>
          </form>
        )}
      </section>
    </div>
  );
}
