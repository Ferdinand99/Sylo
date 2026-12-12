// The member side of web tickets through the real Express app (both logins on, helpers/oauthApp.js):
// /api/v2/support/<token>. The rules under test:
//   - every visitor who may not use it gets the SAME 404 (same status, same body): signed out, an app (Bearer) token,
//     a signed-in person who is no member, a member of another server, the wrong platform, an unknown or replaced token,
//     web tickets off, and, on a ticket route, somebody else's ticket, a ticket of another server, a bad id, an id past
//     int32;
//   - CSRF, the length and rate limits, the one-open-ticket limit, a solved ticket;
//   - an image is checked, stored as a new file and served only to its owner, with the headers that make it inert;
//   - the live stream carries pushes for the member's own tickets only, never a note or text, and closes when the
//     member's access ends.
import './helpers/trustLoopbackProxy.js';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  D_GUILD,
  F_GUILD,
  OTHER_D_GUILD,
  browser,
  memberFetches,
  profiles,
  setProfiles,
  signIn,
  startOAuthApp,
  uid,
} from './helpers/oauthApp.js';
import { HTML, makePicture, upload } from './helpers/collectibleFixtures.js';

await startOAuthApp();

const files = await import('../src/lib/ticketFiles.js');
const root = mkdtempSync(join(tmpdir(), 'sylo-support-files-'));
files._setRootForTests(root);
test.after(() => rmSync(root, { recursive: true, force: true }));

const { runtime } = await import('../src/runtime.js');
const { setGuildModule } = await import('../src/db/modules.js');
const { createApiToken } = await import('../src/db/apiTokens.js');
const { findIdentity } = await import('../src/db/accounts.js');
const { normaliseTicketsConfig } = await import('../src/modules/tickets.js');
const web = await import('../src/modules/ticketsWeb.js');
const hub = await import('../src/web/lib/ticketHub.js');
const tk = await import('../src/db/tickets.js');
const { tokenFor, rotateToken } = await import('../src/db/ticketWeb.js');
const { _forgetNotMembers, _streamSettings } = await import('../src/web/routes/v2Support.js');
const { purgeGuild } = await import('../src/db/purge.js');

const FKEY = `fluxer:${F_GUILD}`;
const dGuild = runtime.clients.discord.guilds.cache.get(D_GUILD);
const oGuild = runtime.clients.discord.guilds.cache.get(OTHER_D_GUILD);
const fGuild = runtime.clients.fluxer.guilds.cache.get(F_GUILD);
const NOVA = '820000000000000001';
const BOLT = '820000000000000002';
const STAFF_ROLE = '830000000000000001';
const NOT_FOUND = JSON.stringify({ error: 'Not found' });
const ICON = `https://cdn.discordapp.com/icons/${D_GUILD}/a1b2c3.png?size=128`;

// Staff of the fake servers: a name and a picture, so a reply can be shown (or hidden).
const staffMember = (id, name) => ({
  id,
  displayName: name,
  user: { id, bot: false, username: name.toLowerCase(), tag: `${name}#0001`, globalName: null },
  roles: { cache: { has: (r) => r === STAFF_ROLE } },
  displayAvatarURL: () => `https://cdn.example/avatars/${id}.png`,
});
for (const g of [dGuild, oGuild, fGuild]) {
  g.members.cache.set(NOVA, staffMember(NOVA, 'Nova'));
  g.members.cache.set(BOLT, staffMember(BOLT, 'Bolt'));
}
web._hooks.notifyActivity = () => Promise.resolve({ sent: 0, recipients: [] });

const CATEGORIES = [
  { name: 'Report', emoji: '🚨', description: 'Report a problem', prompt: 'What happened?' },
  { name: 'Help', emoji: '❓' },
];

/** Switch web tickets on (or off) in a server, with the two categories above. */
async function enable(key, { web: over = {}, on = true } = {}) {
  await setGuildModule(key, 'tickets', {
    enabled: on,
    config: normaliseTicketsConfig({
      staffRoles: [STAFF_ROLE],
      web: { enabled: true, categories: CATEGORIES, maxOpenPerMember: 3, ...over },
    }),
  });
}
const categoryIds = async (key) => {
  const { web: w } = await web.webSettings(key);
  return { report: w.categories[0].id, help: w.categories[1].id };
};

let clients = 0;
/** A browser that sends its requests from an address of its own (the per-client limits do not add up). */
function ownBrowser() {
  const b = browser();
  const ip = `10.7.${Math.floor(++clients / 250)}.${clients % 250}`;
  const get = (path, init = {}) =>
    b.get(path, { ...init, headers: { ...init.headers, 'x-forwarded-for': ip } });
  return { ...b, get };
}

const guildOf = (key) => (key === FKEY ? fGuild : key === OTHER_D_GUILD ? oGuild : dGuild);
function addMember(guild, id, name) {
  const member = {
    id,
    displayName: name,
    user: { id, bot: false, username: name.toLowerCase(), tag: `${name}#0001`, globalName: null },
    roles: { cache: new Map() },
    displayAvatarURL: () => `https://cdn.example/avatars/${id}.png`,
  };
  guild.members.cache.set(id, member);
  return member;
}

/**
 * A signed-in person: `member` lists the servers (keys) they are a member of. Returns JSON helpers that call the member
 * API of a server by its token, with the CSRF token, and a Bearer variant.
 */
async function person(name, { member = [D_GUILD], platform = 'discord' } = {}) {
  const id = uid('37000000000');
  if (platform === 'discord') setProfiles({ discordId: id });
  else setProfiles({ fluxerId: id });
  profiles.discord.guilds = [];
  profiles.fluxer.guilds = [];
  const b = ownBrowser();
  await signIn(b, platform);
  for (const key of member) addMember(guildOf(key), id, name);
  const csrf = (await (await b.get('/api/v2/csrf')).json()).token;
  const { accountId } = await findIdentity(platform, id);
  const { token: bearer } = await createApiToken(accountId, { deviceName: 'iPhone', ttlMs: 60_000 });
  const json = { accept: 'application/json', 'content-type': 'application/json' };
  const api = (token, path = '') => `/api/v2/support/${token}${path}`;
  const me = {
    id,
    name,
    accountId,
    b,
    csrf,
    get: (token, path = '', headers = {}) =>
      b.get(api(token, path), { headers: { accept: 'application/json', ...headers } }),
    post: (token, path, body = {}, { csrfToken = csrf, headers = {} } = {}) =>
      b.get(api(token, path), {
        method: 'POST',
        headers: { ...json, ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}), ...headers },
        body: JSON.stringify(body),
      }),
    send: (token, path, body, headers = {}) =>
      b.get(api(token, path), { method: 'POST', headers: { 'x-csrf-token': csrf, ...headers }, body }),
    bearer: (token, path = '', init = {}) =>
      ownBrowser().get(api(token, path), {
        ...init,
        headers: { accept: 'application/json', authorization: `Bearer ${bearer}`, ...init.headers },
      }),
  };
  return me;
}

/** A signed-out browser. */
function anonymous() {
  const b = ownBrowser();
  return {
    get: (token, path = '') =>
      b.get(`/api/v2/support/${token}${path}`, { headers: { accept: 'application/json' } }),
    post: (token, path, body = {}) =>
      b.get(`/api/v2/support/${token}${path}`, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
  };
}

const memberOfServer = (key, id) => guildOf(key).members.cache.get(id);
const body = async (res) => [res.status, await res.text()];

/** Start a conversation as `p` straight through the core (what the route would do), returns the ticket row. */
async function ticketFor(p, key = D_GUILD, content = 'hello') {
  const { report } = await categoryIds(key);
  const out = await web.startWebTicket({
    guild: guildOf(key),
    member: memberOfServer(key, p.id),
    categoryId: report,
    content,
  });
  assert.equal(out.ok, true, JSON.stringify(out));
  return out.ticket;
}
const staffReply = (ticket, content, staffId = NOVA) =>
  web.addStaffWebReply({ guildId: ticket.guild_id, ticket, staffId, content });

beforeEach(async () => {
  web._resetLimits();
  hub._resetHub();
  _streamSettings.recheckEveryMs = 60_000;
  _forgetNotMembers();
  for (const key of [D_GUILD, OTHER_D_GUILD, FKEY]) await purgeGuild(key);
  for (const g of [dGuild, oGuild, fGuild]) {
    for (const id of [...g.members.cache.keys()]) if (id !== NOVA && id !== BOLT) g.members.cache.delete(id);
  }
  await enable(D_GUILD);
  await enable(OTHER_D_GUILD);
  await enable(FKEY);
});

// --- who may open it ---------------------------------------------------------------------------------------------------

test('everyone who may not use the member API gets the one 404, on every route', async () => {
  const alice = await person('Alice', { member: [D_GUILD, OTHER_D_GUILD] });
  const carol = await person('Carol', { member: [] }); // signed in, in no server
  const eve = await person('Eve', { member: [OTHER_D_GUILD] }); // a member, but of another server
  const flo = await person('Flo', { member: [] }); // a Discord account and a Fluxer server
  const token = await tokenFor(D_GUILD);
  const fToken = await tokenFor(FKEY);
  const ticket = await ticketFor(alice);
  const file = '0123456789abcdef0123456789abcdef';

  // Every route of the router, with a body that would do something if it were allowed.
  const routes = [
    ['GET', ''],
    ['POST', '/tickets', { categoryId: '1', content: 'x' }],
    ['GET', `/tickets/${ticket.id}`],
    ['GET', `/tickets/${ticket.id}/messages?after=0`],
    ['POST', `/tickets/${ticket.id}/messages`, { content: 'x' }],
    ['POST', `/tickets/${ticket.id}/typing`, {}],
    ['GET', `/tickets/${ticket.id}/files/${file}`],
    ['GET', '/stream'],
  ];
  const call = (p, t, [method, path, payload]) =>
    method === 'GET' ? p.get(t, path) : p.post(t, path, payload);

  // The member herself gets through (the control: the routes are real and the ticket is hers).
  assert.equal((await alice.get(token)).status, 200);
  assert.equal((await alice.get(token, `/tickets/${ticket.id}`)).status, 200);

  const cases = [
    ['a signed-in person who is no member', carol, token],
    ['a member of another server', eve, token],
    ['a Discord account on a Fluxer server', flo, fToken],
    ['an unknown token', alice, '0123456789abcdef0123456789abcdef'],
    ['a token that is no token', alice, 'not-a-token'],
    ['an upper-case token', alice, token.toUpperCase()],
  ];
  for (const [what, p, t] of cases) {
    for (const route of routes) {
      const res = await call(p, t, route);
      assert.deepEqual(await body(res), [404, NOT_FOUND], `${what}: ${route[0]} ${route[1]}`);
    }
  }

  // An app token never counts, even for a member who owns the ticket.
  for (const route of routes) {
    const res =
      route[0] === 'GET'
        ? await alice.bearer(token, route[1])
        : await alice.bearer(token, route[1], {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(route[2]),
          });
    assert.deepEqual(await body(res), [404, NOT_FOUND], `a Bearer token: ${route[0]} ${route[1]}`);
  }

  // Signed out: the same 404 for a GET. (A POST without a session has no CSRF token to send: see the next test.)
  const out = anonymous();
  for (const route of routes.filter((r) => r[0] === 'GET')) {
    assert.deepEqual(await body(await out.get(token, route[1])), [404, NOT_FOUND], `signed out: ${route[1]}`);
  }
});

test('a signed-out POST is refused the same way whatever the address', async () => {
  const token = await tokenFor(D_GUILD);
  const out = anonymous();
  const real = await body(await out.post(token, '/tickets', { categoryId: '1', content: 'x' }));
  const fake = await body(
    await out.post('0123456789abcdef0123456789abcdef', '/tickets', { categoryId: '1', content: 'x' })
  );
  assert.deepEqual(real, fake);
  assert.equal(real[0], 403);
});

test('web tickets off, the module off or a replaced link gives the same 404 as everything else', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  assert.equal((await alice.get(token)).status, 200);
  await enable(D_GUILD, { web: { enabled: false } });
  assert.deepEqual(await body(await alice.get(token)), [404, NOT_FOUND]);
  await enable(D_GUILD, { on: false });
  assert.deepEqual(await body(await alice.get(token)), [404, NOT_FOUND]);
  await enable(D_GUILD);
  assert.equal((await alice.get(token)).status, 200);
  const fresh = await rotateToken(D_GUILD);
  assert.deepEqual(await body(await alice.get(token)), [404, NOT_FOUND], 'the old link is dead');
  assert.equal((await alice.get(fresh)).status, 200);
});

test("another person's ticket, a ticket of another server and every bad id give the 404 of an id that is nothing", async () => {
  const alice = await person('Alice', { member: [D_GUILD, OTHER_D_GUILD] });
  const bob = await person('Bob');
  const token = await tokenFor(D_GUILD);
  const oToken = await tokenFor(OTHER_D_GUILD);
  const bobs = await ticketFor(bob);
  const hers = await ticketFor(alice);
  const inOther = await ticketFor(alice, OTHER_D_GUILD);
  const nothing = await body(await alice.get(token, '/tickets/999999'));
  assert.deepEqual(nothing, [404, NOT_FOUND]);

  const ids = [
    bobs.id, // someone else's, next to hers in the sequence
    inOther.id, // hers, but in another server (asked with this server's token)
    'abc',
    '-1',
    '0',
    '1.5',
    '1e3',
    '%00',
    ' 1',
    '2147483648', // one past int32
    '3000000000',
    String(2 ** 53),
    '9'.repeat(30),
    '99999999999',
  ];
  for (const id of ids) {
    for (const [method, path, payload] of [
      ['GET', `/tickets/${id}`],
      ['GET', `/tickets/${id}/messages`],
      ['POST', `/tickets/${id}/messages`, { content: 'hello' }],
      ['POST', `/tickets/${id}/typing`, {}],
      ['GET', `/tickets/${id}/files/0123456789abcdef0123456789abcdef`],
    ]) {
      const res = method === 'GET' ? await alice.get(token, path) : await alice.post(token, path, payload);
      assert.deepEqual(await body(res), nothing, `${method} ${path}`);
    }
  }
  // Nothing was written into the ticket that is not hers.
  assert.equal((await tk.ticketMessages(bobs.id)).length, 1);
  // And the same two tickets are open to their own owners with their own tokens.
  assert.equal((await alice.get(oToken, `/tickets/${inOther.id}`)).status, 200);
  assert.equal((await alice.get(token, `/tickets/${hers.id}`)).status, 200);
  assert.equal((await bob.get(token, `/tickets/${bobs.id}`)).status, 200);
  // Hers in the other server is not in this server's list either.
  const list = await (await alice.get(token)).json();
  assert.deepEqual(
    list.tickets.map((t) => t.id),
    [hers.id]
  );
});

test('a DM ticket is never open through the member API, even to its owner', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const dm = await tk.createTicket(D_GUILD, alice.id);
  assert.deepEqual(await body(await alice.get(token, `/tickets/${dm.id}`)), [404, NOT_FOUND]);
  assert.deepEqual(
    await body(await alice.post(token, `/tickets/${dm.id}/messages`, { content: 'into a DM ticket' })),
    [404, NOT_FOUND]
  );
  assert.equal((await tk.ticketMessages(dm.id)).length, 0);
});

test('a member who leaves the server loses the page at once', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  assert.equal((await alice.get(token)).status, 200);
  dGuild.members.cache.delete(alice.id);
  assert.deepEqual(await body(await alice.get(token)), [404, NOT_FOUND]);
});

// --- what the page is given --------------------------------------------------------------------------------------------

test('the server icon address is given only when the server has an icon', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  dGuild.iconURL = () => ICON;
  try {
    const data = await (await alice.get(token)).json();
    assert.equal(data.guild.icon, `/support/${token}/icon`);
    assert.equal((await alice.get(token)).status, 200);
  } finally {
    dGuild.iconURL = () => null;
  }
  const none = await (await alice.get(token)).json();
  assert.equal(none.guild.icon, null);
});

test('the first answer has the server, the person, the categories, the limits and their tickets', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const t = await ticketFor(alice, D_GUILD, 'first message');
  const res = await alice.get(token);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('cache-control'), /private, no-store/);
  const data = await res.json();
  assert.equal(data.guild.name, 'D-main');
  // The server has no icon here: no address is given (the page shows initials, and no request 404s).
  assert.equal(data.guild.icon, null);
  assert.equal(data.viewer.id, alice.id);
  assert.equal(data.viewer.name, 'Alice');
  assert.deepEqual(
    data.categories.map((c) => [c.name, c.emoji, c.description, c.prompt]),
    [
      ['Report', '🚨', 'Report a problem', 'What happened?'],
      ['Help', '❓', '', ''],
    ]
  );
  assert.equal(data.limits.messageMaxLength, 4000);
  assert.equal(data.limits.imageMaxBytes, 8 * 1024 * 1024);
  assert.equal(data.limits.maxOpenPerMember, 3);
  assert.equal(data.limits.openNow, 1);
  assert.equal(data.dmOnReply, true);
  assert.equal(data.tickets.length, 1);
  assert.deepEqual(
    {
      id: data.tickets[0].id,
      state: data.tickets[0].state,
      unread: data.tickets[0].unread,
      preview: data.tickets[0].preview,
    },
    { id: t.id, state: 'open', unread: false, preview: 'first message' }
  );
  // Nothing of the staff side or of other servers is in it.
  const text = JSON.stringify(data);
  for (const secret of ['assignee', 'user_id', 'guild_id', alice.id.slice(0, 6) + '0000']) {
    assert.ok(!text.includes(`"${secret}"`), secret);
  }
});

test('a staff reply shows as "New reply" until the ticket is opened, with the staff name and picture', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const t = await ticketFor(alice);
  await staffReply(t, 'Hello Alice');
  const listed = (await (await alice.get(token)).json()).tickets[0];
  assert.equal(listed.unread, true);
  assert.equal(listed.state, 'waiting');
  assert.equal(listed.preview, 'Hello Alice');

  const view = await (await alice.get(token, `/tickets/${t.id}`)).json();
  assert.deepEqual(
    view.messages.map((m) => [m.kind, m.text]),
    [
      ['me', 'hello'],
      ['system', 'Nova joined the conversation'],
      ['staff', 'Hello Alice'],
    ]
  );
  const reply = view.messages.find((m) => m.kind === 'staff');
  assert.equal(reply.name, 'Nova');
  assert.equal(reply.avatar, `https://cdn.example/avatars/${NOVA}.png`);
  assert.deepEqual(view.staff, [{ name: 'Nova', avatar: `https://cdn.example/avatars/${NOVA}.png` }]);
  assert.equal(view.ticket.state, 'waiting');
  // Opening the ticket marked it seen.
  assert.equal((await (await alice.get(token)).json()).tickets[0].unread, false);

  // After Bolt answers too: ?after= gives only the newer messages, and the staff of those (the page adds them to the
  // header it has).
  const lastId = view.messages.at(-1).id;
  await staffReply(t, 'And Bolt here', BOLT);
  const more = await (await alice.get(token, `/tickets/${t.id}/messages?after=${lastId}`)).json();
  assert.deepEqual(
    more.messages.map((m) => m.text),
    ['Bolt joined the conversation', 'And Bolt here']
  );
  assert.deepEqual(
    more.staff.map((s) => s.name),
    ['Bolt']
  );
});

test('with staff names off the member sees "Staff" and no picture, and no staff id anywhere', async () => {
  await enable(D_GUILD, { web: { showStaffNames: false } });
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const t = await ticketFor(alice);
  await staffReply(t, 'One', NOVA);
  await staffReply(t, 'Two', BOLT);
  const raw = await (await alice.get(token, `/tickets/${t.id}`)).text();
  const view = JSON.parse(raw);
  for (const m of view.messages.filter((x) => x.kind === 'staff')) {
    assert.equal(m.name, 'Staff');
    assert.equal(m.avatar, null);
  }
  assert.deepEqual(view.staff, [{ name: 'Staff', avatar: null }]);
  assert.equal(view.messages.filter((m) => m.text === 'Staff joined the conversation').length, 1);
  for (const id of [NOVA, BOLT, 'Nova', 'Bolt']) assert.ok(!raw.includes(id), id);
});

test('an internal note never reaches the member, and text is sent as text', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const t = await ticketFor(alice, D_GUILD, '<img src=x onerror=alert(1)> and **bold**');
  const note = await web.addStaffNote({
    guildId: D_GUILD,
    ticket: t,
    staffId: NOVA,
    content: 'NOTE-ONLY-FOR-STAFF',
  });
  assert.equal(note.ok, true);
  for (const path of [`/tickets/${t.id}`, `/tickets/${t.id}/messages`, '']) {
    const res = await alice.get(token, path);
    const text = await res.text();
    assert.ok(!text.includes('NOTE-ONLY-FOR-STAFF'), path);
    assert.match(res.headers.get('content-type'), /application\/json/);
  }
  const view = await (await alice.get(token, `/tickets/${t.id}`)).json();
  assert.equal(view.messages[0].text, '<img src=x onerror=alert(1)> and **bold**');
});

// --- writing ---------------------------------------------------------------------------------------------------------------

test('a member starts a conversation in a category and writes in it', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const { report } = await categoryIds(D_GUILD);
  const start = await alice.post(token, '/tickets', { categoryId: report, content: 'Hi! A scam link.' });
  assert.equal(start.status, 200);
  const first = await start.json();
  assert.equal(first.ok, true);
  assert.equal(first.ticket.categoryLabel, '🚨 Report');
  assert.deepEqual(
    first.messages.map((m) => [m.kind, m.text]),
    [['me', 'Hi! A scam link.']]
  );
  const id = first.ticket.id;

  const sent = await alice.post(token, `/tickets/${id}/messages`, { content: 'Second one' });
  assert.equal(sent.status, 200);
  const out = await sent.json();
  assert.deepEqual(
    out.messages.map((m) => m.text),
    ['Second one']
  );
  const all = await (await alice.get(token, `/tickets/${id}`)).json();
  assert.deepEqual(
    all.messages.map((m) => m.text),
    ['Hi! A scam link.', 'Second one']
  );
  assert.equal(all.ticket.state, 'open');
  assert.equal((await tk.getTicket(id)).source, 'web');
});

test('an unknown or missing category, an empty message and a message that is not text are 400', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const { report } = await categoryIds(D_GUILD);
  for (const payload of [
    { categoryId: '1', content: 'x' },
    { content: 'x' },
    { categoryId: report, content: '' },
    { categoryId: report, content: '   \n  ' },
    { categoryId: report, content: 42 },
    { categoryId: report, content: { $ne: 1 } },
    { categoryId: [report], content: 'x' },
  ]) {
    const res = await alice.post(token, '/tickets', payload);
    assert.equal(res.status, 400, JSON.stringify(payload));
  }
  assert.equal((await (await alice.get(token)).json()).tickets.length, 0, 'nothing was made');
});

test('4000 characters go through, 4001 is a 400, and 4000 with no spaces is kept whole', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const { report } = await categoryIds(D_GUILD);
  const long = 'x'.repeat(4000);
  const ok = await alice.post(token, '/tickets', { categoryId: report, content: long });
  assert.equal(ok.status, 200);
  const view = await ok.json();
  assert.equal(view.messages[0].text, long);
  const id = view.ticket.id;
  const tooLong = await alice.post(token, `/tickets/${id}/messages`, { content: 'x'.repeat(4001) });
  assert.equal(tooLong.status, 400);
  const err = await tooLong.json();
  assert.equal(err.reason, 'too_long');
  assert.match(err.error, /4000/);
  // Emoji count as one character each.
  assert.equal(
    (await alice.post(token, `/tickets/${id}/messages`, { content: '😀'.repeat(4000) })).status,
    200
  );
  assert.equal(
    (await alice.post(token, `/tickets/${id}/messages`, { content: '😀'.repeat(4001) })).status,
    400
  );
});

test('a body past 256 kB and broken JSON are refused before anything is read', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const { report } = await categoryIds(D_GUILD);
  const big = await alice.post(token, '/tickets', { categoryId: report, content: 'x'.repeat(300_000) });
  assert.equal(big.status, 413);
  const broken = await alice.b.get(`/api/v2/support/${token}/tickets`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'x-csrf-token': alice.csrf },
    body: '{"categoryId": ',
  });
  assert.equal(broken.status, 400);
  assert.equal((await (await alice.get(token)).json()).tickets.length, 0);
});

test('a write without the CSRF token, or with a wrong one, is 403 and writes nothing', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const t = await ticketFor(alice);
  const { report } = await categoryIds(D_GUILD);
  for (const csrfToken of [null, 'wrong', alice.csrf.slice(1)]) {
    const a = await alice.post(token, '/tickets', { categoryId: report, content: 'x' }, { csrfToken });
    const b = await alice.post(token, `/tickets/${t.id}/messages`, { content: 'x' }, { csrfToken });
    const c = await alice.post(token, `/tickets/${t.id}/typing`, {}, { csrfToken });
    assert.deepEqual([a.status, b.status, c.status], [403, 403, 403], String(csrfToken));
  }
  // A cross-site Origin is refused even with the right token.
  const cross = await alice.post(
    token,
    `/tickets/${t.id}/messages`,
    { content: 'x' },
    { headers: { origin: 'https://evil.example' } }
  );
  assert.equal(cross.status, 403);
  assert.equal((await tk.ticketMessages(t.id)).length, 1);
});

test('twenty messages a minute, three new conversations an hour and the open limit answer 429, 429 and 409', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);

  // Open ticket limit: with 2 allowed, two are opened and the third is refused with 409 (it counts against the hour).
  await enable(D_GUILD, { web: { maxOpenPerMember: 2 } });
  const { report: reportNow } = await categoryIds(D_GUILD);
  const ids = [];
  for (let i = 0; i < 2; i += 1) {
    const r = await alice.post(token, '/tickets', { categoryId: reportNow, content: `t${i}` });
    assert.equal(r.status, 200, `ticket ${i}`);
    ids.push((await r.json()).ticket.id);
  }
  const over = await alice.post(token, '/tickets', { categoryId: reportNow, content: 'one too many' });
  assert.equal(over.status, 409);
  assert.equal((await over.json()).reason, 'limit');
  // The hour's allowance of new conversations (3 attempts) is used up now.
  const hourly = await alice.post(token, '/tickets', { categoryId: reportNow, content: 'and again' });
  assert.equal(hourly.status, 429);
  assert.ok(Number(hourly.headers.get('retry-after')) >= 1);

  // 20 a minute across all of the member's tickets: three were sent above, so 17 more, then 429.
  let last;
  let sent = 0;
  for (let i = 0; i < 20; i += 1) {
    last = await alice.post(token, `/tickets/${ids[0]}/messages`, { content: `m${i}` });
    if (last.status !== 200) break;
    sent += 1;
  }
  assert.equal(sent, 17);
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers.get('retry-after')) >= 1);
  assert.equal((await tk.ticketMessages(ids[0])).length, 1 + 17);
});

test('a solved conversation is read-only: 409 for a message, and it can still be read', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const t = await ticketFor(alice);
  const solved = await web.setTicketStatus({
    guildId: D_GUILD,
    ticket: t,
    staffId: NOVA,
    status: 'solved',
    content: 'Done!',
  });
  assert.equal(solved.ok, true);
  const view = await (await alice.get(token, `/tickets/${t.id}`)).json();
  assert.equal(view.ticket.state, 'solved');
  assert.ok(view.messages.some((m) => m.text === 'Done!'));
  const res = await alice.post(token, `/tickets/${t.id}/messages`, { content: 'one more thing' });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).reason, 'closed');
  // A picture to a solved conversation is refused before the body is read.
  const png = await makePicture(20, 20, 'png');
  const form = upload(png);
  const withImage = await alice.send(token, `/tickets/${t.id}/messages`, form);
  assert.equal(withImage.status, 409);
  // None of those refused uploads cost the member an image turn (they were refused before the upload had a place).
  for (let i = 0; i < 11; i += 1) {
    assert.equal(
      (await alice.send(token, `/tickets/${t.id}/messages`, upload(png))).status,
      409,
      `refused ${i}`
    );
  }
  // "Start a new conversation": a new ticket in the same server works.
  const { report } = await categoryIds(D_GUILD);
  assert.equal((await alice.post(token, '/tickets', { categoryId: report, content: 'new one' })).status, 200);
});

test('typing is sent to staff at most once every 3 seconds', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const t = await ticketFor(alice);
  const staff = (await import('./helpers/fakeSse.js')).fakeRes();
  hub.subscribe(hub.staffTopic(D_GUILD), staff, { owner: 'staff-1', level: 'edit' });
  const first = await (await alice.post(token, `/tickets/${t.id}/typing`)).json();
  const second = await (await alice.post(token, `/tickets/${t.id}/typing`)).json();
  assert.deepEqual([first.sent, second.sent], [true, false]);
  assert.deepEqual(
    staff
      .events()
      .filter((e) => e.event === 'typing')
      .map((e) => [e.data.ticketId, e.data.side]),
    [[t.id, 'member']]
  );
});

// --- images ------------------------------------------------------------------------------------------------------------------

const filesOnDisk = (key) => {
  try {
    return readdirSync(join(root, key.replace(':', '-')));
  } catch {
    return [];
  }
};

test('a real picture is stored as a new file and shown to its owner only, with headers that make it inert', async () => {
  const alice = await person('Alice');
  const bob = await person('Bob');
  const token = await tokenFor(D_GUILD);
  const t = await ticketFor(alice);
  const png = await makePicture(60, 40, 'png');
  const form = upload(png, { name: 'shot.png' });
  form.append('content', 'a screenshot');
  const res = await alice.send(token, `/tickets/${t.id}/messages`, form);
  assert.equal(res.status, 200);
  const out = await res.json();
  const message = out.messages.find((m) => m.text === 'a screenshot');
  assert.equal(message.files.length, 1);
  const [file] = message.files;
  assert.match(file.url, new RegExp(`^/api/v2/support/${token}/tickets/${t.id}/files/[0-9a-f]{32}$`));
  assert.equal(file.mime, 'image/webp');
  assert.deepEqual([file.width, file.height], [60, 40]);

  const image = await alice.b.get(file.url);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/webp');
  assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(image.headers.get('cache-control'), 'private, no-store');
  assert.match(image.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(image.headers.get('content-security-policy'), /sandbox/);
  assert.match(image.headers.get('content-disposition'), /^inline; filename="image-[0-9a-f]{8}\.webp"$/);
  const bytes = Buffer.from(await image.arrayBuffer());
  assert.equal(bytes.subarray(0, 4).toString('latin1'), 'RIFF');
  assert.notDeepEqual(bytes, png, 'what is stored is a new file, not the upload');

  // Anyone else gets the 404: another member of the server, a signed-out visitor, the other server's token, a Bearer token.
  const same = [404, NOT_FOUND];
  assert.deepEqual(await body(await bob.b.get(file.url, { headers: { accept: 'application/json' } })), same);
  assert.deepEqual(await body(await anonymous().get(token, `/tickets/${t.id}/files/${file.id}`)), same);
  assert.deepEqual(await body(await alice.bearer(token, `/tickets/${t.id}/files/${file.id}`)), same);
  const oToken = await tokenFor(OTHER_D_GUILD);
  assert.deepEqual(await body(await alice.get(oToken, `/tickets/${t.id}/files/${file.id}`)), same);
  // Another ticket of the same member does not serve it either.
  const t2 = await ticketFor(alice, D_GUILD, 'other ticket');
  assert.deepEqual(await body(await alice.get(token, `/tickets/${t2.id}/files/${file.id}`)), same);
  // A file id that is not a file id.
  for (const bad of ['..%2F..%2Fsecret', 'nope', file.id.toUpperCase(), `${file.id}.webp`, '0'.repeat(32)]) {
    assert.deepEqual(await body(await alice.get(token, `/tickets/${t.id}/files/${bad}`)), same, bad);
  }
  assert.equal(filesOnDisk(D_GUILD).length, 1);
});

test('a picture that is not one, or one with the wrong name, is 400 or accepted by what it is', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const t = await ticketFor(alice);
  // HTML named .png, an SVG, a PDF-ish file and plain junk.
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  for (const [bytes, name, type] of [
    [HTML, 'evil.png', 'image/png'],
    [svg, 'logo.png', 'image/png'],
    [Buffer.from('%PDF-1.4 fake'), 'doc.png', 'image/png'],
    [Buffer.from('junk'), 'a.png', 'image/png'],
  ]) {
    const res = await alice.send(token, `/tickets/${t.id}/messages`, upload(bytes, { name, type }));
    assert.equal(res.status, 400, name);
    assert.ok((await res.json()).error);
  }
  assert.equal(filesOnDisk(D_GUILD).length, 0, 'nothing was stored');
  // A real picture with a lying name is fine: the kind is decided by its bytes.
  const real = await makePicture(10, 10, 'jpeg');
  const ok = await alice.send(
    token,
    `/tickets/${t.id}/messages`,
    upload(real, { name: 'notes.txt', type: 'text/plain' })
  );
  assert.equal(ok.status, 200);
  // A multipart post with no picture in it.
  const form = new FormData();
  form.append('content', 'text only');
  assert.equal((await alice.send(token, `/tickets/${t.id}/messages`, form)).status, 400);
});

test('a body over 8 MB is refused with 413 before it is read, and a picture can come with the first message', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const { report } = await categoryIds(D_GUILD);
  const huge = Buffer.alloc(9 * 1024 * 1024, 1);
  const t = await ticketFor(alice);
  const res = await alice.send(token, `/tickets/${t.id}/messages`, upload(huge));
  assert.equal(res.status, 413);

  const form = upload(await makePicture(30, 30, 'png'));
  form.append('categoryId', report);
  form.append('content', 'with a picture');
  const start = await alice.send(token, '/tickets', form);
  assert.equal(start.status, 200);
  const first = await start.json();
  assert.equal(first.messages[0].files.length, 1);
  assert.equal(first.messages[0].text, 'with a picture');
});

test('the eleventh picture in ten minutes is 429 before the upload is decoded', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const t = await ticketFor(alice);
  const png = await makePicture(8, 8, 'png');
  for (let i = 0; i < 10; i += 1) {
    const res = await alice.send(token, `/tickets/${t.id}/messages`, upload(png));
    assert.equal(res.status, 200, `picture ${i}`);
  }
  const res = await alice.send(token, `/tickets/${t.id}/messages`, upload(png));
  assert.equal(res.status, 429);
  assert.equal(filesOnDisk(D_GUILD).length, 10);
});

test('a picture that is refused still used its turn: ten refused uploads and the eleventh is 429 (a stuck upload is not free to retry)', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const t = await ticketFor(alice);
  for (let i = 0; i < 10; i += 1) {
    const res = await alice.send(token, `/tickets/${t.id}/messages`, upload(HTML, { name: 'x.png' }));
    assert.equal(res.status, 400, `refused picture ${i}`);
  }
  const real = await alice.send(token, `/tickets/${t.id}/messages`, upload(await makePicture(8, 8, 'png')));
  assert.equal(real.status, 429);
  assert.ok(Number(real.headers.get('retry-after')) >= 1);
  // a message with no picture is not held up by it
  assert.equal(
    (await alice.post(token, `/tickets/${t.id}/messages`, { content: 'text still goes' })).status,
    200
  );
  // and a refused upload gave its place back
  assert.deepEqual((await import('../src/lib/ticketImages.js'))._uploadsInFlight(), {
    running: 0,
    users: [],
  });
});

test('a row whose file is gone (a restored database) is a 404 for the owner too', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const t = await ticketFor(alice);
  const res = await alice.send(token, `/tickets/${t.id}/messages`, upload(await makePicture(8, 8, 'png')));
  const [file] = (await res.json()).messages.at(-1).files;
  for (const name of filesOnDisk(D_GUILD)) rmSync(join(root, D_GUILD, name));
  assert.equal((await alice.b.get(file.url)).status, 404);
  // The page still lists the picture (so it can say "Image no longer available").
  const view = await (await alice.get(token, `/tickets/${t.id}`)).json();
  assert.equal(view.messages.at(-1).files.length, 1);
});

// --- Fluxer ---------------------------------------------------------------------------------------------------------------

test('a Fluxer server works with the Fluxer identity, and a Discord-only account is refused', async () => {
  const fia = await person('Fia', { member: [FKEY], platform: 'fluxer' });
  const token = await tokenFor(FKEY);
  const { report } = await categoryIds(FKEY);
  const start = await fia.post(token, '/tickets', { categoryId: report, content: 'hej' });
  assert.equal(start.status, 200);
  const data = await (await fia.get(token)).json();
  assert.equal(data.guild.name, 'F-main');
  assert.equal(data.tickets.length, 1);
  assert.equal((await tk.getTicket(data.tickets[0].id)).guild_id, FKEY);
  // A Discord member with the Fluxer link and the same ids has nothing there.
  const dia = await person('Dia', { member: [D_GUILD] });
  assert.deepEqual(await body(await dia.get(token)), [404, NOT_FOUND]);
  // Even when somebody with the very same id is a member of the Fluxer server: a Discord id means nothing there.
  addMember(fGuild, dia.id, 'Dia on Fluxer');
  assert.deepEqual(await body(await dia.get(token)), [404, NOT_FOUND]);
  assert.deepEqual(await body(await dia.post(token, '/tickets', { categoryId: report, content: 'x' })), [
    404,
    NOT_FOUND,
  ]);
});

// --- the live stream -----------------------------------------------------------------------------------------------------

/** Open the member stream and collect what comes: { status, events, ended, close() }. */
async function openStream(p, token) {
  const ctl = new AbortController();
  const res = await p.b.get(`/api/v2/support/${token}/stream`, {
    signal: ctl.signal,
    headers: { accept: 'text/event-stream' },
  });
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
            const event = lines.find((l) => l.startsWith('event: ')).slice(7);
            const data = JSON.parse(lines.find((l) => l.startsWith('data: ')).slice(6));
            return { event, data };
          });
      }
    } catch {
      // aborted
    }
    out.ended = true;
  })();
  return out;
}
const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return fn();
};
const settle = () => new Promise((r) => setTimeout(r, 150));

test('the stream carries pushes for the member own tickets only, never a note or any text', async () => {
  const alice = await person('Alice');
  const bob = await person('Bob');
  const token = await tokenFor(D_GUILD);
  const hers = await ticketFor(alice, D_GUILD, 'ALICE-SECRET-TEXT');
  const bobs = await ticketFor(bob, D_GUILD, 'BOB-SECRET-TEXT');
  const stream = await openStream(alice, token);
  assert.equal(stream.status, 200);
  assert.equal(stream.headers.get('cache-control'), 'no-store');
  assert.equal(stream.headers.get('x-accel-buffering'), 'no');
  assert.equal(stream.headers.get('referrer-policy'), 'no-referrer');
  await until(() => hub._hubStats().streams === 1);

  await staffReply(bobs, 'STAFF-TO-BOB');
  await web.addStaffNote({ guildId: D_GUILD, ticket: hers, staffId: NOVA, content: 'NOTE-SECRET' });
  await staffReply(hers, 'STAFF-TO-ALICE');
  await web.memberTyping({
    ticket: await tk.getMemberTicket(D_GUILD, alice.id, hers.id),
    member: memberOfServer(D_GUILD, alice.id),
  });
  assert.ok(
    await until(() => stream.events.some((e) => e.event === 'message' && e.data.ticketId === hers.id))
  );
  await settle();
  const own = stream.events.filter((e) => e.event === 'message' || e.event === 'ticket');
  assert.ok(own.length >= 2);
  for (const e of own) assert.equal(e.data.ticketId, hers.id, 'only her own ticket');
  assert.ok(stream.events.some((e) => e.event === 'ticket' && e.data.waitingOn === 'member'));
  for (const secret of ['SECRET', 'STAFF-TO', 'NOTE', 'Nova', String(bobs.id) + '"']) {
    assert.ok(!stream.text.includes(secret), secret);
  }
  // The page then asks the REST endpoint, which does the access check and has the text.
  const view = await (await alice.get(token, `/tickets/${hers.id}/messages`)).json();
  assert.ok(view.messages.some((m) => m.text === 'STAFF-TO-ALICE'));
  stream.close();
});

test('a stream is refused with the 404 of everything else when the person may not have one', async () => {
  const carol = await person('Carol', { member: [] });
  const token = await tokenFor(D_GUILD);
  const res = await openStream(carol, token);
  assert.equal(res.status, 404);
  assert.equal(res.text, NOT_FOUND);
  assert.equal(hub._hubStats().streams, 0);
});

test('a stream closes with bye when the member leaves the server', async () => {
  _streamSettings.recheckEveryMs = 60;
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const stream = await openStream(alice, token);
  await until(() => hub._hubStats().streams === 1);
  dGuild.members.cache.delete(alice.id);
  assert.ok(await until(() => stream.events.some((e) => e.event === 'bye')), 'bye');
  assert.equal(stream.events.find((e) => e.event === 'bye').data.reason, 'access');
  assert.ok(await until(() => stream.ended));
  assert.ok(await until(() => hub._hubStats().streams === 0));
});

test('a stream closes when web tickets are switched off or the link is replaced', async () => {
  _streamSettings.recheckEveryMs = 60;
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const a = await openStream(alice, token);
  await until(() => hub._hubStats().streams === 1);
  await rotateToken(D_GUILD);
  assert.ok(await until(() => a.events.some((e) => e.event === 'bye')), 'replaced link');
  assert.ok(await until(() => a.ended));

  const fresh = await tokenFor(D_GUILD);
  const b = await openStream(alice, fresh);
  await until(() => hub._hubStats().streams === 1);
  await enable(D_GUILD, { web: { enabled: false } });
  assert.ok(await until(() => b.events.some((e) => e.event === 'bye')), 'web off');
  assert.ok(await until(() => hub._hubStats().streams === 0));
});

test('a stream closes when the session ends', async () => {
  _streamSettings.recheckEveryMs = 60;
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const stream = await openStream(alice, token);
  await until(() => hub._hubStats().streams === 1);
  const { deleteSession } = await import('../src/db/accounts.js');
  const sid = Buffer.from(alice.b.jar.get('sylo.sid') ?? '', 'base64').toString();
  const parsed = sid ? JSON.parse(sid).sid : null;
  assert.ok(parsed, 'the session id is in the cookie');
  await deleteSession(parsed);
  assert.ok(await until(() => stream.events.some((e) => e.event === 'bye')), 'bye');
  assert.ok(await until(() => hub._hubStats().streams === 0));
});

test('a third tab replaces the oldest one, and thirty connections a minute is the most', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const tabs = [];
  for (let i = 0; i < 2; i += 1) tabs.push(await openStream(alice, token));
  await until(() => hub._hubStats().streams === 2);
  const third = await openStream(alice, token);
  assert.equal(third.status, 200);
  assert.ok(await until(() => tabs[0].events.some((e) => e.event === 'bye' && e.data.reason === 'replaced')));
  assert.ok(await until(() => tabs[0].ended));
  assert.equal(tabs[1].events.length, 0);
  // another account has its own two, and does not push anybody out
  const bob = await person('Bob');
  const bobs = [];
  for (let i = 0; i < 2; i += 1) bobs.push(await openStream(bob, token));
  await until(() => hub._hubStats().streams === 4);
  assert.equal(tabs[1].events.length, 0, 'the first account tabs are untouched');
  for (const b of bobs) assert.equal(b.events.length, 0);
  for (const t of [...bobs]) t.close();
  for (const t of [...tabs, third]) t.close();
  // Past thirty new connections in a minute: 429 (the three above count).
  let refused = null;
  for (let i = 0; i < 30 && !refused; i += 1) {
    const s = await openStream(alice, token);
    if (s.status === 429) refused = s;
    else s.close();
  }
  assert.ok(refused, 'a 429 within thirty more');
});

// --- review fixes of the member API -----------------------------------------------------------------------------------------

test('a path or method the API does not have is the same 404 with the same private headers, signed in or not', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const t = await ticketFor(alice);
  let n = 0;
  for (const [method, path] of [
    ['GET', '/nothing-here'],
    ['GET', `/tickets/${t.id}/nothing`],
    ['DELETE', `/tickets/${t.id}`],
    ['PUT', '/tickets'],
    ['PATCH', `/tickets/${t.id}/messages`],
  ]) {
    // Signed in (a write carries the CSRF token), and signed out (only a read gets this far: a write without a
    // session has no token and is the 403 every signed-out write gets).
    const callers = [['alice', alice.b]];
    if (method === 'GET') callers.push(['anonymous', ownBrowser()]);
    for (const [who, b] of callers) {
      const res = await b.get(`/api/v2/support/${token}${path}`, {
        method,
        headers: { accept: 'application/json', 'x-csrf-token': alice.csrf },
      });
      n += 1;
      assert.equal(res.status, 404, `${who} ${method} ${path}`);
      assert.equal(await res.text(), NOT_FOUND);
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
      assert.match(res.headers.get('x-robots-tag'), /noindex/);
    }
  }
  assert.equal(n, 7);
});

test('a person who is no member is looked up once, not on every request', async () => {
  const carol = await person('Carol', { member: [] });
  const token = await tokenFor(D_GUILD);
  const before = memberFetches.filter((id) => id === carol.id).length;
  for (let i = 0; i < 5; i += 1) assert.equal((await carol.get(token)).status, 404);
  const lookups = memberFetches.filter((id) => id === carol.id).length - before;
  assert.equal(lookups, 1, 'one look-up, the rest from the short memory');
  // After joining (the bot hears of it: the member is in its cache) the page opens at once.
  addMember(dGuild, carol.id, 'Carol');
  assert.equal((await carol.get(token)).status, 200);
  // And the memory ends by itself.
  const dave = await person('Dave', { member: [] });
  assert.equal((await dave.get(token)).status, 404);
  const { NOT_MEMBER_MS } = await import('../src/web/routes/v2Support.js');
  assert.equal(NOT_MEMBER_MS, 30_000);
});

test('a picture upload that cannot start a conversation is refused before it is read, and costs no image turn', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const { report } = await categoryIds(D_GUILD);
  const png = await makePicture(20, 20, 'png');
  const start = (query) => {
    const form = upload(png);
    form.append('categoryId', report);
    form.append('content', 'hello');
    return alice.send(token, `/tickets${query}`, form);
  };
  // An unknown topic in the address: 400, nothing read.
  assert.equal((await start('?categoryId=nope')).status, 400);
  // At the limit of open conversations: 409 every time, and never a 429 for pictures (no turn was used).
  await enable(D_GUILD, { web: { maxOpenPerMember: 1 } });
  assert.equal(
    (await alice.post(token, '/tickets', { categoryId: (await categoryIds(D_GUILD)).report, content: 'one' }))
      .status,
    200
  );
  for (let i = 0; i < 12; i += 1) {
    const res = await start(`?categoryId=${(await categoryIds(D_GUILD)).report}`);
    assert.equal(res.status, 409, `refused ${i}`);
  }
  assert.equal(web.memberMayUploadImage(D_GUILD, alice.id), true, 'the allowance is untouched');
  assert.equal(filesOnDisk(D_GUILD).length, 0);
  // The hourly limit of new conversations is checked the same way.
  web._resetLimits();
  await enable(D_GUILD, { web: { maxOpenPerMember: 10 } });
  const cat = (await categoryIds(D_GUILD)).report;
  const ok = [];
  for (let i = 0; i < 3; i += 1)
    ok.push((await alice.post(token, '/tickets', { categoryId: cat, content: `n${i}` })).status);
  assert.deepEqual(ok, [200, 200, 200]);
  for (let i = 0; i < 12; i += 1) assert.equal((await start(`?categoryId=${cat}`)).status, 429, `limit ${i}`);
  assert.equal(web.memberMayUploadImage(D_GUILD, alice.id), true);
});

test('a poll reads what is new and the staff of the new messages; the page adds them to its header', async () => {
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const t = await ticketFor(alice);
  await staffReply(t, 'first answer', NOVA);
  const full = await (await alice.get(token, `/tickets/${t.id}`)).json();
  assert.deepEqual(
    full.staff.map((s) => s.name),
    ['Nova']
  );
  const lastId = full.messages.at(-1).id;
  // Nothing new: no messages and no staff (the page keeps its header).
  const idle = await (await alice.get(token, `/tickets/${t.id}/messages?after=${lastId}`)).json();
  assert.deepEqual(idle.messages, []);
  assert.deepEqual(idle.staff, []);
  // Bolt answers: the poll has Bolt's message and Bolt, and not Nova's earlier ones.
  await staffReply(t, 'second answer', BOLT);
  const next = await (await alice.get(token, `/tickets/${t.id}/messages?after=${lastId}`)).json();
  assert.deepEqual(
    next.messages.filter((m) => m.kind === 'staff').map((m) => m.text),
    ['second answer']
  );
  assert.ok(next.messages.some((m) => m.kind === 'system' && /Bolt joined/.test(m.text)));
  assert.deepEqual(
    next.staff.map((s) => s.name),
    ['Bolt']
  );
  assert.equal(next.ticket.id, t.id);
});

test('with staff names off a second "Staff joined" is hidden also in a poll, and one Staff shows in the header', async () => {
  await enable(D_GUILD, { web: { showStaffNames: false } });
  const alice = await person('Alice');
  const token = await tokenFor(D_GUILD);
  const t = await ticketFor(alice);
  await staffReply(t, 'one', NOVA);
  const full = await (await alice.get(token, `/tickets/${t.id}`)).json();
  const lastId = full.messages.at(-1).id;
  assert.equal(full.messages.filter((m) => m.kind === 'system').length, 1);
  await staffReply(t, 'two', BOLT);
  const next = await (await alice.get(token, `/tickets/${t.id}/messages?after=${lastId}`)).json();
  assert.deepEqual(
    next.messages.filter((m) => m.kind === 'system'),
    [],
    'Bolt joining says nothing more'
  );
  assert.deepEqual(next.messages.map((m) => m.text).filter(Boolean), ['two']);
  assert.deepEqual(next.staff, [{ name: 'Staff', avatar: null }]);
  const raw = JSON.stringify([full, next]);
  assert.ok(!raw.includes(NOVA) && !raw.includes(BOLT));
});
