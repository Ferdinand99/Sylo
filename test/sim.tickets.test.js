// Web tickets (#428) end to end against a SIMULATED Discord (helpers/simDiscord.js) and the real Express app with both
// logins (helpers/oauthApp.js): staff publish the panel, a member signs in and writes on the web, staff answer from the
// inbox, and everything that reaches the member (the API, the live stream, DMs, pushes, posts in channels, /mydata)
// is searched for the text of an internal note. It runs on SQLite, and on Postgres when DATABASE_URL is set.
import './helpers/simDb.js';
import './helpers/trustLoopbackProxy.js';
import './helpers/simDashboardUrl.js';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { D_GUILD, browser, profiles, setProfiles, signIn, startOAuthApp, uid } from './helpers/oauthApp.js';
import { fakeRes } from './helpers/fakeSse.js';
import { makePicture, upload } from './helpers/collectibleFixtures.js';

// The login helper sets the environment the config reads: everything that loads the config comes after it.
await startOAuthApp();
const { closePostgres } = await import('../src/db/driver.js');
const { componentsOf, keepAlive, simDiscord, textOf } = await import('./helpers/simDiscord.js');
keepAlive();

const files = await import('../src/lib/ticketFiles.js');
const root = mkdtempSync(join(tmpdir(), 'sylo-sim-files-'));
files._setRootForTests(root);
const { runtime } = await import('../src/runtime.js');
const { getGuildModule, setGuildModule } = await import('../src/db/modules.js');
const { normaliseTicketsConfig } = await import('../src/modules/tickets.js');
const web = await import('../src/modules/ticketsWeb.js');
const hub = await import('../src/web/lib/ticketHub.js');
const { tokenFor } = await import('../src/db/ticketWeb.js');
const { memberTickets } = await import('../src/db/tickets.js');
const { purgeGuild } = await import('../src/db/purge.js');

const client = runtime.clients.discord;
const guild = client.guilds.cache.get(D_GUILD);
const STAFF_ROLE = '830000000000000001';
const BOLT = '820000000000000002';
const SUPPORT = '840000000000000001';
const NOTE = 'INTERNAL-NOTE-do-not-show-0451';
const SECOND_NOTE = 'ANOTHER-STAFF-OPINION-7788';

let sim;
let staff; // the signed-in dashboard user, who has full access to the server
let staffId;
let nextIp = 0;
const pushes = [];

/** A browser that sends from an address of its own (the per-client limits do not add up). */
function ownBrowser() {
  const b = browser();
  nextIp += 1;
  const ip = `10.9.${Math.floor(nextIp / 250)}.${nextIp % 250}`;
  return {
    ...b,
    get: (path, init = {}) => b.get(path, { ...init, headers: { ...init.headers, 'x-forwarded-for': ip } }),
  };
}

/** A person in the server: the member object the bot has, and a recorded DM. */
function addMember(id, name, roles = []) {
  const user = {
    id,
    username: name.toLowerCase(),
    globalName: name,
    bot: false,
    displayAvatarURL: () => `https://cdn.example/${id}.png`,
    tag: `${name}#0001`,
    send: async () => ({ id: 'dm' }),
  };
  const member = {
    id,
    displayName: name,
    user,
    roles: { cache: new Map(roles.map((r) => [r, { id: r }])) },
    permissions: { has: () => false },
    displayAvatarURL: () => `https://cdn.example/${id}.png`,
  };
  guild.members.cache.set(id, member);
  sim.watchMember(member);
  return member;
}

/** Switch the tickets module on with web tickets; `web` overrides the web settings. */
async function configure({ web: over = {}, ...rest } = {}) {
  await setGuildModule(D_GUILD, 'tickets', {
    enabled: true,
    config: normaliseTicketsConfig({
      notifyChannel: SUPPORT,
      staffRoles: [STAFF_ROLE],
      dmEnabled: false,
      ...rest,
      web: {
        enabled: true,
        categories: [
          { name: 'Report', emoji: '🚨', description: 'Report a problem', prompt: 'What happened?' },
          { name: 'Help', emoji: '❓' },
        ],
        dmOnReply: true,
        showStaffNames: true,
        maxOpenPerMember: 3,
        ...over,
      },
    }),
  });
}

/** Change settings of the module (`over`) or its web part (`web`) and keep the rest, the panels too, as stored. */
async function change({ web: over = {}, ...top } = {}) {
  const { config } = await getGuildModule(D_GUILD, 'tickets');
  await setGuildModule(D_GUILD, 'tickets', {
    enabled: true,
    config: normaliseTicketsConfig({ ...config, ...top, web: { ...config.web, ...over } }),
  });
}

const json = { accept: 'application/json', 'content-type': 'application/json' };

/** A signed-in member with JSON helpers for the member API of the server (by its link token). */
async function person(name) {
  const id = uid('37100000000');
  setProfiles({ discordId: id });
  profiles.discord.guilds = [];
  profiles.fluxer.guilds = [];
  const b = ownBrowser();
  await signIn(b, 'discord');
  const member = addMember(id, name);
  const csrf = (await (await b.get('/api/v2/csrf')).json()).token;
  const call = async (token, path = '', { method = 'GET', body, form } = {}) => {
    const res = await b.get(`/api/v2/support/${token}${path}`, {
      method,
      headers: form ? { 'x-csrf-token': csrf } : { ...json, 'x-csrf-token': csrf },
      ...(form ? { body: form } : body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, text: await res.text() };
  };
  const parse = (r) => JSON.parse(r.text);
  return { id, name, member, user: member.user, call, parse };
}

/** The dashboard as the signed-in staff member. */
function staffApi(b, csrf) {
  const url = (path) => `/api/v2/guilds/${D_GUILD}${path}`;
  const read = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });
  return {
    get: async (path) => read(await b.get(url(path), { headers: { accept: 'application/json' } })),
    post: async (path, body = {}) =>
      read(
        await b.get(url(path), {
          method: 'POST',
          headers: { ...json, 'x-csrf-token': csrf },
          body: JSON.stringify(body),
        })
      ),
  };
}
let api;

before(async () => {
  await purgeGuild(D_GUILD);
  sim = await simDiscord(client);
  sim.addTextChannel(guild, SUPPORT, 'support');
  guild.members.me = { id: client.user?.id ?? '860000000000000001', permissions: { has: () => true } };
  guild.channels.fetch = async (id) => guild.channels.cache.get(id) ?? null;
  guild.members.fetch = async (id) => {
    const found = guild.members.cache.get(id);
    if (!found) throw Object.assign(new Error('Unknown Member'), { code: 10007 });
    return found;
  };
  client.users.fetch = async (id) => {
    const found = guild.members.cache.get(id);
    if (!found) throw Object.assign(new Error('Unknown User'), { code: 10013 });
    return found.user;
  };

  // The dashboard user has full access to the server, so staff in every sense.
  staffId = uid('36100000000');
  setProfiles({ discordId: staffId });
  staff = ownBrowser();
  await signIn(staff, 'discord');
  addMember(staffId, 'Nova', [STAFF_ROLE]);
  addMember(BOLT, 'Bolt', [STAFF_ROLE]);
  api = staffApi(staff, (await (await staff.get('/api/v2/csrf')).json()).token);

  web._hooks.notifyActivity = (activity) => {
    pushes.push(activity);
    return Promise.resolve({ sent: 0, recipients: [] });
  };
  await configure();
});
after(async () => {
  rmSync(root, { recursive: true, force: true });
  await closePostgres();
});

/** Everything the member side could have been told since `sim.clear()`: the text of every call and push. */
const everythingSent = () => JSON.stringify([sim.rest, pushes]);

test('staff publish the panel; its button leads to the link of the server', async () => {
  const res = await api.post('/tickets-web/panels/publish', {
    channelId: SUPPORT,
    text: 'Need help? Write to us here.',
    buttonLabel: 'Contact staff',
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const token = await tokenFor(D_GUILD);
  const [post] = sim.calls('message.send').filter((c) => c.channelId === SUPPORT);
  const button = componentsOf(post.payload).find((c) => c.label === 'Contact staff');
  assert.ok(button, 'a button with the label');
  assert.equal(button.url, `http://sylo.example.test/support/${token}`);
  assert.match(textOf(post.payload), /Need help\?/);
});

test('a member opens a ticket on the web with a picture; staff see it in the inbox next to a DM ticket', async () => {
  const token = await tokenFor(D_GUILD);
  const ada = await person('Ada');
  const first = await ada.call(token);
  assert.equal(first.status, 200, first.text);
  const overview = ada.parse(first);
  const report = overview.categories.find((c) => c.name === 'Report');
  assert.equal(overview.viewer.name, 'Ada');
  assert.deepEqual(overview.tickets, []);

  const made = await ada.call(token, '/tickets', {
    method: 'POST',
    body: { categoryId: report.id, content: 'The shop page is broken' },
  });
  assert.equal(made.status, 200, made.text);
  const ticketId = ada.parse(made).ticket.id;
  const png = await makePicture(40, 30, 'png');
  const withPicture = await ada.call(token, `/tickets/${ticketId}/messages`, {
    method: 'POST',
    form: (() => {
      const form = upload(png, { name: 'shot.png' });
      form.append('content', 'Here is what I see');
      return form;
    })(),
  });
  assert.equal(withPicture.status, 200, withPicture.text);
  const view = ada.parse(await ada.call(token, `/tickets/${ticketId}`));
  assert.deepEqual(
    view.messages.map((m) => [m.kind, m.text, m.files.length]),
    [
      ['me', 'The shop page is broken', 0],
      ['me', 'Here is what I see', 1],
    ]
  );
  const picture = await ada.call(token, `/tickets/${ticketId}/files/${view.messages[1].files[0].id}`);
  assert.equal(picture.status, 200, 'the member can open their own picture');

  // A second member with a DM ticket (the server takes both kinds here).
  await change({ dmEnabled: true });
  const dag = await person('Dag');
  sim.clear();
  await sim.dmMessage(dag.user, 'Hello, I have a question in a DM');
  const inbox = await api.get('/tickets');
  assert.equal(inbox.status, 200, JSON.stringify(inbox.body));
  const rows = inbox.body.open;
  const webRow = rows.find((r) => r.id === ticketId);
  const dmRow = rows.find((r) => r.userId === dag.id || r.user?.includes?.('Dag'));
  assert.ok(webRow, 'the web ticket is in the inbox');
  assert.equal(webRow.source, 'web');
  assert.ok(dmRow, 'and so is the DM ticket');
  assert.equal(dmRow.source, 'dm');
  await change({ dmEnabled: false });
});

/** A member with an open web ticket. */
async function ticketOf(p, content = 'I need help with something', category = 'Report') {
  const token = await tokenFor(D_GUILD);
  const overview = p.parse(await p.call(token));
  const categoryId = overview.categories.find((c) => c.name === category).id;
  const made = await p.call(token, '/tickets', { method: 'POST', body: { categoryId, content } });
  assert.equal(made.status, 200, made.text);
  return { token, id: p.parse(made).ticket.id };
}

const reply = (id, content, extra = {}) => api.post(`/tickets/${id}/reply`, { content, ...extra });
const dmsTo = (p) => sim.calls('dm.send').filter((c) => c.userId === p.id);

test('a staff reply reaches the member, and the DM to the member is only a link (never the text)', async () => {
  const eva = await person('Eva');
  const { token, id } = await ticketOf(eva);
  sim.clear();
  const res = await reply(id, 'Hi Eva, we are looking at it. Your secret code is 4242.');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  await web.flushBackground();

  const view = eva.parse(await eva.call(token, `/tickets/${id}`));
  const answer = view.messages.find((m) => m.kind === 'staff');
  assert.equal(answer.text, 'Hi Eva, we are looking at it. Your secret code is 4242.');
  assert.equal(answer.name, 'Nova', 'staff are shown by name when the server wants that');
  assert.deepEqual(
    view.staff.map((s) => s.name),
    ['Nova']
  );

  const dms = dmsTo(eva);
  assert.equal(dms.length, 1, 'one DM');
  assert.match(
    dms[0].payload.content,
    new RegExp(`replied to your ticket #${id}: http://sylo.example.test/support/${token}/t/${id}`)
  );
  assert.equal(JSON.stringify(dms[0].payload).includes('4242'), false, 'the DM has no message text');

  // A second reply soon after does not DM again (one per ticket every fifteen minutes).
  sim.clear();
  await reply(id, 'One more thing');
  await web.flushBackground();
  assert.equal(dmsTo(eva).length, 0);
});

test('with "DM the member" switched off in the settings, the member is not messaged', async () => {
  await change({ web: { dmOnReply: false } });
  try {
    const fay = await person('Fay');
    const { token, id } = await ticketOf(fay);
    sim.clear();
    assert.equal((await reply(id, 'Answer without a DM')).status, 200);
    await api.post(`/tickets/${id}/status`, { status: 'solved', content: 'Done' });
    await web.flushBackground();
    assert.equal(dmsTo(fay).length, 0, 'no DM for a reply and none for solving it');
    const view = fay.parse(await fay.call(token, `/tickets/${id}`));
    assert.ok(
      view.messages.some((m) => m.text === 'Answer without a DM'),
      'the page still shows the reply'
    );
  } finally {
    await change({ web: { dmOnReply: true } });
  }
});

test('while the member has the page open (a live stream), no DM is sent', async () => {
  const gus = await person('Gus');
  const { id } = await ticketOf(gus);
  const stream = fakeRes();
  const off = hub.subscribe(hub.memberTopic(D_GUILD, gus.id), stream, { owner: `m-${gus.id}` });
  try {
    sim.clear();
    assert.equal((await reply(id, 'You are on the page')).status, 200);
    assert.equal(dmsTo(gus).length, 0);
    assert.ok(stream.events().length > 0, 'the page is told something new is there');
    assert.equal(
      JSON.stringify(stream.events()).includes('You are on the page'),
      false,
      'the push carries no text'
    );
  } finally {
    off?.();
  }
});

test('assignment: "Mine" shows only my tickets, the unassigned view the rest, and a stale assignment is refused', async () => {
  const hal = await person('Hal');
  const ida = await person('Ida');
  const a = await ticketOf(hal, 'Ticket for me');
  const b = await ticketOf(ida, 'Ticket for Bolt');
  const c = await ticketOf(hal, 'Ticket for nobody', 'Help');

  const mine = await api.post(`/tickets/${a.id}/assign`, { assigneeId: staffId, expected: null });
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  const bolts = await api.post(`/tickets/${b.id}/assign`, { assigneeId: BOLT, expected: null });
  assert.equal(bolts.status, 200, JSON.stringify(bolts.body));

  const ids = async (query) => (await api.get(`/tickets?${query}`)).body.open.map((t) => t.id);
  const myList = await ids('view=mine');
  assert.ok(myList.includes(a.id), 'my ticket is in "Mine"');
  assert.equal(myList.includes(b.id), false, "Bolt's ticket is not");
  assert.equal(myList.includes(c.id), false, 'nor is the unassigned one');
  const free = await ids('view=unassigned');
  assert.ok(free.includes(c.id));
  assert.equal(free.includes(a.id) || free.includes(b.id), false);
  const all = await ids('view=all');
  assert.ok([a.id, b.id, c.id].every((id) => all.includes(id)));

  // Somebody else took it while this page was open: the assignment is refused and says who has it.
  const stale = await api.post(`/tickets/${b.id}/assign`, { assigneeId: staffId, expected: null });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.reason, 'assignee');
  assert.equal(stale.body.current.id, BOLT);
  // Taking it with the right idea of who has it works, and it changes lists.
  const taken = await api.post(`/tickets/${b.id}/assign`, { assigneeId: staffId, expected: BOLT });
  assert.equal(taken.status, 200);
  assert.ok((await ids('view=mine')).includes(b.id));
  // The member is not told about assignments.
  assert.equal(dmsTo(hal).length + dmsTo(ida).length, 0);
});

test('an internal note is never visible to the member: not in the API, the stream, a DM, a push, a post or /mydata', async () => {
  const jon = await person('Jon');
  const { token, id } = await ticketOf(jon, 'Please look at my account');
  const stream = fakeRes();
  const off = hub.subscribe(hub.memberTopic(D_GUILD, jon.id), stream, { owner: `m-${jon.id}` });
  try {
    sim.clear();
    pushes.length = 0;
    const note = await api.post(`/tickets/${id}/notes`, { content: NOTE });
    assert.equal(note.status, 200, JSON.stringify(note.body));
    await reply(id, 'A public answer', {});
    await api.post(`/tickets/${id}/notes`, { content: SECOND_NOTE });
    await api.post(`/tickets/${id}/assign`, { assigneeId: BOLT, expected: null });
    await api.post(`/tickets/${id}/status`, { status: 'waiting' });
    await web.flushBackground();

    // Staff do see the notes: the control that makes the checks below mean something.
    const staffView = await api.get(`/tickets/${id}`);
    assert.deepEqual(
      staffView.body.notes.map((n) => n.content ?? n.text),
      [NOTE, SECOND_NOTE]
    );

    const seen = [];
    for (const path of ['', `/tickets/${id}`, `/tickets/${id}/messages?after=0`]) {
      const r = await jon.call(token, path);
      assert.equal(r.status, 200, `${path}: ${r.text}`);
      seen.push(r.text);
    }
    for (const text of seen) {
      assert.equal(text.includes(NOTE), false);
      assert.equal(text.includes(SECOND_NOTE), false);
      assert.equal(text.includes('notes'), false, 'not even a field for notes');
    }
    assert.equal(JSON.stringify(stream.events()).includes('INTERNAL'), false, 'the stream');
    assert.equal(JSON.stringify(stream.events()).includes(NOTE), false);
    const sent = everythingSent();
    assert.equal(
      sent.includes(NOTE) || sent.includes(SECOND_NOTE),
      false,
      'no DM, post, push or thread got a note'
    );
    assert.ok(seen.join('').includes('A public answer'), 'while the public answer is there');

    // The member's own export has their messages and not the staff notes.
    const out = await sim.slash('mydata', { guild, member: jon.member, user: jon.user });
    assert.match(out.text, /Sent to your DMs/);
    const dump = dmsTo(jon)
      .find((c) => c.payload.files)
      ?.payload.files[0].attachment.toString('utf8');
    assert.ok(dump, 'the export file was sent');
    assert.ok(dump.includes('Please look at my account'), 'their ticket is in it');
    assert.ok(dump.includes('A public answer'));
    assert.equal(
      dump.includes(NOTE) || dump.includes(SECOND_NOTE),
      false,
      'the export has no internal notes'
    );
  } finally {
    off?.();
  }
});

test('saved replies: staff make, change and delete them; the member never sees the list', async () => {
  const made = await api.post('/tickets/saved-replies', {
    title: 'CANNED-TITLE-77',
    body: 'Refunds take 5 days. -- CANNED-TEXT-31',
  });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const rid = made.body.reply.id;
  assert.deepEqual(
    (await api.get('/tickets/saved-replies')).body.replies.map((r) => r.title),
    ['CANNED-TITLE-77']
  );
  const kim = await person('Kim');
  const { token, id } = await ticketOf(kim);
  // The page puts the saved text in the reply box; what staff send is an ordinary reply.
  assert.equal((await reply(id, made.body.reply.body)).status, 200);
  assert.ok((await kim.call(token, `/tickets/${id}`)).text.includes('CANNED-TEXT-31'));
  const edited = await api.post(`/tickets/saved-replies/${rid}`, {
    title: 'CANNED-TITLE-78',
    body: 'Refunds take 7 days.',
  });
  assert.equal(edited.status, 200);
  assert.equal((await api.get('/tickets/saved-replies')).body.replies[0].body, 'Refunds take 7 days.');
  assert.equal(
    (await api.post('/tickets/saved-replies', { title: '', body: 'x' })).status,
    400,
    'a title is needed'
  );
  const everything = (await kim.call(token)).text + (await kim.call(token, `/tickets/${id}`)).text;
  assert.equal(everything.includes('CANNED-TITLE'), false, 'the member API has no saved replies');
  assert.equal((await api.post(`/tickets/saved-replies/${rid}/delete`)).status, 200);
  assert.deepEqual((await api.get('/tickets/saved-replies')).body.replies, []);
});

test('status changes: waiting, solved with a closing message (and a DM), and a solved ticket takes no more messages', async () => {
  const lea = await person('Lea');
  const { token, id } = await ticketOf(lea);
  const waiting = await api.post(`/tickets/${id}/status`, { status: 'waiting' });
  assert.equal(waiting.status, 200, JSON.stringify(waiting.body));
  assert.equal(
    lea.parse(await lea.call(token, `/tickets/${id}`)).ticket.waitingOn,
    waiting.body.ticket.waitingOn
  );

  sim.clear();
  const solved = await api.post(`/tickets/${id}/status`, {
    status: 'solved',
    content: 'All sorted, thanks for waiting.',
  });
  assert.equal(solved.status, 200, JSON.stringify(solved.body));
  await web.flushBackground();
  const view = lea.parse(await lea.call(token, `/tickets/${id}`));
  assert.equal(view.ticket.status, 'closed');
  assert.ok(view.messages.some((m) => m.text === 'All sorted, thanks for waiting.'));
  const dm = dmsTo(lea);
  assert.equal(dm.length, 1);
  assert.match(dm[0].payload.content, new RegExp(`marked your ticket #${id} as solved`));

  const late = await lea.call(token, `/tickets/${id}/messages`, {
    method: 'POST',
    body: { content: 'one more' },
  });
  assert.equal(late.status, 409, 'a solved ticket takes no more messages');
  assert.equal((await reply(id, 'staff cannot write either')).status, 409);
});

test('two staff answer at once: the second is told that someone replied first and nothing is lost', async () => {
  const max = await person('Max');
  const { token, id } = await ticketOf(max);
  // Both pages have read the conversation up to the same message.
  const seen = (await api.get(`/tickets/${id}`)).body.lastId;
  assert.equal((await reply(id, 'Answer from the first tab', { seenUpTo: seen })).status, 200);
  const second = await reply(id, 'Answer from the second tab', { seenUpTo: seen });
  assert.equal(second.status, 409);
  assert.equal(second.body.reason, 'conflict');
  assert.ok(
    second.body.messages.some((m) => m.content === 'Answer from the first tab'),
    'the page gets the newer message'
  );
  // The page keeps the text and the member sees only the first answer; sending again on purpose goes through.
  assert.equal(
    max.parse(await max.call(token, `/tickets/${id}`)).messages.filter((m) => m.kind === 'staff').length,
    1
  );
  assert.equal((await reply(id, 'Answer from the second tab', { force: true })).status, 200);
  assert.equal(
    max.parse(await max.call(token, `/tickets/${id}`)).messages.filter((m) => m.kind === 'staff').length,
    2
  );
});

test('"New link": the old link stops working at once, the panel gets the new one, and open pages are closed', async () => {
  const ned = await person('Ned');
  const oldToken = await tokenFor(D_GUILD);
  const stream = fakeRes();
  hub.subscribe(hub.memberTopic(D_GUILD, ned.id), stream, { owner: `m-${ned.id}` });
  assert.equal((await ned.call(oldToken)).status, 200);
  sim.clear();
  const res = await api.post('/tickets-web/link/rotate');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const newToken = await tokenFor(D_GUILD);
  assert.notEqual(newToken, oldToken);
  assert.equal((await ned.call(oldToken)).status, 404, 'the old link is dead');
  assert.equal((await ned.call(newToken)).status, 200, 'the new one works');
  assert.ok(
    stream.events().some((e) => e.event === 'closed' || /link/.test(JSON.stringify(e))),
    'the open page is told'
  );
  const edits = sim.calls('message.edit');
  assert.equal(edits.length, 1, 'the panel message is edited');
  assert.match(JSON.stringify(edits[0].payload), new RegExp(`/support/${newToken}`));
  assert.equal(JSON.stringify(edits[0].payload).includes(oldToken), false);
});

test('/mydata lists the web tickets, and /forget deletes them with their messages, pictures and notes', async () => {
  const opal = await person('Opal');
  const { token, id } = await ticketOf(opal, 'My data please');
  await reply(id, 'Staff answer');
  await api.post(`/tickets/${id}/notes`, { content: NOTE });

  const out = await sim.slash('mydata', { guild, member: opal.member, user: opal.user });
  assert.match(out.text, /Sent to your DMs/);
  const dump = JSON.parse(
    dmsTo(opal)
      .find((c) => c.payload.files)
      .payload.files[0].attachment.toString('utf8')
  );
  const labels = Object.keys(dump.data);
  assert.ok(labels.includes('Tickets they opened (DM and web)'), labels.join(', '));
  assert.ok(labels.includes('Messages in their tickets (DM and web)'));
  assert.equal(dump.data['Tickets they opened (DM and web)'][0].source, 'web');

  // Without the confirmation nothing is deleted, and the answer says what would be.
  const asked = await sim.slash('forget', { guild, member: opal.member, user: opal.user });
  assert.match(asked.text, /ticket history/);
  assert.equal((await memberTickets(D_GUILD, opal.id)).length, 1);

  const gone = await sim.slash('forget', {
    guild,
    member: opal.member,
    user: opal.user,
    options: { confirm: true },
  });
  assert.match(gone.text, /Your data was deleted/);
  assert.match(gone.text, /Tickets\s*1 \(\d+ msgs, 0 images, 1 notes\)/);
  assert.deepEqual(await memberTickets(D_GUILD, opal.id), []);
  assert.equal((await opal.call(token, `/tickets/${id}`)).status, 404, 'the member cannot open it any more');
  assert.equal((await api.get(`/tickets/${id}`)).status, 404, 'staff do not have it either');
  assert.equal(
    (await api.get('/tickets')).body.open.some((t) => t.id === id),
    false
  );
});
