import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAccess } from '../access.jsx';
import { useOverview } from '../OverviewContext.jsx';
import { useOpenMode, useOperator } from '../useOperator.js';
import { navModel } from '../overviewModel.js';
import { Icon } from './icons.jsx';
import { BetaTag } from './Beta.jsx';

// Below this width the sidebar is an off-canvas drawer (styles.css).
const DRAWER_QUERY = '(max-width: 860px)';
function subscribeDrawerQuery(onChange) {
  const mq = window.matchMedia(DRAWER_QUERY);
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}
function isDrawerLayout() {
  return window.matchMedia(DRAWER_QUERY).matches;
}

// One titled group of links. A link with no address (no server picked yet) is shown disabled; a count
// (waiting work) is drawn as a small pill.
function NavLinks({ items, pathname, onClose, title, separated = false }) {
  return (
    <div
      className={`v2-sidebar-section${separated ? ' is-separated' : ''}`}
      role={title ? 'group' : undefined}
      aria-label={title}
    >
      {title ? <div className="v2-sidebar-heading">{title}</div> : null}
      {items.map((it) => {
        if (!it.href) {
          return (
            <a
              key={it.key}
              role="link"
              aria-disabled="true"
              className="v2-sidebar-link is-disabled"
              title="Pick a server first"
            >
              <Icon name={it.icon} />
              <span>{it.label}</span>
            </a>
          );
        }
        // A link may carry a query ("?tab=submissions"); only its path says which page is open.
        const path = it.href.split('?')[0];
        const active = pathname === path || (it.prefix && pathname.startsWith(`${path}/`));
        return (
          <Link
            key={it.key}
            to={it.href}
            className={`v2-sidebar-link${active ? ' is-active' : ''}`}
            aria-current={active ? 'page' : undefined}
            onClick={onClose}
          >
            <Icon name={it.icon} />
            <span>{it.label}</span>
            {it.beta ? <BetaTag className="v2-sidebar-beta-pill" /> : null}
            {it.count ? (
              <span className="v2-sidebar-count" aria-label={`${it.count} waiting`}>
                {it.count > 99 ? '99+' : it.count}
              </span>
            ) : null}
          </Link>
        );
      })}
    </div>
  );
}

// `open`/`onClose` only matter below the 860px breakpoint, where the
// sidebar becomes an off-canvas drawer (Shell.jsx owns the open state and
// the hamburger button, passed in as `returnFocusRef`) — above it the
// sidebar is always visible and these are unused. As a drawer it behaves
// like a modal: focus moves into it on open and back to the hamburger on
// close, Escape closes it, the page behind doesn't scroll, and while closed
// it's `inert` so Tab can't wander into the off-screen links.
export default function Sidebar({ activeGuildId, open, onClose, returnFocusRef }) {
  const { pathname } = useLocation();
  // Same overview data the Dashboard page reads (OverviewContext, provided
  // in Shell.jsx) — not a separate fetch, so toggling a module there is
  // reflected here immediately, no refresh needed.
  const { data: shared, dataGuildId } = useOverview();
  // Not the previous server's counts and modules while the next server loads.
  const data = dataGuildId === activeGuildId ? shared : null;
  const navRef = useRef(null);
  const isDrawer = useSyncExternalStore(subscribeDrawerQuery, isDrawerLayout);
  const drawerOpen = isDrawer && open;

  useEffect(() => {
    if (!drawerOpen) return undefined;
    function onKeyDown(e) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen, onClose]);

  useEffect(() => {
    if (!drawerOpen) return undefined;
    const toggle = returnFocusRef?.current;
    navRef.current?.querySelector('a[href]')?.focus({ preventScroll: true });
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
      toggle?.focus({ preventScroll: true });
    };
  }, [drawerOpen, returnFocusRef]);

  // Guild-scoped links need a selected server. Without one (a fresh visit to the picker) their groups
  // are left out.
  const operator = useOperator();
  const openMode = useOpenMode();
  // An Inbox-level person gets the moderation tools only (access.jsx); a switch at the top of the
  // sidebar changes to the full, still locked, navigation and back.
  const { focused, canFocus, showEverything, setShowEverything, levelKnown } = useAccess();
  // Until the level is known only the moderation tools are drawn: an Inbox person would otherwise see the
  // full navigation flash and go, and for everyone else the rest is a pop-in once the level arrives.
  const settling = Boolean(activeGuildId) && !levelKnown;
  const nav = navModel({
    guildId: activeGuildId,
    data,
    operator,
    openMode,
    focused: Boolean(activeGuildId) && (focused || settling),
  });

  return (
    <>
      {/* Always rendered so it can fade out as well as in; hidden (and out
          of the accessibility tree) via visibility while closed. */}
      <button
        type="button"
        className={`v2-scrim${drawerOpen ? ' is-open' : ''}`}
        aria-label="Close menu"
        tabIndex={-1}
        onClick={onClose}
      />
      <nav
        id="v2-sidebar"
        ref={navRef}
        className={`v2-sidebar${open ? ' is-open' : ''}`}
        aria-label="Dashboard"
        inert={isDrawer && !open}
      >
        {/* The switch is the first thing in the menu, in both views, so the way back is never at the end of a
            long list of links. */}
        {activeGuildId && canFocus ? (
          <div className={`v2-sidebar-viewswitch${showEverything ? ' is-everything' : ''}`}>
            <span className="v2-sidebar-viewswitch-label">
              {showEverything ? 'Everything is shown' : 'Moderation view'}
            </span>
            <button
              type="button"
              className="v2-sidebar-focus-toggle"
              onClick={() => setShowEverything(!showEverything)}
            >
              {showEverything ? 'Show only moderation' : 'Show everything'}
            </button>
          </div>
        ) : null}
        {nav.top.length ? <NavLinks items={nav.top} pathname={pathname} onClose={onClose} /> : null}
        {/* The groups that belong to a server only exist once one is chosen: before that they would be a
            long column of greyed-out links. */}
        {activeGuildId ? (
          <>
            {nav.inbox.length ? (
              <NavLinks items={nav.inbox} pathname={pathname} onClose={onClose} title="Inbox" />
            ) : null}
            <NavLinks items={nav.people} pathname={pathname} onClose={onClose} title="Members & moderation" />
            {nav.server.length ? (
              <NavLinks items={nav.server} pathname={pathname} onClose={onClose} title="Server" />
            ) : null}
          </>
        ) : null}

        {activeGuildId && nav.modules.length ? (
          <div className="v2-sidebar-modules">
            <div className="v2-sidebar-heading">Modules</div>
            {nav.modules.map((g) => (
              <div className="v2-sidebar-group" key={g.title}>
                <div className="v2-sidebar-group-title">{g.title}</div>
                {g.cards.map((card) => (
                  <Link
                    key={card.id}
                    to={card.href}
                    className={`v2-sidebar-sublink${pathname === card.href ? ' is-active' : ''}`}
                    aria-current={pathname === card.href ? 'page' : undefined}
                    onClick={onClose}
                  >
                    {card.name} {card.beta ? <BetaTag className="v2-sidebar-beta-pill" /> : null}
                  </Link>
                ))}
              </div>
            ))}
          </div>
        ) : null}

        {nav.more.length ? (
          <NavLinks items={nav.more} pathname={pathname} onClose={onClose} title="More" separated />
        ) : null}
        {nav.bot.length ? (
          <NavLinks items={nav.bot} pathname={pathname} onClose={onClose} title="Bot owner" />
        ) : null}
      </nav>
    </>
  );
}
