import { Link } from 'react-router-dom';
import { useSupport } from '../components/SupportShell.jsx';
import { UI_LOCALE } from '../formatTime.js';

const STATE_LABEL = { open: 'Open', waiting: 'Waiting for you', solved: 'Solved' };

/** A category's emoji: a unicode emoji as it is, a custom one (<:name:id>) as a speech bubble. */
export function CategoryEmoji({ emoji }) {
  const text = String(emoji ?? '');
  const shown = /^<a?:\w+:\d+>$/.test(text) || !text ? '💬' : text;
  return (
    <span className="sup-emoji" aria-hidden="true">
      {shown}
    </span>
  );
}

/** "3m ago", "2h ago", "3d ago", or the date for older. */
export function ago(ms, now = Date.now()) {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86_400) return `${Math.floor(s / 86_400)} d ago`;
  return new Date(ms).toLocaleDateString(UI_LOCALE, { day: 'numeric', month: 'short' });
}

/** The list of the member's conversations, as links. `current` marks the open one (the chat page's sidebar). */
export function TicketList({ tickets, token, current = null }) {
  if (!tickets.length) return <p className="sup-muted">You have no conversations yet.</p>;
  return (
    <ul className="sup-tickets">
      {tickets.map((t) => (
        <li key={t.id}>
          <Link
            className={`sup-ticket${current === t.id ? ' sup-ticket-current' : ''}`}
            to={`/support/${token}/t/${t.id}`}
            aria-current={current === t.id ? 'page' : undefined}
          >
            <span className="sup-ticket-main">
              <span className="sup-ticket-title">
                {t.categoryLabel || 'Conversation'} · #{t.id}
              </span>
              <span className="sup-muted sup-ticket-preview">{t.preview}</span>
            </span>
            <span className="sup-ticket-side">
              {t.unread ? <span className="sup-badge sup-badge-new">New reply</span> : null}
              <span className={`sup-badge sup-badge-${t.state}`}>{STATE_LABEL[t.state] ?? t.state}</span>
              <span className="sup-muted sup-ticket-when">{ago(t.lastAt)}</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * The start page: "Hi <name>", the categories the server's admins chose, and the member's own conversations. A tap on
 * a category opens the chat with an empty draft (the first message makes the conversation).
 */
export default function Support() {
  const { token, data } = useSupport();
  const { categories, tickets, limits, viewer } = data;
  const full = limits.openNow >= limits.maxOpenPerMember;
  return (
    <div className="sup-home">
      <section className="sup-home-main" aria-labelledby="sup-hi">
        <h1 id="sup-hi" className="sup-h1">
          Hi {viewer.name}
        </h1>
        <p className="sup-lead">
          What can we help you with? Pick a topic to start a conversation with the staff.
        </p>
        {full ? (
          <p className="sup-note" role="status">
            You have {limits.openNow} open conversations here, which is the most at once. Write in one of
            them, or wait until the staff solve one.
          </p>
        ) : null}
        {categories.length ? (
          <ul className="sup-cats">
            {categories.map((c) => (
              <li key={c.id}>
                {full ? (
                  <span className="sup-cat sup-cat-off" aria-disabled="true">
                    <CategoryEmoji emoji={c.emoji} />
                    <span className="sup-cat-name">{c.name}</span>
                    {c.description ? <span className="sup-muted">{c.description}</span> : null}
                  </span>
                ) : (
                  <Link className="sup-cat" to={`/support/${token}/new/${c.id}`}>
                    <CategoryEmoji emoji={c.emoji} />
                    <span className="sup-cat-name">{c.name}</span>
                    {c.description ? <span className="sup-muted">{c.description}</span> : null}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="sup-muted">The staff have not set up any topics yet.</p>
        )}
        <p className="sup-muted sup-fine">The admins of {data.guild.name} choose these topics.</p>
      </section>
      <section className="sup-home-side" aria-labelledby="sup-yours">
        <h2 id="sup-yours" className="sup-h2">
          Your tickets
        </h2>
        <TicketList tickets={tickets} token={token} />
      </section>
    </div>
  );
}
