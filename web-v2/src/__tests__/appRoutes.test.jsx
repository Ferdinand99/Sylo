// The dashboard's REAL route tree (App.jsx, not a router a page test builds for itself): every address the app links
// to has to resolve to the page it is for, and never to the catch-all "not found". A child route written relative to
// its parent once joined its path to the parent's (`guilds/:id/tickets/guilds/:id/tickets/:ticketId`), so no ticket could
// be opened while every page test, with its own little router, stayed green.
import { describe, expect, it } from 'vitest';
import { createRoutesFromElements, matchRoutes } from 'react-router-dom';
import { ROUTER_BASENAME, appRoutes } from '../App.jsx';

const routes = createRoutesFromElements(appRoutes);
const resolve = (path) => matchRoutes(routes, `${ROUTER_BASENAME}${path}`, ROUTER_BASENAME);
const leaf = (path) => resolve(path)?.at(-1)?.route;

/** Every route with an address of its own, with the pattern joined the way the router joins it. */
function addressable(list, base = '') {
  const out = [];
  for (const route of list) {
    let full = base;
    if (route.path)
      full = route.path.startsWith('/') ? route.path : `${base}/${route.path}`.replace('//', '/');
    if ((route.path || route.index) && route.path !== '*') out.push({ route, pattern: full || '/' });
    if (route.children) out.push(...addressable(route.children, full));
  }
  return out;
}
/** The ids App.jsx gives its routes (the router numbers the others itself: 0-3, 0-3-0 ...). */
const named = (list) => list.map((m) => m.route.id).filter((id) => id && !/^\d+(-\d+)*$/.test(id));
const sample = (pattern) => pattern.replace(/\/:\w+\?/g, '').replace(/:\w+/g, '1');

describe('the real route tree', () => {
  it('finds a page for every route that has an address, and none lands on the catch-all', () => {
    const all = addressable(routes);
    expect(all.length).toBeGreaterThan(30);
    for (const { route, pattern } of all) {
      const at = sample(pattern);
      const found = leaf(at);
      expect(found, `${at} resolves`).toBeTruthy();
      expect(found.path, `${at} must not fall through to the catch-all`).not.toBe('*');
      if (!route.children?.length && named([{ route }]).length)
        expect(found.id, `${at} is the route ${route.id}`).toBe(route.id);
    }
  });

  it('opens a ticket in the staff inbox at /guilds/<id>/tickets/<n>, inside the inbox layout', () => {
    const matches = resolve('/guilds/900000000000000201/tickets/42');
    expect(named(matches)).toEqual(['inbox', 'inbox-ticket']);
    expect(matches.at(-1).params).toMatchObject({ guildId: '900000000000000201', ticketId: '42' });
    expect(leaf('/guilds/900000000000000201/tickets').id).toBe('inbox-empty');
  });

  it('the old, doubled address is not a page', () => {
    expect(leaf('/guilds/1/tickets/guilds/1/tickets/42')?.path).toBe('*');
  });

  it("opens the member's pages at /support/<token>, /t/<id> and /new/<category>", () => {
    const token = 'a'.repeat(32);
    expect(leaf(`/support/${token}`).id).toBe('support-home');
    const chat = resolve(`/support/${token}/t/42`);
    expect(chat.at(-1).route.id).toBe('support-chat');
    expect(chat.at(-1).params).toMatchObject({ token, ticketId: '42' });
    expect(leaf(`/support/${token}/new/7`).id).toBe('support-draft');
  });

  it('opens a module settings page (the Tickets form) and the application page', () => {
    expect(resolve('/guilds/1/m/tickets').at(-1).params).toMatchObject({ guildId: '1', moduleId: 'tickets' });
    expect(leaf('/guilds/1/applications/5').path).toBe('guilds/:guildId/applications/:submissionId');
  });
});
