// The panels of the Applications page (5.4: several per server): each with its own channel, title, text and
// forms, published, republished, emptied and deleted on its own, the most a server may have, and the routes of
// clients from before 5.4 (one panel), which act on the first panel. In a file of its own: publishing is held to
// 10 a minute per server, and the other Applications routes have their own tests (v2Applications.test.js).
import { startWebApp } from './helpers/webApp.js';
import { v2Open, auditRows } from './helpers/v2Open.js';
import { GID, CH, ROLE } from './helpers/fakeGuild.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setGuildModule } from '../src/db/modules.js';
import { deletePanel, getPanel, listForms, listPanels } from '../src/db/applications.js';

let app;
let api;
let nextId = 810000000000000001n;
test.before(async () => {
  app = await startWebApp();
  api = v2Open(app, GID);
  await setGuildModule(GID, 'applications', { enabled: true, config: {} });
  for (const channel of [app.guild.channels.cache.get(CH.general), app.guild.channels.cache.get(CH.bots)]) {
    channel.send = async (payload) => {
      app.sink.messages.push({ channel: channel.id, payload });
      return { id: String(nextId++), edit: async () => {}, delete: async () => {} };
    };
  }
  for (const name of ['Staff', 'Events', 'Builders']) {
    const res = await api.post('/applications/forms', {
      name,
      enabled: true,
      fillMode: 'both',
      pendingChannelId: CH.general,
      managerRoleIds: [ROLE.admin],
      questions: [{ label: 'Why?', type: 'text', required: true }],
    });
    assert.equal(res.status, 200);
  }
});
test.after(() => app.close());

const json = async (res) => res.json();

test('the older panel routes act on the first panel: published, republished (old deleted by id), removed', async () => {
  const first = await api.post('/applications/panel/publish', { channelId: CH.general, text: 'Apply here' });
  assert.equal(first.status, 200);
  const a = (await json(first)).config;
  assert.equal(a.panelChannelId, CH.general);
  assert.ok(a.panelMessageId);
  const sent = app.sink.messages.filter((m) => m.channel === CH.general).at(-1).payload;
  assert.equal(sent.content, 'Apply here');
  assert.ok(sent.components.length > 0);
  const again = await api.post('/applications/panel/publish', { channelId: CH.bots });
  assert.equal(again.status, 200);
  const b = (await json(again)).config;
  assert.equal(b.panelChannelId, CH.bots);
  assert.equal(b.panelText, 'Apply here', 'the text is kept');
  assert.notEqual(b.panelMessageId, a.panelMessageId);
  assert.equal((await listPanels(GID)).length, 1, 'still the one panel');
  const off = await api.post('/applications/panel/unpublish', {});
  assert.equal(off.status, 200);
  assert.equal((await json(off)).config.panelMessageId, '');
  assert.equal((await listPanels(GID))[0].messageId, '');
  assert.equal(
    (await api.post('/applications/panel/publish', { channelId: '' })).status,
    200,
    'without a channel in the body the panel keeps its own'
  );
  for (const panel of await listPanels(GID)) await api.post(`/applications/panels/${panel.id}/delete`, {});
  assert.equal(
    (await api.post('/applications/panel/publish', { channelId: '' })).status,
    400,
    'a channel is needed'
  );
  for (const panel of await listPanels(GID)) await deletePanel(GID, panel.id);
});

test('several panels: each has its own channel, title, text and forms, and is published and deleted on its own', async () => {
  const forms = (await listForms(GID)).filter((f) => f.enabled);
  assert.ok(forms.length >= 2);
  const [one, two] = forms;

  const created = await api.post('/applications/panels', {
    title: 'Staff jobs',
    description: 'Pick a job',
    channelId: CH.general,
    allForms: false,
    formIds: [two.id],
  });
  assert.equal(created.status, 200);
  const staff = (await json(created)).panel;
  assert.deepEqual(
    [staff.title, staff.description, staff.channelId, staff.formIds, staff.allForms, staff.published],
    ['Staff jobs', 'Pick a job', CH.general, [two.id], false, false]
  );
  const refused = await api.post('/applications/panels', {
    channelId: CH.bots,
    allForms: false,
    formIds: [],
  });
  assert.equal(refused.status, 400, 'chosen forms, but none chosen');
  const all = (await json(await api.post('/applications/panels', { channelId: CH.bots, allForms: true })))
    .panel;
  assert.equal(all.allForms, true);

  const pub = await api.post(`/applications/panels/${staff.id}/publish`, {});
  assert.equal(pub.status, 200, JSON.stringify(await pub.clone().json()));
  const staffMsg = app.sink.messages.filter((m) => m.channel === CH.general).at(-1).payload;
  assert.equal(staffMsg.content, '**Staff jobs**\nPick a job');
  assert.deepEqual(
    staffMsg.components[0].toJSON().components.map((c) => c.custom_id),
    [`appp:f:${two.id}`],
    'only the form this panel offers'
  );
  const published = (await json(pub)).panel;
  assert.equal(published.published, true);

  const pubAll = await api.post(`/applications/panels/${all.id}/publish`, {});
  assert.equal(pubAll.status, 200);
  const allMsg = app.sink.messages.filter((m) => m.channel === CH.bots).at(-1).payload;
  // A button per form, or a menu from the sixth: either way every open form is on it.
  const offered = allMsg.components[0]
    .toJSON()
    .components.flatMap((c) =>
      c.options ? c.options.map((o) => Number(o.value)) : [Number(c.custom_id.split(':')[2])]
    );
  assert.deepEqual(
    offered,
    forms.map((f) => f.id),
    'every open form'
  );

  // Republishing with new settings saves them first; the other panel is untouched.
  const re = await api.post(`/applications/panels/${staff.id}/publish`, {
    title: 'Jobs',
    description: '',
    channelId: CH.general,
    allForms: false,
    formIds: [one.id, two.id],
  });
  assert.equal(re.status, 200);
  const rows = await listPanels(GID);
  assert.equal(rows.find((r) => r.id === staff.id).title, 'Jobs');
  assert.notEqual(rows.find((r) => r.id === staff.id).messageId, (await getPanel(GID, all.id)).messageId);
  assert.ok((await getPanel(GID, all.id)).messageId, 'the other panel is still published');

  const unpub = await api.post(`/applications/panels/${staff.id}/unpublish`, {});
  assert.equal((await json(unpub)).panel.published, false);
  assert.ok((await getPanel(GID, all.id)).messageId, 'removing one message leaves the other');

  const data = await json(await api.get('/modules/applications/config'));
  assert.equal(data.maxPanels, 10);
  assert.deepEqual(
    data.panels.map((x) => x.id),
    [staff.id, all.id]
  );

  assert.equal((await api.post(`/applications/panels/${all.id}/delete`, {})).status, 200);
  assert.equal(await getPanel(GID, all.id), null);
  assert.equal((await api.post(`/applications/panels/${all.id}/publish`, {})).status, 404);
  assert.equal((await api.post(`/applications/panels/${staff.id}/delete`, {})).status, 200);
  assert.deepEqual(await listPanels(GID), []);
  assert.equal(
    (await auditRows(GID, 'module:applications')).some((r) =>
      /published the panel Staff jobs/.test(r.detail)
    ),
    true
  );
});

test('a server has at most 10 panels', async () => {
  for (let i = 0; i < 10; i += 1) {
    assert.equal((await api.post('/applications/panels', { title: `P${i}` })).status, 200);
  }
  const over = await api.post('/applications/panels', { title: 'One too many' });
  assert.equal(over.status, 400);
  assert.match((await json(over)).error, /at most 10 panels/);
  for (const panel of await listPanels(GID)) await deletePanel(GID, panel.id);
});
