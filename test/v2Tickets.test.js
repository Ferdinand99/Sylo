// The staff side of tickets through the real Express app (both logins on, helpers/oauthApp.js).
//   - the older shape of the list and of a ticket stays (the Sylo app reads it) and gains the new fields;
//   - every route at every level: none, View, Inbox, Manage (Edit) and a person of another server;
//   - the filters, the counts, and the search in text only for those who may read text;
//   - two staff colliding: a reply, an assignment, and the "typing" signal between them;
//   - internal notes reach staff only: not the member's pages, stream or DMs, and not a DM transcript;
//   - the staff pictures: who may see one, with which headers; a reply with a picture;
//   - saved replies and their limits;
//   - the live stream: what View gets, what Inbox gets, and that it closes when access is gone.
import './helpers/trustLoopbackProxy.js';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  D_GUILD,
  F_GUILD,
  OTHER_D_GUILD,
  browser,
  profiles,
  setProfiles,
  signIn,
  startOAuthApp,
  uid,
} from './helpers/oauthApp.js';
import { HTML, makePicture, upload } from './helpers/collectibleFixtures.js';

await startOAuthApp();

const files = await import('../src/lib/ticketFiles.js');
const root = mkdtempSync(join(tmpdir(), 'sylo-staff-files-'));
files._setRootForTests(root);
test.after(() => rmSync(root, { recursive: true, force: true }));

const { runtime } = await import('../src/runtime.js');
const { findIdentity } = await import('../src/db/accounts.js');
const { createApiToken } = await import('../src/db/apiTokens.js');
const { setBotMasterRoles, setDashboardAccessRoles } = await import('../src/db/guildSettings.js');
const { setGuildModule } = await import('../src/db/modules.js');
const { normaliseTicketsConfig } = await import('../src/modules/tickets.js');
const { purgeGuild } = await import('../src/db/purge.js');
const tk = await import('../src/db/tickets.js');
const tw = await import('../src/db/ticketWeb.js');
const web = await import('../src/modules/ticketsWeb.js');
const hub = await import('../src/web/lib/ticketHub.js');
const { _ticketStreamSettings } = await import('../src/web/routes/v2Staff.js');
const { _streamSettings } = await import('../src/web/routes/v2Support.js');

const { createTicket, addTicketMessage } = tk;
const dGuild = runtime.clients.discord.guilds.cache.get(D_GUILD);
const oGuild = runtime.clients.discord.guilds.cache.get(OTHER_D_GUILD);

const VIEW = '700000000000000511';
const INBOX = '700000000000000512';
const MASTER = '700000000000000513';
const STAFF_ROLE = '700000000000000514';
const OTHER_ROLE = '700000000000000515';
const NOVA = '820000000000000011';
const BOLT = '820000000000000012';
const MEMBER_A = '810000000000000021';
const NOT_FOUND = JSON.stringify({ error: 'Ticket not found' });

const CATEGORIES = [
  { name: 'Report', emoji: '🚨', description: 'Report a problem', prompt: 'What happened?' },
  { name: 'Help', emoji: '❓' },
];

async function enable(key = D_GUILD, over = {}) {
  await setGuildModule(key, 'tickets', {
    enabled: true,
    config: normaliseTicketsConfig({
      staffRoles: [STAFF_ROLE],
      web: { enabled: true, categories: CATEGORIES, maxOpenPerMember: 5, ...over },
    }),
  });
}

function fakeMember(id, { perms = [], roles = [], name = id } = {}) {
  const cache = new Map(roles.map((r) => [r, { id: r }]));
  cache.hasAny = (...ids) => ids.some((r) => cache.has(r));
  cache.some = (fn) => [...cache.values()].some(fn);
  return {
    id,
    displayName: name,
    user: { id, bot: false, username: name.toLowerCase(), tag: `${name}#0001`, globalName: null },
    permissions: { has: (p) => perms.includes(p) },
    roles: { highest: { position: 5 }, cache },
    displayAvatarURL: () => `https://cdn.example/avatars/${id}.png`,
  };
}

let clients = 0;
/** A browser that sends its requests from an address of its own (the per-client limits do not add up). */
function ownBrowser() {
  const b = browser();
  const ip = `10.8.${Math.floor(++clients / 250)}.${clients % 250}`;
  return {
    ...b,
    get: (path, init = {}) => b.get(path, { ...init, headers: { ...init.headers, 'x-forwarded-for': ip } }),
  };
}

const g = (path, key = D_GUILD) => `/api/v2/guilds/${key}/tickets${path}`;

/**
 * Someone signed in to the dashboard who does not manage D_GUILD at sign-in, holding `roles` there (and `perms`, as
 * the bot sees them). `guilds` is what the platform says they manage when they sign in (a person of another server:
 * `[{ id: OTHER_D_GUILD, owner: true }]`).
 */
async function staff({ roles = [], perms = [], name = 'Staff', guilds, id: wantId } = {}) {
  setProfiles(wantId ? { discordId: wantId } : {});
  profiles.discord.guilds = guilds ?? [{ id: D_GUILD, owner: false, permissions: '0' }];
  const b = ownBrowser();
  await signIn(b, 'discord');
  const id = profiles.discord.id;
  for (const guild of [dGuild, oGuild]) guild.members.cache.set(id, fakeMember(id, { perms, roles, name }));
  const csrf = (await (await b.get('/api/v2/csrf')).json()).token;
  const { accountId } = await findIdentity('discord', id);
  const { token } = await createApiToken(accountId, { deviceName: 'iPhone', ttlMs: 60_000 });
  const json = { accept: 'application/json', 'content-type': 'application/json' };
  const auth = { authorization: `Bearer ${token}` };
  const post = (path, body = {}, headers = {}) =>
    b.get(path, {
      method: 'POST',
      headers: { ...json, 'x-csrf-token': csrf, ...headers },
      body: JSON.stringify(body),
    });
  return {
    id,
    accountId,
    b,
    csrf,
    get: (path, init = {}) => b.get(path, { headers: { accept: 'application/json' }, ...init }),
    post,
    /** A multipart post (a picture), with the CSRF token. */
    send: (path, form) => b.get(path, { method: 'POST', headers: { 'x-csrf-token': csrf }, body: form }),
    app: {
      get: (path) => ownBrowser().get(path, { headers: { ...auth, accept: 'application/json' } }),
      post: (path, body = {}) =>
        ownBrowser().get(path, { method: 'POST', headers: { ...json, ...auth }, body: JSON.stringify(body) }),
    },
  };
}
const asEdit = (over = {}) => staff({ roles: [MASTER], name: 'Manager', ...over });
const asInbox = (over = {}) => staff({ roles: [INBOX], name: 'Nova', ...over });
const asView = (over = {}) => staff({ roles: [VIEW], name: 'Viewer', ...over });

/** A server member (a person with a page of their own) that tickets can belong to. */
function addMember(guild, id, name) {
  const member = fakeMember(id, { name });
  guild.members.cache.set(id, member);
  return member;
}

web._hooks.notifyActivity = () => Promise.resolve({ sent: 0, recipients: [] });

const categoryIds = async () => {
  const { web: w } = await web.webSettings(D_GUILD);
  return { report: w.categories[0].id, help: w.categories[1].id };
};

/** A web ticket with a first message, written through the core as the member's page would. */
async function webTicket(memberId = MEMBER_A, content = 'hello from the web', guild = dGuild, key = D_GUILD) {
  const member = guild.members.cache.get(memberId) ?? addMember(guild, memberId, `M${memberId.slice(-3)}`);
  const { web: w } = await web.webSettings(key);
  const out = await web.startWebTicket({
    guild,
    member,
    categoryId: w.categories[0].id,
    content,
  });
  assert.equal(out.ok, true, JSON.stringify(out));
  return out.ticket;
}
async function dmTicket(userId = MEMBER_A, content = 'hello by DM') {
  const t = await createTicket(D_GUILD, userId);
  await addTicketMessage(t.id, { authorId: userId, authorKind: 'user', content });
  return t;
}
const staffReply = (ticket, content, staffId = NOVA, extra = {}) =>
  web.addStaffWebReply({ guildId: ticket.guild_id, ticket, staffId, content, ...extra });

const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return fn();
};

/** Open an event stream with a person's session and collect what comes: { status, events, text, ended, close() }. */
async function openStream(url, { get }) {
  const ctl = new AbortController();
  const res = await get(url, { signal: ctl.signal, headers: { accept: 'text/event-stream' } });
  const out = {
    status: res.status,
    headers: res.headers,
    events: [],
    text: '',
    ended: false,
    close: () => ctl.abort(),
  };
  if (res.status !== 200 || !res.headers.get('content-type')?.includes('text/event-stream')) {
    out.text = await res.text();
    return out;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        out.text += decoder.decode(value, { stream: true });
        out.events = out.text
          .split('\n\n')
          .filter((b) => b.includes('event: '))
          .map((b) => {
            const lines = b.split('\n');
            return {
              event: lines.find((l) => l.startsWith('event: ')).slice(7),
              data: JSON.parse(lines.find((l) => l.startsWith('data: ')).slice(6)),
            };
          });
      }
    } catch {
      // aborted
    }
    out.ended = true;
  })();
  return out;
}
const settle = () => new Promise((r) => setTimeout(r, 150));

beforeEach(async () => {
  web._resetLimits();
  hub._resetHub();
  _ticketStreamSettings.recheckEveryMs = 5 * 60_000;
  _streamSettings.recheckEveryMs = 60_000;
  for (const key of [D_GUILD, OTHER_D_GUILD]) await purgeGuild(key);
  await setBotMasterRoles(D_GUILD, [MASTER]);
  await setDashboardAccessRoles(D_GUILD, { inbox: [INBOX], view: [VIEW] });
  for (const guild of [dGuild, oGuild]) guild.members.cache.clear();
  dGuild.ownerId = 'x';
  await enable(D_GUILD);
  await enable(OTHER_D_GUILD);
});

// --- the older shape stays -----------------------------------------------------------------------------------------

test('the ticket list and a ticket carry epoch-millisecond times', async () => {
  const b = await asEdit();
  const before = Date.now();
  const ticket = await createTicket(D_GUILD, '800000000000000001');
  await addTicketMessage(ticket.id, { authorId: '800000000000000001', authorKind: 'user', content: 'Help' });

  const res = await b.get(g(''));
  const list = await res.json();
  assert.equal(res.status, 200, JSON.stringify(list));
  const row = list.open.find((t) => t.id === ticket.id);
  assert.ok(row, 'the ticket is listed');
  assert.equal(typeof row.lastAt, 'number');
  assert.ok(row.lastAt >= before);

  const thread = await (await b.get(g(`/${ticket.id}`))).json();
  assert.equal(typeof thread.ticket.openedAt, 'number');
  assert.ok(thread.ticket.openedAt >= before);
  assert.equal(thread.messages.length, 1);
  assert.equal(typeof thread.messages[0].at, 'number');
  assert.ok(thread.messages[0].at >= before);

  const since = await (await b.get(g(`/${ticket.id}/messages?after=0`))).json();
  assert.equal(typeof since.messages[0].at, 'number');
});

test('the list keeps open, closed and contentHidden for the Sylo app, and gains the new fields', async () => {
  const dm = await dmTicket('800000000000000002');
  const w = await webTicket();
  const done = await dmTicket('800000000000000003', 'bye');
  await tk.closeTicket(done.id, NOVA);
  const me = await asEdit();
  const list = await (await me.get(g(''))).json();
  // The fields the app reads, with the types it reads them as.
  for (const key of ['open', 'closed', 'contentHidden']) assert.ok(key in list, key);
  assert.equal(list.contentHidden, false);
  for (const row of [...list.open, ...list.closed]) {
    assert.equal(typeof row.id, 'number');
    for (const k of ['user', 'userId', 'ago']) assert.equal(typeof row[k], 'string', k);
    assert.equal(typeof row.lastAt, 'number');
    assert.equal(typeof row.unread, 'boolean');
    assert.ok('preview' in row && 'previewKind' in row);
  }
  assert.deepEqual(list.open.map((t) => t.id).sort(), [dm.id, w.id].sort());
  assert.deepEqual(
    list.closed.map((t) => t.id),
    [done.id]
  );
  // New: the type, the topic, who has it and what it waits for, the counts and the topics.
  const web1 = list.open.find((t) => t.id === w.id);
  assert.equal(web1.source, 'web');
  assert.equal(web1.state, 'open');
  assert.equal(web1.waitingOn, 'staff');
  assert.equal(web1.category.label, '🚨 Report');
  assert.equal(web1.assignee, null);
  assert.equal(list.open.find((t) => t.id === dm.id).source, 'dm');
  assert.equal(list.open.find((t) => t.id === dm.id).category, null);
  assert.deepEqual(list.counts, { mine: 0, unassigned: 2, all: 2 });
  assert.deepEqual(
    list.categories.map((c) => c.name),
    ['Report', 'Help']
  );
  assert.equal(list.webOn, true);
  assert.equal(list.limits.webMessageMaxLength, 4000);
  assert.equal(list.limits.dmMessageMaxLength, 2000);
  assert.equal(list.limits.savedRepliesMax, 50);
});

test('a ticket has the new fields, names, notes, the member card and who it can be given to', async () => {
  const w = await webTicket();
  await staffReply(w, 'on it', NOVA);
  const me = await asEdit();
  const one = await (await me.get(g(`/${w.id}`))).json();
  assert.equal(one.ticket.source, 'web');
  assert.equal(one.ticket.waitingOn, 'member');
  assert.equal(one.ticket.category.label, '🚨 Report');
  assert.ok(one.messages.length >= 2);
  assert.equal(one.member.id, MEMBER_A);
  assert.equal(one.member.earlierTickets, 0);
  assert.equal(typeof one.member.name, 'string');
  assert.ok(
    one.assignable.some((p) => p.id === me.id),
    'yourself'
  );
  assert.deepEqual(
    one.categories.map((c) => c.name),
    ['Report', 'Help']
  );
  assert.equal(one.limits.noteMaxLength, 2000);
  assert.deepEqual(one.notes, []);
  // The staff reply shows its author by name; 'who' stays "Staff" for the app.
  const reply = one.messages.find((m) => m.kind === 'staff');
  assert.equal(reply.who, 'Staff');
  assert.equal(reply.authorId, NOVA);
});

test('the system lines joined and reopened are read as sentences, never as codes', async () => {
  const w = await webTicket();
  addMember(dGuild, NOVA, 'Nova');
  await staffReply(w, 'on it', NOVA);
  const me = await asEdit();
  await web.setTicketStatus({ guildId: D_GUILD, ticket: w, staffId: NOVA, status: 'solved' });
  await web.setTicketStatus({ guildId: D_GUILD, ticket: w, staffId: NOVA, status: 'open' });
  const one = await (await me.get(g(`/${w.id}`))).json();
  const text = one.messages.filter((m) => m.kind === 'system').map((m) => m.content);
  assert.ok(text.includes('Nova joined the conversation'), text.join('|'));
  assert.ok(text.includes('The conversation was reopened'), text.join('|'));
  assert.ok(!text.includes('joined') && !text.includes('reopened'));
  // The poll route says the same.
  const since = await (await me.get(g(`/${w.id}/messages?after=0`))).json();
  assert.ok(since.messages.every((m) => m.content !== 'joined' && m.content !== 'reopened'));
  // The list preview of a ticket whose last line is one of these says it in words too.
  const list = await (await me.get(g(''))).json();
  assert.notEqual(list.open.find((t) => t.id === w.id).preview, 'reopened');
});

// --- every route at every level ------------------------------------------------------------------------------------

/** Every route of the ticket pages, as [method, path, body]: one real ticket, so a refusal is the level's and not a 404. */
function everyRoute(ticket, fileId = '0123456789abcdef0123456789abcdef') {
  const t = `/${ticket.id}`;
  return [
    ['GET', ''],
    ['GET', '/stream'],
    ['GET', '/saved-replies'],
    ['POST', '/saved-replies', { title: 'T', body: 'B' }],
    ['POST', '/saved-replies/1', { title: 'T', body: 'B' }],
    ['POST', '/saved-replies/1/delete', {}],
    ['GET', t],
    ['GET', `${t}/messages?after=0`],
    ['GET', `${t}/transcript`],
    ['GET', `${t}/files/${fileId}`],
    ['POST', `${t}/reply`, { content: 'hi' }],
    ['POST', `${t}/notes`, { content: 'a note' }],
    ['POST', `${t}/assign`, { assigneeId: null, expected: null }],
    ['POST', `${t}/status`, { status: 'waiting' }],
    ['POST', `${t}/category`, { categoryId: 'x' }],
    ['POST', `${t}/typing`, {}],
    ['POST', `${t}/close`, {}],
  ];
}
const call = async (p, key, [method, path, body]) => {
  const url = g(path, key);
  if (method === 'GET') {
    if (path === '/stream') {
      const ctl = new AbortController();
      const res = await p.get(url, { signal: ctl.signal, headers: { accept: 'text/event-stream' } });
      const status = res.status;
      const text = status === 200 ? '' : await res.text();
      ctl.abort();
      return { status, text };
    }
    const res = await p.get(url);
    return { status: res.status, text: await res.text() };
  }
  const res = await p.post(url, body);
  return { status: res.status, text: await res.text() };
};

test('a person with no role in the server gets 403 on every route, and signed out gets 401', async () => {
  const w = await webTicket();
  const none = await staff({ roles: [OTHER_ROLE] });
  for (const route of everyRoute(w)) {
    const res = await call(none, D_GUILD, route);
    assert.equal(res.status, 403, `${route[0]} ${route[1]}`);
  }
  const out = ownBrowser();
  for (const route of everyRoute(w)) {
    const res = await out.get(g(route[1]), {
      method: route[0],
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: route[0] === 'POST' ? JSON.stringify(route[2]) : undefined,
    });
    assert.ok([401, 403].includes(res.status), `signed out ${route[0]} ${route[1]}: ${res.status}`);
    await res.text();
  }
  assert.equal((await tw.listSavedReplies(D_GUILD)).length, 0, 'nothing was written');
});

test('View: the list without text, the stream, and 403 on everything that reads or does more', async () => {
  const w = await webTicket(MEMBER_A, 'my secret problem');
  await web.addStaffNote({ guildId: D_GUILD, ticket: w, staffId: NOVA, content: 'a private word' });
  const view = await asView();
  const list = await (await view.get(g(''))).json();
  assert.equal(list.contentHidden, true);
  assert.equal(list.open.length, 1);
  assert.equal(list.open[0].preview, null);
  assert.equal(list.open[0].previewKind, null);
  assert.equal(list.open[0].source, 'web');
  const asText = JSON.stringify(list);
  assert.ok(!asText.includes('my secret problem') && !asText.includes('a private word'));
  for (const route of everyRoute(w)) {
    if (route[1] === '' || route[1] === '/stream') continue;
    const res = await call(view, D_GUILD, route);
    assert.equal(res.status, 403, `${route[0]} ${route[1]}`);
    assert.match(res.text, /"required":"inbox"/);
  }
  assert.equal((await call(view, D_GUILD, ['GET', '/stream'])).status, 200);
  // An app token at View level: the same answers.
  assert.equal((await view.app.get(g(`/${w.id}`))).status, 403);
  assert.equal((await view.app.get(g(''))).status, 200);
  // Nothing was written by the refused calls.
  assert.equal((await tw.notesFor(w.id, D_GUILD)).length, 1);
  assert.equal((await tk.getTicket(w.id)).assignee_id, null);
});

test('View cannot search in text: a word from a message or a note finds nothing, a ticket number does', async () => {
  const w = await webTicket(MEMBER_A, 'needle-in-a-message');
  await web.addStaffNote({ guildId: D_GUILD, ticket: w, staffId: NOVA, content: 'needle-in-a-note' });
  const view = await asView();
  const inbox = await asInbox();
  for (const q of ['needle-in-a-message', 'needle-in-a-note']) {
    const asView_ = await (await view.get(g(`?q=${q}`))).json();
    assert.deepEqual(asView_.open, [], `View: ${q}`);
    const asInbox_ = await (await inbox.get(g(`?q=${q}`))).json();
    assert.deepEqual(
      asInbox_.open.map((t) => t.id),
      [w.id],
      `Inbox: ${q}`
    );
  }
  assert.deepEqual(
    (await (await view.get(g(`?q=${w.id}`))).json()).open.map((t) => t.id),
    [w.id]
  );
  assert.deepEqual(
    (await (await view.get(g(`?q=%23${w.id}`))).json()).open.map((t) => t.id),
    [w.id]
  );
});

test('Inbox and Manage use every route; a made-up ticket is the same 404 for both', async () => {
  const w = await webTicket();
  for (const p of [await asInbox(), await asEdit()]) {
    const mine = await webTicket(`81000000000000${String(Math.floor(Math.random() * 90000) + 10000)}`);
    assert.equal((await p.get(g(`/${mine.id}`))).status, 200);
    assert.equal((await p.get(g(`/${mine.id}/messages?after=0`))).status, 200);
    assert.equal((await p.post(g(`/${mine.id}/notes`), { content: 'n' })).status, 200);
    assert.equal((await p.post(g(`/${mine.id}/status`), { status: 'waiting' })).status, 200);
    assert.equal((await p.post(g(`/${mine.id}/typing`), {})).status, 200);
    assert.equal((await p.get(g('/saved-replies'))).status, 200);
    assert.equal((await call(p, D_GUILD, ['GET', '/stream'])).status, 200);
    // A ticket that does not exist, and ids that are not tickets, give the same answer.
    for (const id of ['999999', 'abc', '0', '-1', '1.5', '2147483648', '3000000000', '1e3', '9'.repeat(40)]) {
      for (const [method, path, body] of [
        ['GET', `/${id}`],
        ['GET', `/${id}/messages`],
        ['POST', `/${id}/reply`, { content: 'x' }],
        ['POST', `/${id}/notes`, { content: 'x' }],
        ['POST', `/${id}/assign`, { assigneeId: null, expected: null }],
        ['POST', `/${id}/status`, { status: 'open' }],
        ['POST', `/${id}/category`, { categoryId: 'x' }],
        ['POST', `/${id}/typing`, {}],
        ['GET', `/${id}/files/0123456789abcdef0123456789abcdef`],
      ]) {
        const res = method === 'GET' ? await p.get(g(path)) : await p.post(g(path), body);
        assert.equal(res.status, 404, `${method} ${path}`);
        assert.equal(await res.text(), NOT_FOUND, `${method} ${path}`);
      }
    }
  }
  assert.equal((await tk.getTicket(w.id)).assignee_id, null);
});

test('a person of another server gets 403 at the address of this one, and 404 for its tickets at their own', async () => {
  const w = await webTicket();
  const notMine = await staff({ roles: [], guilds: [{ id: OTHER_D_GUILD, owner: true }] });
  // At this server's address: no access, whatever they manage elsewhere.
  for (const route of everyRoute(w)) {
    const res = await call(notMine, D_GUILD, route);
    assert.equal(res.status, 403, `${route[0]} ${route[1]}`);
  }
  // At their own server's address with this server's ticket id: the one 404, and nothing changes.
  const before = await tk.getTicket(w.id);
  for (const [method, path, body] of [
    ['GET', `/${w.id}`],
    ['GET', `/${w.id}/messages?after=0`],
    ['GET', `/${w.id}/transcript`],
    ['POST', `/${w.id}/reply`, { content: 'sneaky' }],
    ['POST', `/${w.id}/notes`, { content: 'sneaky' }],
    ['POST', `/${w.id}/assign`, { assigneeId: notMine.id, expected: null }],
    ['POST', `/${w.id}/status`, { status: 'solved' }],
    ['POST', `/${w.id}/category`, { categoryId: 'x' }],
    ['POST', `/${w.id}/typing`, {}],
    ['POST', `/${w.id}/close`, {}],
    ['GET', `/${w.id}/files/0123456789abcdef0123456789abcdef`],
  ]) {
    const res = await (method === 'GET'
      ? notMine.get(g(path, OTHER_D_GUILD))
      : notMine.post(g(path, OTHER_D_GUILD), body));
    assert.equal(res.status, 404, `${method} ${path}`);
    await res.text();
  }
  assert.deepEqual(await tk.getTicket(w.id), before, 'the ticket did not change');
  assert.equal((await tw.notesFor(w.id, D_GUILD)).length, 0);
  assert.deepEqual(
    (await tk.ticketMessages(w.id)).map((m) => m.content),
    ['hello from the web']
  );
  // Their own list holds none of this server's tickets.
  const own = await (await notMine.get(g('', OTHER_D_GUILD))).json();
  assert.deepEqual([...own.open, ...own.closed], []);
  // A saved reply of this server is not theirs to change.
  const saved = await tw.createSavedReply(D_GUILD, { title: 'Mine', body: 'mine', createdBy: 'x' });
  const res = await notMine.post(g(`/saved-replies/${saved.reply.id}/delete`, OTHER_D_GUILD), {});
  assert.equal(res.status, 404);
  assert.equal((await tw.listSavedReplies(D_GUILD)).length, 1);
});

test('a ticket staff role may handle tickets (Inbox) and nothing of View is lost', async () => {
  const w = await webTicket();
  const roleOnly = await staff({ roles: [STAFF_ROLE], name: 'Roleholder' });
  const res = await roleOnly.get(g(`/${w.id}`));
  assert.equal(res.status, 200);
  assert.equal((await roleOnly.post(g(`/${w.id}/notes`), { content: 'from a staff role' })).status, 200);
  assert.equal((await roleOnly.get(`/api/v2/guilds/${D_GUILD}/overview`)).status, 403);
});

test('a staff role that is taken away stops every route at once', async () => {
  const w = await webTicket();
  const p = await staff({ roles: [STAFF_ROLE], name: 'Roleholder' });
  assert.equal((await p.get(g(`/${w.id}`))).status, 200);
  dGuild.members.cache.set(p.id, fakeMember(p.id, { roles: [] }));
  for (const route of everyRoute(w)) {
    if (route[1] === '/stream') continue;
    const res = await call(p, D_GUILD, route);
    assert.equal(res.status, 403, `${route[0]} ${route[1]}`);
  }
});

// --- the filters and the counts ------------------------------------------------------------------------------------

test('views, statuses, topics, search and counts', async () => {
  const me = await asEdit();
  const a = await webTicket('810000000000000031', 'alpha text');
  const b = await webTicket('810000000000000032', 'beta text');
  const c = await webTicket('810000000000000033', 'gamma text');
  const dm = await dmTicket('810000000000000034', 'delta text');
  const { help } = await categoryIds();
  assert.equal((await me.post(g(`/${a.id}/assign`), { assigneeId: me.id, expected: null })).status, 200);
  assert.equal((await me.post(g(`/${b.id}/status`), { status: 'waiting' })).status, 200);
  assert.equal((await me.post(g(`/${c.id}/category`), { categoryId: help })).status, 200);
  assert.equal((await me.post(g(`/${dm.id}/status`), { status: 'solved' })).status, 200);

  const ids = async (query) => {
    const res = await me.get(g(query));
    assert.equal(res.status, 200, query);
    const body = await res.json();
    return { open: body.open.map((t) => t.id).sort(), closed: body.closed.map((t) => t.id).sort(), body };
  };
  const both = (...x) => x.map((t) => t.id).sort();

  const all = await ids('');
  assert.deepEqual(all.open, both(a, b, c));
  assert.deepEqual(all.closed, [dm.id]);
  assert.deepEqual(all.body.counts, { mine: 1, unassigned: 2, all: 3 });
  // The buttons count what the list holds: the three open tickets and the solved one.
  assert.deepEqual(all.body.listCounts, { mine: 1, unassigned: 3, all: 4 });
  assert.deepEqual((await ids('?status=solved')).body.listCounts, { mine: 0, unassigned: 1, all: 1 });
  assert.deepEqual((await ids('?status=waiting')).body.listCounts, { mine: 0, unassigned: 1, all: 1 });
  assert.deepEqual((await ids('?view=mine')).open, [a.id]);
  assert.deepEqual((await ids('?view=unassigned')).open, both(b, c));
  assert.deepEqual((await ids('?view=all&status=open')).open, both(a, c));
  assert.deepEqual((await ids('?status=waiting')).open, [b.id]);
  assert.deepEqual(await ids('?status=solved'), {
    open: [],
    closed: [dm.id],
    body: (await ids('?status=solved')).body,
  });
  assert.deepEqual((await ids(`?category=${help}`)).open, [c.id]);
  assert.deepEqual((await ids('?q=beta')).open, [b.id]);
  assert.deepEqual((await ids('?q=BETA')).open, [b.id], 'case does not matter');
  assert.deepEqual((await ids(`?q=${a.id}`)).open, [a.id]);
  assert.deepEqual((await ids('?q=810000000000000033')).open, [c.id]);
  assert.deepEqual((await ids('?q=delta')).closed, [dm.id]);
  assert.deepEqual((await ids('?q=%25')).open, [], 'a wildcard is only text');
  assert.deepEqual((await ids('?q=_')).open, [], 'a wildcard is only text');
  assert.deepEqual((await ids('?view=mine&status=waiting')).open, []);
  // Bad filters are refused, not guessed.
  for (const query of ['?view=everyone', '?status=bogus', '?view=mine&view=all']) {
    assert.equal((await me.get(g(query))).status, 400, query);
  }
  // Another server's tickets never show, whatever is searched.
  const other = await webTicket('810000000000000035', 'alpha text', oGuild, OTHER_D_GUILD);
  assert.ok(!(await ids('?q=alpha')).open.includes(other.id));
  assert.ok(!(await ids(`?q=${other.id}`)).open.includes(other.id));
});

// --- two staff at once ---------------------------------------------------------------------------------------------

test('a reply is refused with the new messages when another staff replied first; force sends it anyway', async () => {
  const w = await webTicket();
  const bolt = await asInbox();
  const nova = await asInbox();
  const first = await bolt.get(g(`/${w.id}`));
  const seen = (await first.json()).lastId;
  // Nova answers first.
  assert.equal((await nova.post(g(`/${w.id}/reply`), { content: 'Nova here', seenUpTo: seen })).status, 200);
  // Bolt still has the old end of the conversation on screen.
  const late = await bolt.post(g(`/${w.id}/reply`), { content: 'Bolt here', seenUpTo: seen });
  assert.equal(late.status, 409);
  const body = await late.json();
  assert.equal(body.conflict, true);
  assert.equal(body.reason, 'conflict');
  assert.ok(body.messages.some((m) => m.kind === 'staff' && m.content === 'Nova here'));
  assert.deepEqual(
    (await tk.ticketMessages(w.id)).filter((m) => m.author_kind === 'staff').map((m) => m.content),
    ['Nova here'],
    'Bolt wrote nothing'
  );
  // "Send anyway".
  const forced = await bolt.post(g(`/${w.id}/reply`), { content: 'Bolt here', seenUpTo: seen, force: true });
  assert.equal(forced.status, 200);
  assert.deepEqual(
    (await tk.ticketMessages(w.id)).filter((m) => m.author_kind === 'staff').map((m) => m.content),
    ['Nova here', 'Bolt here']
  );
  // A reply that has seen everything goes through.
  const fresh = (await (await bolt.get(g(`/${w.id}`))).json()).lastId;
  assert.equal((await bolt.post(g(`/${w.id}/reply`), { content: 'Again', seenUpTo: fresh })).status, 200);
});

test('two replies at the same moment from the same view: one is written and one gets the 409', async () => {
  const w = await webTicket();
  const people = [await asInbox(), await asInbox(), await asInbox()];
  const seen = (await (await people[0].get(g(`/${w.id}`))).json()).lastId;
  const results = await Promise.all(
    people.map((p, i) => p.post(g(`/${w.id}/reply`), { content: `reply ${i}`, seenUpTo: seen }))
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409]);
  assert.equal((await tk.ticketMessages(w.id)).filter((m) => m.author_kind === 'staff').length, 1);
});

test('a DM ticket reply also meets a collision, and force sends', async () => {
  const dm = await dmTicket();
  const nova = await asInbox();
  const bolt = await asInbox();
  const seen = (await (await bolt.get(g(`/${dm.id}`))).json()).lastId;
  assert.equal((await nova.post(g(`/${dm.id}/reply`), { content: 'Nova', seenUpTo: seen })).status, 200);
  const late = await bolt.post(g(`/${dm.id}/reply`), { content: 'Bolt', seenUpTo: seen });
  assert.equal(late.status, 409);
  assert.ok((await late.json()).messages.some((m) => m.content === 'Nova'));
  assert.equal(
    (await bolt.post(g(`/${dm.id}/reply`), { content: 'Bolt', seenUpTo: seen, force: true })).status,
    200
  );
  // The app sends no seenUpTo: never refused.
  assert.equal((await bolt.app.post(g(`/${dm.id}/reply`), { content: 'From the app' })).status, 200);
});

test('assigning: the first one wins, a stale "expected" is 409 with who has it, and it can be handed back', async () => {
  const w = await webTicket();
  const nova = await asInbox({ name: 'Nova' });
  const bolt = await asInbox({ name: 'Bolt' });
  assert.equal((await nova.post(g(`/${w.id}/assign`), { assigneeId: nova.id, expected: null })).status, 200);
  const late = await bolt.post(g(`/${w.id}/assign`), { assigneeId: bolt.id, expected: null });
  assert.equal(late.status, 409);
  const body = await late.json();
  assert.equal(body.reason, 'assignee');
  assert.equal(body.current.id, nova.id);
  assert.equal(body.current.name, 'Nova');
  assert.equal((await tk.getTicket(w.id)).assignee_id, nova.id, 'unchanged');
  // Knowing who has it, Bolt takes it over.
  const ok = await bolt.post(g(`/${w.id}/assign`), { assigneeId: bolt.id, expected: nova.id });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).ticket.assignee.id, bolt.id);
  // Nobody-has-it is "expected: null" again after handing it back.
  assert.equal((await bolt.post(g(`/${w.id}/assign`), { assigneeId: null, expected: bolt.id })).status, 200);
  assert.equal((await tk.getTicket(w.id)).assignee_id, null);
  // The call has to say what it saw: leaving out `expected` is refused, not read as "nobody".
  assert.equal((await nova.post(g(`/${w.id}/assign`), { assigneeId: nova.id })).status, 400);
  assert.equal((await nova.post(g(`/${w.id}/assign`), { expected: null })).status, 400);
  assert.equal((await nova.post(g(`/${w.id}/assign`), { assigneeId: 5, expected: null })).status, 400);
});

test('two assignments at the same moment: exactly one wins', async () => {
  const w = await webTicket();
  const people = [await asInbox(), await asInbox(), await asInbox(), await asInbox()];
  const results = await Promise.all(
    people.map((p) => p.post(g(`/${w.id}/assign`), { assigneeId: p.id, expected: null }))
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409, 409]);
  const winner = (await tk.getTicket(w.id)).assignee_id;
  assert.equal(winner, people[results.findIndex((r) => r.status === 200)].id);
});

test('a ticket can be given to a staff-role holder, not to anyone else', async () => {
  const w = await webTicket();
  const me = await asInbox();
  const holder = fakeMember(NOVA, { roles: [STAFF_ROLE], name: 'Nova' });
  dGuild.members.cache.set(NOVA, holder);
  const stranger = fakeMember(BOLT, { roles: [], name: 'Bolt' });
  dGuild.members.cache.set(BOLT, stranger);
  const detail = await (await me.get(g(`/${w.id}`))).json();
  assert.ok(
    detail.assignable.some((p) => p.id === NOVA),
    'the staff-role holder is offered'
  );
  assert.ok(!detail.assignable.some((p) => p.id === BOLT), 'a stranger is not');
  const bad = await me.post(g(`/${w.id}/assign`), { assigneeId: BOLT, expected: null });
  assert.equal(bad.status, 400);
  assert.equal((await me.post(g(`/${w.id}/assign`), { assigneeId: NOVA, expected: null })).status, 200);
  assert.equal((await tk.getTicket(w.id)).assignee_id, NOVA);
});

test('the status, the topic and a closing message: the last write wins, and a solved ticket reopens', async () => {
  const w = await webTicket();
  const me = await asInbox();
  const { help } = await categoryIds();
  assert.equal(
    (await (await me.post(g(`/${w.id}/status`), { status: 'waiting' })).json()).ticket.state,
    'waiting'
  );
  assert.equal((await (await me.post(g(`/${w.id}/status`), { status: 'open' })).json()).ticket.state, 'open');
  const cat = await me.post(g(`/${w.id}/category`), { categoryId: help });
  assert.equal((await cat.json()).ticket.category.label, '❓ Help');
  assert.equal((await me.post(g(`/${w.id}/category`), { categoryId: 'nope' })).status, 400);
  assert.equal((await me.post(g(`/${w.id}/status`), { status: 'bogus' })).status, 400);
  const solved = await me.post(g(`/${w.id}/status`), { status: 'solved', content: 'All fixed' });
  assert.equal((await solved.json()).ticket.state, 'solved');
  assert.ok(
    (await tk.ticketMessages(w.id)).some((m) => m.author_kind === 'staff' && m.content === 'All fixed')
  );
  // A reply to a solved conversation is refused until it is opened again.
  assert.equal((await me.post(g(`/${w.id}/reply`), { content: 'late' })).status, 409);
  assert.equal((await (await me.post(g(`/${w.id}/status`), { status: 'open' })).json()).ticket.state, 'open');
  assert.equal((await me.post(g(`/${w.id}/reply`), { content: 'back again' })).status, 200);
  // A DM ticket cannot be reopened, and has no topic.
  const dm = await dmTicket();
  assert.equal((await me.post(g(`/${dm.id}/close`), {})).status, 200);
  assert.equal((await me.post(g(`/${dm.id}/status`), { status: 'open' })).status, 409);
  const dm2 = await dmTicket('810000000000000040');
  assert.equal((await me.post(g(`/${dm2.id}/category`), { categoryId: help })).status, 409);
});

test('typing: staff signal each other and the member, at most one every few seconds', async () => {
  const w = await webTicket();
  const nova = await asInbox({ name: 'Nova' });
  const bolt = await asInbox({ name: 'Bolt' });
  const stream = await openStream(g('/stream'), bolt);
  await until(() => hub._hubStats().streams === 1);
  assert.equal((await (await nova.post(g(`/${w.id}/typing`), {})).json()).sent, true);
  assert.equal((await (await nova.post(g(`/${w.id}/typing`), {})).json()).sent, false, 'throttled');
  assert.ok(await until(() => stream.events.some((e) => e.event === 'typing')));
  const typing = stream.events.find((e) => e.event === 'typing').data;
  assert.equal(typing.side, 'staff');
  assert.equal(typing.ticketId, w.id);
  assert.equal(typing.name, 'Nova');
  stream.close();
});

// --- replies: DM and web -------------------------------------------------------------------------------------------

test('a DM ticket reply still goes to the member as a DM with the text; a web reply sends no text anywhere', async () => {
  const sent = [];
  const original = runtime.clients.discord.users.fetch;
  runtime.clients.discord.users.fetch = async (id) => ({
    id,
    tag: `user${id}`,
    send: async (message) => {
      sent.push({ id, message });
    },
  });
  try {
    const dm = await dmTicket(MEMBER_A, 'by dm');
    const w = await webTicket('810000000000000041', 'by web');
    const me = await asInbox();
    const viaDm = await me.post(g(`/${dm.id}/reply`), { content: 'text for the DM ticket' });
    assert.equal(viaDm.status, 200);
    assert.equal((await viaDm.json()).delivered, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].id, MEMBER_A);
    assert.match(JSON.stringify(sent[0].message), /text for the DM ticket/);
    const viaWeb = await me.post(g(`/${w.id}/reply`), { content: 'text for the web ticket' });
    assert.equal(viaWeb.status, 200);
    await web.flushBackground();
    assert.equal(sent.length, 1, 'no DM for a web reply (and without a dashboard address no link either)');
    assert.ok(!JSON.stringify(sent).includes('text for the web ticket'));
    const msgs = await tk.ticketMessages(w.id);
    assert.ok(msgs.some((m) => m.author_kind === 'staff' && m.content === 'text for the web ticket'));
    assert.equal((await tk.getTicket(w.id)).waiting_on, 'member');
  } finally {
    runtime.clients.discord.users.fetch = original;
  }
});

test('reply lengths: 4000 for a web ticket, 2000 for a DM ticket; an empty reply and a closed ticket are refused', async () => {
  const me = await asInbox();
  const w = await webTicket();
  assert.equal((await me.post(g(`/${w.id}/reply`), { content: 'x'.repeat(4000) })).status, 200);
  const long = await me.post(g(`/${w.id}/reply`), { content: 'x'.repeat(4001) });
  assert.equal(long.status, 400);
  assert.equal((await long.json()).reason, 'too_long');
  assert.equal((await me.post(g(`/${w.id}/reply`), { content: '   ' })).status, 400);
  assert.equal((await me.post(g(`/${w.id}/reply`), { content: 5 })).status, 400);
  const dm = await dmTicket();
  assert.equal((await me.post(g(`/${dm.id}/reply`), { content: 'y'.repeat(2500) })).status, 200);
  const sentText = (await tk.ticketMessages(dm.id)).find((m) => m.author_kind === 'staff').content;
  assert.equal(sentText.length, 2000);
  await me.post(g(`/${dm.id}/close`), {});
  assert.equal((await me.post(g(`/${dm.id}/reply`), { content: 'late' })).status, 409);
});

test('a state change needs the CSRF token, like every write', async () => {
  const w = await webTicket();
  const me = await asInbox();
  for (const [path, body] of [
    [`/${w.id}/reply`, { content: 'hi' }],
    [`/${w.id}/notes`, { content: 'hi' }],
    [`/${w.id}/assign`, { assigneeId: null, expected: null }],
    [`/${w.id}/status`, { status: 'waiting' }],
    [`/${w.id}/category`, { categoryId: 'x' }],
    [`/${w.id}/typing`, {}],
    ['/saved-replies', { title: 'a', body: 'b' }],
  ]) {
    const res = await me.b.get(g(path), {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 403, path);
    await res.text();
  }
  assert.equal((await tk.getTicket(w.id)).waiting_on, 'staff');
});

// --- notes ---------------------------------------------------------------------------------------------------------

test('a note is written by Inbox, read by staff, and never reaches the member or a transcript', async () => {
  const sent = [];
  const original = runtime.clients.discord.users.fetch;
  runtime.clients.discord.users.fetch = async (id) => ({
    id,
    tag: `user${id}`,
    send: async (m) => sent.push(m),
  });
  try {
    const SECRET = 'internal-note-secret-4711';
    const w = await webTicket();
    const dm = await dmTicket('810000000000000051');
    const me = await asInbox({ name: 'Nova' });
    for (const t of [w, dm]) {
      const res = await me.post(g(`/${t.id}/notes`), { content: `${SECRET} ${t.id}` });
      assert.equal(res.status, 200);
      const note = (await res.json()).note;
      assert.equal(note.content, `${SECRET} ${t.id}`);
      assert.equal(note.author, 'Nova');
      assert.equal(note.authorId, me.id);
    }
    // Staff read them, after a cursor too.
    const one = await (await me.get(g(`/${w.id}`))).json();
    assert.equal(one.notes.length, 1);
    assert.equal(
      one.messages.some((m) => m.content.includes(SECRET)),
      false,
      'a note is not a message'
    );
    const after = await (await me.get(g(`/${w.id}/messages?after=0&notesAfter=${one.notes[0].id}`))).json();
    assert.deepEqual(after.notes, []);
    // A DM transcript has the conversation and no note.
    const transcript = await me.get(g(`/${dm.id}/transcript`));
    assert.equal(transcript.status, 200);
    assert.ok(!(await transcript.text()).includes(SECRET));
    // A staff reply and the closing of both tickets send nothing with a note in it.
    await me.post(g(`/${w.id}/reply`), { content: 'a normal reply' });
    await me.post(g(`/${dm.id}/close`), { content: 'closing' });
    await me.post(g(`/${w.id}/status`), { status: 'solved' });
    await web.flushBackground();
    assert.ok(!JSON.stringify(sent).includes(SECRET), 'no DM carries a note');
    // The member's own pages and API: nothing of a note anywhere.
    const raw = JSON.stringify([
      await tk.memberTicketMessages(D_GUILD, MEMBER_A, w.id),
      await tk.getMemberTicket(D_GUILD, MEMBER_A, w.id),
    ]);
    assert.ok(!raw.includes(SECRET));
    assert.equal((await tw.notesFor(w.id, D_GUILD)).length, 1, 'it is stored, in its own table');
  } finally {
    runtime.clients.discord.users.fetch = original;
  }
});

test('the member API and the member stream never carry a note', async () => {
  const SECRET = 'member-must-not-see-this-9001';
  // A member with a page of their own: signed in as that person, who is also in the server.
  const memberId = uid('37000000000');
  setProfiles({ discordId: memberId });
  profiles.discord.guilds = [];
  const mb = ownBrowser();
  await signIn(mb, 'discord');
  addMember(dGuild, memberId, 'Mira');
  const token = await tw.tokenFor(D_GUILD);
  const t = await webTicket(memberId, 'help me');
  const me = await asInbox({ name: 'Nova' });
  const stream = await openStream(`/api/v2/support/${token}/stream`, mb);
  assert.equal(stream.status, 200);
  await until(() => hub._hubStats().streams === 1);

  await me.post(g(`/${t.id}/notes`), { content: SECRET });
  await me.post(g(`/${t.id}/reply`), { content: 'We are on it' });
  await me.post(g(`/${t.id}/status`), { status: 'waiting' });
  await me.post(g(`/${t.id}/assign`), { assigneeId: me.id, expected: null });
  assert.ok(await until(() => stream.events.some((e) => e.event === 'message')));
  await settle();
  assert.ok(!stream.text.includes(SECRET), 'the member stream');
  assert.ok(!stream.events.some((e) => e.event === 'note'), 'no note event for a member');
  for (const path of ['', `/tickets/${t.id}`, `/tickets/${t.id}/messages?after=0`]) {
    const res = await mb.get(`/api/v2/support/${token}${path}`, { headers: { accept: 'application/json' } });
    assert.equal(res.status, 200, path);
    assert.ok(!(await res.text()).includes(SECRET), path);
  }
  stream.close();
});

test('notes: 2000 characters, empty is refused, and 30 a minute per person', async () => {
  const w = await webTicket();
  const me = await asInbox();
  assert.equal((await me.post(g(`/${w.id}/notes`), { content: 'n'.repeat(2000) })).status, 200);
  const long = await me.post(g(`/${w.id}/notes`), { content: 'n'.repeat(2001) });
  assert.equal(long.status, 400);
  assert.equal((await long.json()).reason, 'note_too_long');
  assert.equal((await me.post(g(`/${w.id}/notes`), { content: '  ' })).status, 400);
  assert.equal((await me.post(g(`/${w.id}/notes`), { content: { a: 1 } })).status, 400);
  let last = 200;
  for (let i = 0; i < 35 && last === 200; i += 1) {
    last = (await me.post(g(`/${w.id}/notes`), { content: `note ${i}` })).status;
  }
  assert.equal(last, 429);
});

// --- pictures ------------------------------------------------------------------------------------------------------

/** A member's picture in a web ticket, written through the core, with its file on disk. */
async function ticketWithImage() {
  const w = await webTicket();
  const png = await makePicture(40, 30, 'png');
  const { processTicketImage } = await import('../src/lib/ticketImages.js');
  const image = await processTicketImage(png, { owner: D_GUILD });
  const out = await web.addMemberMessage({
    ticket: w,
    member: dGuild.members.cache.get(MEMBER_A),
    content: '',
    image,
  });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.ok(out.fileId);
  return { ticket: w, fileId: out.fileId, messageId: out.message.id };
}

test('staff see a picture with the safe headers; View, other servers and made-up ids do not', async () => {
  const { ticket, fileId, messageId } = await ticketWithImage();
  const inbox = await asInbox();
  const edit = await asEdit();
  const view = await asView();
  const none = await staff({ roles: [OTHER_ROLE] });
  const notMine = await staff({ roles: [], guilds: [{ id: OTHER_D_GUILD, owner: true }] });

  const url = g(`/${ticket.id}/files/${fileId}`);
  for (const p of [inbox, edit]) {
    const res = await p.get(url);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/webp');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('content-security-policy'), "default-src 'none'; sandbox");
    assert.match(res.headers.get('content-disposition'), /^inline; filename="image-[0-9a-f]{8}\.webp"$/);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.equal(res.headers.get('vary'), 'Cookie');
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(bytes.subarray(0, 4).toString(), 'RIFF');
  }
  // An app (Bearer) token works too.
  assert.equal((await inbox.app.get(url)).status, 200);
  // The ticket shows the picture with its address.
  const one = await (await inbox.get(g(`/${ticket.id}`))).json();
  const msg = one.messages.find((m) => m.id === messageId);
  assert.equal(msg.files.length, 1);
  assert.equal(msg.files[0].url, url);
  assert.equal(msg.files[0].width, 40);
  // Not for View (403 by level), not for a person with no role, not through another server's address.
  assert.equal((await view.get(url)).status, 403);
  assert.equal((await view.app.get(url)).status, 403);
  assert.equal((await none.get(url)).status, 403);
  assert.equal((await notMine.get(g(`/${ticket.id}/files/${fileId}`, OTHER_D_GUILD))).status, 404);
  assert.equal((await notMine.get(url)).status, 403);
  // Other ticket, other server's ticket, a made-up and a malformed file id: the same 404.
  const other = await webTicket('810000000000000061');
  for (const bad of [
    g(`/${other.id}/files/${fileId}`),
    g(`/${ticket.id}/files/${'0'.repeat(32)}`),
    g(`/${ticket.id}/files/not-a-file`),
    g(`/${ticket.id}/files/${fileId.toUpperCase()}`),
    g(`/${ticket.id}/files/..%2F..%2Fetc`),
  ]) {
    assert.equal((await inbox.get(bad)).status, 404, bad);
  }
  // A restored database: the row is there, the file is not.
  await files.deleteFiles(D_GUILD, [fileId]);
  assert.equal((await inbox.get(url)).status, 404);
});

test('a staff reply with a picture: stored as a new file, shown to the member, refused for a DM ticket and for fakes', async () => {
  const w = await webTicket();
  const me = await asInbox();
  const png = await makePicture(60, 40, 'png');
  const form = upload(png, { name: 'shot.png' });
  form.append('content', 'see this');
  const res = await me.send(g(`/${w.id}/reply`), form);
  assert.equal(res.status, 200, await res.clone().text());
  const rows = await tw.filesFor(w.id, D_GUILD);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].uploader_kind, 'staff');
  assert.equal(rows[0].mime, 'image/webp');
  const stored = await files.readFile(D_GUILD, rows[0].id);
  assert.equal(stored.subarray(0, 4).toString(), 'RIFF', 'a new WebP, not the upload');
  const one = await (await me.get(g(`/${w.id}`))).json();
  assert.ok(one.messages.some((m) => m.content === 'see this' && m.files.length === 1));

  // A picture only (no text) is a message too.
  const bare = await me.send(g(`/${w.id}/reply`), upload(png));
  assert.equal(bare.status, 200, await bare.clone().text());
  assert.equal((await tw.filesFor(w.id, D_GUILD)).length, 2);

  // HTML called .png, and an SVG: refused, nothing stored.
  for (const bytes of [HTML]) {
    const bad = await me.send(g(`/${w.id}/reply`), upload(bytes, { name: 'x.png', type: 'image/png' }));
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).reason, 'image');
  }
  assert.equal((await tw.filesFor(w.id, D_GUILD)).length, 2);

  // A DM ticket carries text only (the text is there, so the picture is what is refused).
  const dm = await dmTicket();
  const dmForm = upload(png);
  dmForm.append('content', 'text and a picture');
  const toDm = await me.send(g(`/${dm.id}/reply`), dmForm);
  assert.equal(toDm.status, 400);
  assert.match((await toDm.json()).error, /web tickets/);
  assert.equal((await tk.ticketMessages(dm.id)).filter((m) => m.author_kind === 'staff').length, 0);
  assert.deepEqual(await tw.filesFor(dm.id, D_GUILD), []);

  // View may not upload.
  const view = await asView();
  const refused = await view.send(g(`/${w.id}/reply`), upload(png));
  assert.equal(refused.status, 403);
  assert.equal((await tw.filesFor(w.id, D_GUILD)).length, 2);
});

test('a staff picture reply honours the collision check too', async () => {
  const w = await webTicket();
  const nova = await asInbox();
  const bolt = await asInbox();
  const seen = (await (await bolt.get(g(`/${w.id}`))).json()).lastId;
  await nova.post(g(`/${w.id}/reply`), { content: 'first', seenUpTo: seen });
  const png = await makePicture(20, 20, 'png');
  const form = upload(png);
  form.append('seenUpTo', String(seen));
  const late = await bolt.send(g(`/${w.id}/reply`), form);
  assert.equal(late.status, 409);
  assert.equal((await tw.filesFor(w.id, D_GUILD)).length, 0, 'the picture was not kept');
  const again = upload(png);
  again.append('seenUpTo', String(seen));
  again.append('force', 'true');
  assert.equal((await bolt.send(g(`/${w.id}/reply`), again)).status, 200);
  assert.equal((await tw.filesFor(w.id, D_GUILD)).length, 1);
});

// --- saved replies -------------------------------------------------------------------------------------------------

test('saved replies: create, list, edit, delete, and the limits', async () => {
  const me = await asInbox();
  const made = await me.post(g('/saved-replies'), {
    title: 'Thanks',
    body: 'Thanks, we are looking into it',
  });
  assert.equal(made.status, 200);
  const { reply } = await made.json();
  assert.equal(reply.title, 'Thanks');
  const list = await (await me.get(g('/saved-replies'))).json();
  assert.deepEqual(
    list.replies.map((r) => r.title),
    ['Thanks']
  );
  assert.equal(list.max, 50);
  assert.equal(
    (await me.post(g(`/saved-replies/${reply.id}`), { title: 'Thanks!', body: 'Edited' })).status,
    200
  );
  assert.deepEqual(
    (await (await me.get(g('/saved-replies'))).json()).replies.map((r) => [r.title, r.body]),
    [['Thanks!', 'Edited']]
  );
  // The limits: 80 and 2000 characters, text required, a string.
  const cases = [
    [{ title: 'x'.repeat(81), body: 'b' }, 400],
    [{ title: 'x'.repeat(80), body: 'b' }, 200],
    [{ title: 't', body: 'b'.repeat(2001) }, 400],
    [{ title: 't', body: 'b'.repeat(2000) }, 200],
    [{ title: '', body: 'b' }, 400],
    [{ title: 't', body: '   ' }, 400],
    [{ title: 5, body: 'b' }, 400],
    [{ title: 't' }, 400],
  ];
  for (const [body, status] of cases) {
    assert.equal(
      (await me.post(g('/saved-replies'), body)).status,
      status,
      JSON.stringify(body).slice(0, 60)
    );
  }
  assert.equal(
    (await me.post(g(`/saved-replies/${reply.id}`), { title: 'x'.repeat(81), body: 'b' })).status,
    400
  );
  // 50 at most per server.
  const have = (await tw.listSavedReplies(D_GUILD)).length;
  for (let i = have; i < 50; i += 1) {
    assert.equal((await me.post(g('/saved-replies'), { title: `r${i}`, body: 'b' })).status, 200);
  }
  const over = await me.post(g('/saved-replies'), { title: 'one too many', body: 'b' });
  assert.equal(over.status, 409);
  assert.equal((await tw.listSavedReplies(D_GUILD)).length, 50);
  // Delete, and a deleted or unknown one is a 404; ids that are no ids too.
  assert.equal((await me.post(g(`/saved-replies/${reply.id}/delete`), {})).status, 200);
  assert.equal((await me.post(g(`/saved-replies/${reply.id}/delete`), {})).status, 404);
  assert.equal((await me.post(g(`/saved-replies/${reply.id}`), { title: 'a', body: 'b' })).status, 404);
  for (const id of ['abc', '0', '-1', '2147483648', '1.5']) {
    assert.equal((await me.post(g(`/saved-replies/${id}`), { title: 'a', body: 'b' })).status, 404, id);
    assert.equal((await me.post(g(`/saved-replies/${id}/delete`), {})).status, 404, id);
  }
  // Another server's reply is not found through this one.
  const theirs = await tw.createSavedReply(OTHER_D_GUILD, { title: 'Theirs', body: 'x', createdBy: 'y' });
  assert.equal((await me.post(g(`/saved-replies/${theirs.reply.id}/delete`), {})).status, 404);
  assert.equal((await tw.listSavedReplies(OTHER_D_GUILD)).length, 1);
});

test('a saved reply is the same text for Edit, and the names of the writers are the staff ids', async () => {
  const edit = await asEdit();
  const res = await edit.post(g('/saved-replies'), { title: 'Hello', body: 'Hi there\r\nsecond line\u0000' });
  assert.equal(res.status, 200);
  const { reply } = await res.json();
  assert.equal(reply.body, 'Hi there\nsecond line', 'line ends and NUL bytes are cleaned');
  const [row] = await tw.listSavedReplies(D_GUILD);
  assert.equal(row.created_by, edit.id);
});

// --- the live stream -----------------------------------------------------------------------------------------------

test('the stream: View gets that something changed, Inbox also gets notes and typing, never any text', async () => {
  const SECRET = 'text-that-must-not-travel';
  const w = await webTicket(MEMBER_A, SECRET);
  const view = await asView();
  const inbox = await asInbox();
  const author = await asEdit();
  const vs = await openStream(g('/stream'), view);
  const is = await openStream(g('/stream'), inbox);
  assert.equal(vs.status, 200);
  assert.equal(vs.headers.get('cache-control'), 'no-store');
  assert.equal(vs.headers.get('x-accel-buffering'), 'no');
  assert.equal(is.status, 200);
  await until(() => hub._hubStats().streams === 2);

  await author.post(g(`/${w.id}/notes`), { content: SECRET });
  await author.post(g(`/${w.id}/typing`), {});
  await author.post(g(`/${w.id}/reply`), { content: SECRET });
  await author.post(g(`/${w.id}/assign`), { assigneeId: author.id, expected: null });
  await author.post(g(`/${w.id}/status`), { status: 'waiting' });
  await author.post(g(`/${w.id}/category`), { categoryId: (await categoryIds()).help });
  // A new ticket and a DM ticket: the inbox hears of both.
  const fresh = await webTicket('810000000000000071');
  const dm = await dmTicket('810000000000000072');
  await tk.addTicketMessage(dm.id, { authorId: '810000000000000072', authorKind: 'user', content: SECRET });
  assert.ok(await until(() => is.events.some((e) => e.event === 'note')));
  assert.ok(await until(() => is.events.some((e) => e.event === 'ticket' && e.data.change === 'category')));
  await settle();
  assert.ok(is.events.some((e) => e.event === 'typing'));
  assert.ok(is.events.some((e) => e.event === 'message' && e.data.ticketId === w.id));
  assert.ok(is.events.some((e) => e.event === 'ticket' && e.data.ticketId === fresh.id));
  // View hears the same movements, but no note and no typing.
  assert.ok(vs.events.some((e) => e.event === 'message'));
  assert.ok(vs.events.some((e) => e.event === 'ticket'));
  assert.ok(!vs.events.some((e) => e.event === 'note' || e.event === 'typing'));
  // And none of them carries any text.
  for (const s of [vs, is]) assert.ok(!s.text.includes(SECRET));
  vs.close();
  is.close();
});

test('the stream closes with bye when the staff role is taken away, and a Bearer token cannot have one', async () => {
  _ticketStreamSettings.recheckEveryMs = 60;
  const p = await staff({ roles: [STAFF_ROLE], name: 'Roleholder' });
  const stream = await openStream(g('/stream'), p);
  assert.equal(stream.status, 200);
  await until(() => hub._hubStats().streams === 1);
  dGuild.members.cache.set(p.id, fakeMember(p.id, { roles: [] }));
  assert.ok(await until(() => stream.events.some((e) => e.event === 'bye')), 'bye');
  assert.equal(stream.events.find((e) => e.event === 'bye').data.reason, 'access');
  assert.ok(await until(() => stream.ended));
  assert.ok(await until(() => hub._hubStats().streams === 0));
  // A new stream is refused now.
  assert.equal((await call(p, D_GUILD, ['GET', '/stream'])).status, 403);
  // An app token reads the list, but a stream is for a browser session.
  const inbox = await asInbox();
  const viaToken = await inbox.app.get(g('/stream'));
  assert.equal(viaToken.status, 403);
  await viaToken.text();
});

test('the stream keeps going when the level drops to View, but then stops carrying notes', async () => {
  _ticketStreamSettings.recheckEveryMs = 60;
  const w = await webTicket();
  const p = await asInbox();
  const author = await asEdit();
  const stream = await openStream(g('/stream'), p);
  await until(() => hub._hubStats().streams === 1);
  await author.post(g(`/${w.id}/notes`), { content: 'first' });
  assert.ok(await until(() => stream.events.some((e) => e.event === 'note')));
  dGuild.members.cache.set(p.id, fakeMember(p.id, { roles: [VIEW], name: 'Nova' }));
  await new Promise((r) => setTimeout(r, 400));
  const before = stream.events.filter((e) => e.event === 'note').length;
  await author.post(g(`/${w.id}/notes`), { content: 'second' });
  await author.post(g(`/${w.id}/status`), { status: 'waiting' });
  assert.ok(await until(() => stream.events.filter((e) => e.event === 'ticket').length >= 1));
  await settle();
  assert.equal(stream.events.filter((e) => e.event === 'note').length, before, 'no note after the drop');
  assert.ok(!stream.events.some((e) => e.event === 'bye'));
  stream.close();
});

test('staff streams and member streams do not push each other out, and a person never holds more than five', async () => {
  const memberId = uid('37000000000');
  setProfiles({ discordId: memberId });
  profiles.discord.guilds = [];
  const mb = ownBrowser();
  await signIn(mb, 'discord');
  addMember(dGuild, memberId, 'Mira');
  const token = await tw.tokenFor(D_GUILD);
  const member = await openStream(`/api/v2/support/${token}/stream`, mb);
  assert.equal(member.status, 200);
  const p = await asInbox();
  // Inbox tabs keep opening: the oldest ones are told "replaced" to make room, and the member's stream stays.
  const tabs = [];
  for (let i = 0; i < 6; i += 1) tabs.push(await openStream(g('/stream'), p));
  assert.ok(await until(() => tabs[0].events.some((e) => e.event === 'bye')), 'the oldest tab got bye');
  assert.equal(tabs[0].events.find((e) => e.event === 'bye').data.reason, 'replaced');
  assert.ok(
    tabs[5].events.every((e) => e.event !== 'bye'),
    'the newest tab stays'
  );
  assert.ok(!member.events.some((e) => e.event === 'bye'), 'the member stream stayed');
  const open = hub._hubStats().streams;
  // 1 member stream + 3 inbox streams: the caps are 2 and 3, so the six tabs left three open.
  assert.equal(open, 4, `${open} streams: the member's one and the three newest inbox tabs`);
  for (const s of [member, ...tabs]) s.close();
});

test('the live stream of one server never carries the events of another', async () => {
  const w = await webTicket();
  const other = await webTicket('810000000000000081', 'other server', oGuild, OTHER_D_GUILD);
  const p = await staff({ roles: [], guilds: [{ id: D_GUILD, owner: true }] });
  const stream = await openStream(g('/stream'), p);
  assert.equal(stream.status, 200);
  await until(() => hub._hubStats().streams === 1);
  await web.addStaffNote({ guildId: OTHER_D_GUILD, ticket: other, staffId: NOVA, content: 'elsewhere' });
  await staffReply(other, 'elsewhere too');
  await settle();
  assert.deepEqual(
    stream.events.filter((e) => e.data?.ticketId === other.id),
    []
  );
  await web.addStaffNote({ guildId: D_GUILD, ticket: w, staffId: NOVA, content: 'here' });
  assert.ok(await until(() => stream.events.some((e) => e.event === 'note' && e.data.ticketId === w.id)));
  stream.close();
});

test('the list of an open Fluxer-free test app still answers for a server with no web tickets', async () => {
  await setGuildModule(D_GUILD, 'tickets', {
    enabled: true,
    config: normaliseTicketsConfig({ staffRoles: [] }),
  });
  const dm = await dmTicket();
  const me = await asEdit();
  const list = await (await me.get(g(''))).json();
  assert.deepEqual(
    list.open.map((t) => t.id),
    [dm.id]
  );
  assert.equal(list.webOn, false);
  assert.deepEqual(list.categories, []);
  const one = await (await me.get(g(`/${dm.id}`))).json();
  assert.equal(one.ticket.source, 'dm');
  assert.deepEqual(one.categories, []);
  void F_GUILD;
});

test('a ticket is unread until a person with Inbox access has opened it', async () => {
  const w = await webTicket();
  const me = await asInbox();
  const view = await asView();
  const unread = async (p) => (await (await p.get(g(''))).json()).open.find((t) => t.id === w.id).unread;
  assert.equal(await unread(me), true);
  // Looking at the list, or reading as View, leaves it unread.
  assert.equal(await unread(view), true);
  await me.get(g(`/${w.id}`));
  assert.equal(await unread(me), false);
  // A new message from the member makes it unread again.
  const member = dGuild.members.cache.get(MEMBER_A);
  await new Promise((r) => setTimeout(r, 5));
  await web.addMemberMessage({ ticket: w, member, content: 'still there?' });
  assert.equal(await unread(me), true);
});

test('huge or odd cursors in the address are read as "everything" or "from the start", never an error', async () => {
  const w = await webTicket();
  const me = await asInbox();
  await me.post(g(`/${w.id}/notes`), { content: 'a note' });
  for (const [after, notesAfter] of [
    ['99999999999999999999', '99999999999999999999'],
    ['3000000000', '2147483648'],
    ['-5', 'abc'],
    ['1e3', ''],
    ['0', '0'],
  ]) {
    const res = await me.get(g(`/${w.id}/messages?after=${after}&notesAfter=${notesAfter}`));
    assert.equal(res.status, 200, `${after} ${notesAfter}`);
    await res.text();
  }
  const past = await (
    await me.get(g(`/${w.id}/messages?after=99999999999999999999&notesAfter=3000000000`))
  ).json();
  assert.deepEqual(past.messages, []);
  assert.deepEqual(past.notes, []);
  const all = await (await me.get(g(`/${w.id}/messages?after=-5&notesAfter=abc`))).json();
  assert.equal(all.messages.length, 1);
  assert.equal(all.notes.length, 1);
  // A reply that says it has seen something past int32 has "seen everything", and is not a 500.
  assert.equal(
    (await me.post(g(`/${w.id}/reply`), { content: 'ok', seenUpTo: '99999999999999999999' })).status,
    200
  );
  assert.equal((await me.post(g(`/${w.id}/reply`), { content: 'ok', seenUpTo: 'junk' })).status, 409);
});

// --- review fixes ------------------------------------------------------------------------------------------------

test('a closing message is checked before anything is closed: 2000 for a DM ticket, 4000 for a web ticket', async () => {
  const me = await asInbox();
  const sent = [];
  const original = runtime.clients.discord.users.fetch;
  runtime.clients.discord.users.fetch = async (id) => ({ id, tag: 'x', send: async (m) => sent.push(m) });
  try {
    const dm = await dmTicket();
    const tooLongDm = await me.post(g(`/${dm.id}/status`), { status: 'solved', content: 'x'.repeat(2001) });
    assert.equal(tooLongDm.status, 400);
    const body = await tooLongDm.json();
    assert.equal(body.reason, 'too_long');
    assert.match(body.error, /at most 2000 characters/);
    assert.equal((await tk.getTicket(dm.id)).status, 'open', 'not closed');
    assert.equal(sent.length, 0);
    assert.ok(!(await tk.ticketMessages(dm.id)).some((m) => m.author_kind === 'staff'), 'nothing was stored');
    // 5000 characters used to close the ticket and then fail with a 500
    assert.equal(
      (await me.post(g(`/${dm.id}/status`), { status: 'solved', content: 'x'.repeat(5000) })).status,
      400
    );
    assert.equal((await tk.getTicket(dm.id)).status, 'open');
    // exactly the limit works, and the member gets it
    const ok = await me.post(g(`/${dm.id}/status`), { status: 'solved', content: 'y'.repeat(2000) });
    assert.equal(ok.status, 200);
    assert.equal((await tk.getTicket(dm.id)).status, 'closed');
    assert.ok(sent.length >= 1);

    const w = await webTicket('810000000000000051');
    assert.equal(
      (await me.post(g(`/${w.id}/status`), { status: 'solved', content: 'x'.repeat(4001) })).status,
      400
    );
    assert.equal((await tk.getTicket(w.id)).status, 'open');
    assert.equal(
      (await me.post(g(`/${w.id}/status`), { status: 'solved', content: 'x'.repeat(4000) })).status,
      200
    );
    const closing = (await tk.ticketMessages(w.id)).find((m) => m.author_kind === 'staff');
    assert.equal(closing.content.length, 4000, 'the whole text, not a silent cut');
  } finally {
    runtime.clients.discord.users.fetch = original;
  }
});

test('DM replies at the same moment from the same view: one is written and sent, the others get the 409', async () => {
  const dm = await dmTicket();
  const sent = [];
  const original = runtime.clients.discord.users.fetch;
  // A slow DM, like Discord's: the old check ran before it and let every request through.
  runtime.clients.discord.users.fetch = async (id) => ({
    id,
    tag: 'x',
    send: async (m) => {
      await new Promise((r) => setTimeout(r, 120));
      sent.push(m);
    },
  });
  try {
    const people = [await asInbox(), await asInbox(), await asInbox(), await asInbox(), await asInbox()];
    const seen = (await (await people[0].get(g(`/${dm.id}`))).json()).lastId;
    const results = await Promise.all(
      people.map((p, i) => p.post(g(`/${dm.id}/reply`), { content: `Reply ${i}`, seenUpTo: seen }))
    );
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409, 409, 409]);
    const staffRows = (await tk.ticketMessages(dm.id)).filter((m) => m.author_kind === 'staff');
    assert.equal(staffRows.length, 1);
    assert.equal(sent.length, 1, 'one DM, for the one reply that was written');
    const loser = results.find((r) => r.status === 409);
    assert.ok(Array.isArray((await loser.json()).messages));
    assert.equal((await tk.getTicket(dm.id)).waiting_on, 'member');
  } finally {
    runtime.clients.discord.users.fetch = original;
  }
});

test('a DM that fails after the reply is written marks the reply as not delivered, as before', async () => {
  const dm = await dmTicket();
  const original = runtime.clients.discord.users.fetch;
  runtime.clients.discord.users.fetch = async (id) => ({
    id,
    tag: 'x',
    send: async () => {
      throw new Error('Cannot send messages to this user');
    },
  });
  try {
    const me = await asInbox();
    const res = await me.post(g(`/${dm.id}/reply`), { content: 'Hello?' });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).delivered, false);
    const row = (await tk.ticketMessages(dm.id)).find((m) => m.author_kind === 'staff');
    assert.equal(row.content, 'Hello?');
    assert.equal(Number(row.delivered), 0, 'the staff see that the member did not get it');
  } finally {
    runtime.clients.discord.users.fetch = original;
  }
});

test('a repeated q or category in the list is refused like a repeated view or status', async () => {
  const me = await asEdit();
  for (const query of [
    '?q=a&q=b',
    '?category=a&category=b',
    '?view=all&view=mine',
    '?status=open&status=open',
  ]) {
    const res = await me.get(g(query));
    assert.equal(res.status, 400, query);
  }
  assert.equal((await me.get(g('?q=a&category=b'))).status, 200);
});

test('an assignment that was made is not reported as failed when the "joined" line is busy', async () => {
  const w = await webTicket();
  const nova = await asInbox({ name: 'Nova' });
  const original = web._hooks.addJoinedLine;
  let calls = 0;
  web._hooks.addJoinedLine = async () => {
    calls += 1;
    throw new tk.TicketBusyError();
  };
  try {
    const res = await nova.post(g(`/${w.id}/assign`), { assigneeId: nova.id, expected: null });
    assert.equal(res.status, 200, 'the assignment won, so the answer is a success');
    assert.equal(calls, 3, 'the line was tried again before it was left out');
    assert.equal((await tk.getTicket(w.id)).assignee_id, nova.id);
  } finally {
    web._hooks.addJoinedLine = original;
  }
});

test('the list and the conversation give the same name and picture for a member who is not cached', async () => {
  const id = '810000000000000071';
  const w = await webTicket(id);
  const member = dGuild.members.cache.get(id);
  // As on Fluxer: the member is not cached, so the name and picture have to be looked up.
  dGuild.members.cache.delete(id);
  const original = dGuild.members.fetch;
  dGuild.members.fetch = async (wanted) => (wanted === id ? member : null);
  try {
    const inbox = await asInbox();
    const list = await (await inbox.get(g(''))).json();
    const row = [...list.open, ...list.closed].find((r) => r.id === w.id);
    assert.equal(row.user, member.displayName);
    assert.equal(row.avatar, 'https://cdn.example/avatars/810000000000000071.png');
    const one = await (await inbox.get(g(`/${w.id}`))).json();
    assert.equal(one.member.name, row.user);
    assert.ok(one.member.avatar, 'the card has the same picture source');
    assert.equal(one.messages.find((m) => m.kind === 'user')?.author, row.user);
  } finally {
    if (original) dGuild.members.fetch = original;
    else delete dGuild.members.fetch;
  }
});

test('the closing DM mentions the transcript only when the file went with it', async () => {
  const me = await asInbox();
  const original = runtime.clients.discord.users.fetch;
  const text = (m) => JSON.stringify(m.embeds.map((e) => e.toJSON?.() ?? e));
  try {
    // The file goes through: the sentence is there.
    const sentOk = [];
    runtime.clients.discord.users.fetch = async (id) => ({ id, tag: 'x', send: async (m) => sentOk.push(m) });
    const first = await dmTicket();
    assert.equal((await me.post(g(`/${first.id}/status`), { status: 'solved' })).status, 200);
    assert.equal(sentOk.length, 1);
    assert.equal(sentOk[0].files.length, 1);
    assert.match(text(sentOk[0]), /transcript of this conversation is attached/);

    // The send with the file fails: the retry has no file and no sentence about one (with and without a closing message).
    for (const content of [undefined, 'Thanks, all done.']) {
      const sentFallback = [];
      runtime.clients.discord.users.fetch = async (id) => ({
        id,
        tag: 'x',
        send: async (m) => {
          if (m.files?.length) throw new Error('Request entity too large');
          sentFallback.push(m);
        },
      });
      const next = await dmTicket();
      assert.equal((await me.post(g(`/${next.id}/status`), { status: 'solved', content })).status, 200);
      assert.equal(sentFallback.length, 1);
      assert.equal(sentFallback[0].files, undefined);
      assert.doesNotMatch(text(sentFallback[0]), /transcript/i, String(content));
    }
  } finally {
    runtime.clients.discord.users.fetch = original;
  }
});
