// The settings of web tickets through the real Express app (both logins on, a public address, helpers/oauthApp.js):
//   - the tickets config route: GET shows the web settings, the link (to people who may change settings) and what stands
//     in the way; POST keeps what is stored for web tickets whatever the body says, and refuses to switch web on when it
//     cannot work;
//   - M10: EVERY other way of saving the tickets settings keeps the stored web settings, `dmEnabled` and the message of
//     each panel, and never takes a panel from a client or from a file of another server: the older form of the route,
//     the import of a file, the undo of a change, the setup wizard and the copy to Fluxer;
//   - the panel and link routes: who may call them, CSRF, what they do on the platform, and that a new link kills the old
//     one at once, closes the open member pages and edits every panel.
import './helpers/trustLoopbackProxy.js';
import './helpers/withDashboardUrl.js';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  D_GUILD,
  OTHER_D_GUILD,
  browser,
  profiles,
  setProfiles,
  signIn,
  startOAuthApp,
} from './helpers/oauthApp.js';

await startOAuthApp();

const { runtime } = await import('../src/runtime.js');
const { setBotMasterRoles, setDashboardAccessRoles } = await import('../src/db/guildSettings.js');
const { getGuildModule, setGuildModule } = await import('../src/db/modules.js');
const { normaliseTicketsConfig } = await import('../src/modules/tickets.js');
const { purgeGuild } = await import('../src/db/purge.js');
const { guildForToken, tokenFor } = await import('../src/db/ticketWeb.js');
const { applyImport, planImport } = await import('../src/web/lib/configImport.js');
const { describeUndo, undoModule } = await import('../src/web/lib/configUndo.js');
const { setupItem } = await import('../src/web/lib/setupWizard.js');
const { buildModuleSpec } = await import('../src/mirror/plan.js');
const hub = await import('../src/web/lib/ticketHub.js');
const { withTicketsLock } = await import('../src/modules/ticketsWeb.js');
const { applySetup } = await import('../src/web/lib/setupWizard.js');
const { fakeChannel } = await import('./helpers/fakeIntro.js');
const { fakeRes } = await import('./helpers/fakeSse.js');

const dGuild = runtime.clients.discord.guilds.cache.get(D_GUILD);
const MASTER = '700000000000000613';
const INBOX = '700000000000000612';
const VIEW = '700000000000000611';
const PANEL_CH = '100000000000000604';
const OTHER_CH = '100000000000000605';
const FOREIGN_CH = '100000000000000999';
const MEMBER = '810000000000000071';
const URL_RE = /^http:\/\/sylo\.example\.test\/support\/[0-9a-f]{32}$/;

const CATEGORIES = [
  { id: '1700000000101', name: 'Report', emoji: '🚨' },
  { id: '1700000000102', name: 'Help' },
];
const PANEL = {
  id: '1700000000201',
  channelId: PANEL_CH,
  messageId: '100000000000009001',
  text: 'Talk to us',
  buttonLabel: 'Chat',
};

const panelChannel = fakeChannel(PANEL_CH, 'help');
const otherChannel = fakeChannel(OTHER_CH, 'staff-chat');

function fakeMember(id, { roles = [] } = {}) {
  const cache = new Map(roles.map((r) => [r, { id: r }]));
  cache.hasAny = (...ids) => ids.some((r) => cache.has(r));
  cache.some = (fn) => [...cache.values()].some(fn);
  return {
    id,
    displayName: id,
    user: { id, bot: false, username: id, tag: `${id}#0001`, globalName: null },
    permissions: { has: () => false },
    roles: { highest: { position: 5 }, cache },
    displayAvatarURL: () => null,
  };
}

let clients = 0;
function ownBrowser() {
  const b = browser();
  const ip = `10.9.${Math.floor(++clients / 250)}.${clients % 250}`;
  return {
    ...b,
    get: (path, init = {}) => b.get(path, { ...init, headers: { ...init.headers, 'x-forwarded-for': ip } }),
  };
}

/** Someone signed in to the dashboard with these roles in D_GUILD. */
async function staff(roles) {
  setProfiles();
  profiles.discord.guilds = [{ id: D_GUILD, owner: false, permissions: '0' }];
  const b = ownBrowser();
  await signIn(b, 'discord');
  const id = profiles.discord.id;
  dGuild.members.cache.set(id, fakeMember(id, { roles }));
  const csrf = (await (await b.get('/api/v2/csrf')).json()).token;
  const json = { accept: 'application/json', 'content-type': 'application/json' };
  return {
    id,
    get: (path) => b.get(path, { headers: { accept: 'application/json' } }),
    post: (path, body = {}, headers = {}) =>
      b.get(path, {
        method: 'POST',
        headers: { ...json, 'x-csrf-token': csrf, ...headers },
        body: JSON.stringify(body),
      }),
    noCsrf: (path, body = {}) => b.get(path, { method: 'POST', headers: json, body: JSON.stringify(body) }),
    b,
  };
}
const asEdit = () => staff([MASTER]);
const asInbox = () => staff([INBOX]);
const asView = () => staff([VIEW]);

const cfgPath = `/api/v2/guilds/${D_GUILD}/modules/tickets/config`;
const webPath = (rest) => `/api/v2/guilds/${D_GUILD}/tickets-web${rest}`;
const stored = async (key = D_GUILD) => (await getGuildModule(key, 'tickets')).config;

/** The stored settings of a server that uses everything: web on, categories, a published panel, DM tickets off. */
async function setUp(over = {}) {
  await setGuildModule(D_GUILD, 'tickets', {
    enabled: true,
    config: normaliseTicketsConfig({
      greeting: 'Hello',
      staffRoles: [INBOX],
      dmEnabled: false,
      web: {
        enabled: true,
        categories: CATEGORIES,
        dmOnReply: false,
        showStaffNames: false,
        maxOpenPerMember: 7,
        panels: [PANEL],
        ...over,
      },
    }),
  });
  panelChannel.store.set(PANEL.messageId, {
    id: PANEL.messageId,
    edit: async () => {},
    delete: async () => {},
  });
}

beforeEach(async () => {
  hub._resetHub();
  await purgeGuild(D_GUILD);
  await purgeGuild(OTHER_D_GUILD);
  await setBotMasterRoles(D_GUILD, [MASTER]);
  await setDashboardAccessRoles(D_GUILD, { inbox: [INBOX], view: [VIEW] });
  dGuild.members.cache.clear();
  dGuild.ownerId = 'x';
  dGuild.channels.cache.set(PANEL_CH, panelChannel);
  dGuild.channels.cache.set(OTHER_CH, otherChannel);
  panelChannel.log.sent.length = 0;
  panelChannel.log.edits.length = 0;
  panelChannel.log.deleted.length = 0;
  panelChannel.store.clear();
  otherChannel.log.sent.length = 0;
  otherChannel.log.edits.length = 0;
  otherChannel.log.deleted.length = 0;
  otherChannel.store.clear();
  panelChannel.failWith = null;
});

// --- the settings route ---------------------------------------------------------------------------------------------

test('the settings page gets the web settings, and the link only if it may change them', async () => {
  await setUp();
  const edit = await asEdit();
  const body = await (await edit.get(cfgPath)).json();
  assert.equal(body.config.dmEnabled, false);
  assert.equal(body.config.web.enabled, true);
  assert.deepEqual(
    body.config.web.categories.map((c) => c.name),
    ['Report', 'Help']
  );
  assert.deepEqual(body.config.web.panels, [PANEL]);
  assert.equal(body.config.web.maxOpenPerMember, 7);
  assert.match(body.webInfo.link, URL_RE);
  assert.equal(body.webInfo.link, `http://sylo.example.test/support/${await tokenFor(D_GUILD)}`);
  assert.equal(body.webInfo.canEnable, true);
  assert.deepEqual(
    body.webInfo.warnings.filter((w) => w.code !== 'data_volume'),
    []
  );

  const view = await asView();
  const seen = await (await view.get(cfgPath)).json();
  assert.equal(seen.webInfo.link, null, 'a viewer does not get the link');
  assert.equal(seen.config.web.enabled, true, 'but sees the settings, as with every other module');
});

test('saving the settings keeps the panels as stored: a body cannot add, remove or point one anywhere', async () => {
  await setUp();
  const edit = await asEdit();
  const forged = {
    id: '5',
    channelId: FOREIGN_CH,
    messageId: '100000000000000555',
    text: 'x',
    buttonLabel: 'x',
  };
  const res = await edit.post(cfgPath, {
    greeting: 'New greeting',
    staffRoles: [INBOX],
    dmEnabled: true,
    web: { enabled: true, categories: [{ name: 'Only one' }], maxOpenPerMember: 2, panels: [forged] },
  });
  assert.equal(res.status, 200);
  const saved = await stored();
  assert.equal(saved.greeting, 'New greeting');
  assert.equal(saved.dmEnabled, true, 'the settings the body does name are saved');
  assert.deepEqual(
    saved.web.categories.map((c) => c.name),
    ['Only one']
  );
  assert.equal(saved.web.maxOpenPerMember, 2);
  assert.deepEqual(saved.web.panels, [PANEL], 'the panel, and the message it is, are exactly as stored');
  assert.deepEqual((await res.json()).config.web.panels, [PANEL]);
  // and an empty list does not remove it
  await edit.post(cfgPath, { web: { panels: [] } });
  assert.deepEqual((await stored()).web.panels, [PANEL]);
});

test('M10: the older form of the route (no web, no dmEnabled) keeps both, and the panels with their messages', async () => {
  await setUp();
  const edit = await asEdit();
  const res = await edit.post(cfgPath, {
    greeting: 'Only the old fields',
    closeMessage: 'Bye',
    notifyChannel: '',
    staffRoles: [INBOX],
    transcriptRetentionDays: 30,
    showMessageInAlert: true,
  });
  assert.equal(res.status, 200);
  const saved = await stored();
  assert.equal(saved.greeting, 'Only the old fields');
  assert.equal(saved.dmEnabled, false, 'DM tickets stay off');
  assert.equal(saved.web.enabled, true, 'web tickets stay on');
  assert.deepEqual(
    saved.web.categories.map((c) => [c.id, c.name]),
    CATEGORIES.map((c) => [c.id, c.name])
  );
  assert.equal(saved.web.dmOnReply, false);
  assert.equal(saved.web.showStaffNames, false);
  assert.equal(saved.web.maxOpenPerMember, 7);
  assert.deepEqual(saved.web.panels, [PANEL]);
  // the App (iOS) saves with the same body shape: also kept
  const again = await edit.post(cfgPath, { greeting: 'x' });
  assert.equal(again.status, 200);
  assert.deepEqual((await stored()).web.panels, [PANEL]);
});

test('web tickets cannot be switched on without a category; switching them off closes the open member pages', async () => {
  await setGuildModule(D_GUILD, 'tickets', { enabled: true, config: normaliseTicketsConfig({}) });
  const edit = await asEdit();
  const none = await edit.post(cfgPath, { web: { enabled: true, categories: [] } });
  assert.equal(none.status, 400);
  assert.match((await none.json()).error, /at least one category/);
  assert.equal((await stored()).web.enabled, false);
  const ok = await edit.post(cfgPath, { web: { enabled: true, categories: [{ name: 'Help' }] } });
  assert.equal(ok.status, 200);
  assert.equal((await stored()).web.enabled, true);

  const page = fakeRes();
  const staffStream = fakeRes();
  hub.subscribe(hub.memberTopic(D_GUILD, MEMBER), page, { owner: 'a1' });
  hub.subscribe(hub.staffTopic(D_GUILD), staffStream, { owner: 'a2', level: 'inbox' });
  const off = await edit.post(cfgPath, { web: { enabled: false } });
  assert.equal(off.status, 200);
  assert.deepEqual(page.events().at(-1), { event: 'bye', data: { reason: 'web_off' } });
  assert.equal(staffStream.events().length, 0, 'the staff inbox is not closed');
  // saving again with it off is fine, and a save that leaves it on does not close anything
  const onAgain = await edit.post(cfgPath, { web: { enabled: true } });
  assert.equal(onAgain.status, 200);
});

test('web tickets that are on need a category on every save, not only when they are switched on', async () => {
  await setUp();
  const edit = await asEdit();
  // removing every category while they are on is refused, and nothing is changed
  const none = await edit.post(cfgPath, { greeting: 'Changed', web: { enabled: true, categories: [] } });
  assert.equal(none.status, 400);
  assert.match((await none.json()).error, /at least one category/);
  const kept = await stored();
  assert.equal(kept.greeting, 'Hello');
  assert.deepEqual(
    kept.web.categories.map((c) => c.name),
    ['Report', 'Help']
  );
  // the same body that also switches web off is fine (nothing needs a category then)
  const off = await edit.post(cfgPath, { web: { enabled: false, categories: [] } });
  assert.equal(off.status, 200);
  // and a body that does not mention the categories keeps them
  await setUp();
  assert.equal((await edit.post(cfgPath, { greeting: 'Again' })).status, 200);
  assert.equal((await stored()).web.categories.length, 2);
});

test('the config route needs Edit, and a save needs the CSRF token', async () => {
  await setUp();
  const inbox = await asInbox();
  assert.equal((await inbox.post(cfgPath, { greeting: 'x' })).status, 403);
  const view = await asView();
  assert.equal((await view.post(cfgPath, { greeting: 'x' })).status, 403);
  const edit = await asEdit();
  assert.equal((await edit.noCsrf(cfgPath, { greeting: 'x' })).status, 403);
  assert.equal((await stored()).greeting, 'Hello');
});

// --- the panel and link routes --------------------------------------------------------------------------------------

test('publish, update, remove: who may, what is posted, and the answer carries the new state', async () => {
  await setUp({ panels: [] });
  const edit = await asEdit();
  const published = await edit.post(webPath('/panels/publish'), {
    channelId: PANEL_CH,
    text: 'Questions?',
    buttonLabel: 'Open chat',
  });
  const body = await published.json();
  assert.equal(published.status, 200, JSON.stringify(body));
  assert.equal(panelChannel.log.sent.length, 1);
  const link = panelChannel.log.sent[0].components[0].components[0].data.url;
  assert.match(link, URL_RE);
  assert.equal(body.webInfo.link, link, 'the page shows the same link as the panel');
  assert.equal(body.web.panels.length, 1);
  assert.equal(body.panel.channelId, PANEL_CH);
  assert.deepEqual((await stored()).web.panels, body.web.panels);

  const updated = await edit.post(webPath('/panels/publish'), {
    panelId: body.panel.id,
    channelId: PANEL_CH,
    text: 'Changed',
    buttonLabel: 'Open chat',
  });
  assert.equal(updated.status, 200);
  assert.equal(panelChannel.log.sent.length, 1, 'edited in place');
  assert.equal(panelChannel.log.edits.length, 1);

  const gone = await edit.post(webPath(`/panels/${body.panel.id}/unpublish`));
  assert.equal(gone.status, 200);
  assert.deepEqual((await gone.json()).web.panels, []);
  assert.equal(panelChannel.log.deleted.length, 1);
  assert.equal((await edit.post(webPath(`/panels/${body.panel.id}/unpublish`))).status, 404);
});

test('the panel and link routes need Edit, the CSRF token and a sensible body', async () => {
  await setUp();
  for (const who of [await asInbox(), await asView()]) {
    assert.equal((await who.post(webPath('/panels/publish'), { channelId: PANEL_CH })).status, 403);
    assert.equal((await who.post(webPath(`/panels/${PANEL.id}/unpublish`))).status, 403);
    assert.equal((await who.post(webPath('/link/rotate'))).status, 403);
  }
  const edit = await asEdit();
  for (const path of ['/panels/publish', `/panels/${PANEL.id}/unpublish`, '/link/rotate']) {
    assert.equal((await edit.noCsrf(webPath(path), { channelId: PANEL_CH })).status, 403, path);
  }
  assert.equal(
    panelChannel.log.sent.length + panelChannel.log.deleted.length + panelChannel.log.edits.length,
    0
  );
  assert.deepEqual((await stored()).web.panels, [PANEL]);
  // a body that is not an object, or names a channel that is not one
  assert.equal((await edit.post(webPath('/panels/publish'), { channelId: 'abc' })).status, 400);
  assert.equal((await edit.post(webPath('/panels/publish'), { channelId: FOREIGN_CH })).status, 400);
  const nonsense = await ownBrowserPost(edit, webPath('/panels/publish'), '[1,2]');
  assert.equal(nonsense, 400);
});

async function ownBrowserPost(who, path, rawBody) {
  const csrf = (await (await who.b.get('/api/v2/csrf')).json()).token;
  const res = await who.b.get(path, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'x-csrf-token': csrf },
    body: rawBody,
  });
  return res.status;
}

test('publish says why when Sylo may not post in the channel, and when web tickets are off', async () => {
  await setUp({ panels: [] });
  const edit = await asEdit();
  dGuild.members.me = { id: 'me' };
  otherChannel.permissionsFor = () => ({ has: () => false });
  const res = await edit.post(webPath('/panels/publish'), { channelId: OTHER_CH });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /Sylo needs View Channel.*in #staff-chat/);
  dGuild.members.me = undefined;
  await setUp({ enabled: false, panels: [] });
  const off = await edit.post(webPath('/panels/publish'), { channelId: PANEL_CH });
  assert.equal(off.status, 409);
  assert.match((await off.json()).error, /Switch on the Tickets module and web tickets/);
});

test('a new link: the old one is dead at once, open member pages are closed, and every panel carries the new link', async () => {
  await setUp({ panels: [] });
  const edit = await asEdit();
  const a = (await (await edit.post(webPath('/panels/publish'), { channelId: PANEL_CH, text: 'A' })).json())
    .panel;
  const b = (await (await edit.post(webPath('/panels/publish'), { channelId: OTHER_CH, text: 'B' })).json())
    .panel;
  const old = await tokenFor(D_GUILD);
  assert.equal((await ownBrowser().get(`/support/${old}`)).status, 200, 'the old link works before');

  const page = fakeRes();
  hub.subscribe(hub.memberTopic(D_GUILD, MEMBER), page, { owner: 'a1' });
  const res = await edit.post(webPath('/link/rotate'));
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  const fresh = await tokenFor(D_GUILD);
  assert.notEqual(fresh, old);
  assert.equal(await guildForToken(old), null);
  assert.equal(body.webInfo.link, `http://sylo.example.test/support/${fresh}`);
  assert.deepEqual(body.rotated.panels, [
    { id: a.id, ok: true },
    { id: b.id, ok: true },
  ]);
  assert.equal(body.rotated.closed, 1);
  assert.deepEqual(page.events().at(-1), { event: 'bye', data: { reason: 'link_changed' } });

  assert.equal((await ownBrowser().get(`/support/${old}`)).status, 404, 'the old link is the not-found page');
  assert.equal((await ownBrowser().get(`/api/v2/support/${old}`)).status, 404);
  assert.equal((await ownBrowser().get(`/support/${fresh}`)).status, 200);
  const edited = [panelChannel.log.edits.at(-1), otherChannel.log.edits.at(-1)];
  for (const e of edited) assert.equal(e.payload.components[0].components[0].data.url, body.webInfo.link);
});

test('the settings page warns about a panel channel Sylo can no longer post in', async () => {
  await setUp();
  const edit = await asEdit();
  dGuild.members.me = { id: 'me' };
  panelChannel.permissionsFor = () => ({ has: () => false });
  const body = await (await edit.get(cfgPath)).json();
  const warning = body.webInfo.warnings.find((w) => w.code === 'panel_channel');
  assert.equal(warning.panelId, PANEL.id);
  assert.match(warning.message, /Sylo needs .* in #help/);
  dGuild.members.me = undefined;
  panelChannel.permissionsFor = () => ({ has: () => true });
});

// --- M10: every other way of saving the tickets settings ----------------------------------------------------------

const ADMIN = 'The settings of a server that uses web tickets, as a backup of that server holds them';

function exportFile(modules) {
  return {
    sylo: 'guild-config-export',
    version: 1,
    exportedAt: '2026-11-01T00:00:00.000Z',
    guildId: '700000000000000099',
    settings: null,
    modules,
    commandOverrides: [],
    scheduledMessages: [],
    counting: null,
  };
}

test(`M10 import: a file from before web tickets keeps what is stored (${ADMIN})`, async () => {
  await setUp();
  const doc = exportFile([
    { moduleId: 'tickets', enabled: true, config: { greeting: 'From an old file', staffRoles: [] } },
  ]);
  const out = await applyImport(dGuild, doc, ['module:tickets'], { actor: 'Test' });
  assert.equal(out.results[0].ok, true, JSON.stringify(out));
  const saved = await stored();
  assert.equal(saved.greeting, 'From an old file');
  assert.equal(saved.dmEnabled, false);
  assert.equal(saved.web.enabled, true);
  assert.deepEqual(saved.web.panels, [PANEL]);
  assert.deepEqual(
    saved.web.categories.map((c) => c.name),
    ['Report', 'Help']
  );
  assert.equal(saved.web.maxOpenPerMember, 7);
});

test("M10 import: a file from another server never brings that server's panels, message ids or link along", async () => {
  await setUp();
  const tokenBefore = await tokenFor(D_GUILD);
  const foreignPanel = {
    id: '9990000000001',
    channelId: FOREIGN_CH,
    messageId: '700000000000000777',
    text: 'THEIR PANEL',
    buttonLabel: 'Theirs',
  };
  const doc = exportFile([
    {
      moduleId: 'tickets',
      enabled: true,
      config: {
        greeting: 'Theirs',
        dmEnabled: true,
        token: 'f'.repeat(32),
        web: {
          enabled: true,
          categories: [{ id: '5', name: 'Their category' }],
          dmOnReply: true,
          maxOpenPerMember: 2,
          panels: [
            foreignPanel,
            { ...PANEL, id: '9990000000002', channelId: OTHER_CH, messageId: '700000000000000778' },
          ],
          link: 'https://evil.example/support/' + 'f'.repeat(32),
        },
      },
    },
  ]);
  const plan = await planImport(dGuild, doc);
  assert.equal(plan.items.find((i) => i.key === 'module:tickets').status, 'change');
  const out = await applyImport(dGuild, doc, ['module:tickets'], { actor: 'Test' });
  assert.equal(out.results[0].ok, true, JSON.stringify(out));
  const saved = await stored();
  assert.deepEqual(saved.web.panels, [PANEL], 'this server’s panels, with this server’s message ids');
  assert.deepEqual(
    saved.web.categories.map((c) => c.name),
    ['Their category'],
    'the settings the file does carry are imported'
  );
  assert.equal(saved.web.maxOpenPerMember, 2);
  assert.equal(saved.dmEnabled, true);
  assert.equal(JSON.stringify(saved).includes('THEIR PANEL'), false);
  assert.equal(JSON.stringify(saved).includes('f'.repeat(32)), false);
  assert.equal(await tokenFor(D_GUILD), tokenBefore, 'the link is this server’s own and was not touched');
  assert.equal(await guildForToken('f'.repeat(32)), null);
});

test('M10 undo: the settings of an earlier save come back, the panels stay as they are saved now', async () => {
  await setUp();
  // The history entry: web settings were changed (and an older panel list was part of the "before").
  const oldPanel = { ...PANEL, id: '1700000000999', messageId: '100000000000000111', text: 'Older panel' };
  const change = {
    before: {
      web: { enabled: false, categories: [{ id: '3', name: 'Earlier' }], panels: [oldPanel] },
      dmEnabled: true,
    },
    after: { dmEnabled: false },
  };
  change.after.web = (await stored()).web;
  const info = await describeUndo(dGuild, { kind: 'module', id: 'tickets' }, change);
  assert.equal(info.available, true);
  await undoModule(dGuild, 'tickets', change);
  const saved = await stored();
  assert.equal(saved.dmEnabled, true, 'dmEnabled went back');
  assert.equal(saved.web.enabled, false, 'web settings went back');
  assert.deepEqual(
    saved.web.categories.map((c) => c.name),
    ['Earlier']
  );
  assert.deepEqual(
    saved.web.panels,
    [PANEL],
    'the panel Sylo posted is still that message; the old list did not come back'
  );
});

test('M10 undo: undoing the change that first set web tickets turns them off, and keeps the panels to take down', async () => {
  await setUp();
  const change = { before: {}, after: { web: (await stored()).web, dmEnabled: false } };
  await undoModule(dGuild, 'tickets', change);
  const saved = await stored();
  assert.equal(saved.web.enabled, false);
  assert.deepEqual(saved.web.categories, []);
  assert.equal(saved.dmEnabled, true);
  assert.deepEqual(
    saved.web.panels,
    [PANEL],
    'the published panel is not forgotten (it can still be removed)'
  );
});

test('M10 setup wizard: a run that sets the notification channel and the staff role keeps the web settings and panels', async () => {
  await setUp();
  const spec = setupItem('tickets');
  const prev = await stored();
  const config = spec.build({ notifyChannel: OTHER_CH, staffRoles: MASTER }, { prev, guild: dGuild });
  assert.equal(config.dmEnabled, false);
  assert.equal(config.web.enabled, true);
  assert.deepEqual(config.web.panels, [PANEL]);
  assert.deepEqual(
    config.web.categories.map((c) => c.id),
    CATEGORIES.map((c) => c.id)
  );
  assert.equal(config.notifyChannel, OTHER_CH);
  assert.ok(config.staffRoles.includes(MASTER) && config.staffRoles.includes(INBOX));
  assert.equal(config.web.maxOpenPerMember, 7);
});

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SECOND_PANEL = {
  id: '1700000000202',
  channelId: PANEL_CH,
  messageId: '100000000000009002',
  text: 'Second',
  buttonLabel: 'Chat',
};
/** What a publish does inside the lock: another panel in the stored list. */
async function storeSecondPanel() {
  const now = await stored();
  await setGuildModule(D_GUILD, 'tickets', {
    config: { ...now, web: { ...now.web, panels: [PANEL, SECOND_PANEL] } },
  });
}

test('M1 import: the final write waits for the web ticket lock and keeps the panels stored when its turn comes', async () => {
  await setUp();
  const doc = exportFile([
    { moduleId: 'tickets', enabled: true, config: { greeting: 'From the file', staffRoles: [] } },
  ]);
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const lock = withTicketsLock(D_GUILD, () => held);
  const running = applyImport(dGuild, doc, ['module:tickets'], { actor: 'Test' });
  await wait(250);
  assert.equal((await stored()).greeting, 'Hello', 'nothing is written while a panel change holds the lock');
  await storeSecondPanel();
  release();
  await lock;
  const out = await running;
  assert.equal(out.results[0].ok, true, JSON.stringify(out));
  const saved = await stored();
  assert.equal(saved.greeting, 'From the file');
  assert.deepEqual(
    saved.web.panels.map((p) => p.id),
    [PANEL.id, SECOND_PANEL.id],
    'the panel published meanwhile is not dropped'
  );
});

test('M1 setup wizard: the final write waits for the web ticket lock and keeps the panels stored when its turn comes', async () => {
  await setUp();
  // The wizard only offers real text channels, and posts only where Sylo may.
  Object.assign(otherChannel, { type: 0, rawPosition: 1, permissionsFor: () => ({ has: () => true }) });
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const lock = withTicketsLock(D_GUILD, () => held);
  const running = applySetup({
    guild: dGuild,
    actor: 'Dashboard',
    selections: [{ id: 'tickets', replace: true, fields: { notifyChannel: { id: OTHER_CH } } }],
  });
  await wait(250);
  assert.equal((await stored()).notifyChannel, '', 'nothing is written while a panel change holds the lock');
  await storeSecondPanel();
  release();
  await lock;
  const [res] = await running;
  assert.equal(res.status, 'applied', res.message);
  const saved = await stored();
  assert.equal(saved.notifyChannel, OTHER_CH);
  assert.deepEqual(
    saved.web.panels.map((p) => p.id),
    [PANEL.id, SECOND_PANEL.id],
    'the panel published meanwhile is not dropped'
  );
});

test('M10 copy to Fluxer: the spec of the copy holds no web settings and no panel, and says so', () => {
  const sets = {
    copiedRoles: new Set(),
    skippedRoles: new Set(),
    copiedChannels: new Set([PANEL_CH]),
    skippedChannels: new Set(),
  };
  const mod = {
    id: 'tickets',
    name: 'Tickets',
    enabled: true,
    config: normaliseTicketsConfig({
      greeting: 'Hi',
      web: { enabled: true, categories: CATEGORIES, panels: [PANEL] },
    }),
  };
  const { spec, notes } = buildModuleSpec(mod, sets, { roles: [] });
  assert.equal(spec.config.greeting, 'Hi');
  assert.equal('web' in spec.config, false);
  assert.ok(!JSON.stringify(spec).includes(PANEL.messageId));
  assert.ok(notes.some((n) => n.code === 'module-web-tickets'));
});

test('a plain Discord server: nothing in the settings route changes the older fields', async () => {
  await setGuildModule(D_GUILD, 'tickets', {
    enabled: true,
    config: normaliseTicketsConfig({ greeting: 'Hi' }),
  });
  const edit = await asEdit();
  const body = await (await edit.get(cfgPath)).json();
  assert.equal(body.config.greeting, 'Hi');
  assert.equal(body.config.dmEnabled, true);
  assert.equal(body.config.web.enabled, false);
  assert.deepEqual(body.config.web.panels, []);
  assert.equal(body.webInfo.link, null, 'no link is made for a server that does not use web tickets');
});
