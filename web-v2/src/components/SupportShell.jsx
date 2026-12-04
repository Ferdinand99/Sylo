import {
  Suspense,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, Outlet, useParams } from 'react-router-dom';
import { ApiError, getSupport, supportStreamUrl } from '../api.js';
import { openSupportStream } from '../supportStream.js';
import { useServerLook } from '../publicLook.js';
import PoweredBy from './PoweredBy.jsx';

// The layout of the member's web ticket pages (/v2/support/<token>...): the server's own look behind a dark panel,
// the server's name and icon on top, no dashboard menu (the person is a member of the server, not its admin).
//
// It does three things for the pages inside it:
//   - fetches the first data (the server, the person, the categories, their tickets) and keeps it fresh;
//   - holds the page's ONE live stream (supportStream.js) and tells the pages when something changed or when to poll;
//   - puts everything on a dark panel with fixed colours (support.css), whatever theme the dashboard otherwise has: the
//     server's background picture can be anything, so cards and chat sit on one surface with a contrast Sylo controls.

const SupportContext = createContext(null);
/** What the pages inside the shell get: { token, data, refresh, live, onLive }. */
export const useSupport = () => useContext(SupportContext);

/** The one answer for every refusal: nothing here, and a way back to sign in again (the server says nothing more). */
export function Nothing({ token }) {
  return (
    <div className="sup-nothing" role="status">
      <p className="sup-nothing-title">Nothing here</p>
      <p className="sup-muted">
        There is nothing at this address, or you are signed out. The link may be old or mistyped.
      </p>
      {/* A plain link: the sign-in page is not part of this app (the server decides what it is). */}
      <a className="sup-btn" href={`/support/${token}`}>
        Sign in again
      </a>
    </div>
  );
}

/** The first letters of a name, for a server or a person without a picture. */
export const initialsOf = (name) =>
  String(name ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0])
    .join('')
    .toUpperCase() || '?';

/** A round or rounded picture with initials behind it: the picture hides them when it loads, and goes away when it cannot. */
export function Avatar({ src, name, size = 36, square = false, className = '' }) {
  const [broken, setBroken] = useState(false);
  return (
    <span
      className={`sup-avatar${square ? ' sup-avatar-square' : ''} ${className}`.trim()}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.38) }}
      aria-hidden="true"
    >
      <span>{initialsOf(name)}</span>
      {src && !broken ? <img src={src} alt="" onError={() => setBroken(true)} /> : null}
    </span>
  );
}

export default function SupportShell() {
  const { token } = useParams();
  const [state, setState] = useState({ data: null, error: null });
  const [live, setLive] = useState('connecting');
  const listeners = useRef(new Set());
  const refreshTimer = useRef(null);

  // The dark panel is the same in both dashboard themes: the page is dark while it is open.
  useEffect(() => {
    const root = document.documentElement;
    const before = root.getAttribute('data-theme');
    root.setAttribute('data-theme', 'dark');
    return () => {
      if (before === null) root.removeAttribute('data-theme');
      else root.setAttribute('data-theme', before);
    };
  }, []);

  useServerLook(state.data?.look);

  const load = useCallback(async () => {
    try {
      const data = await getSupport(token);
      setState({ data, error: null });
    } catch (error) {
      if (error instanceof ApiError) setState((s) => ({ data: error.status === 404 ? null : s.data, error }));
      // a network error keeps what is shown: the next poll or event tries again
    }
  }, [token]);

  // A burst of events (a message and a status change come together) is one fetch.
  const refresh = useCallback(() => {
    clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(load, 250);
  }, [load]);

  useEffect(() => {
    load();
    return () => clearTimeout(refreshTimer.current);
  }, [load]);

  const onLive = useCallback((fn) => {
    listeners.current.add(fn);
    return () => listeners.current.delete(fn);
  }, []);

  // The one stream of the page. Events go to the pages inside; the list of tickets is refreshed on its own.
  const hasData = Boolean(state.data);
  useEffect(() => {
    // Only for someone the first answer let in: a visitor who has no access never opens a connection.
    if (!hasData) return undefined;
    const tell = (e) => {
      for (const fn of [...listeners.current]) fn(e);
    };
    const close = openSupportStream(supportStreamUrl(token), {
      onOpen: () => {
        refresh();
        tell({ type: 'open' });
      },
      onEvent: (event, data) => {
        if (event === 'message' || event === 'ticket') refresh();
        tell({ type: event, ...data });
      },
      onPoll: () => {
        refresh();
        tell({ type: 'poll' });
      },
      onMode: setLive,
    });
    return close;
    // Opened once the first answer is in (and again for another address); a 404 later on ends it by unmounting the pages.
  }, [token, refresh, hasData]);

  const value = useMemo(
    () => ({ token, data: state.data, refresh, live, onLive }),
    [token, state.data, refresh, live, onLive]
  );

  const { data, error } = state;
  return (
    <div className="sup-page">
      <main className="sup-panel" aria-label="Contact the staff">
        {error?.status === 404 ? (
          <Nothing token={token} />
        ) : !data ? (
          <p className="sup-muted sup-loading" role="status">
            Loading…
          </p>
        ) : (
          <SupportContext.Provider value={value}>
            <header className="sup-top">
              <Link className="sup-server" to={`/support/${token}`}>
                <Avatar src={data.guild.icon} name={data.guild.name} size={40} square />
                <span className="sup-server-text">
                  <span className="sup-server-name">{data.guild.name}</span>
                  <span className="sup-muted sup-server-sub">Contact the staff</span>
                </span>
              </Link>
              <span className="sup-viewer">
                <span className="sup-viewer-name">{data.viewer.name}</span>
                <Avatar src={data.viewer.avatar} name={data.viewer.name} size={36} />
              </span>
            </header>
            <Suspense
              fallback={
                <p className="sup-muted sup-loading" role="status">
                  Loading…
                </p>
              }
            >
              <Outlet />
            </Suspense>
          </SupportContext.Provider>
        )}
      </main>
      <PoweredBy />
    </div>
  );
}
