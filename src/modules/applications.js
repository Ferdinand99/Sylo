// Applications: forms members fill in (in DM, on the web, or both) and staff accept or deny.
//
// A server has up to 10 forms. A member starts one with /apply, or with a button on the panel message
// staff publish in a channel. The answers are checked by the same code whether they come from the DM
// questionnaire (bot/lib/dmQuestionnaire.js) or from the web form (web/routes/v2Apply.js): see
// modules/lib/applicationsForm.js. A submission is stored (db/applications.js), posted as an embed in the
// form's channel with Accept and Deny buttons, and decided once:
//
//   - the decision is one conditional UPDATE (a pending row becomes accepted or denied), so a double
//     click, or two staff at the same moment, decide it only once. Everything after it (roles, the post,
//     the message to the applicant) is best effort and never takes the decision back; a role change
//     that fails is kept on the row and can be retried from the dashboard.
//   - who may decide: the form's manager roles, or Manage Server. Every path (button, command,
//     dashboard, leaving the server) goes through decideSubmission().
//
// Answers are personal data: they are never logged, `/forget` deletes them and their posts, and
// decided submissions are deleted after a number of days (see sweepApplications).
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
} from 'discord.js';
import { on } from './dispatch.js';
import { after, every } from './schedule.js';
import { config as appConfig } from '../config.js';
import { getGuildModule, isModuleEnabled } from '../db/modules.js';
import {
  allSubmissionsOfUser,
  claimDecision,
  clearSubmissionAnswers,
  clearedSubmissions,
  decidedBeforeInGuild,
  deleteSubmission,
  getCooldownUntil,
  getForm as getFormRow,
  getSubmission,
  getSubmissionAny,
  guildsWithDecidedBefore,
  insertSubmission,
  isUniqueViolation,
  listForms as listFormRows,
  pendingOfUser,
  pendingSubmission,
  pendingWithoutChatThread,
  pruneCooldowns,
  clearPanelMessage,
  clearSubmissionCopy,
  clearSubmissionPost,
  panelByMessage,
  setSubmissionChatThread,
  setSubmissionCopy,
  setSubmissionDmNote,
  setSubmissionHistory,
  setSubmissionPost,
  setSubmissionRoles,
  setSubmissionThread,
  submissionByMessage,
  touchSubmission,
} from '../db/applications.js';
import {
  clientOfGuild,
  guildByKey,
  guildKey,
  guildSupports,
  platformOfGuild,
  rawGuildId,
} from '../platform/platformOf.js';
import {
  cancelQuestionnaire,
  cancelQuestionnairesOf,
  startQuestionnaire,
} from '../bot/lib/dmQuestionnaire.js';
import { registerComponent } from '../bot/lib/components.js';
import { isMessageGone, isNotFound, isPermissionDenied } from '../platform/messageErrors.js';
import { sweepMap } from '../lib/sweepMap.js';
import { log } from '../lib/log.js';
import { botRefusal } from './tempRoles.js';
import { chatGrantRefusal } from '../web/middleware/roleGrants.js';
import { cleanAnswer, cut, escapeMarkdown } from './introductions.js';
import {
  DEFAULT_BUTTON_EMOJI,
  DEFAULT_RETENTION_DAYS,
  FILL_MODES,
  LIMITS,
  MAX_FORMS,
  PLACEHOLDERS,
  buildSubmissionEmbeds,
  checkRequirements,
  displayAnswer,
  dmQuestionOf,
  fillTemplate,
  formSetupProblem,
  formsOfPanel,
  idsOfAnswer,
  normaliseApplicationsConfig,
  normaliseForm,
  parseButtonEmoji,
  rolesOfForm,
  validateAnswers,
} from './lib/applicationsForm.js';

export {
  DEFAULT_RETENTION_DAYS,
  FILL_MODES,
  LIMITS,
  MAX_FORMS,
  PLACEHOLDERS,
  normaliseApplicationsConfig,
  normaliseForm,
  rolesOfForm,
};

const DAY_MS = 86_400_000;
const NO_MENTIONS = { parse: [] };
// A session carries the server and the form it belongs to, so one form can be ended without the others.
const sessionScope = (key, formId) => `applications:${key}:${formId}`;
const serverScope = (key) => `applications:${key}:`;

/** End every running application questionnaire of a server (the module was switched off there). */
export function cancelApplicationSessions(key) {
  return cancelQuestionnairesOf(serverScope(key), 'module off', { prefix: true });
}

/** End the running questionnaires of one form (it was closed or deleted), and only those. */
export function cancelFormSessions(key, formId) {
  return cancelQuestionnairesOf(sessionScope(key, formId), 'form closed');
}

// --- forms and settings -----------------------------------------------------------------------------------

/** A stored form row as one object: the columns win over the copy inside the config. */
export function hydrateForm(row) {
  if (!row) return null;
  return {
    ...normaliseForm(row.config),
    id: row.id,
    guildId: row.guildId,
    name: row.name,
    enabled: row.enabled,
    fillMode: row.fillMode,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function loadForm(key, id) {
  return hydrateForm(await getFormRow(key, id));
}
export async function loadForms(key) {
  return (await listFormRows(key)).map(hydrateForm);
}
/**
 * How far back a question of a questionnaire still counts as "the one this answer is for" (the DM handler
 * uses it after a restart): the longest form timeout among the servers the member is in, at most 24 hours,
 * and at least `base`.
 */
export async function lateAnswerWindowMs(client, userId, base) {
  let longest = base;
  for (const guild of client?.guilds?.cache?.values?.() ?? []) {
    if (!guild.members?.cache?.has?.(userId)) continue;
    for (const row of await listFormRows(guildKey(guild))) {
      longest = Math.max(longest, hydrateForm(row).timeoutMinutes * 60_000);
    }
  }
  return Math.min(longest, 24 * 3_600_000);
}

export async function applicationsConfig(key) {
  return normaliseApplicationsConfig((await getGuildModule(key, 'applications')).config);
}

/** The questions with the current role names filled into role options (a snapshot "as asked"). */
export function withRoleNames(questions, guild) {
  return questions.map((q) =>
    q.type === 'role'
      ? {
          ...q,
          options: q.options.map((o) => ({
            ...o,
            label: cut(
              guild?.roles?.cache?.get?.(o.id)?.name ?? o.label ?? '',
              LIMITS['questions[].options[].label'].maxLength
            ),
          })),
        }
      : q
  );
}

// --- members and permissions ---------------------------------------------------------------------------

async function fetchMember(guild, userId) {
  return guild.members.cache.get(userId) ?? (await guild.members.fetch(userId).catch(() => null));
}

const timeOf = (...values) => {
  for (const v of values) {
    if (typeof v === 'number' && v > 0) return v;
    if (v instanceof Date && !Number.isNaN(v.getTime())) return v.getTime();
  }
  return null;
};

/** What the requirements look at about a member (a time the platform does not tell is null). */
export const factsOfMember = (member) => ({
  roleIds: [...(member?.roles?.cache?.keys?.() ?? [])],
  accountCreatedAt: timeOf(member?.user?.createdTimestamp, member?.user?.createdAt),
  joinedAt: timeOf(member?.joinedTimestamp, member?.joinedAt),
});

const hasPermission = (permissions, name) => {
  try {
    return Boolean(permissions?.has?.(name));
  } catch {
    return false;
  }
};

/**
 * Who may decide on this form's submissions: Manage Server or Administrator, or one of the form's
 * manager roles.
 * @param {{ managerRoleIds?: string[] } | null} form
 */
export function canManageApplications(member, permissions, form) {
  if (['ManageGuild', 'Administrator'].some((p) => hasPermission(permissions, p))) return true;
  const roles = Array.isArray(form?.managerRoleIds) ? form.managerRoleIds : [];
  return roles.some((id) => member?.roles?.cache?.has?.(id));
}

// --- roles ----------------------------------------------------------------------------------------------

/**
 * Whether Sylo can manage every role the form may add or remove (Manage Roles, and a role below its
 * own highest one). Checked before a member starts and again when they submit, so a form that Sylo
 * could not finish is refused up front instead of half done.
 * @returns {string | null} a reason, or null
 */
export function roleSetupProblem(guild, form) {
  const everyone = rawGuildId(guild);
  for (const id of rolesOfForm(form)) {
    if (id === everyone) return "@everyone can't be given or taken away.";
    const role = guild.roles?.cache?.get?.(id);
    const why = botRefusal(guild, role);
    if (why) return `${role?.name ? `${role.name}: ` : ''}${why}`;
  }
  return null;
}

/** The role changes a form makes at one point; a later entry for the same role wins. */
function mergeOps(...lists) {
  const byRole = new Map();
  for (const list of lists) for (const op of list ?? []) byRole.set(op.roleId, op);
  // removals first, then additions
  return [...byRole.values()].sort((a, b) => (a.op === b.op ? 0 : a.op === 'remove' ? -1 : 1));
}
const addOps = (roleIds) => roleIds.filter(Boolean).map((roleId) => ({ op: 'add', roleId }));
const removeOps = (roleIds) => roleIds.filter(Boolean).map((roleId) => ({ op: 'remove', roleId }));

/**
 * The roles a role question's answer gives, when `grant` says now. The answer was given to the
 * questions as they were asked (the snapshot), but what a role question may give is the form as it is
 * now: a role that staff took out of the question, or a question they set to give nothing, is not given
 * (and is reported in `skipped`), also for an application made before that change. A form that no longer
 * exists gives nothing.
 * @returns {{ ids: string[], skipped: string[] }}
 */
function questionGrants(form, questions, answers, when) {
  const ids = [];
  const skipped = [];
  for (const q of questions ?? []) {
    if (q.type !== 'role' || q.grant !== when) continue;
    const current = form?.questions?.find((x) => x.id === q.id);
    const allowed = new Set(
      current?.type === 'role' && current.grant === when ? current.options.map((o) => o.id) : []
    );
    for (const id of idsOfAnswer(answers?.[q.id])) {
      if (!q.options.some((o) => o.id === id)) continue;
      (allowed.has(id) ? ids : skipped).push(id);
    }
  }
  return { ids, skipped };
}

function submitOps(form, sub) {
  return mergeOps(
    addOps([form.pendingRoleId]),
    removeOps(form.removeOnSubmitRoleIds),
    addOps(questionGrants(form, sub.questions, sub.answers, 'submit').ids)
  );
}

/** What a decision changes in roles. `grants` are the role question's roles that may still be given. */
function decisionOps(form, status, grants = []) {
  if (status === 'accepted') {
    return mergeOps(
      removeOps([form.pendingRoleId]),
      removeOps(form.acceptRemoveRoleIds),
      addOps(form.acceptAddRoleIds),
      addOps(grants)
    );
  }
  if (status === 'denied') {
    return mergeOps(
      removeOps([form.pendingRoleId]),
      removeOps(form.denyRemoveRoleIds),
      addOps(form.denyAddRoleIds)
    );
  }
  return mergeOps(removeOps([form.pendingRoleId])); // withdrawn
}

/**
 * The role changes when a pending application ends. The pending role comes off whatever the form
 * looks like now (the row remembers which role it was, so a deleted form cannot leave it behind); the
 * form's own changes follow when it still exists. Waiting changes from earlier are replaced.
 */
function endingOps(form, sub, status, grants) {
  return mergeOps(
    sub.rolesPending,
    removeOps([sub.pendingRoleId]),
    form ? decisionOps(form, status, grants) : []
  );
}

/**
 * The roles accepting or denying `sub` would give the applicant, as the decision would work them out
 * (the form's roles, the role question's answers, changes still waiting). For the dashboard, which checks
 * them against the person deciding before the decision is made (src/web/middleware/roleGrants.js).
 * @param {'accept' | 'deny'} action
 * @returns {string[]}
 */
export function decisionGrantIds(form, sub, action) {
  const status = action === 'accept' ? 'accepted' : 'denied';
  const grants = status === 'accepted' ? questionGrants(form, sub.questions, sub.answers, 'accept').ids : [];
  return endingOps(form, sub, status, grants)
    .filter((o) => o.op === 'add')
    .map((o) => o.roleId);
}

/** The roles a retry of the waiting role changes would give. */
export function pendingGrantIds(sub) {
  return (sub.rolesPending ?? []).filter((o) => o.op === 'add').map((o) => o.roleId);
}

/** Take the pending role off a member whose pending application ends without a decision (deleted, forgotten). */
async function dropPendingRole(guild, sub) {
  if (sub.status !== 'pending' || !sub.pendingRoleId) return;
  const result = await applyRoleOps(
    guild,
    sub.userId,
    removeOps([sub.pendingRoleId]),
    `Application #${sub.id} removed`
  );
  if (result.failed.length)
    log.warn('module:applications', `could not take off a pending role (application #${sub.id})`);
}

/**
 * Apply role changes to a member. A change that is already true (has the role / lacks it) counts as
 * done, so a retry never does anything twice. A member who is not in the server any more has nothing
 * to change.
 * @returns {Promise<{ failed: Array<{ op: string, roleId: string }>, gone: boolean }>}
 */
async function applyRoleOps(guild, userId, ops, reason) {
  if (!ops.length) return { failed: [], gone: false };
  const member = await fetchMember(guild, userId);
  if (!member) return { failed: [], gone: true };
  const failed = [];
  for (const { op, roleId } of ops) {
    try {
      const has = member.roles.cache.has(roleId);
      if (op === 'add' && !has) await member.roles.add(roleId, reason);
      else if (op === 'remove' && has) await member.roles.remove(roleId, reason);
    } catch (err) {
      if (isNotFound(err, [10011, 10007])) continue; // the role (or member) is gone: nothing to do
      log.warn('module:applications', `could not ${op} a role: ${err.message}`);
      failed.push({ op, roleId });
    }
  }
  return { failed, gone: false };
}

// --- messages on the platform ------------------------------------------------------------------------------

const NEEDED_IN_CHANNEL = ['ViewChannel', 'ReadMessageHistory', 'SendMessages', 'EmbedLinks'];
const missingPermission = (guild, channel) => {
  const me = guild.members?.me;
  return Boolean(me && !channel.permissionsFor?.(me)?.has(NEEDED_IN_CHANNEL));
};

async function textChannel(guild, channelId) {
  if (!channelId) return null;
  try {
    const channel = guild.channels.cache.get(channelId) ?? (await guild.channels.fetch(channelId));
    return channel?.isTextBased?.() ? channel : null;
  } catch (err) {
    if (!isMessageGone(err)) log.warn('module:applications', `could not look up a channel: ${err.message}`);
    return null;
  }
}

/**
 * Edit or delete a message by its id. 'ok', 'gone' (the platform says it does not exist), 'denied'
 * (no access, for good) or 'error' (anything else: a timeout, a 5xx). Only 'gone' means the message
 * is not there.
 * @returns {Promise<'ok' | 'gone' | 'denied' | 'error'>}
 */
async function actOnMessage(guild, channelId, messageId, action, payload) {
  if (!channelId || !messageId) return 'gone';
  let channel;
  try {
    channel = guild.channels.cache.get(channelId) ?? (await guild.channels.fetch(channelId));
  } catch (err) {
    if (isMessageGone(err)) return 'gone';
    return isPermissionDenied(err) ? 'denied' : 'error';
  }
  if (!channel) return 'gone';
  if (!channel.isTextBased?.()) return 'denied';
  try {
    if (action === 'edit') await channel.messages.edit(messageId, payload);
    else await channel.messages.delete(messageId);
    return 'ok';
  } catch (err) {
    if (isMessageGone(err)) return 'gone';
    log.warn('module:applications', `could not ${action} a message: ${err.message}`);
    return isPermissionDenied(err) ? 'denied' : 'error';
  }
}

async function sendDm(guild, userId, content) {
  if (!content) return true;
  try {
    const user = await clientOfGuild(guild).users.fetch(userId);
    await user.send({ content: cut(content, 2000), allowedMentions: NO_MENTIONS });
    return true;
  } catch {
    return false; // DMs closed, or the person left
  }
}

/** Remember a message to the member that could not be sent, so staff see it. */
async function noteDmFailure(key, id, which) {
  const sub = await getSubmission(key, id);
  if (!sub) return;
  const have = new Set(sub.dmNote.split(',').filter(Boolean));
  have.add(which);
  await setSubmissionDmNote(key, id, [...have].join(','));
}

// --- the post ---------------------------------------------------------------------------------------------------

// The emoji of Deny is not ❌ and the one of Add applicant is not ➕: both nearly vanish in Discord's dark theme (a red
// cross on the red button, a dark plus on the grey one). On Fluxer these emojis are the reactions themselves.
const buttonsFor = (id) =>
  new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`apps:accept:${id}`)
      .setLabel('Accept')
      .setEmoji('✅')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`apps:deny:${id}`)
      .setLabel('Deny')
      .setEmoji('👎')
      .setStyle(ButtonStyle.Danger)
  );

/** The warning a post shows while role changes are still waiting. */
const rolesWarning = (pending) =>
  pending.length
    ? `Sylo could not change some roles (${pending.map((p) => `${p.op === 'add' ? '+' : '−'}<@&${p.roleId}>`).join(' ')}). Retry from the dashboard.`
    : '';

/**
 * The warning a post shows when the discussion thread with the applicant could not be opened or set up (the
 * latest word about the thread in the history is a failure), or ''.
 */
export function chatWarning(sub) {
  const last = [...(sub.history ?? [])].reverse().find((h) => String(h?.action ?? '').startsWith('chat_'));
  return last?.action === 'chat_failed' ? `Discussion thread: ${last.note || 'Sylo could not open it.'}` : '';
}

/** The message of a submission: embeds, and Accept / Deny while it is pending. */
export function postPayload(sub, { ping = [], withButtons = sub.status === 'pending' } = {}) {
  const embeds = buildSubmissionEmbeds({
    submission: sub,
    applicant: `<@${sub.userId}>`,
    decidedBy: sub.decidedBy
      ? `<@${sub.decidedBy}>`
      : sub.status === 'denied' || sub.status === 'accepted'
        ? 'Sylo'
        : '',
    warning: [rolesWarning(sub.rolesPending), chatWarning(sub)].filter(Boolean).join(' '),
  }).map((e) => new EmbedBuilder(e));
  const payload = {
    embeds,
    components: withButtons ? [buttonsFor(sub.id)] : [],
    allowedMentions: ping.length ? { parse: [], roles: ping } : NO_MENTIONS,
  };
  if (ping.length) payload.content = ping.map((id) => `<@&${id}>`).join(' ');
  return payload;
}

/** Edit the post (and its copy) to match the stored submission. */
async function refreshPost(guild, key, sub) {
  const payload = postPayload(sub);
  let state = 'gone';
  if (sub.messageId) {
    state = await actOnMessage(guild, sub.channelId, sub.messageId, 'edit', { ...payload, content: '' });
    if (state === 'gone') await clearSubmissionPost(key, sub.id, sub.messageId);
  }
  if (sub.copyMessageId) {
    const copy = await actOnMessage(guild, sub.copyChannelId, sub.copyMessageId, 'edit', {
      ...payload,
      content: '',
    });
    if (copy === 'gone') await clearSubmissionCopy(key, sub.id, sub.copyMessageId);
  }
  return state;
}

/**
 * After a decision (or a withdrawal): show the new status on the post, and put the post in the
 * accepted or denied channel when the form has one: moved (the post is sent there and the old one
 * deleted) or copied (the old one stays and a copy is sent), as the form says.
 * @returns {Promise<string[]>} warnings
 */
async function settlePost(guild, key, sub, form) {
  const warnings = [];
  const target =
    sub.status === 'accepted'
      ? form?.acceptedChannelId
      : sub.status === 'denied'
        ? form?.deniedChannelId
        : '';
  const payload = { ...postPayload(sub), content: '' };
  const editHere = async () => {
    if (!sub.messageId) return;
    const state = await actOnMessage(guild, sub.channelId, sub.messageId, 'edit', payload);
    if (state === 'gone') await clearSubmissionPost(key, sub.id, sub.messageId);
    else if (state !== 'ok') warnings.push('Sylo could not update the post.');
  };
  // Copy mode and a copy exists already (an earlier settling posted it): refresh it in place, never post a
  // second one that would replace the pointer to the first.
  if (target && sub.copyMessageId && (form?.decidedPost ?? 'move') === 'copy') {
    await refreshPost(guild, key, sub);
    return warnings;
  }
  if (target && target !== sub.channelId) {
    const channel = await textChannel(guild, target);
    if (channel && !missingPermission(guild, channel)) {
      let sent = null;
      try {
        sent = await channel.send(payload);
      } catch (err) {
        log.warn('module:applications', `could not post to the decided channel: ${err.message}`);
      }
      if (sent) {
        if ((form?.decidedPost ?? 'move') === 'copy') {
          await editHere();
          await setSubmissionCopy(key, sub.id, channel.id, sent.id);
        } else {
          // The old post is deleted BEFORE the row points at the new one: while the old post is still
          // there, the row must keep pointing at it, or nothing could ever delete its answers.
          const state = sub.messageId
            ? await actOnMessage(guild, sub.channelId, sub.messageId, 'delete')
            : 'gone';
          if (state === 'ok' || state === 'gone') {
            await setSubmissionPost(key, sub.id, channel.id, sent.id);
            return warnings;
          }
          // The old post stays (a transient error or no access): take the new one back, keep the row on
          // the old one, and show the decision on it in place. If the new one cannot be taken back,
          // the row keeps its id as the copy, so /forget and the retention still find it.
          const undone = await actOnMessage(guild, channel.id, sent.id, 'delete');
          if (undone !== 'ok' && undone !== 'gone') await setSubmissionCopy(key, sub.id, channel.id, sent.id);
          warnings.push(
            'Sylo could not delete the old post, so the application stays in its channel and was not moved.'
          );
          await editHere();
          return warnings;
        }
        return warnings;
      }
    }
    warnings.push('Sylo could not post in the accepted or denied channel, so the post stays where it is.');
  }
  await editHere();
  return warnings;
}

// --- the discussion thread with the applicant ----------------------------------------------------------------------
//
// A form can open a PRIVATE thread for each application in a channel staff choose and the applicant can see
// (Discord only: Fluxer has no threads). Sylo adds the applicant and the reviewers (the members of the form's
// manager and ping roles, at most CHAT_STAFF_CAP of them, one call each so the rate limit is never hit in a
// burst; moderators with Manage Threads see every private thread anyway). The internal staff thread on the post
// is a different thread and is never shared. The thread's first message has "Remove applicant" and "Add
// applicant" buttons that only staff may use. On a decision or a withdrawal the thread gets a note and is locked
// and archived (it stays readable). When the applicant leaves the server, a note says so (Discord takes them
// out of the thread itself). Nothing here fails silently: a thread that cannot be opened or set up is written
// to the history, shown on the post and logged, and the dashboard warns about missing permissions up front.

/** The discussion threads being set up in the background (submitApplication), for tests to wait on. */
const chatOpenings = new Map();
const openingKey = (key, id) => `${key}|${Number(id)}`;
/** Wait until the discussion threads being set up are done. */
export const settleChatThreads = async () => {
  while (chatOpenings.size) await Promise.allSettled([...chatOpenings.values()]);
};
/**
 * Wait until the discussion thread of one application is set up, if it is being set up now. A staff delete or
 * /forget waits for it first, so the thread it is about to make is known and deleted too, never left behind.
 */
const chatOpeningDone = async (key, id) => {
  const opening = chatOpenings.get(openingKey(key, id));
  if (!opening) return;
  // At most CHAT_OPENING_WAIT_MS (10 s): the delete is safe without the wait too (the setup deletes a thread whose
  // application is gone, under the lock), the wait only lets this delete remove it at once.
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, chatOpeningWait.ms);
  });
  await Promise.race([opening.catch(() => {}), timeout]);
  clearTimeout(timer);
};
/** How long a delete or /forget waits for a discussion thread being set up (shorter in tests). */
export const CHAT_OPENING_WAIT_MS = 10_000;
const chatOpeningWait = { ms: CHAT_OPENING_WAIT_MS };
export const _setChatOpeningWait = (ms) => {
  chatOpeningWait.ms = ms;
};
/** When this process started: an opening of a submission made before that was lost with the old process. */
const PROCESS_STARTED_AT = Date.now();

/** What Sylo needs in the channel of the discussion threads. */
export const CHAT_PERMISSIONS = [
  'ViewChannel',
  'SendMessagesInThreads',
  'CreatePrivateThreads',
  'ManageThreads',
];
const CHAT_PERMISSION_LABELS = {
  ViewChannel: 'View Channel',
  SendMessagesInThreads: 'Send Messages in Threads',
  CreatePrivateThreads: 'Create Private Threads',
  ManageThreads: 'Manage Threads',
};
/** What the applicant needs in that channel to open the thread and answer in it. */
export const APPLICANT_CHAT_PERMISSIONS = ['ViewChannel', 'ReadMessageHistory', 'SendMessagesInThreads'];
const APPLICANT_PERMISSION_LABELS = {
  ViewChannel: 'View Channel',
  ReadMessageHistory: 'Read Message History',
  SendMessagesInThreads: 'Send Messages in Threads',
};
const permissionList = (perms) => perms.map((p) => APPLICANT_PERMISSION_LABELS[p] ?? p).join(', ');
/** The most staff members Sylo adds to one thread by hand. */
export const CHAT_STAFF_CAP = 25;
// Discord: the server has reached its limit of active threads.
const MAX_ACTIVE_THREADS = 160006;

/**
 * Why Sylo cannot open discussion threads for this form here, or null when it can (or the form does not want
 * them). Shown on the form in the dashboard and checked again before each thread.
 * @returns {string | null}
 */
export function chatThreadProblem(guild, form) {
  if (!form?.applicantThread) return null;
  if (!guildSupports(guild, 'privateThreads')) {
    return 'Fluxer has no private threads yet, so no discussion thread is opened on this server.';
  }
  if (!form.applicantThreadChannelId) return 'Pick the channel for the discussion threads.';
  const channel = guild.channels?.cache?.get?.(form.applicantThreadChannelId);
  if (!channel) return 'The channel for the discussion threads is gone. Pick another one.';
  if (
    (channel.type !== undefined && channel.type !== ChannelType.GuildText) ||
    typeof channel.threads?.create !== 'function'
  ) {
    return `#${channel.name ?? 'that channel'} cannot have private threads. Pick a text channel.`;
  }
  const perms = channel.permissionsFor?.(guild.members?.me);
  const missing = CHAT_PERMISSIONS.filter((p) => !hasPermission(perms, p));
  if (missing.length) {
    return `Sylo is missing ${missing.map((p) => CHAT_PERMISSION_LABELS[p]).join(', ')} in #${channel.name ?? 'the channel'}.`;
  }
  return null;
}

/**
 * A warning when applicants may not be able to answer in the discussion threads, or null. An applicant has
 * @everyone and, when the form requires roles, those: the channel must let one of these View Channel, Read
 * Message History and Send Messages in Threads (it may deny Send Messages in the channel itself, so members
 * only read it). Only a hint for the dashboard: what one member can do is checked when their thread opens.
 * @returns {string | null}
 */
export function applicantChatWarning(guild, form) {
  if (!form?.applicantThread || !guildSupports(guild, 'privateThreads')) return null;
  const channel = guild.channels?.cache?.get?.(form.applicantThreadChannelId);
  if (!channel || typeof channel.permissionsFor !== 'function') return null;
  const everyone = guild.roles?.cache?.get?.(rawGuildId(guild));
  const roles = [everyone, ...(form.requiredRoleIds ?? []).map((id) => guild.roles?.cache?.get?.(id))].filter(
    Boolean
  );
  if (!roles.length) return null;
  const permsOf = (role) => channel.permissionsFor(role);
  const lacks = (perms) => (perms ? APPLICANT_CHAT_PERMISSIONS.filter((p) => !hasPermission(perms, p)) : []);
  let missing;
  if ((form.requiredRolesMode ?? 'all') === 'all' && roles.length > 1) {
    // An applicant holds every required role at once: a permission any of them (or @everyone) gives counts,
    // as it does in the member's own permissions that the thread checks when it opens.
    const all = roles.map(permsOf);
    // In a channel, the overwrites of a member's roles count together: one role's deny holds unless another of
    // their roles' overwrites allows it, whatever the roles give on the server. So a required role's deny there
    // makes the permission missing, even when another role gives it.
    const overwrite = (role) => channel.permissionOverwrites?.cache?.get?.(role.id);
    const required = roles.filter((role) => role !== everyone);
    const deniedHere = (p) =>
      required.some((role) => hasPermission(overwrite(role)?.deny, p)) &&
      !required.some((role) => hasPermission(overwrite(role)?.allow, p));
    missing = APPLICANT_CHAT_PERMISSIONS.filter(
      (p) => !all.some((perms) => perms && hasPermission(perms, p)) || deniedHere(p)
    );
  } else {
    // @everyone alone, or any one of the required roles: enough when one of them gives everything.
    const each = roles.map((role) => lacks(permsOf(role)));
    missing = each.some((m) => m.length === 0) ? [] : each[0];
  }
  if (!missing.length) return null;
  return `Applicants may not be able to answer in the threads: members are missing ${permissionList(missing)} in #${channel.name ?? 'the channel'}. Allow them, or pick another channel.`;
}

/** What one member lacks in the channel of the discussion threads (empty: they can read and answer). */
function applicantMissing(channel, member) {
  const perms =
    member && typeof channel.permissionsFor === 'function' ? channel.permissionsFor(member) : null;
  if (!perms) return [];
  return APPLICANT_CHAT_PERMISSIONS.filter((p) => !hasPermission(perms, p));
}

/** Note a problem with the discussion thread: the history, the post, and the log. Never throws. */
async function chatFailed(guild, key, id, reason) {
  log.warn('module:applications', `discussion thread of application #${id}: ${reason}`);
  try {
    const sub = await getSubmission(key, id);
    if (!sub) return;
    await setSubmissionHistory(key, id, [
      ...sub.history,
      { at: Date.now(), by: null, action: 'chat_failed', note: cut(reason, 300) },
    ]);
    await refreshPost(guild, key, await getSubmission(key, id));
  } catch (err) {
    log.warn('module:applications', `could not note a thread problem: ${err.message}`);
  }
}

/** Add one history entry about the thread. */
async function chatHistory(key, id, action, by = null, note = '') {
  const sub = await getSubmission(key, id);
  if (sub) await setSubmissionHistory(key, id, [...sub.history, { at: Date.now(), by, action, note }]);
}

const chatButtons = (id) =>
  new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`apps:chatout:${id}`)
      .setLabel('Remove applicant')
      .setEmoji('🚪')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`apps:chatin:${id}`)
      .setLabel('Add applicant')
      .setEmoji('👤')
      .setStyle(ButtonStyle.Secondary)
  );

/**
 * The staff members to add to a thread: the members of the form's manager roles (the roles that may decide),
 * without bots. Ping roles are not staff by themselves (a wide "notify me" role), so they are not added, and
 * @everyone is never a role of reviewers, whatever the stored settings say.
 */
function reviewersOf(guild, form, applicantId) {
  const ids = new Set();
  const everyone = rawGuildId(guild);
  for (const roleId of form.managerRoleIds) {
    if (roleId === everyone) continue;
    const role = guild.roles?.cache?.get?.(roleId);
    for (const member of role?.members?.values?.() ?? []) {
      if (ids.size >= CHAT_STAFF_CAP) return [...ids];
      if (member.user?.bot || member.id === applicantId) continue;
      ids.add(member.id);
    }
  }
  return [...ids];
}

/** A thread by id: { thread } when found, { gone: true } when the platform says it does not exist. */
async function lookUpThread(guild, threadId) {
  if (!threadId) return { thread: null, gone: true };
  try {
    const thread = guild.channels.cache.get(threadId) ?? (await guild.channels.fetch(threadId));
    return thread ? { thread, gone: false } : { thread: null, gone: true };
  } catch (err) {
    if (isMessageGone(err)) return { thread: null, gone: true };
    log.warn('module:applications', `could not look up a thread: ${err.message}`);
    return { thread: null, gone: false, error: err };
  }
}

async function fetchThread(guild, threadId) {
  return (await lookUpThread(guild, threadId)).thread;
}

/** Delete a thread made for an application that is gone (a removed application must leave nothing behind). */
async function deleteOrphanThread(thread, id) {
  try {
    await thread.delete(`Application #${id} was removed`);
  } catch (err) {
    if (!isMessageGone(err)) {
      log.warn(
        'module:applications',
        `could not delete the thread of removed application #${id}: ${err.message}`
      );
    }
  }
}

/**
 * Open the private discussion thread of a new application, when its form wants one. It runs in the background
 * after the submission. A thread that cannot be opened never undoes the submission: the reason is noted
 * (chatFailed). The application can change while the thread is made:
 *   - decided or withdrawn before it starts: no thread at all;
 *   - decided or withdrawn while it is made: the id is kept, nobody is added or pinged, and it is closed at once;
 *   - removed (staff delete, /forget, the purge) while it is made: the thread is deleted again.
 * The id is written under the lock of decisions, which staff delete and /forget take too (they also wait for
 * an opening in flight first: chatOpeningDone), and the last look at the row is under that lock as well.
 */
async function openChatThread(guild, key, form, id, userId) {
  if (!form.applicantThread || !guildSupports(guild, 'privateThreads')) return;
  const locked = (fn) => withLock(`decide|${key}|${id}`, fn);
  // The history is written under the lock of decisions on this application, as every other writer does.
  const failed = (reason) => locked(() => chatFailed(guild, key, id, reason));
  const before = await getSubmission(key, id);
  if (!before || before.status !== 'pending') return;
  const problem = chatThreadProblem(guild, form);
  if (problem) {
    await failed(problem);
    return;
  }
  const channel = guild.channels.cache.get(form.applicantThreadChannelId);
  let thread;
  try {
    thread = await channel.threads.create({
      name: cut(`${form.name} #${id}`, 100),
      type: ChannelType.PrivateThread,
      invitable: false, // only staff (Manage Threads) bring people in, not the applicant
      autoArchiveDuration: 10080,
      reason: `Application #${id}`,
    });
  } catch (err) {
    await failed(
      err?.code === MAX_ACTIVE_THREADS
        ? 'The server has as many active threads as Discord allows. Archive some threads.'
        : `Sylo could not open it (${err.message}).`
    );
    return;
  }
  const state = await locked(async () => {
    const now = await getSubmission(key, id);
    if (!now) return 'gone';
    await setSubmissionChatThread(key, id, thread.id);
    return now.status === 'pending' ? 'open' : 'decided';
  });
  if (state === 'gone') {
    await deleteOrphanThread(thread, id);
    return;
  }
  if (state === 'decided') {
    // Decided or withdrawn while the thread was made: nobody is added or pinged, it is closed as a decision does.
    await locked(async () => {
      const now = await getSubmission(key, id);
      if (!now) await deleteOrphanThread(thread, id);
      else await closeChatThread(guild, key, now, now.status);
    });
    return;
  }

  // Read under the lock before each step that adds someone or posts: decided, withdrawn or removed meanwhile,
  // the setup stops (nobody more is added, nothing is posted, nothing false is noted) and the last check below
  // closes or deletes the thread. Someone added before the decision stays in the closed thread.
  const stillPending = () => locked(async () => (await getSubmission(key, id))?.status === 'pending');
  const finish = () =>
    locked(async () => {
      const now = await getSubmission(key, id);
      if (!now) await deleteOrphanThread(thread, id);
      else if (now.status !== 'pending') await closeChatThread(guild, key, now, now.status);
    });

  const notes = [];
  const member = await fetchMember(guild, userId);
  const lacking = applicantMissing(channel, member);
  if (lacking.length) {
    notes.push(
      `the applicant is missing ${permissionList(lacking)} in #${channel.name ?? 'the channel'}, so they cannot answer there`
    );
  }
  if (!(await stillPending())) return finish();
  try {
    await thread.members.add(userId);
  } catch (err) {
    notes.push(`the applicant could not be added (${err.message})`);
  }
  let missed = 0;
  for (const staffId of reviewersOf(guild, form, userId)) {
    if (!(await stillPending())) return finish();
    // One at a time: discord.js waits out the rate limit of this route between them.
    await thread.members.add(staffId).catch(() => {
      missed += 1;
    });
  }
  if (missed) notes.push(`${missed} staff member${missed === 1 ? '' : 's'} could not be added`);
  if (!(await stillPending())) return finish();
  try {
    await thread.send({
      content: [
        `Discussion about the application **${escapeMarkdown(form.name)}** #${id} with <@${userId}>.`,
        "Staff and the applicant can talk here. The staff's own discussion stays in the staff thread.",
        'Staff can remove the applicant from this thread, and add them again, with the buttons below.',
      ].join('\n'),
      components: [chatButtons(id)],
      allowedMentions: { parse: [], users: [userId] },
    });
  } catch (err) {
    notes.push(`its first message could not be sent (${err.message})`);
  }
  if (lacking.length) {
    await thread
      .send({
        content: `⚠️ The applicant cannot answer here yet: they are missing ${permissionList(lacking)} in #${channel.name ?? 'the channel'}. A server admin can allow it in the channel's permissions.`,
        allowedMentions: NO_MENTIONS,
      })
      .catch((err) =>
        log.warn('module:applications', `could not post in a discussion thread: ${err.message}`)
      );
  }
  // A problem is noted only for an application that is still waiting (a decided one has no use for it).
  if (notes.length) {
    await locked(async () => {
      if ((await getSubmission(key, id))?.status === 'pending') {
        await chatFailed(guild, key, id, `Opened, but ${notes.join('; ')}.`);
      }
    });
  }
  // The application may have been decided, or removed, while the thread was set up: closed, or deleted, now.
  return finish();
}

/**
 * Note the discussion threads lost with a restart: a pending application made by an earlier process shortly
 * before this one started, whose form wants a thread, that has none and no word about one, was being set up
 * when the process stopped. It is not opened again (a thread may already exist without its id being written,
 * and a second one would be a duplicate): it gets a chat_failed note, so staff see it on the post and in the
 * history and can talk to the applicant another way. Run once, a little after start-up.
 * @returns {Promise<number>} how many were noted
 */
export async function noteLostChatThreads(now = PROCESS_STARTED_AT) {
  let noted = 0;
  for (const sub of await pendingWithoutChatThread(now - LOST_OPENING_WINDOW_MS, now)) {
    if (chatOpenings.has(openingKey(sub.guildId, sub.id))) continue;
    if (sub.history.some((h) => String(h?.action ?? '').startsWith('chat_'))) continue;
    const form = await loadForm(sub.guildId, sub.formId);
    if (!form?.applicantThread) continue;
    const guild = guildByKey(sub.guildId);
    await withLock(`decide|${sub.guildId}|${sub.id}`, async () => {
      const fresh = await getSubmission(sub.guildId, sub.id);
      if (!fresh || fresh.status !== 'pending' || fresh.chatThreadId) return;
      if (guild) {
        await chatFailed(
          guild,
          sub.guildId,
          sub.id,
          'Sylo restarted while it was setting up the thread, so it was not opened.'
        );
      } else {
        await chatHistory(
          sub.guildId,
          sub.id,
          'chat_failed',
          null,
          'Sylo restarted while it was setting up the thread, so it was not opened.'
        );
      }
      noted += 1;
    });
  }
  return noted;
}
/** How far back a pending application without its thread counts as one that a restart interrupted. */
const LOST_OPENING_WINDOW_MS = 15 * 60_000;
after('applications', 2 * 60_000, () => noteLostChatThreads());

const CLOSING_TEXT = {
  accepted: 'The application was accepted.',
  denied: 'The application was denied.',
  withdrawn: 'The applicant withdrew the application.',
};

/**
 * Close the discussion thread of an application that was decided or withdrawn: a note, then locked and
 * archived (one edit), so it stays readable and nobody writes in it any more.
 * @returns {Promise<string[]>} warnings
 */
async function closeChatThread(guild, key, sub, status) {
  if (!sub?.chatThreadId) return [];
  const found = await lookUpThread(guild, sub.chatThreadId);
  if (!found.thread && !found.gone) {
    // Not gone, but out of reach (Sylo lost access): the thread stays open with the applicant in it.
    const why = found.error?.message ?? 'it could not be found';
    await chatFailed(guild, key, sub.id, `Sylo could not close it (${why}).`);
    return ['Sylo could not reach the discussion thread with the applicant to lock it.'];
  }
  const thread = found.thread;
  if (!thread || thread.locked) return []; // gone, or closed already (a decision while it was being opened)
  const text = `${CLOSING_TEXT[status] ?? 'The application was closed.'} This thread is now locked and archived; it stays readable.`;
  try {
    if (thread.archived && !thread.locked) await thread.setArchived(false, 'Application decided');
    await thread.send({ content: text, allowedMentions: NO_MENTIONS });
  } catch (err) {
    log.warn('module:applications', `could not post in a discussion thread: ${err.message}`);
  }
  try {
    await thread.edit({ locked: true, archived: true, reason: `Application #${sub.id} ${status}` });
    return [];
  } catch (err) {
    log.warn('module:applications', `could not close a discussion thread: ${err.message}`);
    await chatFailed(guild, key, sub.id, `Sylo could not close it (${err.message}).`);
    return ['Sylo could not lock the discussion thread with the applicant.'];
  }
}

/** "Remove applicant" and "Add applicant" in the discussion thread: staff only. */
async function handleChatButton(interaction) {
  const [, action, rawId] = interaction.customId.split(':');
  const guild = interaction.guild;
  const eph = (content) =>
    interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: NO_MENTIONS });
  if (!guild) return undefined;
  const key = guildKey(guild);
  const sub = await getSubmissionAny(rawId);
  if (!sub || sub.guildId !== key) return eph('That application no longer exists.');
  const form = await loadForm(key, sub.formId);
  if (!canManageApplications(interaction.member, interaction.memberPermissions, form)) {
    return eph('Only staff with Manage Server or one of this form’s manager roles can do that.');
  }
  // The same as deciding: nobody changes who is in the thread of their own application, even with staff rights
  // (the applicant who is staff would otherwise take themself out of the discussion about their own application).
  if (String(interaction.user.id) === String(sub.userId)) {
    return eph("You can't change the thread of your own application.");
  }
  const thread = await fetchThread(guild, sub.chatThreadId);
  if (!thread) return eph('This application has no discussion thread any more.');
  const adding = action === 'chatin';
  if (adding && sub.status !== 'pending') {
    return eph(`The application was ${sub.status}, so its thread is closed. Nobody is added to it any more.`);
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const done = (content) => interaction.editReply({ content, allowedMentions: NO_MENTIONS });
  try {
    const closed = thread.archived;
    // A thread that archived itself after a week without messages is opened again for the change.
    if (closed) await thread.setArchived(false, 'Staff changed who is in the thread');
    if (adding) await thread.members.add(sub.userId);
    else await thread.members.remove(sub.userId);
    await thread.send({
      content: adding
        ? `<@${interaction.user.id}> added the applicant to this thread again.`
        : `<@${interaction.user.id}> removed the applicant from this thread. Staff can keep talking here.`,
      allowedMentions: NO_MENTIONS,
    });
    if (closed && sub.status !== 'pending') await thread.setArchived(true, 'Application decided');
  } catch (err) {
    log.warn('module:applications', `could not change a discussion thread: ${err.message}`);
    return done(`Sylo could not ${adding ? 'add' : 'remove'} the applicant: ${err.message}`);
  }
  await withLock(`decide|${key}|${sub.id}`, () =>
    chatHistory(key, sub.id, adding ? 'chat_added' : 'chat_removed', interaction.user.id)
  );
  return done(
    adding ? 'The applicant was added to the thread.' : 'The applicant was removed from the thread.'
  );
}

// --- starting -----------------------------------------------------------------------------------------------------

/** Whether a form takes answers this way. */
export const allowsVia = (form, via) =>
  form.fillMode === 'both' || (via === 'dm' ? form.fillMode === 'discord' : form.fillMode === 'web');

/** The address of a form's web page, or null when this Sylo has no public address. */
export function webUrl(key, formId) {
  return appConfig.dashboardUrl
    ? `${appConfig.dashboardUrl}/apply/${encodeURIComponent(key)}/${formId}`
    : null;
}

/**
 * Everything that must hold before a member may start or submit, in order. Run when they start and
 * again when they submit.
 * @param {{ guild: any, key: string, member: any, userId: string, form: any, via: 'dm' | 'web' }} args
 * @returns {Promise<{ reason: string, text: string } | null>}
 */
export async function startProblem({ guild, key, member, userId, form, via }) {
  if (!(await isModuleEnabled(key, 'applications'))) {
    return { reason: 'module_off', text: 'Applications are off in this server.' };
  }
  if (!form || !form.enabled) return { reason: 'form_off', text: 'That form is not open for applications.' };
  if (!allowsVia(form, via)) {
    return {
      reason: 'wrong_mode',
      text:
        via === 'dm'
          ? 'That form is filled in on the web, not in DM.'
          : 'That form is filled in on Discord, not on the web.',
    };
  }
  if (formSetupProblem(form)) {
    return { reason: 'not_set_up', text: 'That form is not set up yet. Ask a server admin.' };
  }
  if (!member) return { reason: 'not_member', text: 'I could not find you in this server.' };
  const why = roleSetupProblem(guild, form);
  if (why) {
    return {
      reason: 'roles',
      text: 'That form cannot be used right now: Sylo cannot manage its roles. Ask a server admin.',
    };
  }
  return checkRequirements(form, {
    ...factsOfMember(member),
    pending: Boolean(await pendingSubmission(key, form.id, userId)),
    cooldownUntil: await getCooldownUntil(key, form.id, userId),
  });
}

const RATE_MS = 30_000;
/** @type {Map<string, number>} */
const rates = new Map();
sweepMap(rates, (at, now) => now - at > RATE_MS);
/** When a member last submitted on the web, by server and member. */
const webSubmits = new Map();
sweepMap(webSubmits, (at, now) => now - at > RATE_MS);

/** Seconds until this member may start again, or 0 (and the attempt is counted). */
export function startRateLeft(platform, userId, now = Date.now()) {
  const key = `${platform}:${userId}`;
  const last = rates.get(key);
  if (last && now - last < RATE_MS) return Math.ceil((RATE_MS - (now - last)) / 1000);
  rates.set(key, now);
  return 0;
}

const nameOf = (member, user) => member?.displayName ?? user?.globalName ?? user?.username ?? 'there';
const valuesFor = (guild, form, who, reason = '') => ({
  user: who,
  server: guild.name,
  form: form.name,
  reason: reason || 'No reason was given.',
});

function previewEmbeds(guild, form, questions, answers, userId) {
  return buildSubmissionEmbeds({
    submission: {
      id: 0,
      formName: form.name,
      status: 'pending',
      source: 'dm',
      createdAt: Date.now(),
      questions,
      answers,
      reason: '',
      dmNote: '',
      rolesPending: [],
    },
    applicant: `<@${userId}>`,
    preview: true,
  }).map((e) => new EmbedBuilder(e));
}

/**
 * Start the DM questionnaire of a form for a member.
 * @returns {Promise<{ ok: boolean, message: string }>} what to tell the member where they asked
 */
export async function startDm({ guild, user, form }) {
  const key = guildKey(guild);
  const member = await fetchMember(guild, user.id);
  const problem = await startProblem({ guild, key, member, userId: user.id, form, via: 'dm' });
  if (problem) return { ok: false, message: problem.text };

  const questions = withRoleNames(form.questions, guild);
  const header = fillTemplate(form.messages.start, valuesFor(guild, form, nameOf(member, user)));
  const started = await startQuestionnaire({
    user,
    platform: platformOfGuild(guild),
    questions: questions.map(dmQuestionOf),
    header: header || `Application: **${form.name}**`,
    review: async (answers) => ({ embeds: previewEmbeds(guild, form, questions, answers, user.id) }),
    confirmLabel: 'Submit',
    restartLabel: 'Start over',
    normalise: cleanAnswer,
    timeoutMs: form.timeoutMinutes * 60_000,
    scope: sessionScope(key, form.id),
    onComplete: async (answers) => {
      const done = await submitApplication({
        guild,
        userId: user.id,
        formId: form.id,
        questions,
        answers,
        source: 'dm',
      });
      return done.ok ? done.completed : { ok: false, message: done.error, final: done.final === true };
    },
  });
  if (started.ok) return { ok: true, message: 'Check your DMs.' };
  if (started.reason === 'busy') {
    return {
      ok: false,
      message: 'You are already answering questions in your DMs. Finish there (or type `cancel`) first.',
    };
  }
  if (started.reason === 'dm_closed') {
    return { ok: false, message: 'I could not DM you. Open your DMs from server members and try again.' };
  }
  return { ok: false, message: 'There is nothing to ask right now.' };
}

/**
 * What to answer someone who asks to apply for a form (a command, a panel button): checks, then DM,
 * a link, or a choice of both, as the form's fill mode says.
 * @returns {Promise<{ ok: boolean, content: string, components?: any[] }>}
 */
export async function beginApplication({ guild, user, form }) {
  const key = guildKey(guild);
  const member = await fetchMember(guild, user.id);
  const url = webUrl(key, form?.id);
  if (!form || !form.enabled || !(await isModuleEnabled(key, 'applications'))) {
    return { ok: false, content: 'That form is not open for applications.' };
  }
  // A form filled in on the web is checked as that; every other one is checked as a DM start.
  const probe = await startProblem({
    guild,
    key,
    member,
    userId: user.id,
    form,
    via: form.fillMode === 'web' ? 'web' : 'dm',
  });
  if (probe) return { ok: false, content: probe.text };

  if (form.fillMode === 'web') {
    if (!url)
      return {
        ok: false,
        content: 'That form is filled in on the web, but this Sylo has no public web address.',
      };
    return { ok: true, content: `Fill in **${form.name}** on the web: ${url}` };
  }
  if (form.fillMode === 'both' && url) {
    return {
      ok: true,
      // Where private replies are short-lived (Fluxer), this one holds a choice and a link: it stays for
      // as long as the DM questionnaire would run (see keepReplyFor).
      holdMs: form.timeoutMinutes * 60_000,
      content: `How do you want to apply for **${form.name}**?`,
      components: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`apps:dm:${form.id}`)
            .setLabel('Answer in DMs')
            .setEmoji('💬')
            .setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setLabel('Open on the web').setURL(url).setStyle(ButtonStyle.Link)
        ),
      ],
    };
  }
  const started = await startDm({ guild, user, form });
  return { ok: started.ok, content: started.message };
}

/**
 * On a platform with no private replies (Fluxer) a reply is deleted after about 15 seconds. A reply that
 * holds a choice and a link must stay longer: call this with the result's `holdMs` before replying.
 */
export function keepReplyFor(interaction, holdMs) {
  if (holdMs && typeof interaction?._privateTtlMs === 'number') {
    interaction._privateTtlMs = Math.max(interaction._privateTtlMs, holdMs);
  }
}

/** Find a form by number, exact name or a unique start of the name, among those a member can use. */
export function pickForm(forms, text) {
  const open = forms.filter((f) => f.enabled);
  const wanted = String(text ?? '').trim();
  if (!wanted) return open.length === 1 ? { form: open[0] } : { ambiguous: open };
  const byId = /^\d+$/.test(wanted) ? open.find((f) => f.id === Number(wanted)) : null;
  if (byId) return { form: byId };
  const lower = wanted.toLowerCase();
  const exact = open.filter((f) => f.name.toLowerCase() === lower);
  if (exact.length === 1) return { form: exact[0] };
  const starts = open.filter((f) => f.name.toLowerCase().startsWith(lower));
  if (starts.length === 1) return { form: starts[0] };
  return starts.length > 1 || exact.length > 1
    ? { ambiguous: starts.length ? starts : exact }
    : { form: null };
}

// --- submitting ----------------------------------------------------------------------------------------------------

/** One submit per member and form at a time. */
const chains = new Map();
async function withLock(key, fn) {
  const previous = chains.get(key) ?? Promise.resolve();
  const run = previous.then(fn, fn);
  const tail = run.catch(() => {});
  chains.set(key, tail);
  try {
    return await run;
  } finally {
    if (chains.get(key) === tail) chains.delete(key);
  }
}

const completedText = (guild, form, member, user, reason = '') =>
  fillTemplate(form.messages.completed, valuesFor(guild, form, nameOf(member, user), reason)) ||
  'Your application was submitted.';

/**
 * Store and post a submission. Everything is checked again here: the module, the form, the fill mode
 * (`source`), the requirements, the answers, and that Sylo can manage the form's roles.
 * @param {{ guild: any, userId: string, formId: number, questions?: any[], answers: Record<string, unknown>,
 *   source: 'dm' | 'web', version?: number }} args
 *   `questions` are the questions as the member was asked them (a DM session keeps its own); without
 *   them (the web form) the form's current questions are used, and `version` must still match.
 * @returns {Promise<{ ok: true, id: number, completed: string } | { ok: false, error: string, reason?: string, final?: boolean }>}
 */
export async function submitApplication({ guild, userId, formId, questions, answers, source, version }) {
  const key = guildKey(guild);
  return withLock(`submit|${key}|${formId}|${userId}`, async () => {
    const form = await loadForm(key, formId);
    const member = await fetchMember(guild, userId);
    const problem = await startProblem({ guild, key, member, userId, form, via: source });
    if (problem) {
      const final = [
        'module_off',
        'form_off',
        'wrong_mode',
        'not_member',
        'pending',
        'missing_roles',
        'restricted_role',
        'account_age',
        'server_time',
        'cooldown',
      ].includes(problem.reason);
      return { ok: false, error: problem.text, reason: problem.reason, final };
    }
    if (version !== undefined && Number(version) !== form.updatedAt) {
      return {
        ok: false,
        error: 'The form was changed while you filled it in. Reload the page and check your answers.',
        reason: 'form_changed',
      };
    }
    const asked = questions ?? withRoleNames(form.questions, guild);
    const checked = validateAnswers(asked, answers);
    if (!checked.ok) {
      return { ok: false, error: 'Some answers are not valid.', reason: 'invalid', errors: checked.errors };
    }
    // The web form is held to the same pace as starting in DM (one start per 30 seconds): without this, a
    // member could submit, withdraw and submit again, and every round posts and pings the staff channel.
    if (source === 'web') {
      const last = webSubmits.get(`${key}|${userId}`);
      if (last && Date.now() - last < RATE_MS) {
        const wait = Math.ceil((RATE_MS - (Date.now() - last)) / 1000);
        return { ok: false, error: `Please wait ${wait} seconds before you submit again.`, reason: 'rate' };
      }
    }

    let id;
    try {
      id = await insertSubmission({
        guildId: key,
        formId: form.id,
        formName: form.name,
        pendingRoleId: form.pendingRoleId,
        userId,
        source,
        questions: asked,
        answers: checked.answers,
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        return {
          ok: false,
          error: 'You already have an application for this form waiting for a decision.',
          reason: 'pending',
          final: true,
        };
      }
      throw err;
    }

    // The post comes first: without it, staff never see the submission, so it is taken back.
    const channel = await textChannel(guild, form.pendingChannelId);
    let message = null;
    let failure = 'The channel for new applications is missing. Ask a server admin.';
    if (channel && missingPermission(guild, channel)) {
      failure =
        'I cannot post in the channel for new applications. Ask a server admin to check my permissions.';
    } else if (channel) {
      try {
        const sub = await getSubmission(key, id);
        message = await channel.send(postPayload(sub, { ping: form.pingRoleIds }));
      } catch (err) {
        log.warn('module:applications', `could not post a submission: ${err.message}`);
        failure = 'I could not post your application. Please try again in a moment.';
      }
    }
    if (!message) {
      await deleteSubmission(key, id);
      return { ok: false, error: failure, reason: 'post_failed' };
    }
    // The post gets its pointer under the lock of decisions, because staff may already have decided: the
    // row may be decided (then the post is settled now) or may already point at a post the decision made
    // (then this one is not needed).
    await withLock(`decide|${key}|${id}`, async () => {
      const current = await getSubmission(key, id);
      if (current?.messageId) {
        await actOnMessage(guild, channel.id, message.id, 'delete');
        return;
      }
      await setSubmissionPost(key, id, channel.id, message.id);
      if (current && current.status !== 'pending') {
        await settlePost(guild, key, { ...current, channelId: channel.id, messageId: message.id }, form);
      }
    });
    if (source === 'web') webSubmits.set(`${key}|${userId}`, Date.now());

    if (form.staffThread && guildSupports(guild, 'threads') && typeof message.startThread === 'function') {
      // A nicety: no permission, or a channel type without threads, must not undo the submission.
      const thread = await message
        .startThread({ name: cut(`${form.name} #${id}`, 100), autoArchiveDuration: 1440 })
        .catch((err) => log.debug?.('module:applications', `no thread: ${err.message}`));
      if (thread?.id) await setSubmissionThread(key, id, thread.id);
    }

    // Roles for the submit step, under the lock of decisions on this application: staff may already have
    // pressed Accept on the post. A decision that is there wins, and then the waiting role is not given.
    // A failure leaves the submission standing, with a warning on the post.
    await withLock(`decide|${key}|${id}`, async () => {
      const sub = await getSubmission(key, id);
      if (!sub) return;
      if (sub.status !== 'pending') {
        // Decided before the post had its pointer: the post still shows Accept and Deny, so it is refreshed.
        await refreshPost(guild, key, sub);
        return;
      }
      const ops = submitOps(form, sub);
      if (!ops.length) return;
      const result = await applyRoleOps(guild, userId, ops, `Application #${id} submitted`);
      if (result.failed.length) {
        const history = [
          ...sub.history,
          { at: Date.now(), by: null, action: 'roles_failed', note: 'submit' },
        ].slice(-60);
        await setSubmissionRoles(key, id, result.failed, history);
        await refreshPost(guild, key, await getSubmission(key, id));
      }
    });

    const text = completedText(guild, form, member, member?.user);
    // On the web the member is not in a DM, so the confirmation is sent as one; in a DM it is the answer.
    if (source === 'web' && !(await sendDm(guild, userId, text))) await noteDmFailure(key, id, 'completed');
    // The private thread with the applicant (Discord only) is set up after the submission is done and the
    // applicant told, in the background: making it and adding up to 26 people one at a time must not hold up
    // the confirmation, the waiting role or the web answer. It never undoes the submission; a problem is noted
    // on the post and in the history.
    if (form.applicantThread) {
      const opening = openChatThread(guild, key, form, id, userId).catch((err) =>
        withLock(`decide|${key}|${id}`, () =>
          chatFailed(guild, key, id, `Sylo could not open it (${err.message}).`)
        )
      );
      const slot = openingKey(key, id);
      chatOpenings.set(slot, opening);
      opening
        .finally(() => {
          if (chatOpenings.get(slot) === opening) chatOpenings.delete(slot);
        })
        .catch(() => {});
    }
    return { ok: true, id, completed: text };
  });
}

// --- deciding -----------------------------------------------------------------------------------------------------

const normaliseReason = (v) => cut(cleanAnswer(String(v ?? '')), 500);

/**
 * Accept or deny a pending submission.
 * @param {{ guild: any, id: number, action: 'accept' | 'deny', reason?: string, by?: string | null,
 *   actor: { member?: any, permissions?: any, dashboard?: true, system?: true }, memberGone?: boolean }} args
 *   `actor` says who asks: a member (checked against the form's manager roles and Manage Server), the
 *   dashboard (the route has checked the person's access level, Inbox or more, and that they may hand
 *   out every role the decision gives: decisionGrantIds) or the system (a leave).
 * @returns {Promise<{ ok: true, status: string, warnings: string[], dm: boolean } | { ok: false, error: string, code: string }>}
 */
export async function decideSubmission({
  guild,
  id,
  action,
  reason = '',
  by = null,
  actor,
  memberGone = false,
}) {
  const status = action === 'accept' ? 'accepted' : action === 'deny' ? 'denied' : null;
  if (!status) return { ok: false, error: 'Unknown action.', code: 'bad_action' };
  const key = guildKey(guild);
  return withLock(`decide|${key}|${id}`, async () => {
    const sub = await getSubmission(key, id);
    if (!sub) return { ok: false, error: `There is no application #${id} in this server.`, code: 'missing' };
    const form = await loadForm(key, sub.formId);
    const allowed =
      actor?.system === true ||
      actor?.dashboard === true ||
      canManageApplications(actor?.member, actor?.permissions, form);
    if (!allowed) {
      return {
        ok: false,
        error:
          'Only staff with Manage Server or one of this form’s manager roles can decide on applications.',
        code: 'forbidden',
      };
    }
    if (sub.status !== 'pending') {
      return { ok: false, error: `Application #${id} was already ${sub.status}.`, code: 'already' };
    }
    if (actor?.system !== true) {
      // Nobody decides on their own application, on any path.
      if (by && String(by) === String(sub.userId)) {
        return { ok: false, error: "You can't decide on your own application.", code: 'forbidden' };
      }
      // A member deciding in the chat may only give roles they could hand out themselves, as the
      // dashboard route checks for the person deciding there (decisionGrantIds).
      if (actor?.dashboard !== true) {
        for (const rid of decisionGrantIds(form, sub, action)) {
          const role = guild.roles?.cache?.get?.(rid);
          const why = role ? await chatGrantRefusal(guild, actor?.member ?? null, role) : null;
          if (why) return { ok: false, error: why, code: 'forbidden' };
        }
      }
    }

    const cleanReason = normaliseReason(reason);
    const history = [
      ...sub.history,
      { at: Date.now(), by, action: status, note: cleanReason ? 'with a reason' : '' },
    ].slice(-60);
    // The decision itself: one conditional update, so only one caller can win. The cooldown after a denial
    // is written in the same transaction, before any platform work, so there is no moment when the
    // application is denied and the member may apply again.
    const cooldown =
      status === 'denied' && form?.cooldownHours > 0
        ? { formId: form.id, userId: sub.userId, until: Date.now() + form.cooldownHours * 3_600_000 }
        : null;
    if (!(await claimDecision(key, id, { status, by, reason: cleanReason, history, cooldown }))) {
      return { ok: false, error: `Application #${id} was already decided.`, code: 'already' };
    }
    const decided = await getSubmission(key, id);
    const warnings = [];

    // Roles. A role question gives only what the form allows now, and only what Sylo can still manage.
    // The pending role comes off even when the form is gone. This step's changes replace earlier ones
    // that are still waiting for the same role.
    if (!memberGone) {
      const wanted =
        status === 'accepted'
          ? questionGrants(form, decided.questions, decided.answers, 'accept')
          : { ids: [], skipped: [] };
      const refused = wanted.ids.filter((rid) => botRefusal(guild, guild.roles?.cache?.get?.(rid)));
      const skipped = [...wanted.skipped, ...refused];
      const granted = wanted.ids.filter((rid) => !refused.includes(rid));
      const ops = endingOps(form, decided, status, granted);
      const result = await applyRoleOps(guild, decided.userId, ops, `Application #${id} ${status}`);
      const next = result.failed;
      const more = [];
      if (next.length) more.push({ at: Date.now(), by: null, action: 'roles_failed', note: status });
      if (skipped.length)
        more.push({ at: Date.now(), by: null, action: 'roles_skipped', note: `${skipped.length}` });
      if (next.length || skipped.length || decided.rolesPending.length) {
        await setSubmissionRoles(key, id, next, [...decided.history, ...more]);
      }
      if (next.length) warnings.push('Some roles could not be changed. Retry from the dashboard.');
      if (skipped.length) {
        warnings.push(
          `Skipped ${skipped.length} role${skipped.length === 1 ? '' : 's'} the form no longer gives or Sylo cannot manage.`
        );
      }
    } else if (decided.rolesPending.length) {
      await setSubmissionRoles(key, id, [], decided.history);
    }

    const fresh = await getSubmission(key, id);
    warnings.push(...(await settlePost(guild, key, fresh, form)));
    warnings.push(...(await closeChatThread(guild, key, fresh, status)));

    let dm = false;
    if (!memberGone && form) {
      const member = await fetchMember(guild, decided.userId);
      const template = status === 'accepted' ? form.messages.accepted : form.messages.denied;
      const text = fillTemplate(template, valuesFor(guild, form, nameOf(member, member?.user), cleanReason));
      dm = await sendDm(guild, decided.userId, text);
      if (!dm && text) await noteDmFailure(key, id, status);
      if (!dm && text) await refreshPost(guild, key, await getSubmission(key, id));
    }
    return { ok: true, status, warnings, dm };
  });
}

/**
 * Try the role changes that failed earlier again. The ones that work are removed from the list; the
 * rest stay for the next try.
 * @returns {Promise<{ ok: true, remaining: number, applied: number } | { ok: false, error: string }>}
 */
export async function retryRoles({ guild, id }) {
  const key = guildKey(guild);
  return withLock(`decide|${key}|${id}`, async () => {
    const sub = await getSubmission(key, id);
    if (!sub) return { ok: false, error: 'No such application.' };
    if (!sub.rolesPending.length) return { ok: true, remaining: 0, applied: 0 };
    const result = await applyRoleOps(guild, sub.userId, sub.rolesPending, `Application #${id}: retry`);
    const history = [
      ...sub.history,
      { at: Date.now(), by: null, action: 'roles_retried', note: `${result.failed.length} left` },
    ];
    await setSubmissionRoles(key, id, result.failed, history);
    await refreshPost(guild, key, await getSubmission(key, id));
    return {
      ok: true,
      remaining: result.failed.length,
      applied: sub.rolesPending.length - result.failed.length,
    };
  });
}

/**
 * The applicant withdraws a pending submission. The post stays (marked withdrawn); the pending role
 * comes off.
 * @returns {Promise<{ ok: true, id: number } | { ok: false, error: string }>}
 */
export async function withdrawSubmission({ guild, userId, formId = null, formText = '' }) {
  const key = guildKey(guild);
  // A member can always take back their own pending application: it is found among theirs, whatever the
  // form's state is now (closed, DM or web only, even deleted).
  const wanted = String(formText ?? '')
    .trim()
    .toLowerCase();
  const pending = (await pendingOfUser(key, userId)).filter((s) => {
    if (formId && s.formId !== Number(formId)) return false;
    if (!wanted) return true;
    if (/^\d+$/.test(wanted)) return s.formId === Number(wanted) || s.id === Number(wanted);
    return s.formName.toLowerCase() === wanted || s.formName.toLowerCase().startsWith(wanted);
  });
  if (pending.length === 0) return { ok: false, error: 'You have no pending application.' };
  if (pending.length > 1) {
    return {
      ok: false,
      error: `You have more than one pending application (${pending.map((s) => `${s.formName} #${s.id}`).join(', ')}). Say which form.`,
    };
  }
  const { id } = pending[0];
  return withLock(`decide|${key}|${id}`, async () => {
    const sub = await getSubmission(key, id);
    const form = sub && (await loadForm(key, sub.formId));
    if (!sub || sub.status !== 'pending')
      return { ok: false, error: 'That application was decided in the meantime.' };
    const history = [...sub.history, { at: Date.now(), by: userId, action: 'withdrawn', note: '' }].slice(
      -60
    );
    if (!(await claimDecision(key, id, { status: 'withdrawn', by: userId, reason: '', history }))) {
      return { ok: false, error: 'That application was decided in the meantime.' };
    }
    const fresh = await getSubmission(key, id);
    const result = await applyRoleOps(
      guild,
      userId,
      endingOps(form, fresh, 'withdrawn', []),
      `Application #${id} withdrawn`
    );
    await setSubmissionRoles(key, id, result.failed, fresh.history);
    await refreshPost(guild, key, await getSubmission(key, id));
    await closeChatThread(guild, key, fresh, 'withdrawn');
    return { ok: true, id };
  });
}

// --- staff buttons ---------------------------------------------------------------------------------------------------

async function handleStaffButton(interaction) {
  const [, action, rawId] = interaction.customId.split(':');
  const guild = interaction.guild;
  const eph = (content) =>
    interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: NO_MENTIONS });
  if (!guild) return undefined;
  const key = guildKey(guild);
  const sub = await getSubmissionAny(rawId);
  if (!sub || sub.guildId !== key) return eph('That application no longer exists.');
  const form = await loadForm(key, sub.formId);
  if (!canManageApplications(interaction.member, interaction.memberPermissions, form)) {
    return eph(
      'Only staff with Manage Server or one of this form’s manager roles can decide on applications.'
    );
  }
  if (sub.status !== 'pending') return eph(`This application was already ${sub.status}.`);
  await interaction.deferUpdate();
  const result = await decideSubmission({
    guild,
    id: sub.id,
    action,
    by: interaction.user.id,
    actor: { member: interaction.member, permissions: interaction.memberPermissions },
  });
  if (!result.ok) {
    // Someone else decided at the same moment: the post already shows it.
    return interaction
      .followUp({ content: result.error, flags: MessageFlags.Ephemeral, allowedMentions: NO_MENTIONS })
      .catch(() => {});
  }
  if (result.warnings.length) {
    await interaction
      .followUp({
        content: result.warnings.join(' '),
        flags: MessageFlags.Ephemeral,
        allowedMentions: NO_MENTIONS,
      })
      .catch(() => {});
  }
  return undefined;
}

registerComponent('applications', 'apps:', async (interaction) => {
  const action = interaction.customId.split(':')[1];
  if (action === 'accept' || action === 'deny') return handleStaffButton(interaction);
  if (action === 'dm') return handleDmButton(interaction);
  if (action === 'chatin' || action === 'chatout') return handleChatButton(interaction);
  return undefined;
});

/** "Answer in DMs" under the reply of a form that takes both. */
async function handleDmButton(interaction) {
  const guild = interaction.guild;
  if (!guild) return;
  const form = await loadForm(guildKey(guild), Number(interaction.customId.split(':')[2]));
  await interaction.deferUpdate();
  const result = form
    ? await startDm({ guild, user: interaction.user, form })
    : { message: 'That form is not open for applications.' };
  const answer = { content: result.message, components: [], allowedMentions: NO_MENTIONS };
  // Where the choice is drawn as reactions (Fluxer) there is no private message to edit: the choice itself
  // becomes the answer and goes away after a short while, like the reply of `.apply start`. Without this
  // the question and the answer both stayed in the channel.
  if (typeof interaction._scheduleCleanup === 'function' && typeof interaction.update === 'function') {
    await interaction.update(answer);
    interaction._scheduleCleanup(interaction.message);
    return;
  }
  await interaction.editReply(answer);
}

// --- the panel -----------------------------------------------------------------------------------------------------------

export const PANEL_DEFAULT_TEXT = 'Apply here! Choose a form below and Sylo guides you through it.';

/**
 * Why the icon a form chose for its panel button cannot be used in this server, or null when it can. A
 * Unicode emoji, the default and "none" always can. A custom emoji must be one of this server's own, be
 * available (an emoji above the server's boost level is not), and not be limited to roles Sylo lacks.
 * Where the panel is drawn as reactions (Fluxer) only Unicode emojis work, so a custom one is refused there.
 * @returns {string | null}
 */
export function buttonEmojiProblem(guild, raw) {
  const parsed = parseButtonEmoji(raw);
  if (!parsed) return 'The button icon must be one emoji, an emoji of this server, or none.';
  if (parsed.kind !== 'custom') return null;
  if (!guildSupports(guild, 'components')) {
    return 'On Fluxer the panel shows reactions, which can only use standard emojis. Pick a standard emoji, the default icon or none.';
  }
  const emoji = guild?.emojis?.cache?.get?.(parsed.id);
  if (!emoji) return "That emoji is not one of this server's emojis (it may have been deleted).";
  if (emoji.available === false) {
    return 'That emoji cannot be used right now (the server may have lost the boost level it needs).';
  }
  const limitedTo = [...(emoji.roles?.cache?.keys?.() ?? [])];
  const mine = guild.members?.me?.roles?.cache;
  if (limitedTo.length && !limitedTo.some((id) => mine?.has?.(id))) {
    return 'That emoji is limited to roles Sylo does not have.';
  }
  return null;
}

/**
 * A server emoji as a component emoji. The name and whether it is animated come from the server's emoji itself
 * (the stored text may say `<:x:id>` for an animated one, or carry an old name).
 */
function customEmojiOf(guild, parsed) {
  const emoji = guild?.emojis?.cache?.get?.(parsed.id);
  return {
    id: parsed.id,
    name: emoji?.name ?? parsed.name,
    animated: typeof emoji?.animated === 'boolean' ? emoji.animated : parsed.animated,
  };
}

/**
 * The icon of a form's panel button as a component emoji ({ name } or { id, name, animated }), or null for
 * none. `reactions`: the panel is drawn as reactions (Fluxer), where every choice needs an emoji and only
 * a Unicode one can be shown, so "none" and a custom emoji fall back to the default. A custom emoji that
 * can no longer be used (deleted since the form was saved) falls back to the default too.
 */
export function panelEmojiOf(form, guild, { reactions = false } = {}) {
  const parsed = parseButtonEmoji(form.buttonEmoji);
  const fallback = { name: DEFAULT_BUTTON_EMOJI };
  if (!parsed || parsed.kind === 'default') return fallback;
  if (parsed.kind === 'none') return reactions ? fallback : null;
  if (parsed.kind === 'unicode') return { name: parsed.value };
  if (reactions || buttonEmojiProblem(guild, parsed.value)) return fallback;
  return customEmojiOf(guild, parsed);
}

/** The message of a panel: one button per open form, or a menu when there are more than 5. */
export function panelPayload(forms, text, { guild = null } = {}) {
  const reactions = Boolean(guild) && !guildSupports(guild, 'components');
  const open = forms.filter((f) => f.enabled && !formSetupProblem(f)).slice(0, MAX_FORMS);
  const payload = { content: text || PANEL_DEFAULT_TEXT, allowedMentions: NO_MENTIONS, components: [] };
  if (open.length <= 5) {
    payload.components = [
      new ActionRowBuilder().addComponents(
        ...open.map((f) => {
          const button = new ButtonBuilder()
            .setCustomId(`appp:f:${f.id}`)
            .setLabel(cut(f.name, 80))
            .setStyle(ButtonStyle.Primary);
          const emoji = panelEmojiOf(f, guild, { reactions });
          return emoji ? button.setEmoji(emoji) : button;
        })
      ),
    ];
  } else {
    payload.components = [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId('appp:select')
          .setPlaceholder('Choose a form')
          .addOptions(
            open.map((f) => {
              // A menu option shows an icon only when the form chose one (the menu never had the default).
              // A custom emoji that cannot be shown leaves the option without one.
              const chosen = parseButtonEmoji(f.buttonEmoji);
              const emoji =
                chosen?.kind === 'unicode'
                  ? { name: chosen.value }
                  : chosen?.kind === 'custom' && !reactions && !buttonEmojiProblem(guild, chosen.value)
                    ? customEmojiOf(guild, chosen)
                    : null;
              return {
                label: cut(f.name, 100),
                value: String(f.id),
                ...(f.description ? { description: cut(f.description.replace(/\s+/g, ' '), 100) } : {}),
                ...(emoji ? { emoji } : {}),
              };
            })
          )
      ),
    ];
  }
  return { open, payload };
}

/**
 * What to tell staff when Discord refuses a panel. Only emoji from the Unicode list are taken when a form is
 * saved, but that list follows the version of Node, and a brand-new emoji may not be known to Discord yet:
 * Discord then refuses the button (or menu option) by its place, and the form there is named.
 */
export function publishError(err, open) {
  const message = String(err?.message ?? '');
  if (/emoji/i.test(message)) {
    // A menu's path also starts with components[0].components[0], so its option index is looked for first.
    const at =
      /\.options\[(\d+)\]/.exec(message) ?? /components\[0\]\.components\[(\d+)\](?!\.options)/.exec(message);
    const form = at ? open[Number(at[1])] : null;
    return form
      ? `Discord did not accept the icon of the form "${form.name}" (it may be too new for Discord). Pick another icon for that form, then publish again.`
      : 'Discord did not accept the icon of one of the forms on this panel (it may be too new for Discord). Pick another icon, then publish again.';
  }
  return message || 'Publishing failed.';
}

/** The text of a panel message: the title in bold over the description (or the default text). */
export function panelContent({ title = '', text = '' } = {}) {
  const body = text || PANEL_DEFAULT_TEXT;
  return title ? `**${title}**\n${body}` : body;
}

/** The message a panel was published as, from a panel row or the older settings shape. */
const previousMessage = (previous = {}) =>
  previous.messageId
    ? { channelId: previous.messageChannelId || previous.channelId, messageId: previous.messageId }
    : { channelId: previous.panelChannelId, messageId: previous.panelMessageId || '' };

/**
 * Publish a panel in a channel. A panel that exists is replaced: the new one is sent first, then the old
 * one deleted by its id. `formIds` are the forms on the panel (empty: every open form), `title` and `text`
 * its message. `previous` is the panel as stored (its channelId and messageId).
 * @returns {Promise<{ ok: true, channelId: string, messageId: string, warning?: string } | { ok: false, error: string }>}
 */
export async function publishPanel(guild, { channelId, title = '', text, formIds = [] }, previous = {}) {
  const key = guildKey(guild);
  const forms = formsOfPanel(await loadForms(key), { formIds });
  const { open, payload } = panelPayload(forms, panelContent({ title, text }), { guild });
  if (!open.length) {
    return {
      ok: false,
      error: formIds.length
        ? 'None of the forms on this panel is open yet. Open one (with questions and a channel for new applications), or choose other forms.'
        : 'Enable at least one form that has questions and a channel for new applications first.',
    };
  }
  const channel = await textChannel(guild, channelId);
  if (!channel) return { ok: false, error: 'Pick the channel for the panel first.' };
  if (missingPermission(guild, channel)) {
    return {
      ok: false,
      error: 'Sylo needs View Channel, Read Message History, Send Messages and Embed Links in that channel.',
    };
  }
  let sent;
  try {
    sent = await channel.send(payload);
  } catch (err) {
    return { ok: false, error: publishError(err, open) };
  }
  let warning;
  const old = previousMessage(previous);
  if (old.messageId) {
    const state = await actOnMessage(guild, old.channelId, old.messageId, 'delete');
    if (state !== 'ok' && state !== 'gone')
      warning = 'The new panel is published, but the old one could not be deleted.';
  }
  return { ok: true, channelId: channel.id, messageId: sent.id, ...(warning && { warning }) };
}

/** Delete a panel's message (a panel row, or the older settings shape). Ok when it is deleted or already gone. */
export async function unpublishPanel(guild, previous) {
  const old = previousMessage(previous);
  if (!old.messageId) return { ok: true };
  const state = await actOnMessage(guild, old.channelId, old.messageId, 'delete');
  if (state === 'ok' || state === 'gone') return { ok: true };
  return {
    ok: false,
    error: 'Sylo could not delete the panel message: it needs Manage Messages in that channel.',
  };
}

/** A press on the panel (a button, or a choice in the menu). */
async function handlePanel(interaction) {
  const guild = interaction.guild;
  if (!guild) return;
  const raw =
    interaction.customId === 'appp:select' ? interaction.values?.[0] : interaction.customId.split(':')[2];
  const key = guildKey(guild);
  const wait = startRateLeft(platformOfGuild(guild), interaction.user.id);
  if (wait) {
    return interaction.reply({
      content: `Please wait ${wait} seconds before you start again.`,
      flags: MessageFlags.Ephemeral,
      allowedMentions: NO_MENTIONS,
    });
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const form = await loadForm(key, Number(raw));
  const result = await beginApplication({ guild, user: interaction.user, form });
  keepReplyFor(interaction, result.holdMs);
  return interaction.editReply({
    content: result.content,
    ...(result.components && { components: result.components }),
    allowedMentions: NO_MENTIONS,
  });
}
registerComponent('applications-panel', 'appp:', handlePanel);

// --- members leaving, posts deleted -------------------------------------------------------------------------------------------

on('applications', 'guildMemberRemove', async (member, _config, key) => {
  const userId = member.id ?? member.user?.id;
  const guild = guildByKey(key);
  if (!userId || !guild) return;
  // Someone who left has nothing to submit: end a questionnaire they have running for this server.
  cancelQuestionnaire(userId, 'left', {
    platform: platformOfGuild(guild),
    scopePrefix: serverScope(key),
    notify: false,
  });
  for (const sub of await pendingOfUser(key, userId)) {
    const form = await loadForm(key, sub.formId);
    if (sub.chatThreadId) {
      // Discord takes them out of the private thread itself; staff are told why they are gone.
      const thread = await fetchThread(guild, sub.chatThreadId);
      await thread
        ?.send({ content: 'The applicant left the server.', allowedMentions: NO_MENTIONS })
        .catch((err) =>
          log.warn('module:applications', `could not post in a discussion thread: ${err.message}`)
        );
    }
    if (form?.onLeave !== 'deny') continue;
    await decideSubmission({
      guild,
      id: sub.id,
      action: 'deny',
      reason: 'Left the server',
      by: null,
      actor: { system: true },
      memberGone: true,
    }).catch((err) =>
      log.warn('module:applications', `could not deny the application of a member who left: ${err.message}`)
    );
  }
});

async function forgetPostPointer(key, messageId) {
  // A panel message deleted by hand: the panel shows as not published, so publishing it again is offered.
  const panel = await panelByMessage(key, messageId);
  if (panel) await clearPanelMessage(key, panel.id, messageId);
  const row = await submissionByMessage(key, messageId);
  if (!row) return;
  // Only while the row still points at that id: a move may have pointed it at a new post meanwhile.
  if (row.messageId === messageId) await clearSubmissionPost(key, row.id, messageId);
  if (row.copyMessageId === messageId) await clearSubmissionCopy(key, row.id, messageId);
}
on('applications', 'messageDelete', (message, _config, key) => forgetPostPointer(key, message.id));
on('applications', 'messageDeleteBulk', async ({ messages }, _config, key) => {
  for (const id of messages?.keys?.() ?? []) await forgetPostPointer(key, id);
});

// --- privacy -----------------------------------------------------------------------------------------------------------------

/**
 * Delete the posts (and the staff thread and discussion thread) of a submission. 'ok' when they are deleted or gone, 'failed'
 * when one could not be deleted (it is still public), so the caller keeps the ids.
 */
async function deletePosts(guild, sub) {
  let failed = false;
  for (const [channelId, messageId] of [
    [sub.channelId, sub.messageId],
    [sub.copyChannelId, sub.copyMessageId],
  ]) {
    if (!messageId) continue;
    const state = await actOnMessage(guild, channelId, messageId, 'delete');
    if (state !== 'ok' && state !== 'gone') failed = true;
  }
  // The staff thread, and the discussion thread with the applicant (which holds what they wrote there).
  for (const threadId of [sub.threadId, sub.chatThreadId]) {
    if (!threadId) continue;
    try {
      const thread = guild.channels.cache.get(threadId) ?? (await guild.channels.fetch(threadId));
      if (thread) await thread.delete('Application removed');
    } catch (err) {
      if (!isMessageGone(err)) failed = true;
    }
  }
  return failed ? 'failed' : 'ok';
}

/**
 * Delete a member's submissions' posts before /forget deletes their rows. Never throws. The rows whose
 * posts could not be deleted are listed in `failedIds`: forgetUser keeps those rows without their
 * answers (the ids are what lets the posts be deleted later).
 * @returns {Promise<{ ok: boolean, failedIds: number[] }>}
 */
export async function forgetApplicationPosts(guild, userId) {
  const key = guildKey(guild);
  const failedIds = [];
  try {
    for (const listed of await allSubmissionsOfUser(key, userId)) {
      // A discussion thread being set up right now is waited for, so it is deleted with the rest.
      await chatOpeningDone(key, listed.id);
      await withLock(`decide|${key}|${listed.id}`, async () => {
        const sub = (await getSubmission(key, listed.id)) ?? listed;
        // A pending application that goes away must not leave its waiting role on the member.
        await dropPendingRole(guild, sub);
        if ((await deletePosts(guild, sub)) === 'failed') failedIds.push(sub.id);
      });
    }
  } catch (err) {
    log.warn('module:applications', `could not delete the posts of a member: ${err.message}`);
    return { ok: false, failedIds: (await allSubmissionsOfUser(key, userId)).map((s) => s.id) };
  }
  return { ok: failedIds.length === 0, failedIds };
}

/** The staff view of a submission's applicant row: its posts are deleted, then the row. */
export async function deleteSubmissionWithPosts(guild, id) {
  const key = guildKey(guild);
  // A discussion thread being set up right now is waited for, so it is deleted with the rest; the row goes
  // under the lock of decisions, the lock the thread setup writes its id under.
  await chatOpeningDone(key, id);
  return withLock(`decide|${key}|${Number(id)}`, async () => {
    const sub = await getSubmission(key, id);
    if (!sub) return { ok: false, error: 'No such application.' };
    await dropPendingRole(guild, sub);
    if ((await deletePosts(guild, sub)) === 'failed') {
      // Still public: erase the answers now and keep the ids for a later delete.
      await clearSubmissionAnswers(key, id);
      return {
        ok: false,
        error: 'The post could not be deleted, so the answers were erased and the row was kept.',
      };
    }
    await deleteSubmission(key, id);
    return { ok: true };
  });
}

/**
 * The daily sweep: decided submissions older than their server's retention (default 180 days, at least
 * 7) are deleted with their posts; a post that cannot be deleted costs the row its answers (kept for a
 * later try); rows whose answers were erased get their posts deleted once Sylo can reach them; cooldowns
 * that have run out are dropped. Pending submissions are never touched.
 * @returns {Promise<{ deleted: number, cleared: number, cooldowns: number }>}
 */
export async function sweepApplications(now = Date.now()) {
  let deleted = 0;
  let cleared = 0;
  const minDays = LIMITS.retentionDays.min;
  for (const guildId of await guildsWithDecidedBefore(now - minDays * DAY_MS)) {
    const guild = guildByKey(guildId);
    if (!guild) continue; // that platform is not connected right now: try again tomorrow
    const { retentionDays } = await applicationsConfig(guildId);
    const cutoff = now - retentionDays * DAY_MS;
    for (const sub of await decidedBeforeInGuild(guildId, cutoff, 200)) {
      if ((await deletePosts(guild, sub)) === 'ok') {
        await deleteSubmission(guildId, sub.id);
        deleted += 1;
      } else {
        // The post cannot be deleted now: the answers go (as for /forget), the ids stay for a later try, and
        // the row leaves this batch (decidedBeforeInGuild skips cleared rows), so it cannot hold up the rest.
        await clearSubmissionAnswers(guildId, sub.id);
        cleared += 1;
      }
    }
  }
  // Rows kept without their answers: delete their posts when they can be reached again.
  for (const sub of await clearedSubmissions(200)) {
    const guild = guildByKey(sub.guildId);
    if (!guild) continue;
    if ((await deletePosts(guild, sub)) === 'ok') {
      await deleteSubmission(sub.guildId, sub.id);
      deleted += 1;
    } else {
      await touchSubmission(sub.guildId, sub.id); // to the back of the line
    }
  }
  const cooldowns = await pruneCooldowns(now);
  return { deleted, cleared, cooldowns };
}

every('applications', DAY_MS, () => sweepApplications(), { firstDelayMs: 10 * 60_000 });

// Exported for the dashboard routes.
export { displayAnswer, getSubmission, getCooldownUntil };
export const _resetApplications = () => {
  chains.clear();
  rates.clear();
  webSubmits.clear();
};
