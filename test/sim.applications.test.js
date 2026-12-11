// Applications (#425) end to end against a SIMULATED Discord (helpers/simDiscord.js): staff set the forms and panels
// up through the dashboard API (the real Express app), an applicant presses the panel button, answers the questions
// in a DM, staff decide on the post with its buttons, and the discussion thread with the applicant follows along.
// Everything the bot posts, adds or locks is read back from the recorded calls. It runs on SQLite, and on Postgres
// when DATABASE_URL is set (the "postgres" leg of CI).
import './helpers/simDb.js';
import './helpers/dashboardUrl.js';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType } from 'discord.js';
import { closePostgres } from '../src/db/driver.js';
import { setGuildModule } from '../src/db/modules.js';
import { getSubmission, listPanels } from '../src/db/applications.js';
import { settleChatThreads } from '../src/modules/applications.js';
import { startWebApp } from './helpers/webApp.js';
import { v2Open } from './helpers/v2Open.js';
import { CH, ROLE } from './helpers/fakeGuild.js';
import { appMember } from './helpers/fakeApps.js';
import { componentsOf, keepAlive, simDiscord, simIds, textOf } from './helpers/simDiscord.js';

const ids = simIds();
const GUILD = ids.guild;
const STAFF = ids.snowflake(1);
const CHAT = ids.snowflake(10); // the channel of the discussion threads
const RED = ids.snowflake(20); // an emoji of this server

let app;
let api;
let sim;
let env;
let staff;
let chat;

keepAlive();

before(async () => {
  app = await startWebApp();
  // The fake server gets an id of its own, and the client finds it by that id.
  app.guild.id = GUILD;
  app.client.guilds.cache.clear();
  app.client.guilds.cache.set(GUILD, app.guild);
  app.guild.client = app.client;
  api = v2Open(app, GUILD);
  env = { guild: app.guild, client: app.client };
  sim = await simDiscord(app.client);

  // The channels keep their messages and can open threads; the roles know who has them.
  for (const [id, name] of [
    [CH.general, 'new-applications'],
    [CH.bots, 'apply-here'],
    [CH.announce, 'apply-staff'],
  ]) {
    sim.addTextChannel(app.guild, id, name);
  }
  chat = sim.addTextChannel(app.guild, CHAT, 'application-chats');

  // Members that can be looked up, hold roles and be DMed; and accounts for a DM to find.
  app.guild.members.fetch = async (id) => {
    const found = app.guild.members.cache.get(id);
    if (!found) throw Object.assign(new Error('Unknown Member'), { code: 10007 });
    return found;
  };
  app.client.users.fetch = async (id) => {
    const found = app.guild.members.cache.get(id);
    if (!found) throw Object.assign(new Error('Unknown User'), { code: 10013 });
    return found.user;
  };
  staff = appMember(env, STAFF, { username: 'boss', roleIds: [ROLE.admin] });
  staff.permissions = { has: (p) => p === 'ManageGuild' };
  app.guild.roles.cache.get(ROLE.admin).members.set(STAFF, staff);
  sim.watchMember(staff);

  // A custom emoji of this server (the form's button may use it).
  app.guild.emojis.cache.set(RED, {
    id: RED,
    name: 'redteam',
    animated: false,
    available: true,
    roles: { cache: new Map() },
  });
  await setGuildModule(GUILD, 'applications', { enabled: true, config: {} });
});
after(async () => {
  app.close();
  await closePostgres();
});

const json = async (res) => res.json();

let applicants = 0;
/** A new member: starting an application is limited to one every 30 seconds for each person. */
function newApplicant(username) {
  applicants += 1;
  const member = appMember(env, ids.snowflake(100 + applicants), { username });
  return sim.watchMember(member);
}
const QUESTIONS = [
  { label: 'Why do you want to join?', type: 'text', required: true, minLength: 5, maxLength: 300 },
  {
    label: 'Favourite colour',
    type: 'choice',
    required: true,
    options: [{ label: 'Red' }, { label: 'Blue' }],
  },
];

/** A form made through the dashboard. */
async function makeForm(name, over = {}) {
  const res = await api.post('/applications/forms', {
    name,
    enabled: true,
    fillMode: 'discord',
    pendingChannelId: CH.general,
    managerRoleIds: [ROLE.admin],
    questions: QUESTIONS,
    ...over,
  });
  const body = await json(res);
  assert.equal(res.status, 200, JSON.stringify(body));
  return body.form;
}

const lastPost = (channelId) =>
  sim
    .calls('message.send')
    .filter((c) => c.channelId === channelId)
    .at(-1).payload;
const iconsOf = (payload) =>
  Object.fromEntries(componentsOf(payload).map((c) => [c.custom_id.split(':').at(-1), c.emoji]));

test('button emoji: a standard emoji, one of the server, none, and the default; a foreign emoji is refused', async () => {
  const unicode = await makeForm('Events', { buttonEmoji: '🎯' });
  const custom = await makeForm('Builders', { buttonEmoji: `<:redteam:${RED}>` });
  const none = await makeForm('Mods', { buttonEmoji: 'none' });
  const plain = await makeForm('Helpers');

  const foreign = await api.post('/applications/forms', {
    name: 'Foreign',
    enabled: true,
    fillMode: 'discord',
    pendingChannelId: CH.general,
    questions: QUESTIONS,
    buttonEmoji: '<:other:123456789012345678>',
  });
  assert.equal(foreign.status, 400, 'an emoji of another server cannot be used');
  assert.match((await json(foreign)).error, /emoji/i);

  const panel = (
    await json(
      await api.post('/applications/panels', {
        title: 'Join us',
        description: 'Pick a team',
        channelId: CH.bots,
        formIds: [unicode.id, custom.id, none.id, plain.id],
        allForms: false,
      })
    )
  ).panel;
  const published = await api.post(`/applications/panels/${panel.id}/publish`, {});
  assert.equal(published.status, 200, JSON.stringify(await published.clone().json()));
  const icons = iconsOf(lastPost(CH.bots));
  assert.deepEqual(icons[unicode.id], { name: '🎯' });
  assert.deepEqual(icons[custom.id], { id: RED, name: 'redteam', animated: false });
  assert.equal(icons[none.id], undefined, 'no icon at all');
  assert.ok(icons[plain.id]?.name, 'the default icon');

  // The emoji is deleted from the server afterwards: the button falls back to the default instead of failing.
  app.guild.emojis.cache.delete(RED);
  const again = await api.post(`/applications/panels/${panel.id}/publish`, {});
  assert.equal(again.status, 200);
  assert.ok(iconsOf(lastPost(CH.bots))[custom.id]?.name, 'the default icon, not a broken button');
  app.guild.emojis.cache.set(RED, {
    id: RED,
    name: 'redteam',
    animated: false,
    available: true,
    roles: { cache: new Map() },
  });
});

test('several panels in different channels: each is published, updated and deleted on its own', async () => {
  sim.clear();
  const [first] = await listPanels(GUILD);
  const formList = (await json(await api.get('/modules/applications/config'))).forms;
  const second = (
    await json(
      await api.post('/applications/panels', {
        title: 'Staff jobs',
        description: 'Moderators wanted',
        channelId: CH.announce,
        allForms: false,
        formIds: [formList[0].id],
      })
    )
  ).panel;
  const pub = await api.post(`/applications/panels/${second.id}/publish`, {});
  assert.equal(pub.status, 200);
  const staffMsg = lastPost(CH.announce);
  assert.equal(staffMsg.content, '**Staff jobs**\nModerators wanted');
  assert.deepEqual(
    componentsOf(staffMsg).map((c) => c.custom_id),
    [`appp:f:${formList[0].id}`],
    'only the form this panel offers'
  );
  assert.equal(
    sim.calls('message.send').filter((c) => c.channelId === CH.bots).length,
    0,
    'the other panel was not touched'
  );

  // Updating the second panel and publishing again replaces its message; the first panel stays.
  sim.clear();
  const update = await api.post(`/applications/panels/${second.id}/publish`, {
    title: 'Staff jobs',
    description: 'Now with more jobs',
    channelId: CH.announce,
    allForms: false,
    formIds: [formList[0].id, formList[1].id],
  });
  assert.equal(update.status, 200);
  assert.equal(lastPost(CH.announce).content, '**Staff jobs**\nNow with more jobs');
  assert.equal(sim.calls('message.delete').length, 1, 'the old message of that panel is deleted');
  assert.equal(
    sim.calls('message.delete').filter((c) => c.channelId === CH.bots).length,
    0,
    'the first panel keeps its message'
  );

  // Deleting the second panel removes its message only.
  sim.clear();
  const del = await api.post(`/applications/panels/${second.id}/delete`, {});
  assert.equal(del.status, 200);
  assert.deepEqual(
    sim.calls('message.delete').map((c) => c.channelId),
    [CH.announce]
  );
  const left = await listPanels(GUILD);
  assert.deepEqual(
    left.map((p) => p.id),
    [first.id],
    'the first panel is still there with its message'
  );
  assert.ok(left[0].messageId);
});

/** The one-form setup of the journey tests. */
async function journeyForm(over = {}) {
  return makeForm(`Staff ${Math.random().toString(36).slice(2, 6)}`, {
    staffThread: true,
    applicantThread: true,
    applicantThreadChannelId: CHAT,
    acceptAddRoleIds: [ROLE.member],
    ...over,
  });
}

/** The panel button, the DM questions, the preview and its Submit button: returns the application id. */
async function apply(form, member) {
  const press = await sim.press(`appp:f:${form.id}`, { guild: app.guild, member, user: member.user });
  assert.match(press.text, /Check your DMs/);
  const dms = () => sim.calls('dm.send').filter((c) => c.userId === member.id);
  assert.match(textOf(dms().at(-1).payload), /Why do you want to join\?/);
  await sim.dmMessage(member.user, 'I like hedges and being helpful');
  assert.match(textOf(dms().at(-1).payload), /Favourite colour/);
  await sim.dmMessage(member.user, '2');
  const preview = dms().at(-1).payload;
  const submit = componentsOf(preview).find((c) => /submit/i.test(c.label ?? ''));
  assert.ok(submit, 'a preview with a Submit button');
  await sim.press(submit.custom_id, { user: member.user });
  await settleChatThreads();
  await sim.settle();
  const post = sim
    .calls('message.send')
    .filter(
      (c) =>
        c.channelId === CH.general && componentsOf(c.payload).some((b) => /^apps:accept:/.test(b.custom_id))
    )
    .at(-1);
  assert.ok(post, 'the application is posted for staff');
  return Number(
    componentsOf(post.payload)
      .find((b) => /^apps:accept:/.test(b.custom_id))
      .custom_id.split(':')[2]
  );
}

test('an applicant goes through the DM questions; staff get the post and a private discussion thread opens', async () => {
  const form = await journeyForm();
  const mira = newApplicant('mira');
  sim.clear();
  const id = await apply(form, mira);

  const sub = await getSubmission(GUILD, id);
  assert.equal(sub.status, 'pending');
  assert.equal(sub.userId, mira.id);
  assert.equal(sub.answers[sub.questions[0].id], 'I like hedges and being helpful');

  // The discussion thread: private, closed to invitations, with the applicant and the staff in it.
  const [made] = sim.calls('thread.create').filter((c) => c.opts?.type === ChannelType.PrivateThread);
  assert.ok(made, 'a private thread was opened');
  assert.equal(made.channelId, CHAT);
  assert.equal(made.opts.invitable, false, 'only staff can bring people in');
  const discussion = chat.threads.made.at(-1);
  assert.equal(sub.chatThreadId, discussion.id);
  assert.deepEqual([...discussion.members.ids].sort(), [mira.id, STAFF].sort());
  const hello = textOf(discussion.sent[0]);
  assert.match(hello, /Discussion about the application/);
  assert.deepEqual(
    componentsOf(discussion.sent[0]).map((c) => c.custom_id),
    [`apps:chatout:${id}`, `apps:chatin:${id}`]
  );

  // The staff's own thread (on the post) is another thread, and Sylo never puts the applicant in it.
  const internal = app.guild.channels.cache.get(sub.threadId);
  assert.ok(internal, 'the staff thread exists');
  assert.notEqual(internal.id, discussion.id);
  assert.equal(internal.members.ids.has(mira.id), false, 'the applicant is not in the staff thread');
  assert.equal(
    sim.calls('thread.member.add').filter((c) => c.threadId === internal.id).length,
    0,
    'Sylo adds nobody to the staff thread'
  );
  // Nothing sent to the applicant (the DMs, the discussion thread) points at the staff thread.
  const forApplicant = JSON.stringify([
    ...sim.calls('dm.send').filter((c) => c.userId === mira.id),
    discussion.sent,
  ]);
  assert.equal(forApplicant.includes(internal.id), false);
});

test('Remove applicant and Add applicant work for staff, not for the applicant', async () => {
  const form = await journeyForm();
  const mira = newApplicant('mira');
  const id = await apply(form, mira);
  const sub = await getSubmission(GUILD, id);
  const discussion = app.guild.channels.cache.get(sub.chatThreadId);
  assert.equal(discussion.members.ids.has(mira.id), true);

  const own = await sim.press(`apps:chatout:${id}`, { guild: app.guild, member: mira, user: mira.user });
  assert.match(own.text, /staff/i, 'refused for the applicant');
  assert.equal(discussion.members.ids.has(mira.id), true, 'the applicant stays');
  const triedIn = await sim.press(`apps:chatin:${id}`, { guild: app.guild, member: mira, user: mira.user });
  assert.match(triedIn.text, /staff/i);

  await sim.press(`apps:chatout:${id}`, {
    guild: app.guild,
    member: staff,
    user: staff.user,
    permissions: staff.permissions,
  });
  assert.equal(discussion.members.ids.has(mira.id), false, 'staff took the applicant out');
  assert.equal(
    sim.calls('thread.member.remove').filter((c) => c.threadId === discussion.id && c.userId === mira.id)
      .length,
    1
  );
  assert.ok(
    discussion.sent.some((p) => /removed/i.test(textOf(p))),
    'the thread says what happened'
  );
  await sim.press(`apps:chatin:${id}`, {
    guild: app.guild,
    member: staff,
    user: staff.user,
    permissions: staff.permissions,
  });
  assert.equal(discussion.members.ids.has(mira.id), true, 'and back in again');
});

test('accept: the role comes, the applicant is told, the post loses its buttons and the thread is closed with a note', async () => {
  const form = await journeyForm();
  const mira = newApplicant('mira');
  const id = await apply(form, mira);
  const sub = await getSubmission(GUILD, id);
  const discussion = app.guild.channels.cache.get(sub.chatThreadId);

  // The applicant cannot decide on their own application.
  sim.clear();
  const own = await sim.press(`apps:accept:${id}`, {
    guild: app.guild,
    member: mira,
    user: mira.user,
    permissions: mira.permissions,
  });
  assert.match(own.text, /Only staff/i);
  assert.equal(sim.calls('role.add').length, 0);
  assert.equal((await getSubmission(GUILD, id)).status, 'pending');

  await sim.press(`apps:accept:${id}`, {
    guild: app.guild,
    member: staff,
    user: staff.user,
    permissions: staff.permissions,
  });
  await sim.settle();
  const decided = await getSubmission(GUILD, id);
  assert.equal(decided.status, 'accepted');
  assert.equal(decided.decidedBy, STAFF);
  assert.deepEqual(
    sim.calls('role.add').map(({ userId, roleId }) => ({ userId, roleId })),
    [{ userId: mira.id, roleId: ROLE.member }]
  );
  const told = sim.calls('dm.send').filter((c) => c.userId === mira.id);
  assert.equal(told.length, 1, 'one DM about the decision');
  assert.match(textOf(told[0].payload), /accepted/i);
  assert.equal(discussion.locked, true, 'the thread is locked');
  assert.equal(discussion.archived, true, 'and archived');
  assert.ok(
    discussion.sent.some((p) => /accepted/i.test(textOf(p))),
    'with a note about the decision'
  );
  const edited = sim.calls('message.edit').at(-1) ?? sim.calls('message.send').at(-1);
  assert.deepEqual(
    componentsOf(edited.payload).filter((c) => /^apps:(accept|deny):/.test(c.custom_id)),
    [],
    'the post no longer offers Accept and Deny'
  );
  // The same application cannot be decided twice.
  const twice = await sim.press(`apps:deny:${id}`, {
    guild: app.guild,
    member: staff,
    user: staff.user,
    permissions: staff.permissions,
  });
  assert.match(twice.text, /already accepted/i);
});

test('deny: no role, the applicant is told, and the thread is closed', async () => {
  const form = await journeyForm();
  const nils = newApplicant('nils');
  const id = await apply(form, nils);
  const sub = await getSubmission(GUILD, id);
  const discussion = app.guild.channels.cache.get(sub.chatThreadId);
  sim.clear();
  await sim.press(`apps:deny:${id}`, {
    guild: app.guild,
    member: staff,
    user: staff.user,
    permissions: staff.permissions,
  });
  await sim.settle();
  assert.equal((await getSubmission(GUILD, id)).status, 'denied');
  assert.equal(sim.calls('role.add').length, 0);
  assert.match(
    textOf(sim.calls('dm.send').find((c) => c.userId === nils.id).payload),
    /denied|not accepted|sorry/i
  );
  assert.equal(discussion.locked && discussion.archived, true);
  assert.ok(discussion.sent.some((p) => /denied/i.test(textOf(p))));
});

test('an applicant who cannot write in threads there: staff are warned on the post and in the thread', async () => {
  const form = await journeyForm();
  chat.deny.push('SendMessagesInThreads');
  try {
    const mira2 = newApplicant('ola');
    const id = await apply(form, mira2);
    const sub = await getSubmission(GUILD, id);
    const discussion = app.guild.channels.cache.get(sub.chatThreadId);
    assert.ok(
      discussion.sent.some((p) => /cannot answer here yet/i.test(textOf(p))),
      'a warning in the thread'
    );
    const view = await json(await api.get(`/applications/submissions/${id}`));
    assert.ok(
      view.submission.history.some(
        (h) => h.action === 'chat_failed' && /Send Messages in Threads/.test(h.note)
      ),
      'and in the history the dashboard shows'
    );
  } finally {
    chat.deny.length = 0;
  }
});

test('Sylo cannot open threads in the channel: the application stands and staff are told why', async () => {
  const form = await journeyForm();
  chat.createFails = Object.assign(new Error('Missing Permissions'), { code: 50013 });
  try {
    const nils2 = newApplicant('pia');
    const id = await apply(form, nils2);
    const sub = await getSubmission(GUILD, id);
    assert.equal(sub.status, 'pending', 'the submission is kept');
    assert.equal(sub.chatThreadId, null);
    const view = await json(await api.get(`/applications/submissions/${id}`));
    assert.ok(view.submission.history.some((h) => h.action === 'chat_failed'));
  } finally {
    chat.createFails = null;
  }
});
