import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Outlet, useOutletContext, useParams } from 'react-router-dom';
import '../styles/wp4-inbox.css';
import { getTickets, ticketStreamUrl } from '../api.js';
import { openSupportStream } from '../supportStream.js';
import LoadError from '../components/LoadError.jsx';
import Reveal from '../components/Reveal.jsx';
import Time from '../components/Time.jsx';
import { formatCount } from '../util.js';
import { NeedsInbox, useAccess } from '../access.jsx';

// The inbox: DM tickets and web tickets in ONE list on the left and the conversation on the right (a nested route), and
// on a phone one of the two at a time. It keeps the page's ONE live stream (a browser allows six connections per
// origin) and tells the conversation about it; the list is read again when something moved, and when the stream falls
// back to polling, at the pace the dashboard always had.

const VIEWS = [
  ['mine', 'Mine'],
  ['unassigned', 'Unassigned'],
  ['all', 'All'],
];
const STATUSES = [
  ['', 'All'],
  ['open', 'Open'],
  ['waiting', 'Waiting on member'],
  ['solved', 'Solved'],
];
const STATE_WORD = { waiting: 'Waiting on member', solved: 'Solved' };
const SEARCH_DEBOUNCE_MS = 300;
const REFRESH_DEBOUNCE_MS = 400;

/** What the inbox gives the conversation beside it (useInbox). */
export const useInbox = () => useOutletContext();

/** A round avatar with initials; the colour comes from the id, so a person keeps theirs. */
export function InboxAvatar({ id, name, src = null, size = 36 }) {
  const [broken, setBroken] = useState(false);
  const text = String(name ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0])
    .join('')
    .toUpperCase();
  let hash = 0;
  for (const c of String(id ?? name ?? '')) hash = (hash * 31 + c.codePointAt(0)) % 360;
  return (
    <span
      className="inb-avatar"
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.38),
        background: `hsl(${hash} 50% 36%)`,
      }}
      aria-hidden="true"
    >
      <span>{text || '?'}</span>
      {src && !broken ? <img src={src} alt="" onError={() => setBroken(true)} /> : null}
    </span>
  );
}

function TicketRow({ ticket, guildId, selected }) {
  const staffLast = ticket.previewKind === 'staff';
  const text = ticket.preview
    ? `${staffLast ? 'You: ' : ''}${ticket.preview}`
    : ticket.preview === ''
      ? 'Image'
      : null;
  const kind = ticket.source === 'web' ? 'Web' : 'DM';
  const meta = [`#${ticket.id}`, ticket.assignee ? ticket.assignee.name : null, STATE_WORD[ticket.state]]
    .filter(Boolean)
    .join(' · ');
  return (
    <li>
      <Link
        className={`inb-row${ticket.unread ? ' is-unread' : ''}${selected ? ' is-selected' : ''}`}
        to={`/guilds/${guildId}/tickets/${ticket.id}`}
        aria-current={selected ? 'page' : undefined}
      >
        <InboxAvatar id={ticket.userId} name={ticket.user} src={ticket.avatar} />
        <span className="inb-row-body">
          <span className="inb-row-top">
            <span className="inb-row-name v2-break">{ticket.user}</span>
            <span className="inb-row-when">
              {ticket.category ? <span className="inb-row-cat">{ticket.category.label}</span> : null}
              <Time className="inb-row-time" value={ticket.lastAt} relative fallback={ticket.ago} />
            </span>
          </span>
          {text !== null ? (
            <span className="inb-row-preview" title={text}>
              {text}
            </span>
          ) : null}
          <span className="inb-row-meta">
            <span className={`inb-type is-${ticket.source}`}>{kind}</span>
            {meta}
            {ticket.unread ? <span className="v2-unread-dot" role="img" aria-label="New messages" /> : null}
          </span>
        </span>
      </Link>
    </li>
  );
}

/** The right-hand side when no ticket is chosen. */
export function InboxEmpty() {
  return (
    <div className="inb-empty">
      <p className="inb-empty-title">Choose a ticket</p>
      <p className="v2-field-hint">Pick one from the list to read it and answer.</p>
    </div>
  );
}

export default function TicketsInbox() {
  const { guildId, ticketId } = useParams();
  const canEdit = useAccess().can('edit');
  const [filters, setFilters] = useState({ view: 'all', status: '', category: '', q: '' });
  const [typed, setTyped] = useState('');
  const [state, setState] = useState({ data: null, error: null });
  const [live, setLive] = useState('connecting');
  const seq = useRef(0);
  const listeners = useRef(new Set());
  const refreshTimer = useRef(null);

  // The search box feeds the filter a moment after typing stops, so a request does not leave per keystroke.
  useEffect(() => {
    const t = setTimeout(
      () => setFilters((f) => (f.q === typed.trim() ? f : { ...f, q: typed.trim() })),
      SEARCH_DEBOUNCE_MS
    );
    return () => clearTimeout(t);
  }, [typed]);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const data = await getTickets(guildId, filters);
      if (seq.current === mine) setState({ data, error: null });
    } catch (error) {
      // A network error keeps what is shown: the next event or poll tries again (before anything is shown it is the answer).
      if (seq.current === mine) setState((s) => (error?.status || !s.data ? { data: null, error } : s));
    }
  }, [guildId, filters]);

  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
    load();
  }, [load]);

  // A burst of events (a message and a status change come together) is one fetch.
  const refresh = useCallback(() => {
    clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => loadRef.current(), REFRESH_DEBOUNCE_MS);
  }, []);
  useEffect(() => () => clearTimeout(refreshTimer.current), []);

  const onLive = useCallback((fn) => {
    listeners.current.add(fn);
    return () => listeners.current.delete(fn);
  }, []);

  // The one stream of the page, opened once the first answer has let the person in.
  const hasData = Boolean(state.data);
  useEffect(() => {
    if (!hasData) return undefined;
    const tell = (e) => {
      for (const fn of [...listeners.current]) fn(e);
    };
    return openSupportStream(ticketStreamUrl(guildId), {
      onOpen: () => {
        refresh();
        tell({ type: 'open' });
      },
      onEvent: (event, data) => {
        if (event === 'message' || event === 'ticket' || event === 'note') refresh();
        tell({ type: event, ...data });
      },
      onPoll: () => {
        refresh();
        tell({ type: 'poll' });
      },
      onMode: setLive,
    });
  }, [guildId, hasData, refresh]);

  const { data, error } = state;
  const tickets = useMemo(() => (data ? [...data.open, ...data.closed] : []), [data]);
  const context = useMemo(
    () => ({
      guildId,
      onLive,
      live,
      refreshList: refresh,
      me: data?.me ?? null,
      categories: data?.categories ?? [],
      limits: data?.limits ?? null,
      contentHidden: Boolean(data?.contentHidden),
    }),
    [guildId, onLive, live, refresh, data]
  );

  if (error && !data) return <LoadError error={error} what="the tickets" />;
  if (!data) return <p className="v2-state">Loading…</p>;

  const setFilter = (patch) => setFilters((f) => ({ ...f, ...patch }));
  const filtered = Boolean(filters.status || filters.category || filters.q || filters.view !== 'all');

  return (
    <Reveal>
      <div className="v2-page-head">
        <h1 className="v2-section-title">Tickets</h1>
        {canEdit ? (
          <Link className="v2-row-arrow" to={`/guilds/${guildId}/m/tickets`}>
            Ticket settings →
          </Link>
        ) : null}
      </div>
      {data.contentHidden ? <NeedsInbox what="tickets" list /> : null}

      <div className={`inb${ticketId ? ' has-selected' : ''}`}>
        <section className="inb-list" aria-label="Ticket list">
          <div className="inb-filters">
            <div className="inb-views" role="group" aria-label="Show">
              {VIEWS.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`inb-view${filters.view === id ? ' is-on' : ''}`}
                  aria-pressed={filters.view === id}
                  onClick={() => setFilter({ view: id })}
                >
                  {label} · {formatCount((data.listCounts ?? data.counts)?.[id] ?? 0)}
                </button>
              ))}
            </div>
            <div className="v2-field inb-search">
              <label htmlFor="inbox-search">Search tickets</label>
              <input
                id="inbox-search"
                type="search"
                placeholder="Search tickets"
                value={typed}
                maxLength={100}
                onChange={(e) => setTyped(e.target.value)}
              />
            </div>
            <div className="inb-chips" role="group" aria-label="Status">
              {STATUSES.map(([id, label]) => (
                <button
                  key={id || 'all'}
                  type="button"
                  className={`inb-chip${filters.status === id ? ' is-on' : ''}`}
                  aria-pressed={filters.status === id}
                  onClick={() => setFilter({ status: id })}
                >
                  {label}
                </button>
              ))}
            </div>
            {data.categories.length ? (
              <div className="v2-field inb-topic">
                <label htmlFor="inbox-topic">Topic</label>
                <select
                  id="inbox-topic"
                  value={filters.category}
                  onChange={(e) => setFilter({ category: e.target.value })}
                >
                  <option value="">All topics</option>
                  {data.categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.emoji ? `${c.emoji} ` : ''}
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </div>

          {tickets.length ? (
            <ul className="inb-rows">
              {tickets.map((t) => (
                <TicketRow key={t.id} ticket={t} guildId={guildId} selected={String(t.id) === ticketId} />
              ))}
            </ul>
          ) : (
            <p className="v2-field-hint inb-none">
              {filtered ? 'No tickets match these filters.' : 'No tickets yet.'}
            </p>
          )}
          <p className="v2-field-hint inb-sr" role="status">
            {formatCount(tickets.length)} {tickets.length === 1 ? 'ticket' : 'tickets'} shown
          </p>
        </section>

        <section className="inb-main" aria-label="Conversation">
          <Outlet context={context} />
        </section>
      </div>
    </Reveal>
  );
}
