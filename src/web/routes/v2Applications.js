// JSON API for the Applications page of the dashboard: the forms (create, edit, delete, order), the
// panels (create, edit, publish, remove the message, delete), the submissions (list, detail, accept or deny with a reason, retry roles, delete), a
// member's history and the export. The rules live in modules/applications.js and
// modules/lib/applicationsForm.js.
//
// Mounted at /guilds/:guildId AFTER the admin guard in v2Api.js, so req.guild is set, the caller manages
// this server and the state-changing calls have passed the CSRF check. Every call is staff-only: a
// submission holds personal answers.
import { accessRouter, checkAccessRoleGrants, seesInboxContent } from '../middleware/access.js';
import { config as appConfig } from '../../config.js';
import { actingUserId, currentUser } from '../middleware/auth.js';
import { platformActionLimit } from '../middleware/rateLimit.js';
import { checkRoleGrants } from '../middleware/roleGrants.js';
import { asyncHandler } from '../lib/asyncHandler.js';
import { assignableRoles } from '../lib/guildContext.js';
import { guildTextChannels } from '../lib/discord.js';
import { resolveProfiles } from '../lib/memberProfiles.js';
import { recordAudit } from '../../db/audit.js';
import { isModuleEnabled, setGuildModule } from '../../db/modules.js';
import {
  clearPanelMessage,
  deleteForm,
  deletePanel,
  exportSubmissions,
  formCount,
  getForm,
  getPanel,
  insertForm,
  insertPanel,
  listPanels,
  listSubmissions,
  panelCount,
  pendingCount,
  reorderForms,
  setPanelMessage,
  STATUSES,
  submissionsOfUser,
  updateForm,
  updatePanel,
} from '../../db/applications.js';
import {
  DEFAULT_RETENTION_DAYS,
  MAX_FORMS,
  PLACEHOLDERS,
  PANEL_DEFAULT_TEXT,
  applicationsConfig,
  buttonEmojiProblem,
  cancelFormSessions,
  chatThreadProblem,
  applicantChatWarning,
  decideSubmission,
  decisionGrantIds,
  deleteSubmissionWithPosts,
  getSubmission,
  loadForm,
  loadForms,
  normaliseApplicationsConfig,
  normaliseForm,
  pendingGrantIds,
  publishPanel,
  retryRoles,
  roleSetupProblem,
  unpublishPanel,
  withRoleNames,
} from '../../modules/applications.js';
import {
  DEFAULT_BUTTON_EMOJI,
  DEFAULT_MESSAGES,
  MAX_PANELS,
  SHORT_TEXT_MAX,
  displayAnswer,
  exportCsv,
  exportJson,
  formSetupProblem,
  normaliseButtonEmoji,
  normalisePanel,
} from '../../modules/lib/applicationsForm.js';
import { guildSupports } from '../../platform/platformOf.js';

const router = accessRouter('/guilds/:guildId', { mergeParams: true });

const actor = (req) => (currentUser(req)?.open ? 'Dashboard' : `${currentUser(req).name} (dashboard)`);
const PAGE = 25;

/**
 * The module's settings as the dashboard reads them. The panel keys of the first panel are added for the
 * clients from before 5.4 (which had one panel, kept with the settings).
 */
async function configView(key, panels) {
  const first = (panels ?? (await listPanels(key)))[0];
  return {
    ...(await applicationsConfig(key)),
    panelChannelId: first?.channelId ?? '',
    panelMessageId: first?.messageId ?? '',
    panelText: first?.description ?? '',
  };
}

/** A panel as the dashboard sees it. */
const panelView = (panel) => ({
  id: panel.id,
  title: panel.title,
  description: panel.description,
  channelId: panel.channelId,
  formIds: panel.formIds,
  allForms: panel.formIds.length === 0,
  published: Boolean(panel.messageId),
  messageChannelId: panel.messageChannelId,
});

/** A form as the dashboard sees it: the settings, its version and what is still missing. */
function formView(form, guild) {
  const settings = { ...form };
  for (const key of ['guildId', 'sortOrder', 'updatedAt']) delete settings[key];
  return {
    ...settings,
    version: form.updatedAt,
    problems: {
      setup: formSetupProblem(form),
      roles: roleSetupProblem(guild, form),
      emoji: buttonEmojiProblem(guild, form.buttonEmoji),
      chat: chatThreadProblem(guild, form),
      chatAccess: applicantChatWarning(guild, form),
    },
  };
}

/** Role labels of a form's role questions, filled in from the server's role names. */
const withNames = (form, guild) => ({ ...form, questions: withRoleNames(form.questions, guild) });

// The name of a person on a submission (applicant, decider, a history entry), or null when nobody by that id
// can be found any more; the page then shows the id. `people` comes from peopleOf().
const nameOf = (people, userId) => (userId ? (people.get(String(userId))?.name ?? null) : null);

/**
 * Display names for everyone the given submissions mention. The member cache only holds members Sylo has
 * seen since it started, so the others are looked up (see lib/memberProfiles.js).
 */
const peopleOf = (guild, subs) =>
  resolveProfiles(
    guild,
    subs.flatMap((s) => [s.userId, s.decidedBy, ...(s.history ?? []).map((h) => h.by)])
  );

const roleName = (guild, id) => guild.roles?.cache?.get?.(id)?.name ?? null;

/** A submission as the dashboard sees it. `full` adds the answers and the history. */
// `content: false` (View access) leaves out the decision's reason, which was sent to the applicant.
function submissionView(sub, guild, people, { full = false, content = true } = {}) {
  const base = {
    id: sub.id,
    formId: sub.formId,
    formName: sub.formName,
    userId: sub.userId,
    userName: nameOf(people, sub.userId),
    status: sub.status,
    source: sub.source,
    createdAt: sub.createdAt,
    decidedAt: sub.decidedAt,
    decidedBy: sub.decidedBy,
    decidedByName: nameOf(people, sub.decidedBy),
    reason: content ? sub.reason : null,
    dmNote: sub.dmNote,
    cleared: sub.cleared,
    hasPost: Boolean(sub.messageId),
    rolesPending: sub.rolesPending.map((p) => ({
      op: p.op,
      roleId: p.roleId,
      roleName: roleName(guild, p.roleId),
    })),
  };
  if (!full) return base;
  return {
    ...base,
    answers: sub.questions.map((q) => ({
      id: q.id,
      label: q.label,
      type: q.type,
      required: q.required,
      answer: displayAnswer(q, sub.answers?.[q.id]),
    })),
    history: sub.history.map((h) => ({
      at: h.at,
      by: h.by ?? null,
      byName: nameOf(people, h.by),
      action: h.action,
      note: h.note ?? '',
    })),
  };
}

/** The roles a form hands out (not takes away): what the acting person must be allowed to hand out. */
const grantedRoles = (form) => [
  form.pendingRoleId,
  ...form.acceptAddRoleIds,
  ...form.denyAddRoleIds,
  ...form.questions
    .filter((q) => q.type === 'role' && q.grant !== 'never')
    .flatMap((q) => q.options.map((o) => o.id)),
];

// --- settings and forms --------------------------------------------------------------------------------------------

router.get(
  '/modules/applications/config',
  asyncHandler(async (req, res) => {
    const key = req.guild.id;
    const forms = await loadForms(key);
    const panels = await listPanels(key);
    res.json({
      config: await configView(key, panels),
      forms: forms.map((f) => formView(withNames(f, req.guild), req.guild)),
      panels: panels.map(panelView),
      maxForms: MAX_FORMS,
      maxPanels: MAX_PANELS,
      shortTextMax: SHORT_TEXT_MAX,
      defaultMessages: DEFAULT_MESSAGES,
      defaultRetentionDays: DEFAULT_RETENTION_DAYS,
      defaultPanelText: PANEL_DEFAULT_TEXT,
      placeholders: PLACEHOLDERS,
      channels: guildTextChannels(req.guild),
      roles: assignableRoles(req.guild),
      pending: await pendingCount(key),
      webAddress: appConfig.dashboardUrl ? `${appConfig.dashboardUrl}/apply/${key}/<form>` : null,
      threads: guildSupports(req.guild, 'threads'),
      // The discussion thread with the applicant is a private thread: Discord only.
      privateThreads: guildSupports(req.guild, 'privateThreads'),
      // The panel is drawn as reactions here (Fluxer): only Unicode emojis, and "none" shows the default.
      panelReactions: !guildSupports(req.guild, 'components'),
      defaultButtonEmoji: DEFAULT_BUTTON_EMOJI,
    });
  })
);

// The module's own settings: the retention. A `panelText` (what clients from before 5.4 send with it) is the
// description of the first panel, which is made when there is none yet.
router.post(
  '/modules/applications/config',
  asyncHandler(async (req, res) => {
    const key = req.guild.id;
    const config = normaliseApplicationsConfig(req.body);
    await setGuildModule(key, 'applications', { config });
    if (typeof req.body?.panelText === 'string') {
      const description = normalisePanel({ description: req.body.panelText }).description;
      const first = (await listPanels(key))[0];
      if (first && first.description !== description) {
        await updatePanel(key, first.id, { ...first, description });
      } else if (!first && description) {
        await insertPanel({ guildId: key, title: '', description, channelId: '', formIds: [] });
      }
    }
    await recordAudit(key, {
      actor: actor(req),
      action: 'module:applications',
      detail: 'settings saved',
    });
    res.json({ config: await configView(key) });
  })
);

/**
 * Read a form body, refuse what cannot be saved, and answer with the normalised form. `prev` is the stored
 * form when one is edited.
 */
function readForm(req, res, prev = null) {
  const form = normaliseForm(req.body);
  if (!form.name) {
    res.status(400).json({ error: 'Give the form a name.' });
    return null;
  }
  // The discussion thread with the applicant needs private threads (Discord) and a channel for them.
  if (!guildSupports(req.guild, 'privateThreads')) form.applicantThread = false;
  // The staff thread is an ordinary thread under the post: Discord only as well.
  if (!guildSupports(req.guild, 'threads')) form.staffThread = false;
  if (form.applicantThread && !form.applicantThreadChannelId) {
    res.status(400).json({ error: 'Pick the channel for the discussion threads with the applicant.' });
    return null;
  }
  // A new or changed icon is checked as it was sent (the normaliser would quietly turn a wrong one into the
  // default). The icon a form already has is kept even when it can no longer be used (its emoji was deleted, or
  // lost its boost level): the form still saves, also from a client that cannot change the icon, the dashboard
  // shows the problem, and the panel shows the default icon meanwhile.
  const unchanged = prev && normaliseButtonEmoji(req.body?.buttonEmoji) === prev.buttonEmoji;
  const emojiProblem = unchanged ? null : buttonEmojiProblem(req.guild, req.body?.buttonEmoji);
  if (emojiProblem) {
    res.status(400).json({ error: `Panel button icon: ${emojiProblem}` });
    return null;
  }
  // A required choice or role question with no options could never be answered.
  const stuck = form.questions.find((q) => q.unanswerable);
  if (stuck) {
    res.status(400).json({ error: `The question "${stuck.label}" is required but has no options.` });
    return null;
  }
  if (form.enabled) {
    const problem = formSetupProblem(form);
    if (problem) {
      res.status(400).json({ error: `The form cannot be enabled yet: ${problem}` });
      return null;
    }
  }
  return withNames(form, req.guild);
}

router.post(
  '/applications/forms',
  asyncHandler(async (req, res) => {
    const key = req.guild.id;
    if ((await formCount(key)) >= MAX_FORMS) {
      return res.status(400).json({ error: `A server can have at most ${MAX_FORMS} forms.` });
    }
    const form = readForm(req, res);
    if (!form) return undefined;
    await checkRoleGrants(grantedRoles(form));
    const id = await insertForm({
      guildId: key,
      name: form.name,
      enabled: form.enabled,
      fillMode: form.fillMode,
      config: form,
    });
    await recordAudit(key, {
      actor: actor(req),
      action: 'module:applications',
      detail: `created the form ${form.name}`,
    });
    return res.json({ form: formView(await loadForm(key, id), req.guild) });
  })
);

router.post(
  '/applications/forms/reorder',
  asyncHandler(async (req, res) => {
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger);
    await reorderForms(req.guild.id, ids);
    res.json({ forms: (await loadForms(req.guild.id)).map((f) => formView(f, req.guild)) });
  })
);

router.post(
  '/applications/forms/:id',
  asyncHandler(async (req, res) => {
    const key = req.guild.id;
    const prev = await loadForm(key, req.params.id);
    if (!prev) return res.status(404).json({ error: 'No such form.' });
    const form = readForm(req, res, prev);
    if (!form) return undefined;
    // Only roles that are new in this save need the acting person's rights.
    const had = new Set(grantedRoles(prev));
    await checkRoleGrants(grantedRoles(form).filter((id) => id && !had.has(id)));
    await updateForm(key, prev.id, {
      name: form.name,
      enabled: form.enabled,
      fillMode: form.fillMode,
      config: form,
    });
    if (!form.enabled) cancelFormSessions(key, prev.id);
    await recordAudit(key, {
      actor: actor(req),
      action: 'module:applications',
      detail: `saved the form ${form.name}`,
    });
    return res.json({ form: formView(await loadForm(key, prev.id), req.guild) });
  })
);

router.post(
  '/applications/forms/:id/delete',
  asyncHandler(async (req, res) => {
    const key = req.guild.id;
    const form = await getForm(key, req.params.id);
    if (!form) return res.status(404).json({ error: 'No such form.' });
    await deleteForm(key, form.id);
    cancelFormSessions(key, form.id);
    await recordAudit(key, {
      actor: actor(req),
      action: 'module:applications',
      detail: `deleted the form ${form.name}`,
    });
    return res.json({ ok: true });
  })
);

// --- the panels -----------------------------------------------------------------------------------------------------------

/** Read a panel body. A panel that offers chosen forms must choose at least one. */
function readPanel(req, res) {
  const panel = normalisePanel(req.body);
  if (req.body?.allForms === false && panel.formIds.length === 0) {
    res.status(400).json({ error: 'Choose at least one form for this panel, or offer every open form.' });
    return null;
  }
  if (req.body?.allForms === true) panel.formIds = [];
  return panel;
}

const panelOr404 = async (req, res) => {
  const panel = await getPanel(req.guild.id, req.params.id);
  if (!panel) res.status(404).json({ error: 'No such panel.' });
  return panel;
};

const audit = (req, detail) =>
  recordAudit(req.guild.id, { actor: actor(req), action: 'module:applications', detail });

const panelName = (panel) => (panel.title ? `the panel ${panel.title}` : `panel #${panel.id}`);

router.post(
  '/applications/panels',
  asyncHandler(async (req, res) => {
    const key = req.guild.id;
    if ((await panelCount(key)) >= MAX_PANELS) {
      return res.status(400).json({ error: `A server can have at most ${MAX_PANELS} panels.` });
    }
    const panel = readPanel(req, res);
    if (!panel) return undefined;
    const id = await insertPanel({ guildId: key, ...panel });
    const saved = await getPanel(key, id);
    await audit(req, `created ${panelName(saved)}`);
    return res.json({ panel: panelView(saved) });
  })
);

router.post(
  '/applications/panels/:id',
  asyncHandler(async (req, res) => {
    const prev = await panelOr404(req, res);
    if (!prev) return undefined;
    const panel = readPanel(req, res);
    if (!panel) return undefined;
    await updatePanel(req.guild.id, prev.id, panel);
    const saved = await getPanel(req.guild.id, prev.id);
    await audit(req, `saved ${panelName(saved)}`);
    return res.json({ panel: panelView(saved) });
  })
);

/** The answer when a panel is published while the module is off: its buttons would do nothing ("module is off"). */
const MODULE_OFF = 'Turn the Applications module on first: with it off, the buttons on the panel do nothing.';

// Publish (or republish) one panel. A body with the panel's settings saves them first, so what is on the
// page is what is published.
router.post(
  '/applications/panels/:id/publish',
  platformActionLimit,
  asyncHandler(async (req, res) => {
    const key = req.guild.id;
    const prev = await panelOr404(req, res);
    if (!prev) return undefined;
    if (!(await isModuleEnabled(key, 'applications'))) return res.status(400).json({ error: MODULE_OFF });
    let panel = prev;
    if (req.body && Object.keys(req.body).length) {
      const next = readPanel(req, res);
      if (!next) return undefined;
      await updatePanel(key, prev.id, next);
      panel = await getPanel(key, prev.id);
    }
    const result = await publishPanel(
      req.guild,
      { channelId: panel.channelId, title: panel.title, text: panel.description, formIds: panel.formIds },
      prev
    );
    if (!result.ok) return res.status(400).json({ error: result.error });
    await setPanelMessage(key, panel.id, result.channelId, result.messageId);
    await audit(req, `published ${panelName(panel)}`);
    return res.json({
      panel: panelView(await getPanel(key, panel.id)),
      ...(result.warning && { warning: result.warning }),
    });
  })
);

router.post(
  '/applications/panels/:id/unpublish',
  platformActionLimit,
  asyncHandler(async (req, res) => {
    const panel = await panelOr404(req, res);
    if (!panel) return undefined;
    const removed = await unpublishPanel(req.guild, panel);
    if (!removed.ok) return res.status(502).json({ error: removed.error });
    if (panel.messageId) await clearPanelMessage(req.guild.id, panel.id, panel.messageId);
    await audit(req, `removed the message of ${panelName(panel)}`);
    return res.json({ panel: panelView(await getPanel(req.guild.id, panel.id)) });
  })
);

// Delete a panel: its message first. While the message cannot be deleted the panel stays, so its id is
// still known and the message can be removed later.
router.post(
  '/applications/panels/:id/delete',
  platformActionLimit,
  asyncHandler(async (req, res) => {
    const panel = await panelOr404(req, res);
    if (!panel) return undefined;
    const removed = await unpublishPanel(req.guild, panel);
    if (!removed.ok) return res.status(502).json({ error: removed.error });
    await deletePanel(req.guild.id, panel.id);
    await audit(req, `deleted ${panelName(panel)}`);
    return res.json({ ok: true });
  })
);

// The routes of clients from before 5.4 (one panel per server): they act on the first panel, which publishing
// makes when there is none, and answer with the settings as those clients read them.
router.post(
  '/applications/panel/publish',
  platformActionLimit,
  asyncHandler(async (req, res) => {
    const key = req.guild.id;
    if (!(await isModuleEnabled(key, 'applications'))) return res.status(400).json({ error: MODULE_OFF });
    let first = (await listPanels(key))[0];
    const made = !first;
    if (made) {
      const id = await insertPanel({ guildId: key, title: '', description: '', channelId: '', formIds: [] });
      first = await getPanel(key, id);
    }
    const channelId = /^\d{17,20}$/.test(req.body?.channelId ?? '') ? req.body.channelId : first.channelId;
    const description =
      typeof req.body?.text === 'string'
        ? normalisePanel({ description: req.body.text }).description
        : first.description;
    const result = await publishPanel(
      req.guild,
      { channelId, title: first.title, text: description, formIds: first.formIds },
      first
    );
    if (!result.ok) {
      if (made) await deletePanel(key, first.id); // nothing was published: no panel is left behind
      return res.status(400).json({ error: result.error });
    }
    // Saved only now that it is published, as before 5.4 (a publish that fails changes nothing).
    await updatePanel(key, first.id, { ...first, channelId: result.channelId, description });
    await setPanelMessage(key, first.id, result.channelId, result.messageId);
    await audit(req, 'published the panel');
    return res.json({ config: await configView(key), ...(result.warning && { warning: result.warning }) });
  })
);

router.post(
  '/applications/panel/unpublish',
  platformActionLimit,
  asyncHandler(async (req, res) => {
    const key = req.guild.id;
    const first = (await listPanels(key))[0];
    if (first?.messageId) {
      const removed = await unpublishPanel(req.guild, first);
      if (!removed.ok) return res.status(502).json({ error: removed.error });
      await clearPanelMessage(key, first.id, first.messageId);
    }
    // Before 5.4 removing the panel forgot its channel too; those clients read an empty panelChannelId.
    if (first?.channelId) await updatePanel(key, first.id, { ...first, channelId: '' });
    await audit(req, 'removed the panel');
    return res.json({ config: await configView(key) });
  })
);

// --- submissions -----------------------------------------------------------------------------------------------------------

router.get(
  '/applications/submissions',
  asyncHandler(async (req, res) => {
    const status = STATUSES.includes(req.query.status) ? req.query.status : undefined;
    const formId = /^\d{1,15}$/.test(String(req.query.formId ?? '')) ? Number(req.query.formId) : undefined;
    const userId = /^\d{17,20}$/.test(String(req.query.userId ?? '')) ? String(req.query.userId) : undefined;
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const { rows, total } = await listSubmissions({
      guildId: req.guild.id,
      formId,
      status,
      userId,
      limit: PAGE,
      offset: (page - 1) * PAGE,
    });
    const content = seesInboxContent(req);
    const people = await peopleOf(req.guild, rows);
    res.json({
      submissions: rows.map((s) => submissionView(s, req.guild, people, { content })),
      contentHidden: !content,
      total,
      page,
      pageSize: PAGE,
    });
  })
);

router.get(
  '/applications/submissions/:id',
  asyncHandler(async (req, res) => {
    const sub = await getSubmission(req.guild.id, req.params.id);
    if (!sub) return res.status(404).json({ error: 'No such application.' });
    return res.json({
      submission: submissionView(sub, req.guild, await peopleOf(req.guild, [sub]), { full: true }),
    });
  })
);

router.post(
  '/applications/submissions/:id/decide',
  platformActionLimit,
  asyncHandler(async (req, res) => {
    const action = req.body?.action === 'accept' ? 'accept' : req.body?.action === 'deny' ? 'deny' : null;
    if (!action) return res.status(400).json({ error: 'Choose accept or deny.' });
    const id = Number(req.params.id);
    const pending = await getSubmission(req.guild.id, id);
    if (!pending) return res.status(404).json({ error: `There is no application #${id} in this server.` });
    // Nobody decides on their own application, at any level.
    const by = actingUserId(req, req.guild.id, null);
    if (by && pending.userId === by) {
      return res.status(403).json({ error: "You can't decide on your own application." });
    }
    // Before the decision is claimed: the person deciding must be able to hand out every role it gives,
    // as when saving the form (roleGrants.js), and no role that gives more dashboard access than their own.
    if (pending.status === 'pending') {
      const grants = decisionGrantIds(await loadForm(req.guild.id, pending.formId), pending, action);
      await checkRoleGrants(grants);
      await checkAccessRoleGrants(req, grants);
    }
    const result = await decideSubmission({
      guild: req.guild,
      id,
      action,
      reason: req.body?.reason,
      by,
      actor: { dashboard: true },
    });
    if (!result.ok) return res.status(result.code === 'missing' ? 404 : 409).json({ error: result.error });
    await recordAudit(req.guild.id, {
      actor: actor(req),
      action: 'module:applications',
      detail: `${result.status} application #${id}`,
    });
    const sub = await getSubmission(req.guild.id, id);
    return res.json({
      ok: true,
      warnings: result.warnings,
      dm: result.dm,
      submission: submissionView(sub, req.guild, await peopleOf(req.guild, [sub]), { full: true }),
    });
  })
);

router.post(
  '/applications/submissions/:id/retry-roles',
  platformActionLimit,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const pending = await getSubmission(req.guild.id, id);
    if (!pending) return res.status(404).json({ error: 'No such application.' });
    // The same rule as deciding: only roles this person could hand out themselves.
    const by = actingUserId(req, req.guild.id, null);
    if (by && pending.userId === by) {
      return res.status(403).json({ error: "You can't change the roles of your own application." });
    }
    await checkRoleGrants(pendingGrantIds(pending));
    await checkAccessRoleGrants(req, pendingGrantIds(pending));
    const result = await retryRoles({ guild: req.guild, id });
    if (!result.ok) return res.status(404).json({ error: result.error });
    const sub = await getSubmission(req.guild.id, id);
    return res.json({
      ...result,
      submission: submissionView(sub, req.guild, await peopleOf(req.guild, [sub]), { full: true }),
    });
  })
);

router.post(
  '/applications/submissions/:id/delete',
  platformActionLimit,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const result = await deleteSubmissionWithPosts(req.guild, id);
    if (!result.ok)
      return res.status(result.error === 'No such application.' ? 404 : 502).json({ error: result.error });
    await recordAudit(req.guild.id, {
      actor: actor(req),
      action: 'module:applications',
      detail: `deleted application #${id}`,
    });
    return res.json({ ok: true });
  })
);

// One member's applications, newest first (their answers are in the detail of each).
router.get(
  '/applications/members/:userId',
  asyncHandler(async (req, res) => {
    if (!/^\d{17,20}$/.test(req.params.userId)) return res.status(400).json({ error: 'Not a member id.' });
    const rows = await submissionsOfUser(req.guild.id, req.params.userId, 100);
    // Only someone with an application in this server is looked up. The id in the URL is typed by the caller, so
    // for anyone else only a member of this server (the cache) is named, never an arbitrary account.
    const people = await peopleOf(req.guild, rows);
    const cached = req.guild.members?.cache?.get?.(req.params.userId);
    return res.json({
      userId: req.params.userId,
      userName: rows.length
        ? nameOf(people, req.params.userId)
        : (cached?.displayName ?? cached?.user?.username ?? null),
      submissions: rows.map((s) => submissionView(s, req.guild, people, { content: seesInboxContent(req) })),
      contentHidden: !seesInboxContent(req),
    });
  })
);

// --- export --------------------------------------------------------------------------------------------------------------------

// A download of the answers of one form (optionally one status) as CSV or JSON. The answers are personal
// data: it is staff-only (the guard above) and every download is logged (who, which form, how many rows),
// never the content.
router.get(
  '/applications/export',
  asyncHandler(async (req, res) => {
    const form = await getForm(req.guild.id, req.query.formId);
    if (!form) return res.status(404).json({ error: 'No such form.' });
    const status = STATUSES.includes(req.query.status) ? req.query.status : undefined;
    const format = req.query.format === 'json' ? 'json' : 'csv';
    const rows = await exportSubmissions({ guildId: req.guild.id, formId: form.id, status });
    await recordAudit(req.guild.id, {
      actor: actor(req),
      action: 'applications:export',
      detail: `exported ${rows.length} answer set${rows.length === 1 ? '' : 's'} of form #${form.id}${status ? ` (${status})` : ''} as ${format.toUpperCase()}`,
    });
    const body = format === 'json' ? exportJson(rows) : exportCsv(rows);
    res.set({
      'Content-Type': format === 'json' ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="applications-form-${form.id}${status ? `-${status}` : ''}.${format}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    return res.send(format === 'json' ? body : `${String.fromCharCode(0xfeff)}${body}`);
  })
);

export default router;
