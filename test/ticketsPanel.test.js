// The panels and the link of web tickets (modules/ticketsWeb.js: publishPanel, unpublishPanel, rotateLink, webInfo):
//   - a panel is an embed with the staff's text and one link button to <dashboard>/support/<token>; on Fluxer the link
//     is a markdown link under the message;
//   - "Update" edits the message in place (a new channel, or a message deleted by hand, sends a new one and removes the old);
//   - "Remove" deletes the message, and keeps the panel on a platform error; a message or channel that is gone, or a
//     channel Sylo can no longer see, still lets the panel be removed from the list (the last with a warning);
//   - "New link" replaces the token at once, closes the open member pages and edits every panel;
//   - what is refused and why (no category, web off, no channel, missing permissions, at most 5 panels, the reasons an
//     instance cannot run web tickets), and what the settings page warns about;
//   - normaliseTicketsConfigKeeping, which every other way of saving the tickets settings goes through.
import './helpers/tmpDb.js';
import './helpers/loginEnv.js';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { purgeGuild } from '../src/db/purge.js';
import { getGuildModule, setGuildModule } from '../src/db/modules.js';
import { guildForToken, tokenFor } from '../src/db/ticketWeb.js';
import { planComponents } from '../src/platform/components.js';
import { runtime } from '../src/runtime.js';
import { dataVolumeProblem } from '../src/lib/ticketFiles.js';
import { normaliseTicketsConfig, normaliseTicketsConfigKeeping } from '../src/modules/tickets.js';
import { webBlockReason, webBlockers } from '../src/modules/lib/ticketsWebStatus.js';
import { DEFAULT_BUTTON_LABEL, DEFAULT_PANEL_TEXT, PANEL_TITLE } from '../src/modules/lib/ticketsPanel.js';
import {
  publishPanel,
  rotateLink,
  unpublishPanel,
  webInfo,
  withTicketsLock,
} from '../src/modules/ticketsWeb.js';
import { WEB_LIMITS } from '../src/modules/lib/ticketsWebConfig.js';
import { memberTopic, subscribe, _resetHub } from '../src/web/lib/ticketHub.js';
import { fakeRes } from './helpers/fakeSse.js';
import { CH, GID, dropFakeClient, fakeAppsGuild } from './helpers/fakeApps.js';
import { fakeChannel, missingAccess, serverError } from './helpers/fakeIntro.js';

const MEMBER = '810000000000000031';
const PANEL_CH = CH.panel;
const CATEGORIES = [{ name: 'Report', emoji: '🚨' }, { name: 'Help' }];
const URL_RE = /^https:\/\/sylo\.example\.test\/support\/[0-9a-f]{32}$/;

let env;
beforeEach(async () => {
  await purgeGuild(GID);
  await purgeGuild(`fluxer:${GID}`);
  env = fakeAppsGuild();
});
afterEach(() => {
  dropFakeClient();
  runtime.clients.fluxer = null;
  _resetHub();
});

/** The tickets module on, with web tickets and categories (and anything else `web` should hold). */
async function enable(web = {}, key = GID) {
  await setGuildModule(key, 'tickets', {
    enabled: true,
    config: normaliseTicketsConfig({ web: { enabled: true, categories: CATEGORIES, ...web } }),
  });
}
const stored = async (key = GID) => (await getGuildModule(key, 'tickets')).config;
const panelsOf = async (key = GID) => (await stored(key)).web.panels;
const linkOf = (payload) => payload.components[0].components[0].data.url;
const labelOf = (payload) => payload.components[0].components[0].data.label;

test('a panel is an embed with the staff text and one link button to the member page, and is stored', async () => {
  await enable();
  const res = await publishPanel(env.guild, {
    channelId: PANEL_CH,
    text: 'Questions? Talk to us.',
    buttonLabel: 'Open a chat',
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  const sent = env.channels.panel.log.sent;
  assert.equal(sent.length, 1);
  const embed = sent[0].embeds[0].data;
  assert.equal(embed.title, PANEL_TITLE);
  assert.equal(PANEL_TITLE, 'Contact the staff');
  assert.equal(embed.description, 'Questions? Talk to us.');
  assert.match(linkOf(sent[0]), URL_RE);
  assert.equal(labelOf(sent[0]), 'Open a chat');
  assert.equal(linkOf(sent[0]), `https://sylo.example.test/support/${await tokenFor(GID)}`);
  assert.deepEqual(sent[0].allowedMentions, { parse: [] });
  const panels = await panelsOf();
  assert.equal(panels.length, 1);
  assert.deepEqual(
    [panels[0].channelId, panels[0].text, panels[0].buttonLabel, panels[0].messageId === res.panel.messageId],
    [PANEL_CH, 'Questions? Talk to us.', 'Open a chat', true]
  );
  assert.match(panels[0].id, /^\d+$/);
  // the rest of the settings are as they were
  assert.equal((await stored()).web.categories.length, 2);
  assert.equal((await stored()).web.enabled, true);
});

test('an empty text and button label use the defaults, and the text is cut at its limit', async () => {
  await enable();
  await publishPanel(env.guild, { channelId: PANEL_CH, text: '', buttonLabel: '' });
  const first = env.channels.panel.log.sent[0];
  assert.equal(first.embeds[0].data.description, DEFAULT_PANEL_TEXT);
  assert.equal(labelOf(first), DEFAULT_BUTTON_LABEL);
  assert.equal(DEFAULT_BUTTON_LABEL, 'Contact staff');

  await publishPanel(env.guild, {
    channelId: PANEL_CH,
    text: 'x'.repeat(WEB_LIMITS['web.panels[].text'].maxLength + 50),
    buttonLabel: 'y'.repeat(WEB_LIMITS['web.panels[].buttonLabel'].maxLength + 9),
  });
  const [, second] = await panelsOf();
  assert.equal(second.text.length, 2000);
  assert.equal(second.buttonLabel.length, 40);
});

test('on Fluxer the link button is a markdown link under the message', async () => {
  runtime.clients.fluxer = env.client;
  runtime.clients.discord = null;
  const key = `fluxer:${GID}`;
  await enable({}, key);
  const res = await publishPanel(env.guild, {
    channelId: PANEL_CH,
    text: 'Hello',
    buttonLabel: 'Write to us',
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  const plan = planComponents(env.channels.panel.log.sent[0].components);
  assert.deepEqual(plan.actions, []);
  assert.equal(plan.links.length, 1);
  assert.match(plan.links[0].url, URL_RE);
  assert.equal(plan.links[0].label, 'Write to us');
  assert.equal(plan.text, `🔗 [Write to us](${plan.links[0].url})`);
  assert.equal(plan.links[0].url, `https://sylo.example.test/support/${await tokenFor(key)}`);
});

test('Update edits the message in place: same message, same channel, new text, no new post', async () => {
  await enable();
  const first = await publishPanel(env.guild, { channelId: PANEL_CH, text: 'One', buttonLabel: 'Go' });
  const second = await publishPanel(env.guild, {
    panelId: first.panel.id,
    channelId: PANEL_CH,
    text: 'Two',
    buttonLabel: 'Go now',
  });
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(env.channels.panel.log.sent.length, 1, 'nothing new was posted');
  assert.equal(env.channels.panel.log.edits.length, 1);
  assert.equal(second.panel.messageId, first.panel.messageId);
  assert.equal(second.panel.id, first.panel.id);
  const edit = env.channels.panel.log.edits[0].payload;
  assert.equal(edit.embeds[0].data.description, 'Two');
  assert.equal(labelOf(edit), 'Go now');
  const panels = await panelsOf();
  assert.deepEqual(
    panels.map((p) => [p.id, p.text, p.buttonLabel]),
    [[first.panel.id, 'Two', 'Go now']]
  );
});

test('Update into another channel posts there and removes the old message; a deleted message is posted again', async () => {
  await enable();
  const first = await publishPanel(env.guild, { channelId: PANEL_CH, text: 'One' });
  const moved = await publishPanel(env.guild, {
    panelId: first.panel.id,
    channelId: CH.accepted,
    text: 'One',
  });
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.deepEqual(env.channels.panel.log.deleted, [first.panel.messageId], 'the old message is gone');
  assert.equal(env.channels.accepted.log.sent.length, 1);
  assert.equal(moved.panel.channelId, CH.accepted);

  // someone deleted the message by hand: Update posts a fresh one
  env.channels.accepted.store.delete(moved.panel.messageId);
  const again = await publishPanel(env.guild, {
    panelId: moved.panel.id,
    channelId: CH.accepted,
    text: 'Two',
  });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(env.channels.accepted.log.sent.length, 2);
  assert.notEqual(again.panel.messageId, moved.panel.messageId);
  assert.equal((await panelsOf()).length, 1, 'still one panel');
});

test('an Update that cannot edit for another reason than "gone" changes nothing', async () => {
  await enable();
  const first = await publishPanel(env.guild, { channelId: PANEL_CH, text: 'One' });
  env.channels.panel.failWith = serverError();
  const res = await publishPanel(env.guild, { panelId: first.panel.id, channelId: PANEL_CH, text: 'Two' });
  assert.equal(res.ok, false);
  assert.equal(res.status, 502);
  assert.equal(env.channels.panel.log.sent.length, 1, 'no second message');
  assert.deepEqual(
    (await panelsOf()).map((p) => [p.text, p.messageId]),
    [['One', first.panel.messageId]]
  );
});

test('Remove deletes the message and the panel; a platform error keeps the panel', async () => {
  await enable();
  const a = await publishPanel(env.guild, { channelId: PANEL_CH, text: 'A' });
  const b = await publishPanel(env.guild, { channelId: CH.accepted, text: 'B' });
  env.channels.panel.failWith = serverError();
  const refused = await unpublishPanel(env.guild, a.panel.id);
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 502);
  assert.doesNotMatch(refused.error, /Manage Messages/, 'Sylo may delete its own messages');
  assert.doesNotMatch(refused.error, /Internal Server Error/, 'the platform text is not shown');
  assert.equal((await panelsOf()).length, 2, 'the panel stays, so its message can be removed later');

  env.channels.panel.failWith = null;
  assert.equal((await unpublishPanel(env.guild, a.panel.id)).ok, true);
  assert.deepEqual(env.channels.panel.log.deleted, [a.panel.messageId]);
  assert.deepEqual(
    (await panelsOf()).map((p) => p.id),
    [b.panel.id]
  );
  // a message that is already gone is as good as deleted
  env.channels.accepted.store.delete(b.panel.messageId);
  assert.equal((await unpublishPanel(env.guild, b.panel.id)).ok, true);
  assert.deepEqual(await panelsOf(), []);
  assert.equal((await unpublishPanel(env.guild, 'nope')).status, 404);
});

test('Remove works for a panel whose channel was deleted, whichever way the platform says so', async () => {
  await enable();
  const a = await publishPanel(env.guild, { channelId: PANEL_CH, text: 'A' });
  const b = await publishPanel(env.guild, { channelId: CH.accepted, text: 'B' });
  // 1. the channel is gone from the cache and the lookup finds nothing
  env.guild.channels.cache.delete(PANEL_CH);
  const first = await unpublishPanel(env.guild, a.panel.id);
  assert.deepEqual([first.ok, first.warning], [true, undefined]);
  assert.deepEqual(
    (await panelsOf()).map((p) => p.id),
    [b.panel.id]
  );
  // 2. the lookup says "Unknown Channel" (10003)
  env.guild.channels.cache.delete(CH.accepted);
  const original = env.guild.channels.fetch;
  env.guild.channels.fetch = async () => {
    throw Object.assign(new Error('Unknown Channel'), { status: 404, code: 10003 });
  };
  try {
    assert.equal((await unpublishPanel(env.guild, b.panel.id)).ok, true);
  } finally {
    env.guild.channels.fetch = original;
  }
  assert.deepEqual(await panelsOf(), []);
});

test('Remove still takes a panel off the list when Sylo can no longer see its channel, and says the message is left', async () => {
  await enable();
  const a = await publishPanel(env.guild, { channelId: PANEL_CH, text: 'A' });
  env.channels.panel.failWith = missingAccess();
  const res = await unpublishPanel(env.guild, a.panel.id);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.match(res.warning, /no longer see that channel/);
  assert.match(res.warning, /Delete the message yourself/);
  assert.deepEqual(await panelsOf(), []);
  assert.deepEqual(env.channels.panel.log.deleted, [], 'nothing could be deleted');
});

test('a server can have 5 panels and not a sixth; an unknown panel id is refused', async () => {
  await enable();
  for (let i = 0; i < WEB_LIMITS['web.panels'].maxItems; i += 1) {
    assert.equal((await publishPanel(env.guild, { channelId: PANEL_CH, text: `P${i}` })).ok, true);
  }
  assert.equal(WEB_LIMITS['web.panels'].maxItems, 5);
  const sixth = await publishPanel(env.guild, { channelId: PANEL_CH, text: 'six' });
  assert.deepEqual([sixth.ok, sixth.status], [false, 400]);
  assert.match(sixth.error, /at most 5 panels/);
  assert.equal(env.channels.panel.log.sent.length, 5, 'nothing was posted for the sixth');
  // an existing one can still be changed at the limit
  const [one] = await panelsOf();
  assert.equal(
    (await publishPanel(env.guild, { panelId: one.id, channelId: PANEL_CH, text: 'edited' })).ok,
    true
  );
  const ghost = await publishPanel(env.guild, { panelId: '123', channelId: PANEL_CH, text: 'x' });
  assert.deepEqual([ghost.ok, ghost.status], [false, 404]);
});

test('parallel publishes make one panel each, never more than five, and lose none', async () => {
  await enable();
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, i) => publishPanel(env.guild, { channelId: PANEL_CH, text: `P${i}` }))
  );
  assert.equal(results.filter((r) => r.ok).length, 5);
  assert.equal(results.filter((r) => !r.ok).length, 3);
  const panels = await panelsOf();
  assert.equal(panels.length, 5);
  assert.equal(new Set(panels.map((p) => p.id)).size, 5, 'every panel has its own id');
  assert.equal(new Set(panels.map((p) => p.messageId)).size, 5);
  assert.equal(env.channels.panel.log.sent.length, 5);
});

test('a publish is refused, with the reason, when it cannot work: no category, web off, no channel, no permission', async () => {
  // module on, web on, no category
  await enable({ categories: [] });
  let res = await publishPanel(env.guild, { channelId: PANEL_CH });
  assert.deepEqual([res.ok, res.status], [false, 400]);
  assert.match(res.error, /at least one category/);

  // web off
  await enable({ enabled: false });
  res = await publishPanel(env.guild, { channelId: PANEL_CH });
  assert.deepEqual([res.ok, res.status], [false, 409]);
  assert.match(res.error, /Switch on the Tickets module and web tickets/);

  // module off
  await setGuildModule(GID, 'tickets', { enabled: false });
  res = await publishPanel(env.guild, { channelId: PANEL_CH });
  assert.equal(res.status, 409);

  await enable();
  res = await publishPanel(env.guild, { channelId: '' });
  assert.match(res.error, /Pick the channel/);
  res = await publishPanel(env.guild, { channelId: '100000000000000999' });
  assert.match(res.error, /cannot find that channel/);
  assert.equal(env.channels.panel.log.sent.length, 0, 'nothing was posted by a refusal');

  // no permission in the channel: named
  env.guild.channels.cache.set(
    '100000000000000777',
    fakeChannel('100000000000000777', 'locked', { canSend: false })
  );
  res = await publishPanel(env.guild, { channelId: '100000000000000777' });
  assert.equal(res.status, 400);
  assert.match(
    res.error,
    /Sylo needs View Channel, Read Message History, Send Messages, Embed Links in #locked\./
  );
  assert.deepEqual(await panelsOf(), []);
});

test('a refused platform call changes nothing, and the admin gets a plain sentence, not the platform text', async () => {
  await enable();
  env.channels.panel.send = async () => {
    throw Object.assign(new Error('Raw platform text: Missing Permissions (50013) req-9f3'), { status: 403 });
  };
  const res = await publishPanel(env.guild, { channelId: PANEL_CH, text: 'x' });
  assert.deepEqual([res.ok, res.status], [false, 502]);
  assert.match(res.error, /Sylo could not post the panel/);
  assert.match(res.error, /Send Messages and Embed Links/);
  assert.doesNotMatch(res.error, /Raw platform text|50013|req-9f3/);
  assert.deepEqual(await panelsOf(), []);
});

test('New link replaces the token at once, closes the open member pages and edits every panel', async () => {
  await enable();
  const a = await publishPanel(env.guild, { channelId: PANEL_CH, text: 'A', buttonLabel: 'Chat A' });
  const b = await publishPanel(env.guild, { channelId: CH.accepted, text: 'B' });
  const old = await tokenFor(GID);
  assert.equal(await guildForToken(old), GID);

  const member = fakeRes();
  const other = fakeRes();
  const staff = fakeRes();
  subscribe(memberTopic(GID, MEMBER), member, { owner: 'acct-1' });
  subscribe(memberTopic('999', MEMBER), other, { owner: 'acct-1' });
  const { staffTopic } = await import('../src/web/lib/ticketHub.js');
  subscribe(staffTopic(GID), staff, { owner: 'acct-2', level: 'inbox' });

  const res = await rotateLink(env.guild);
  assert.equal(res.ok, true);
  const fresh = await tokenFor(GID);
  assert.notEqual(fresh, old);
  assert.equal(await guildForToken(old), null, 'the old link is dead the moment it is replaced');
  assert.equal(await guildForToken(fresh), GID);
  assert.equal(res.link, `https://sylo.example.test/support/${fresh}`);

  // the open member page got a bye; another server's member and the staff inbox did not
  assert.equal(res.closed, 1);
  assert.deepEqual(member.events().at(-1), { event: 'bye', data: { reason: 'link_changed' } });
  assert.equal(other.events().length, 0);
  assert.equal(staff.events().length, 0);

  // every panel was edited in place and carries the new link, with its own text and label
  assert.deepEqual(res.panels, [
    { id: a.panel.id, ok: true },
    { id: b.panel.id, ok: true },
  ]);
  const editedA = env.channels.panel.log.edits.at(-1).payload;
  const editedB = env.channels.accepted.log.edits.at(-1).payload;
  assert.equal(linkOf(editedA), res.link);
  assert.equal(linkOf(editedB), res.link);
  assert.equal(labelOf(editedA), 'Chat A');
  assert.equal(editedA.embeds[0].data.description, 'A');
  assert.equal(env.channels.panel.log.sent.length + env.channels.accepted.log.sent.length, 2, 'no new posts');
  assert.deepEqual(
    (await panelsOf()).map((p) => p.messageId),
    [a.panel.messageId, b.panel.messageId]
  );
});

test('New link reports a panel it could not edit, and forgets the message of one that was deleted', async () => {
  await enable();
  const a = await publishPanel(env.guild, { channelId: PANEL_CH, text: 'A' });
  const b = await publishPanel(env.guild, { channelId: CH.accepted, text: 'B' });
  const c = await publishPanel(env.guild, { channelId: CH.denied, text: 'C' });
  env.channels.panel.failWith = missingAccess();
  env.channels.accepted.store.delete(b.panel.messageId);
  const old = await tokenFor(GID);
  const res = await rotateLink(env.guild);
  assert.notEqual(await tokenFor(GID), old, 'the link is replaced whatever happens to a panel');
  const by = Object.fromEntries(res.panels.map((p) => [p.id, p]));
  assert.equal(by[a.panel.id].ok, false);
  assert.match(by[a.panel.id].error, /old link/);
  assert.equal(by[b.panel.id].ok, false);
  assert.match(by[b.panel.id].error, /deleted/);
  assert.equal(by[c.panel.id].ok, true);
  const panels = Object.fromEntries((await panelsOf()).map((p) => [p.id, p]));
  assert.equal(
    panels[a.panel.id].messageId,
    a.panel.messageId,
    'a panel Sylo may not edit keeps its message'
  );
  assert.equal(panels[b.panel.id].messageId, '', 'a deleted message is no longer the panel');
});

test('the settings page info: the link for editors only, and a warning for a panel channel Sylo lost access to', async () => {
  await enable();
  const a = await publishPanel(env.guild, { channelId: PANEL_CH, text: 'A' });
  const info = await webInfo(env.guild, { editor: true });
  assert.equal(info.link, `https://sylo.example.test/support/${await tokenFor(GID)}`);
  assert.equal(info.canEnable, true);
  assert.equal((await webInfo(env.guild)).link, null, 'a viewer does not get the link');
  assert.deepEqual(
    info.warnings.filter((w) => w.code === 'panel_channel'),
    []
  );

  // Sylo loses its permissions in that channel
  env.channels.panel.permissionsFor = () => ({ has: () => false });
  const after = await webInfo(env.guild, { editor: true });
  const w = after.warnings.find((x) => x.code === 'panel_channel');
  assert.equal(w.panelId, a.panel.id);
  assert.match(
    w.message,
    /Sylo needs View Channel, Read Message History, Send Messages, Embed Links in #panel/
  );

  // the channel is deleted
  env.guild.channels.cache.delete(PANEL_CH);
  env.guild.channels.fetch = async () => null;
  const gone = await webInfo(env.guild, { editor: true });
  assert.match(gone.warnings.find((x) => x.code === 'panel_channel').message, /gone/);
});

test('a server that never switched web tickets on gets no link made by looking at the page', async () => {
  await setGuildModule(GID, 'tickets', { enabled: true, config: normaliseTicketsConfig({}) });
  const info = await webInfo(env.guild, { editor: true });
  assert.equal(info.link, null);
  assert.equal(await guildForToken('0'.repeat(32)), null);
});

// --- what stands in the way -------------------------------------------------------------------------------------

test('the reasons an instance cannot run web tickets, one by one and together', () => {
  const guild = { client: {} };
  const ok = { dashboardUrl: 'https://x.test', authEnabled: true, platforms: ['discord', 'fluxer'] };
  assert.deepEqual(webBlockers(guild, ok), []);
  assert.equal(webBlockReason(guild, ok), null);

  const noUrl = webBlockers(guild, { ...ok, dashboardUrl: null });
  assert.deepEqual(
    noUrl.map((b) => b.code),
    ['no_dashboard_url']
  );
  assert.match(noUrl[0].message, /DASHBOARD_URL is not set/);

  const open = webBlockers(guild, { dashboardUrl: 'https://x.test', authEnabled: false, platforms: [] });
  assert.deepEqual(
    open.map((b) => b.code),
    ['open_mode']
  );
  assert.match(open[0].message, /open mode/);

  // a Fluxer server on an instance without Fluxer sign-in
  runtime.clients.fluxer = guild.client;
  const noLogin = webBlockers(guild, { ...ok, platforms: ['discord'] });
  assert.deepEqual(
    noLogin.map((b) => b.code),
    ['no_login']
  );
  assert.match(noLogin[0].message, /no Fluxer sign-in/);
  // the same instance is fine for a Discord server
  assert.deepEqual(webBlockers({ client: {} }, { ...ok, platforms: ['discord'] }), []);

  assert.deepEqual(
    webBlockers(guild, { dashboardUrl: null, authEnabled: false, platforms: [] }).map((b) => b.code),
    ['no_dashboard_url', 'open_mode']
  );
});

test('the data folder warning: only inside a container, and only when it is not a mount of its own', () => {
  const dev = (a, b) => (p) => ({ dev: p === '/app/data' ? a : b });
  assert.equal(dataVolumeProblem({ dataDir: '/app/data', inContainer: false, stat: dev(1, 1) }), null);
  assert.equal(
    dataVolumeProblem({ dataDir: '/app/data', inContainer: true, stat: dev(2, 1) }),
    null,
    'mounted'
  );
  const unmounted = dataVolumeProblem({ dataDir: '/app/data', inContainer: true, stat: dev(1, 1) });
  assert.match(unmounted, /not a mounted volume/);
  assert.match(unmounted, /lost when the container is replaced/);
  const missing = dataVolumeProblem({
    dataDir: '/app/data',
    inContainer: true,
    stat: () => {
      throw Object.assign(new Error('nope'), { code: 'ENOENT' });
    },
  });
  assert.match(missing, /cannot read/);
});

// --- keeping what is stored -------------------------------------------------------------------------------------

const PANEL = {
  id: '1700000000001',
  channelId: '100000000000000604',
  messageId: '100000000000009001',
  text: 'Hi',
  buttonLabel: 'Go',
};
const STORED = normaliseTicketsConfig({
  greeting: 'old',
  dmEnabled: false,
  web: { enabled: true, categories: CATEGORIES, dmOnReply: false, maxOpenPerMember: 7, panels: [PANEL] },
});

test('keeping: a body with no web or dmEnabled keeps both, with the panels and their message ids', () => {
  const out = normaliseTicketsConfigKeeping({ greeting: 'new' }, STORED);
  assert.equal(out.greeting, 'new');
  assert.equal(out.dmEnabled, false);
  assert.deepEqual(out.web, STORED.web);
  assert.deepEqual(out.web.panels, [PANEL]);
});

test('keeping: panels never come from the body, whatever it says', () => {
  const forged = { id: '5', channelId: '100000000000000999', messageId: '100000000000000555', text: 'x' };
  const out = normaliseTicketsConfigKeeping({ web: { enabled: false, panels: [forged, PANEL] } }, STORED);
  assert.deepEqual(out.web.panels, [PANEL]);
  assert.equal(out.web.enabled, false, 'the rest of web is taken from the body');
  // a body with panels: [] cannot remove them either
  assert.deepEqual(normaliseTicketsConfigKeeping({ web: { panels: [] } }, STORED).web.panels, [PANEL]);
  // and with nothing stored, nothing is made up
  assert.deepEqual(normaliseTicketsConfigKeeping({ web: { panels: [forged] } }, {}).web.panels, []);
});

test('keeping: a partial web keeps the fields it leaves out', () => {
  const out = normaliseTicketsConfigKeeping({ web: { maxOpenPerMember: 2 } }, STORED);
  assert.equal(out.web.maxOpenPerMember, 2);
  assert.equal(out.web.enabled, true);
  assert.equal(out.web.dmOnReply, false);
  assert.equal(out.web.categories.length, 2);
  assert.deepEqual(
    out.web.categories.map((c) => c.id),
    STORED.web.categories.map((c) => c.id),
    'the categories keep their ids'
  );
});

test('keeping: a body that sets dmEnabled and web uses them; enableWeb false keeps a save from switching web on', () => {
  const off = normaliseTicketsConfig({ web: { categories: CATEGORIES, panels: [PANEL] } });
  const out = normaliseTicketsConfigKeeping({ dmEnabled: true, web: { enabled: true } }, off, undefined, {
    enableWeb: false,
  });
  assert.equal(out.dmEnabled, true);
  assert.equal(out.web.enabled, false, 'not switched on');
  // but one that is on stays on
  assert.equal(
    normaliseTicketsConfigKeeping({ web: { enabled: true } }, STORED, undefined, { enableWeb: false }).web
      .enabled,
    true
  );
});

test("keeping: 'default' puts what the body lacks back to the defaults, and still keeps the panels", () => {
  const out = normaliseTicketsConfigKeeping({ greeting: 'old' }, STORED, undefined, { absent: 'default' });
  assert.equal(out.dmEnabled, true);
  assert.equal(out.web.enabled, false);
  assert.deepEqual(out.web.categories, []);
  assert.deepEqual(out.web.panels, [PANEL]);
});

test('settings work on one server runs one at a time, in order, and one that fails does not stop the next', async () => {
  const order = [];
  const slow = withTicketsLock('k', async () => {
    await new Promise((r) => setTimeout(r, 30));
    order.push('slow');
  });
  const bad = withTicketsLock('k', async () => {
    order.push('bad');
    throw new Error('boom');
  });
  const last = withTicketsLock('k', async () => order.push('last'));
  const other = withTicketsLock('other', async () => order.push('other'));
  await assert.rejects(bad, /boom/);
  await Promise.all([slow, last, other]);
  assert.deepEqual(order, ['other', 'slow', 'bad', 'last'], 'another server is not held up');
});
