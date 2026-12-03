// The discussion thread with the applicant (5.4): a PRIVATE thread for each application in a channel the
// applicant can see, with the applicant and the reviewers added; "Remove applicant" and "Add applicant" for staff
// only; closed (a note, locked and archived) on a decision or a withdrawal; a note when the applicant leaves;
// deleted with the application (/forget, staff delete). Nothing fails silently: missing permissions, a thread
// that cannot be opened and the server's thread limit are noted on the post and in the history. Fluxer has no
// private threads, so the feature is Discord only there.
import './helpers/tmpDb.js';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType } from 'discord.js';
import { routeComponent } from '../src/bot/lib/components.js';
import { dispatch } from '../src/modules/dispatch.js';
import { getSubmission } from '../src/db/applications.js';
import { purgeGuild } from '../src/db/purge.js';
import { supports } from '../src/platform/capabilities.js';
import { normaliseForm } from '../src/modules/lib/applicationsForm.js';
import {
  CHAT_STAFF_CAP,
  _resetApplications,
  applicantChatWarning,
  chatThreadProblem,
  settleChatThreads,
  decideSubmission,
  deleteSubmissionWithPosts,
  forgetApplicationPosts,
  withdrawSubmission,
} from '../src/modules/applications.js';
import { fakeChannel } from './helpers/fakeIntro.js';
import {
  APP_ROLE,
  GID,
  STAFF,
  U,
  appMember,
  dropFakeClient,
  fakeAppsGuild,
  manageServer,
  pressAs,
  runtime,
} from './helpers/fakeApps.js';
import { enableApplications, makeForm, submitFor } from './helpers/appsSetup.js';
import { missingAccess } from './helpers/fakeIntro.js';
import { getSubmissionAny, insertSubmission } from '../src/db/applications.js';

const CHAT = '100000000000000650';
let env;
let applicant;
let staff;
let chat;

/** A thread as discord.js gives it: members to add and remove, messages, edits. */
function fakeThread(guild, opts, n) {
  const thread = {
    id: `20000000000000${String(n).padStart(4, '0')}`,
    opts,
    archived: false,
    locked: false,
    sent: [],
    edits: [],
    failAdd: new Set(),
    members: {
      ids: new Set(),
      add: async (id) => {
        if (thread.failAdd.has(id)) throw new Error('Unknown Member');
        thread.members.ids.add(id);
      },
      remove: async (id) => {
        thread.members.ids.delete(id);
      },
    },
    send: async (payload) => {
      if (thread.locked && thread.archived) throw new Error('Thread is locked');
      thread.sent.push(payload);
      return { id: `m${thread.sent.length}` };
    },
    edit: async (patch) => {
      thread.edits.push(patch);
      if (thread.failEdit) throw thread.failEdit;
      if (patch.locked !== undefined) thread.locked = patch.locked;
      if (patch.archived !== undefined) thread.archived = patch.archived;
    },
    setArchived: async (value) => {
      thread.archived = value;
    },
    delete: async () => {
      thread.deleted = true;
      guild.channels.cache.delete(thread.id);
    },
  };
  return thread;
}

/** The channel of the discussion threads. `allow(perm)` says what Sylo has there. */
function chatChannel(guild, { allow = () => true, applicantSees = true, applicantDenied = [] } = {}) {
  const channel = fakeChannel(CHAT, 'application-chats');
  channel.type = ChannelType.GuildText;
  channel.threads = {
    made: [],
    create: async (opts) => {
      if (channel.createFails) throw channel.createFails;
      const thread = fakeThread(guild, opts, channel.threads.made.length + 1);
      channel.threads.made.push(thread);
      guild.channels.cache.set(thread.id, thread);
      return thread;
    },
  };
  channel.permissionsFor = (who) => ({
    has: (perm) =>
      who === guild.members.me
        ? allow(perm)
        : (perm !== 'ViewChannel' || applicantSees) && !applicantDenied.includes(perm),
  });
  guild.channels.cache.set(CHAT, channel);
  return channel;
}

const chatForm = (over = {}) =>
  makeForm({
    applicantThread: true,
    applicantThreadChannelId: CHAT,
    managerRoleIds: [APP_ROLE.manager],
    ...over,
  });

beforeEach(async () => {
  _resetApplications();
  await purgeGuild(GID);
  env = fakeAppsGuild();
  await enableApplications();
  applicant = appMember(env, U, { username: 'mira' });
  staff = appMember(env, STAFF, { username: 'boss', roleIds: [APP_ROLE.manager] });
  env.guild.roles.cache.get(APP_ROLE.manager).members = new Map([[STAFF, staff]]);
  chat = chatChannel(env.guild);
});
afterEach(() => {
  dropFakeClient();
  runtime.clients.fluxer = null;
});

const lastThread = () => chat.threads.made.at(-1);
/** Submit as the applicant, then wait for the discussion thread being set up in the background. */
const submit = async (formId, opts) => {
  const done = await submitFor(env, applicant, formId, opts);
  await settleChatThreads();
  return done;
};
const postOf = (sub) => env.channels.pending.store.get(sub.messageId).payload;
const postText = (sub) => JSON.stringify(postOf(sub).embeds.map((e) => (e.toJSON ? e.toJSON() : e)));

test('a new application opens a private thread with the applicant and the reviewers, and staff buttons', async () => {
  const formId = await chatForm();
  const done = await submit(formId);
  assert.equal(done.ok, true);
  const thread = lastThread();
  assert.ok(thread, 'a thread was opened');
  assert.equal(thread.opts.type, ChannelType.PrivateThread, 'a private thread, not a public one');
  assert.equal(thread.opts.invitable, false, 'the applicant cannot invite others');
  assert.match(thread.opts.name, new RegExp(`Staff #${done.id}`));
  assert.deepEqual([...thread.members.ids].sort(), [STAFF, U].sort());
  const intro = thread.sent[0];
  assert.match(intro.content, new RegExp(`<@${U}>`));
  assert.deepEqual(intro.allowedMentions, { parse: [], users: [U] }, 'only the applicant is mentioned');
  assert.deepEqual(
    intro.components[0].toJSON().components.map((b) => [b.custom_id, b.label]),
    [
      [`apps:chatout:${done.id}`, 'Remove applicant'],
      [`apps:chatin:${done.id}`, 'Add applicant'],
    ]
  );
  const sub = await getSubmission(GID, done.id);
  assert.equal(sub.chatThreadId, thread.id);
  assert.equal(sub.threadId, null, 'the staff thread is a different setting and stays off');
  assert.doesNotMatch(postText(sub), /Discussion thread/, 'no warning on the post');
});

test('no thread without the setting, and the staff thread never becomes the discussion thread', async () => {
  const formId = await makeForm({ staffThread: true });
  const done = await submit(formId);
  assert.equal(chat.threads.made.length, 0);
  assert.equal((await getSubmission(GID, done.id)).chatThreadId, null);
});

test('missing permissions in the channel: no thread, the submission stands, the post and history say why', async () => {
  chat.permissionsFor = (who) => ({
    has: (perm) => (who === env.guild.members.me ? perm !== 'CreatePrivateThreads' : true),
  });
  const formId = await chatForm();
  const form = normaliseForm({ applicantThread: true, applicantThreadChannelId: CHAT });
  assert.match(chatThreadProblem(env.guild, form), /missing Create Private Threads in #application-chats/);
  const done = await submit(formId);
  assert.equal(done.ok, true, 'the application is not undone');
  assert.equal(chat.threads.made.length, 0);
  const sub = await getSubmission(GID, done.id);
  assert.equal(sub.history.at(-1).action, 'chat_failed');
  assert.match(postText(sub), /Discussion thread: Sylo is missing Create Private Threads/);
});

test('the server’s thread limit and other failures to open are noted, never silent', async () => {
  chat.createFails = Object.assign(new Error('Maximum number of active threads reached'), { code: 160006 });
  const formId = await chatForm();
  const done = await submit(formId);
  const sub = await getSubmission(GID, done.id);
  assert.match(sub.history.at(-1).note, /as many active threads as Discord allows/);
  assert.match(postText(sub), /Archive some threads/);
});

test('an applicant who cannot see the channel is noted on the post, in the history and in the thread', async () => {
  chatChannel(env.guild, { applicantSees: false });
  chat = env.guild.channels.cache.get(CHAT);
  const formId = await chatForm();
  const done = await submit(formId);
  const sub = await getSubmission(GID, done.id);
  assert.ok(sub.chatThreadId, 'the thread is there for staff');
  assert.match(sub.history.at(-1).note, /missing View Channel in #application-chats/);
  assert.match(lastThread().sent.at(-1).content, /cannot answer here yet: they are missing View Channel/);
});

test('an applicant who can see the channel but not answer in threads: staff are told, and the form warns', async () => {
  chatChannel(env.guild, { applicantDenied: ['SendMessagesInThreads', 'ReadMessageHistory'] });
  chat = env.guild.channels.cache.get(CHAT);
  const formId = await chatForm();
  const form = normaliseForm({ applicantThread: true, applicantThreadChannelId: CHAT });
  assert.match(
    applicantChatWarning(env.guild, form),
    /members are missing Read Message History, Send Messages in Threads in #application-chats/
  );
  assert.equal(chatThreadProblem(env.guild, form), null, 'Sylo itself can open the thread');
  const done = await submit(formId);
  const sub = await getSubmission(GID, done.id);
  assert.ok(sub.chatThreadId, 'opened for staff');
  assert.equal(sub.history.at(-1).action, 'chat_failed');
  assert.match(sub.history.at(-1).note, /Read Message History, Send Messages in Threads/);
  assert.match(postText(sub), /Discussion thread: Opened, but the applicant is missing/);
  assert.match(lastThread().sent.at(-1).content, /cannot answer here yet/);

  // A required role that grants it is enough for the form's warning.
  const withRole = normaliseForm({
    applicantThread: true,
    applicantThreadChannelId: CHAT,
    requiredRoleIds: [APP_ROLE.member],
  });
  chat.permissionsFor = (who) => ({
    has: (perm) =>
      who === env.guild.members.me ||
      who?.id === APP_ROLE.member ||
      !['SendMessagesInThreads'].includes(perm),
  });
  assert.equal(applicantChatWarning(env.guild, withRole), null);
  assert.match(applicantChatWarning(env.guild, form), /Send Messages in Threads/);
});

test('a channel where members can read and answer in threads gives no warning', async () => {
  const form = normaliseForm({ applicantThread: true, applicantThreadChannelId: CHAT });
  assert.equal(applicantChatWarning(env.guild, form), null);
  assert.equal(applicantChatWarning(env.guild, normaliseForm({})), null, 'no setting, no warning');
});

test('the thread is set up after the submission, in the background: the applicant is not kept waiting', async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const create = chat.threads.create;
  chat.threads.create = async (opts) => {
    await gate;
    return create(opts);
  };
  const formId = await chatForm();
  const done = await submitFor(env, applicant, formId);
  assert.equal(done.ok, true, 'submitted and confirmed while the thread is still being made');
  assert.equal(chat.threads.made.length, 0);
  release();
  await settleChatThreads();
  assert.equal(chat.threads.made.length, 1);
  assert.equal((await getSubmission(GID, done.id)).chatThreadId, lastThread().id);
});

test('only the roles that may decide are added: not the ping roles, and never @everyone', async () => {
  const pinged = appMember(env, '700000000000000020', { username: 'notify-me' });
  const everybody = appMember(env, '700000000000000021', { username: 'anyone' });
  env.guild.roles.cache.get(APP_ROLE.ping).members = new Map([[pinged.id, pinged]]);
  env.guild.roles.cache.get(GID).members = new Map([[everybody.id, everybody]]);
  const formId = await chatForm({ pingRoleIds: [APP_ROLE.ping], managerRoleIds: [APP_ROLE.manager, GID] });
  await submit(formId);
  assert.deepEqual([...lastThread().members.ids].sort(), [STAFF, U].sort());
});

test('reviewers are added one by one, at most a cap of them, and a bot is not one of them', async () => {
  const many = new Map();
  for (let i = 0; i < CHAT_STAFF_CAP + 5; i += 1) {
    const id = String(710000000000000000n + BigInt(i));
    many.set(id, { id, user: { id, bot: i === 0 } });
  }
  env.guild.roles.cache.get(APP_ROLE.manager).members = many;
  const formId = await chatForm();
  await submit(formId);
  const ids = [...lastThread().members.ids];
  assert.equal(ids.length, CHAT_STAFF_CAP + 1, 'the applicant and the cap of staff');
  assert.ok(!ids.includes('710000000000000000'), 'no bot');
});

test('only staff can remove the applicant and add them again; each change is noted in the thread', async () => {
  const formId = await chatForm();
  const done = await submit(formId);
  const thread = lastThread();

  const refused = pressAs(env, `apps:chatout:${done.id}`, applicant);
  await routeComponent(refused.interaction);
  assert.match(refused.log.replies.at(-1).content, /Only staff/);
  assert.ok(thread.members.ids.has(U), 'the applicant cannot remove themself with the staff button');

  const out = pressAs(env, `apps:chatout:${done.id}`, staff, { permissions: manageServer });
  await routeComponent(out.interaction);
  assert.ok(!thread.members.ids.has(U));
  assert.match(out.log.replies.at(-1).content, /removed from the thread/);
  assert.match(thread.sent.at(-1).content, /removed the applicant from this thread/);

  thread.archived = true; // archived itself after a week without messages
  const back = pressAs(env, `apps:chatin:${done.id}`, staff, { permissions: manageServer });
  await routeComponent(back.interaction);
  assert.ok(thread.members.ids.has(U));
  assert.equal(thread.archived, false, 'opened again for the change');
  const sub = await getSubmission(GID, done.id);
  assert.deepEqual(
    sub.history.slice(-2).map((h) => [h.action, h.by]),
    [
      ['chat_removed', STAFF],
      ['chat_added', STAFF],
    ]
  );
  assert.doesNotMatch(postText(sub), /Discussion thread/);
});

test('a staff member with only a role that may decide (no Manage Server) can use the buttons', async () => {
  const formId = await chatForm();
  const done = await submit(formId);
  assert.equal(staff.permissions.has('ManageGuild'), false);
  const out = pressAs(env, `apps:chatout:${done.id}`, staff);
  await routeComponent(out.interaction);
  assert.match(out.log.replies.at(-1).content, /removed from the thread/);
  assert.ok(!lastThread().members.ids.has(U));
});

test('a button with the id of an application of another server does nothing', async () => {
  const otherId = await insertSubmission({
    guildId: '900000000000000999',
    formId: 1,
    formName: 'Elsewhere',
    userId: U,
    source: 'dm',
    questions: [],
    answers: {},
  });
  assert.equal((await getSubmissionAny(otherId)).guildId, '900000000000000999');
  const press = pressAs(env, `apps:chatout:${otherId}`, staff, { permissions: manageServer });
  await routeComponent(press.interaction);
  assert.match(press.log.replies.at(-1).content, /no longer exists/);
  await purgeGuild('900000000000000999');
});

test('a thread Sylo cannot reach when the application is decided: the decider is told and it is noted', async () => {
  const formId = await chatForm();
  const a = await submit(formId);
  const thread = lastThread();
  env.guild.channels.cache.delete(thread.id);
  const fetch = env.guild.channels.fetch;
  env.guild.channels.fetch = async (id) => {
    if (id === thread.id) throw missingAccess();
    return fetch(id);
  };
  const decided = await decideSubmission({
    guild: env.guild,
    id: a.id,
    action: 'accept',
    by: STAFF,
    actor: { dashboard: true },
  });
  assert.equal(decided.ok, true, 'the decision stands');
  assert.ok(decided.warnings.some((w) => /could not reach the discussion thread/.test(w)));
  const sub = await getSubmission(GID, a.id);
  assert.equal(sub.history.at(-1).action, 'chat_failed');
  assert.match(sub.history.at(-1).note, /could not close it \(Missing Access\)/);
  assert.equal(thread.locked, false);
});

test('accepting or denying closes the thread with a note: locked and archived, still readable', async () => {
  const formId = await chatForm();
  const a = await submit(formId);
  const accepted = await decideSubmission({
    guild: env.guild,
    id: a.id,
    action: 'accept',
    by: STAFF,
    actor: { dashboard: true },
  });
  assert.equal(accepted.ok, true);
  const thread = lastThread();
  assert.match(
    thread.sent.at(-1).content,
    /The application was accepted\. This thread is now locked and archived/
  );
  assert.deepEqual(thread.edits.at(-1), {
    locked: true,
    archived: true,
    reason: `Application #${a.id} accepted`,
  });
  assert.equal(thread.deleted, undefined, 'kept, not deleted');

  // Nobody is added to a closed thread; staff can still take the applicant out of it.
  const add = pressAs(env, `apps:chatin:${a.id}`, staff, { permissions: manageServer });
  await routeComponent(add.interaction);
  assert.match(add.log.replies.at(-1).content, /thread is closed/);
  const out = pressAs(env, `apps:chatout:${a.id}`, staff, { permissions: manageServer });
  await routeComponent(out.interaction);
  assert.ok(!thread.members.ids.has(U));
  assert.equal(thread.archived, true, 'archived again afterwards');

  const b = await submit(formId);
  const second = lastThread();
  second.failEdit = new Error('Missing Permissions');
  const denied = await decideSubmission({
    guild: env.guild,
    id: b.id,
    action: 'deny',
    by: STAFF,
    actor: { dashboard: true },
  });
  assert.match(second.sent.at(-1).content, /The application was denied/);
  assert.ok(
    denied.warnings.some((w) => /could not lock the discussion thread/.test(w)),
    'a failure is told'
  );
});

test('a withdrawal closes the thread too', async () => {
  const formId = await chatForm();
  await submit(formId);
  assert.equal((await withdrawSubmission({ guild: env.guild, userId: U })).ok, true);
  assert.match(lastThread().sent.at(-1).content, /withdrew the application/);
  assert.equal(lastThread().locked, true);
});

test('an applicant who leaves: a note in the thread; with "deny when they leave" it is closed as well', async () => {
  const keepId = await chatForm({ name: 'Keep', onLeave: 'keep' });
  await submit(keepId);
  const kept = lastThread();
  await dispatch('guildMemberRemove', GID, { id: U });
  assert.match(kept.sent.at(-1).content, /The applicant left the server/);
  assert.equal(kept.locked, false, 'the application stays, so the thread does too');

  const denyId = await chatForm({ name: 'Deny', onLeave: 'deny' });
  await submit(denyId);
  const closed = lastThread();
  await dispatch('guildMemberRemove', GID, { id: U });
  assert.match(closed.sent.at(-2).content, /left the server/);
  assert.match(closed.sent.at(-1).content, /was denied/);
  assert.equal(closed.locked, true);
});

test('/forget and a staff delete delete the discussion thread with the application', async () => {
  const formId = await chatForm();
  const a = await submit(formId);
  const first = lastThread();
  await decideSubmission({
    guild: env.guild,
    id: a.id,
    action: 'deny',
    by: STAFF,
    actor: { dashboard: true },
  });
  const b = await submit(formId);
  const second = lastThread();
  assert.deepEqual(await deleteSubmissionWithPosts(env.guild, b.id), { ok: true });
  assert.equal(second.deleted, true);
  const forgot = await forgetApplicationPosts(env.guild, U);
  assert.equal(forgot.ok, true);
  assert.equal(first.deleted, true);
});

test('Fluxer has no private threads: the feature is Discord only there', () => {
  assert.equal(supports('discord', 'privateThreads'), true);
  assert.equal(supports('fluxer', 'privateThreads'), false);
  runtime.clients.fluxer = env.client;
  const form = normaliseForm({ applicantThread: true, applicantThreadChannelId: CHAT });
  assert.match(chatThreadProblem(env.guild, form), /Fluxer has no private threads/);
  assert.equal(
    chatThreadProblem(env.guild, normaliseForm({})),
    null,
    'a form without the setting has no problem'
  );
});
