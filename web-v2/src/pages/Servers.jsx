import { useCallback, useEffect, useRef, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { ApiError, getOwnerServers, leaveServer, unblockServer } from '../api.js';
import Callout from '../components/Callout.jsx';
import { confirmDialog } from '../components/ConfirmDialog.jsx';
import LoadError from '../components/LoadError.jsx';
import { formatDay } from '../formatTime.js';
import { notify } from '../notify.js';
import { formatCount, initial } from '../util.js';
import '../styles/servers.css';

const DOCS_URL = 'https://docs.sylobot.com/self-hosting/discord/#dashboard-authentication';
const PLATFORM = { discord: 'Discord', fluxer: 'Fluxer' };
const platformName = (p) => PLATFORM[p] ?? p;
// The API names a server by its key; people know it by the id their app shows, without the platform prefix.
const shownId = (key) => key.replace(/^fluxer:/, '');
const memberText = (n) => (n === null ? '' : `${formatCount(n)} ${n === 1 ? 'member' : 'members'}`);
const day = (ms) => formatDay(ms) || '—';

const matches = (q) => (s) => !q || s.name.toLowerCase().includes(q) || s.id.toLowerCase().includes(q);

const TESTS = {
  all: () => true,
  others: (s) => !s.mine,
  discord: (s) => s.platform === 'discord',
  fluxer: (s) => s.platform === 'fluxer',
};

// Every server the bot is in, for the person who runs it: leave one, block it, or take a block away. The
// server refuses everyone else, and refuses a dashboard without a login altogether.
export default function Servers() {
  const { forgetGuild } = useOutletContext() ?? {};
  const [state, setState] = useState({ data: null, error: null });
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [unblocking, setUnblocking] = useState(() => new Set());
  const searchRef = useRef(null);
  const seq = useRef(0);
  const loaded = useRef(false);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const data = await getOwnerServers();
      if (seq.current !== mine) return;
      loaded.current = true;
      setState({ data, error: null });
    } catch (error) {
      if (seq.current !== mine) return;
      // A failed re-read keeps the list on screen, unless the server no longer allows it.
      if (loaded.current && error?.status !== 403) {
        notify(error.message);
        return;
      }
      loaded.current = false;
      setState({ data: null, error });
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const { data, error } = state;
  if (error) {
    if (error instanceof ApiError && error.status === 403) {
      if (error.code === 'login_required') {
        return (
          <>
            <h1 className="v2-section-title">Servers</h1>
            <p className="v2-state">
              This page needs a dashboard login. Without one, anyone who can open the dashboard could remove
              your bot from servers.{' '}
              <a href={DOCS_URL} target="_blank" rel="noopener noreferrer">
                How to set up a login
              </a>
            </p>
          </>
        );
      }
      return <p className="v2-state">This page is restricted to Sylo's operators.</p>;
    }
    return <LoadError error={error} what="the servers" />;
  }
  if (!data) return <p className="v2-state">Loading…</p>;

  const { servers, blocked } = data;
  const multi = new Set([...servers, ...blocked].map((s) => s.platform)).size > 1;
  const chips = [
    ['all', 'All', servers.length],
    ['others', 'Not yours', servers.filter(TESTS.others).length],
    ...(multi
      ? [
          ['discord', 'Discord', servers.filter(TESTS.discord).length],
          ['fluxer', 'Fluxer', servers.filter(TESTS.fluxer).length],
        ]
      : []),
    ['blocked', 'Blocked', blocked.length],
  ];
  // A platform chip can go away with the last server of that platform.
  const active = chips.some(([key]) => key === filter) ? filter : 'all';
  const q = query.trim().toLowerCase();
  const rows = active === 'blocked' ? [] : servers.filter(TESTS[active]).filter(matches(q));
  const blockedRows = blocked.filter(matches(q));

  function removeRow(server, block) {
    setState((s) => {
      if (!s.data) return s;
      const entry = { id: server.id, name: server.name, platform: server.platform, blockedAt: Date.now() };
      return {
        ...s,
        data: {
          servers: s.data.servers.filter((x) => x.id !== server.id),
          blocked: block ? [entry, ...s.data.blocked.filter((x) => x.id !== server.id)] : s.data.blocked,
        },
      };
    });
  }

  async function leave(server, block) {
    try {
      await leaveServer(server.id, { confirmName: server.name, block });
      removeRow(server, block);
      forgetGuild?.(server.id);
      notify(`Sylo left ${server.name}. Its data is deleted.`, 'info');
    } catch (err) {
      notify(err.message);
      // With these two the bot is no longer in the server.
      if (err.code === 'not_found' || err.code === 'purge_failed') {
        removeRow(server, block && err.code === 'purge_failed');
        forgetGuild?.(server.id);
      }
    }
    // Not waited for: the dialog closes on the answer, not on the list.
    load();
  }

  async function askLeave(server) {
    const count = server.memberCount;
    const members = `its ${memberText(count) || 'members'}`;
    await confirmDialog({
      title: `Leave ${server.name}?`,
      body: (
        <>
          <p>The bot leaves the server at once and stops working for {members}.</p>
          <p className="v2-field-hint">
            {platformName(server.platform)} server, ID {shownId(server.id)}
          </p>
          <Callout tone="warning">
            Everything Sylo has stored for it is deleted: settings, warnings, tickets and levels. This can't
            be undone.
          </Callout>
          {server.name !== server.name.trim() || server.name.includes('  ') ? (
            <p className="v2-field-hint">The name has extra spaces. Type them too.</p>
          ) : null}
        </>
      ),
      checkbox: {
        label: 'Block this server',
        hint: 'Nobody can add the bot there again until you unblock it.',
      },
      typeToConfirm: server.name,
      confirmLabel: 'Leave server',
      busyLabel: 'Leaving…',
      onConfirm: ({ checked }) => leave(server, checked),
    });
    // The dialog hands focus back to the "Leave" button; when its row is gone, the search field takes it.
    setTimeout(() => {
      if (document.activeElement === document.body) searchRef.current?.focus();
    }, 0);
  }

  async function unblock(server) {
    setUnblocking((set) => new Set(set).add(server.id));
    try {
      await unblockServer(server.id);
      setState((s) =>
        s.data ? { ...s, data: { ...s.data, blocked: s.data.blocked.filter((x) => x.id !== server.id) } } : s
      );
    } catch (err) {
      notify(err.message);
      await load();
    } finally {
      setUnblocking((set) => {
        const next = new Set(set);
        next.delete(server.id);
        return next;
      });
    }
  }

  return (
    <div className="v2-servers">
      <h1 className="v2-section-title">Servers</h1>
      <p className="v2-field-hint">
        Every server this bot is in. Only the bot owner sees this page, and it never shows messages or
        members.
      </p>

      <div className="v2-servers-tools">
        <input
          ref={searchRef}
          type="search"
          className="v2-search"
          aria-label="Search servers"
          placeholder="Search by name or ID"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="v2-status-filter" role="group" aria-label="Filter">
          {chips.map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              className={`v2-status-chip${active === key ? ' is-active' : ''}`}
              aria-pressed={active === key}
              onClick={() => setFilter(key)}
            >
              {label} <span className="v2-status-chip-count">{formatCount(count)}</span>
            </button>
          ))}
        </div>
      </div>

      {active === 'blocked' ? (
        <>
          <p className="v2-field-hint">
            If someone adds the bot to one of these servers, it leaves again right away and stores nothing.
          </p>
          {blockedRows.length ? (
            <ul className="v2-servers-blocked">
              {blockedRows.map((b) => (
                <li key={b.id}>
                  <div className="v2-servers-text">
                    <div className="v2-servers-name">{b.name}</div>
                    <div className="v2-servers-sub">
                      {multi ? `${platformName(b.platform)} · ` : ''}Blocked {day(b.blockedAt)}
                      <div>ID {shownId(b.id)}</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="v2-btn-ghost"
                    aria-label={`Unblock ${b.name}`}
                    disabled={unblocking.has(b.id)}
                    onClick={() => unblock(b)}
                  >
                    Unblock
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="v2-state">{blocked.length ? 'No servers match.' : 'No servers are blocked.'}</p>
          )}
        </>
      ) : rows.length ? (
        <table className="v2-servers-table" aria-label="Servers">
          <thead>
            <tr>
              <th scope="col">Server</th>
              {multi ? (
                <th scope="col" className="v2-servers-wide">
                  Platform
                </th>
              ) : null}
              <th scope="col" className="v2-servers-wide v2-servers-num">
                Members
              </th>
              <th scope="col" className="v2-servers-wide">
                Bot added
              </th>
              <th scope="col">
                <span className="v2-sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id}>
                <th scope="row">
                  <div className="v2-servers-server">
                    {s.icon ? (
                      <img className="v2-servers-icon" src={s.icon} alt="" width="40" height="40" />
                    ) : (
                      <span className="v2-servers-icon" aria-hidden="true">
                        {initial(s.name)}
                      </span>
                    )}
                    <div className="v2-servers-text">
                      <div className="v2-servers-name">
                        {s.name}
                        {s.mine ? <span className="v2-servers-mine">You manage this</span> : null}
                      </div>
                      <div className="v2-servers-sub v2-servers-wide">ID {shownId(s.id)}</div>
                      <div className="v2-servers-sub v2-servers-narrow">
                        {[multi && platformName(s.platform), memberText(s.memberCount)]
                          .filter(Boolean)
                          .join(' · ')}
                        <div>Added {day(s.addedAt)}</div>
                        <div>ID {shownId(s.id)}</div>
                      </div>
                    </div>
                  </div>
                </th>
                {multi ? <td className="v2-servers-wide">{platformName(s.platform)}</td> : null}
                <td className="v2-servers-wide v2-servers-num">{formatCount(s.memberCount)}</td>
                <td className="v2-servers-wide">{day(s.addedAt)}</td>
                <td className="v2-servers-action">
                  <button
                    type="button"
                    className="v2-btn-danger-ghost"
                    aria-label={`Leave ${s.name}`}
                    onClick={() => askLeave(s)}
                  >
                    Leave
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="v2-state">{servers.length ? 'No servers match.' : 'The bot is not in any server.'}</p>
      )}
    </div>
  );
}
