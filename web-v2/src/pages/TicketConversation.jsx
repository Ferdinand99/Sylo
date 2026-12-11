import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useOutletContext, useParams } from 'react-router-dom';
import '../styles/wp4-inbox.css';
import {
  ApiError,
  addTicketNote,
  assignTicket,
  getTicket,
  pollTicket,
  replyToTicket,
  sendTicketTyping,
  setTicketCategory,
  setTicketStatus,
  ticketTranscriptUrl,
} from '../api.js';
import { IMAGE_ACCEPT, prepareImage } from '../supportImage.js';
import { notify } from '../notify.js';
import LoadError from '../components/LoadError.jsx';
import Badge from '../components/Badge.jsx';
import Time from '../components/Time.jsx';
import OverflowMenu from '../components/OverflowMenu.jsx';
import SavedReplies from '../components/SavedReplies.jsx';
import { confirmDialog } from '../components/ConfirmDialog.jsx';
import { copyText } from '../components/CopyButton.jsx';
import { dayText, timeText } from '../components/ChatBubble.jsx';
import { AccessLock, NeedsInbox, needsInbox } from '../access.jsx';
import { useOverview } from '../OverviewContext.jsx';
import { InboxAvatar } from './TicketsInbox.jsx';

// One conversation of the inbox: the messages (the member's on the left, staff's on the right, internal notes in yellow
// across the whole width), the writing area (reply, internal note, saved replies) and, beside it, the member, who has
// the ticket, its status and topic.
//
// Two staff at once: a reply carries the id of the last message this page has seen. When somebody else answered since,
// the server refuses (409) with the new messages; they are shown, the text stays in the box, and a banner offers
// "Send anyway". Assigning is the same kind of check (who the page believes has the ticket), and a lost assignment says
// who has it now. Status and topic are the last write.

const STICK_PX = 80;
const TYPING_EVERY_MS = 3000;
const TYPING_SHOWN_MS = 6000;
const isHttp = (u) => /^https?:\/\//i.test(u);
const STATE_LABEL = { open: 'Open', waiting: 'Waiting on member', solved: 'Solved' };
const STATE_TONE = { open: 'warning', waiting: 'neutral', solved: 'success' };

/** Add what came in to a list of things with ids, once each, oldest first. */
export function mergeById(list, incoming = []) {
  if (!incoming.length) return list;
  const byId = new Map(list.map((x) => [x.id, x]));
  for (const x of incoming) byId.set(x.id, x);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

/** The picture of a message: a link to the full size, and a sentence in its place when the file is gone. */
function Picture({ file, who }) {
  const [gone, setGone] = useState(false);
  if (gone) return <p className="v2-field-hint">Image no longer available</p>;
  return (
    <a className="inb-picture" href={file.url} target="_blank" rel="noopener noreferrer">
      <img
        src={file.url}
        alt={`Image sent by ${who}`}
        width={file.width || undefined}
        height={file.height || undefined}
        loading="lazy"
        onError={() => setGone(true)}
      />
    </a>
  );
}

function Message({ m, memberName, memberId, memberAvatar }) {
  if (m.kind === 'system') {
    return (
      <div className="inb-system">
        <span>{m.content}</span>
      </div>
    );
  }
  const staff = m.kind === 'staff';
  const who = staff ? (m.author ?? 'Staff') : memberName;
  return (
    <div className={`inb-msg ${staff ? 'is-staff' : 'is-member'}`}>
      {staff ? null : <InboxAvatar id={memberId} name={memberName} src={memberAvatar} size={30} />}
      <div className="inb-msg-col">
        <span className="inb-msg-who">
          {who}
          <span className="inb-sr">{staff ? ' (staff) says' : ' says'}</span>
        </span>
        {m.content ? <p className="inb-bubble">{m.content}</p> : null}
        {(m.files ?? []).map((f) => (
          <Picture key={f.id} file={f} who={who} />
        ))}
        {(m.attachments ?? []).filter(isHttp).map((url) => (
          <a key={url} className="v2-bubble-att" href={url} target="_blank" rel="noopener noreferrer">
            attachment
          </a>
        ))}
        <span className="inb-msg-meta">
          <time dateTime={new Date(m.at).toISOString()}>{timeText(m.at)}</time>
          {staff && m.delivered === false ? <span> · not delivered</span> : null}
        </span>
      </div>
    </div>
  );
}

function Note({ n }) {
  return (
    <div className="inb-note">
      <p className="inb-note-head">
        <span aria-hidden="true">🔒</span> Internal note · {n.author} · only staff can see this
      </p>
      <p className="inb-note-body">{n.content}</p>
      <span className="inb-msg-meta">
        <time dateTime={new Date(n.at).toISOString()}>{timeText(n.at)}</time>
      </span>
    </div>
  );
}

/** Messages and notes in the order they happened, with a divider above the first of each day. */
function Timeline({ messages, notes, memberName, memberId, memberAvatar }) {
  const items = useMemo(() => {
    const all = [
      ...messages.map((m) => ({ type: 'm', at: m.at, id: m.id, m })),
      ...notes.map((n) => ({ type: 'n', at: n.at, id: n.id, n })),
    ];
    // A note and a message with the same time keep the message first.
    return all.sort((a, b) => a.at - b.at || (a.type === b.type ? a.id - b.id : a.type === 'm' ? -1 : 1));
  }, [messages, notes]);
  let lastDay = '';
  return items.map((it) => {
    const day = dayText(it.at);
    const divider = day !== lastDay ? <div className="inb-day">{day}</div> : null;
    lastDay = day;
    return (
      <div key={`${it.type}${it.id}`}>
        {divider}
        {it.type === 'm' ? (
          <Message m={it.m} memberName={memberName} memberId={memberId} memberAvatar={memberAvatar} />
        ) : (
          <Note n={it.n} />
        )}
      </div>
    );
  });
}

export default function TicketConversation() {
  const { guildId, ticketId } = useParams();
  const inbox = useOutletContext() ?? {};
  const { onLive, refreshList, me } = inbox;
  const overview = useOverview();
  const id = Number(ticketId);
  const [conv, setConv] = useState(null);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState('reply');
  const [reply, setReply] = useState('');
  const [note, setNote] = useState('');
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [conflict, setConflict] = useState(null);
  const [assignProblem, setAssignProblem] = useState('');
  const [typing, setTyping] = useState('');
  const [unseen, setUnseen] = useState(false);
  // Where the details do not fit beside the conversation (a narrow window), they open over it from the header.
  const [sideOpen, setSideOpen] = useState(false);
  const sideToggleRef = useRef(null);
  const chatRef = useRef(null);
  const boxRef = useRef(null);
  const fileRef = useRef(null);
  const lastMessage = useRef(0);
  const lastNote = useRef(0);
  const loaded = useRef(false);
  const catchUp = useRef(false);
  const polling = useRef(false);
  const again = useRef(false);
  const typedAt = useRef(0);
  const typingTimer = useRef(null);
  const atBottom = useRef(true);
  const tabBase = useId();

  // Load the conversation.
  useEffect(() => {
    let live = true;
    setConv(null);
    setError(null);
    setProblem('');
    setConflict(null);
    setAssignProblem('');
    setTyping('');
    atBottom.current = true;
    getTicket(guildId, id)
      .then((data) => live && setConv(data))
      .catch((err) => live && setError(err));
    return () => {
      live = false;
    };
  }, [guildId, id]);

  useEffect(() => {
    loaded.current = Boolean(conv);
    lastMessage.current = conv?.messages.reduce((m, x) => Math.max(m, x.id), 0) ?? 0;
    lastNote.current = conv?.notes.reduce((m, x) => Math.max(m, x.id), 0) ?? 0;
  }, [conv]);

  // What came after the last message and note this page has: after a push, when the stream opens, and on each poll.
  const fetchNew = useCallback(async () => {
    // A push that comes before the first load has landed would be merged into nothing: ask again once it has.
    if (!loaded.current) {
      catchUp.current = true;
      return;
    }
    if (polling.current) {
      again.current = true;
      return;
    }
    polling.current = true;
    try {
      do {
        again.current = false;
        const out = await pollTicket(guildId, id, lastMessage.current, lastNote.current);
        setConv((prev) =>
          prev
            ? {
                ...prev,
                ticket: out.ticket ?? prev.ticket,
                messages: mergeById(prev.messages, out.messages),
                notes: mergeById(prev.notes, out.notes),
              }
            : prev
        );
        // The refs follow the state only after the render: the next round of this loop needs them now.
        for (const m of out.messages ?? []) lastMessage.current = Math.max(lastMessage.current, m.id);
        for (const n of out.notes ?? []) lastNote.current = Math.max(lastNote.current, n.id);
      } while (again.current);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setError(err);
    } finally {
      polling.current = false;
    }
  }, [guildId, id]);

  useEffect(() => {
    if (conv && catchUp.current) {
      catchUp.current = false;
      fetchNew();
    }
  }, [conv, fetchNew]);

  // The live stream of the inbox (it belongs to the list beside this page): what concerns this ticket.
  useEffect(() => {
    if (!onLive) return undefined;
    return onLive((e) => {
      if (e.type === 'typing') {
        if (e.ticketId !== id) return;
        if (e.side === 'staff' && me?.id && e.staffId === me.id) return; // that is you (by id: a colleague may share your name)
        setTyping(e.name);
        clearTimeout(typingTimer.current);
        typingTimer.current = setTimeout(() => setTyping(''), TYPING_SHOWN_MS);
      } else if (e.type === 'message' || e.type === 'ticket' || e.type === 'note') {
        if (e.ticketId !== id) return;
        if (e.type === 'message') setTyping('');
        fetchNew();
      } else if (e.type === 'open' || e.type === 'poll') {
        fetchNew();
      }
    });
  }, [onLive, id, me, fetchNew]);
  useEffect(() => () => clearTimeout(typingTimer.current), []);

  // Stay at the bottom when something new arrives, unless the reader has scrolled up.
  const count = (conv?.messages.length ?? 0) + (conv?.notes.length ?? 0);
  useEffect(() => {
    const el = chatRef.current;
    if (!el || !count) return;
    if (atBottom.current) {
      el.scrollTop = el.scrollHeight;
      setUnseen(false);
    } else {
      setUnseen(true);
    }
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

  if (needsInbox(error)) return <NeedsInbox what="tickets" />;
  if (error) return <LoadError error={error} what="this ticket" />;
  if (!conv) return <p className="v2-state">Loading…</p>;

  const { ticket, member, limits } = conv;
  const web = ticket.source === 'web';
  const solved = ticket.status === 'closed';
  const replyMax = web ? limits.webMessageMaxLength : limits.dmMessageMaxLength;
  const replyLength = [...reply].length;
  const overReply = replyLength > replyMax;
  const noteLength = [...note].length;
  const overNote = noteLength > limits.noteMaxLength;
  const activeTab = solved ? 'note' : tab;
  const memberName = member?.name || ticket.user;
  const assignable =
    conv.assignable.some((p) => p.id === ticket.assignee?.id) || !ticket.assignee
      ? conv.assignable
      : [...conv.assignable, ticket.assignee];

  const applyTicket = (next) => {
    setConv((prev) => (prev ? { ...prev, ticket: next } : prev));
    refreshList?.();
    // The count beside Tickets in the sidebar changes with a ticket that is solved, reopened or handed over.
    overview?.reload?.();
  };

  function onChatScroll() {
    const el = chatRef.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
    if (atBottom.current && unseen) setUnseen(false);
  }
  function jumpToLatest() {
    const el = chatRef.current;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: reduce ? 'auto' : 'smooth' });
    setUnseen(false);
  }

  function closeSide() {
    setSideOpen(false);
    sideToggleRef.current?.focus();
  }

  function insertReply(body) {
    setReply((prev) => (prev.trim() ? `${prev.replace(/\s+$/, '')}\n${body}` : body));
    setTab('reply');
    setTimeout(() => boxRef.current?.focus(), 0);
  }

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

  async function sendReply({ force = false } = {}) {
    const text = reply.trim();
    if (busy || (!text && !file)) return;
    if (overReply) {
      setProblem(`A reply can be at most ${replyMax} characters. This one has ${replyLength}.`);
      return;
    }
    setBusy(true);
    setProblem('');
    try {
      const out = await replyToTicket(guildId, id, {
        content: text,
        file,
        seenUpTo: lastMessage.current,
        force,
      });
      setReply('');
      setFile(null);
      setConflict(null);
      atBottom.current = true;
      if (out.delivered === false) {
        notify('Saved, but the member could not be sent a DM (DMs closed or the bot is blocked).');
      }
      await fetchNew();
      refreshList?.();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.messages) {
        // Somebody else answered first. Their messages are shown; what was typed stays in the box.
        setConv((prev) => (prev ? { ...prev, messages: mergeById(prev.messages, err.messages) } : prev));
        for (const m of err.messages) lastMessage.current = Math.max(lastMessage.current, m.id);
        const names = [
          ...new Set(err.messages.filter((m) => m.kind === 'staff').map((m) => m.author || 'Staff')),
        ];
        setConflict({ names: names.length ? names : ['Someone from staff'] });
      } else {
        setProblem(
          err instanceof ApiError
            ? err.message
            : 'Your reply may not have been sent because the connection dropped. Check your connection and try again.'
        );
        if (err instanceof ApiError && err.status === 409) fetchNew();
      }
    } finally {
      setBusy(false);
    }
  }

  async function sendNote() {
    const text = note.trim();
    if (busy || !text) return;
    if (overNote) {
      setProblem(`A note can be at most ${limits.noteMaxLength} characters. This one has ${noteLength}.`);
      return;
    }
    setBusy(true);
    setProblem('');
    try {
      const out = await addTicketNote(guildId, id, text);
      setNote('');
      atBottom.current = true;
      setConv((prev) => (prev && out.note ? { ...prev, notes: mergeById(prev.notes, [out.note]) } : prev));
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'The note may not have been saved. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function changeAssignee(value) {
    const next = value || null;
    setAssignProblem('');
    try {
      const out = await assignTicket(guildId, id, {
        assigneeId: next,
        expected: ticket.assignee?.id ?? null,
      });
      applyTicket(out.ticket);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && 'current' in err) {
        // Somebody else changed it first: show who has it now, and do not touch anything.
        const current = err.current ?? null;
        setConv((prev) => (prev ? { ...prev, ticket: { ...prev.ticket, assignee: current } } : prev));
        setAssignProblem(
          current
            ? `${current.name} has this ticket now (they took it first). Assign it again if you want it.`
            : 'Somebody handed this ticket back first. It has no assignee now.'
        );
        refreshList?.();
      } else {
        setAssignProblem(err.message || 'Could not change who has this ticket.');
      }
    }
  }

  async function changeStatus(status) {
    if (status === 'solved') return solve();
    try {
      const out = await setTicketStatus(guildId, id, status);
      applyTicket(out.ticket);
      if (!solved) return;
      await fetchNew();
    } catch (err) {
      notify(err.message);
    }
    return undefined;
  }

  async function solve() {
    const text = reply.trim();
    // The same limit as a reply on this kind of ticket, checked before anything is asked or closed.
    if (overReply) {
      setProblem(`A closing message can be at most ${replyMax} characters. This one has ${replyLength}.`);
      return;
    }
    const ok = await confirmDialog({
      title: `Mark ticket #${ticket.id} as solved?`,
      body: text
        ? 'What you wrote is sent to the member as the final reply.'
        : web
          ? 'The member sees the conversation as solved and can start a new one.'
          : 'The member gets the default closing notice.',
      confirmLabel: 'Mark as solved',
      tone: 'default',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const out = await setTicketStatus(guildId, id, 'solved', text);
      setReply('');
      applyTicket(out.ticket);
      await fetchNew();
      notify('Ticket solved.', 'info');
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function changeCategory(categoryId) {
    try {
      const out = await setTicketCategory(guildId, id, categoryId);
      applyTicket(out.ticket);
    } catch (err) {
      notify(err.message);
    }
  }

  function onReplyChange(e) {
    setReply(e.target.value);
    const now = Date.now();
    if (!solved && e.target.value && now - typedAt.current >= TYPING_EVERY_MS) {
      typedAt.current = now;
      sendTicketTyping(guildId, id).catch(() => {});
    }
  }
  function onReplyKey(e) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent?.isComposing) {
      e.preventDefault();
      sendReply();
    }
  }

  async function copyUserId() {
    const ok = await copyText(ticket.userId);
    notify(ok ? 'User ID copied.' : 'Could not copy the user ID.', ok ? 'info' : 'error');
  }

  const stateLabel = STATE_LABEL[ticket.state] ?? ticket.state;
  const tabs = solved
    ? [['note', 'Internal note']]
    : [
        ['reply', 'Reply'],
        ['note', 'Internal note'],
        ['saved', 'Saved replies'],
      ];

  return (
    <div className={`inb-conv${sideOpen ? ' is-side-open' : ''}`}>
      <section className="inb-chat" aria-label={`Ticket #${ticket.id}`}>
        <div className="inb-head">
          <Link className="inb-back" to={`/guilds/${guildId}/tickets`}>
            <span aria-hidden="true">←</span> Tickets
          </Link>
          <InboxAvatar id={ticket.userId} name={memberName} src={member?.avatar} />
          <div className="inb-head-text">
            <h2 className="inb-title v2-break">
              {memberName}
              <Badge tone={STATE_TONE[ticket.state] ?? 'neutral'} className="wp4-ticket-title-badge">
                {stateLabel}
              </Badge>
            </h2>
            <p className="v2-field-hint inb-sub">
              {ticket.category ? `${ticket.category.label} · ` : ''}#{ticket.id} · {web ? 'Web' : 'DM'} ·
              opened <Time value={ticket.openedAt} relative fallback={ticket.openedAgo} /> ·{' '}
              <a href={ticketTranscriptUrl(guildId, ticket.id)} download>
                Download transcript
              </a>
            </p>
          </div>
          <span className="inb-head-actions">
            {solved ? null : (
              <AccessLock need="inbox">
                <button type="button" className="v2-btn-ghost" disabled={busy} onClick={solve}>
                  Mark solved
                </button>
              </AccessLock>
            )}
            <button
              ref={sideToggleRef}
              type="button"
              className="v2-btn-ghost inb-details-toggle"
              aria-expanded={sideOpen}
              aria-controls={`${tabBase}-details`}
              onClick={() => setSideOpen((open) => !open)}
            >
              Details
            </button>
            <OverflowMenu
              label={`More actions for ticket #${ticket.id}`}
              items={[{ label: 'Copy user ID', onClick: copyUserId }]}
            />
          </span>
        </div>

        <div className="inb-log-wrap">
          <div
            className="inb-log"
            ref={chatRef}
            onScroll={onChatScroll}
            role="log"
            aria-live="polite"
            aria-relevant="additions"
            aria-label="Conversation"
            tabIndex={0}
          >
            <Timeline
              messages={conv.messages}
              notes={conv.notes}
              memberName={memberName}
              memberId={ticket.userId}
              memberAvatar={member?.avatar}
            />
          </div>
          {unseen ? (
            <button type="button" className="v2-chat-jump" onClick={jumpToLatest}>
              New messages ↓
            </button>
          ) : null}
        </div>
        <p className="inb-typing" role="status">
          {typing ? `${typing} is typing…` : ''}
        </p>

        {conflict ? (
          <div className="inb-conflict" role="alert">
            <p>
              <strong>{conflict.names.join(' and ')}</strong> replied while you were writing. Their answer is
              above. Your text is still in the box.
            </p>
            <div className="v2-field-row v2-wrap-row">
              <button
                type="button"
                className="v2-btn-primary"
                disabled={busy}
                onClick={() => sendReply({ force: true })}
              >
                Send anyway
              </button>
              <button type="button" className="v2-btn-ghost" onClick={() => setConflict(null)}>
                Edit my reply
              </button>
            </div>
          </div>
        ) : null}

        <AccessLock need="inbox">
          <div className="inb-composer">
            <div className="inb-tabs" role="tablist" aria-label="Write">
              {tabs.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  id={`${tabBase}-${key}`}
                  aria-selected={activeTab === key}
                  aria-controls={`${tabBase}-panel`}
                  className={`inb-tab${key === 'note' ? ' is-note' : ''}${activeTab === key ? ' is-on' : ''}`}
                  onClick={() => setTab(key)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div role="tabpanel" id={`${tabBase}-panel`} aria-labelledby={`${tabBase}-${activeTab}`}>
              {activeTab === 'reply' ? (
                <div className="inb-write">
                  <label className="inb-sr" htmlFor={`${tabBase}-reply-box`}>
                    {`Reply to ${memberName}`}
                  </label>
                  <textarea
                    id={`${tabBase}-reply-box`}
                    ref={boxRef}
                    rows={3}
                    placeholder={`Reply to ${memberName}`}
                    value={reply}
                    onChange={onReplyChange}
                    onKeyDown={onReplyKey}
                    aria-describedby={`${tabBase}-hint`}
                    aria-invalid={overReply || undefined}
                  />
                  {preview ? (
                    <div className="inb-preview">
                      <img src={preview} alt="The picture you are about to send" />
                      <button type="button" className="v2-btn-ghost inb-small" onClick={() => setFile(null)}>
                        Remove picture
                      </button>
                    </div>
                  ) : null}
                  <div className="v2-field-row v2-wrap-row">
                    <button
                      type="button"
                      className="v2-btn-primary"
                      disabled={busy || (!reply.trim() && !file)}
                      onClick={() => sendReply()}
                    >
                      Send reply
                    </button>
                    {web ? (
                      <>
                        <input
                          ref={fileRef}
                          type="file"
                          accept={IMAGE_ACCEPT}
                          className="inb-file"
                          tabIndex={-1}
                          aria-hidden="true"
                          onChange={onPickFile}
                        />
                        <button
                          type="button"
                          className="v2-btn-ghost"
                          onClick={() => fileRef.current?.click()}
                        >
                          Add a picture
                        </button>
                      </>
                    ) : null}
                    {replyLength > replyMax * 0.8 ? (
                      <span className={`inb-count${overReply ? ' is-over' : ''}`}>
                        {replyLength} / {replyMax}
                      </span>
                    ) : null}
                  </div>
                  <p className="v2-field-hint" id={`${tabBase}-hint`}>
                    Ctrl+Enter (⌘+Enter on a Mac) sends.{' '}
                    {web
                      ? 'The member sees your reply on their page.'
                      : 'The member gets your reply as a DM from the bot.'}
                  </p>
                </div>
              ) : activeTab === 'note' ? (
                <div className="inb-write">
                  <label htmlFor={`${tabBase}-note-box`}>Internal note · only staff can see this</label>
                  <textarea
                    id={`${tabBase}-note-box`}
                    rows={3}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    aria-invalid={overNote || undefined}
                  />
                  <div className="v2-field-row v2-wrap-row">
                    <button
                      type="button"
                      className="v2-btn-primary"
                      disabled={busy || !note.trim()}
                      onClick={sendNote}
                    >
                      Add note
                    </button>
                    {noteLength > limits.noteMaxLength * 0.8 ? (
                      <span className={`inb-count${overNote ? ' is-over' : ''}`}>
                        {noteLength} / {limits.noteMaxLength}
                      </span>
                    ) : null}
                  </div>
                </div>
              ) : (
                <SavedReplies guildId={guildId} limits={limits} onInsert={insertReply} />
              )}
            </div>
            {problem ? (
              <p className="inb-problem" role="alert">
                {problem}
              </p>
            ) : null}
          </div>
        </AccessLock>
        {solved ? (
          <p className="v2-field-hint">
            This ticket is solved.{' '}
            {web ? (
              <AccessLock need="inbox">
                <button type="button" className="v2-btn-ghost" onClick={() => changeStatus('open')}>
                  Open it again
                </button>
              </AccessLock>
            ) : (
              'A closed DM ticket stays closed: the member opens a new one by sending the bot a DM.'
            )}
          </p>
        ) : null}
      </section>

      <aside
        id={`${tabBase}-details`}
        className="inb-side"
        aria-label="Ticket details"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && sideOpen) closeSide();
        }}
      >
        <button type="button" className="v2-btn-ghost inb-small inb-side-close" onClick={closeSide}>
          Close details
        </button>
        <div className="inb-card">
          <InboxAvatar id={ticket.userId} name={memberName} src={member?.avatar} size={56} />
          <p className="inb-card-name v2-break">{memberName}</p>
          <p className="v2-field-hint">
            {member?.since ? (
              <>
                Member since <Time value={member.since} />
                {' · '}
              </>
            ) : null}
            {member?.earlierTickets ?? 0} earlier {member?.earlierTickets === 1 ? 'ticket' : 'tickets'}
          </p>
        </div>
        <AccessLock need="inbox">
          <div className="v2-field">
            <label htmlFor={`${tabBase}-assignee`}>Assigned to</label>
            <select
              id={`${tabBase}-assignee`}
              value={ticket.assignee?.id ?? ''}
              onChange={(e) => changeAssignee(e.target.value)}
            >
              <option value="">Unassigned</option>
              {assignable.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.id === me?.id ? ' (you)' : ''}
                </option>
              ))}
            </select>
            {assignProblem ? (
              <p className="inb-problem" role="alert">
                {assignProblem}
              </p>
            ) : null}
          </div>
          <div className="v2-field">
            <label htmlFor={`${tabBase}-status`}>Status</label>
            <select
              id={`${tabBase}-status`}
              value={ticket.state}
              onChange={(e) => changeStatus(e.target.value)}
              disabled={busy || (solved && !web)}
            >
              <option value="open">Open</option>
              <option value="waiting">Waiting on member</option>
              <option value="solved">Solved</option>
            </select>
          </div>
          {web && conv.categories.length ? (
            <div className="v2-field">
              <label htmlFor={`${tabBase}-topic`}>Topic</label>
              <select
                id={`${tabBase}-topic`}
                value={ticket.category?.id ?? ''}
                onChange={(e) => changeCategory(e.target.value)}
              >
                {ticket.category && !conv.categories.some((c) => c.id === ticket.category.id) ? (
                  <option value={ticket.category.id}>{ticket.category.label}</option>
                ) : null}
                {conv.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.emoji ? `${c.emoji} ` : ''}
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          {solved ? null : (
            <div className="inb-quick">
              <h3 className="inb-side-title">Saved replies</h3>
              <SavedReplies guildId={guildId} limits={limits} onInsert={insertReply} compact />
            </div>
          )}
        </AccessLock>
      </aside>
    </div>
  );
}
