// Thin fetch wrapper for /api/v2/*. Same-origin, so the cookie session from the
// Discord/Fluxer login is sent automatically — no separate API auth. The access checks answer /api/ requests with JSON (401 when signed
// out); a redirect or non-JSON answer is still handled, for safety.
export class ApiError extends Error {
  constructor(message, { status, notAuthenticated = false, body } = {}) {
    super(message);
    this.status = status;
    this.notAuthenticated = notAuthenticated;
    // What a refusal carries besides its message (the web form: per-question messages, a fresh view).
    this.reason = body?.reason;
    this.errors = body?.errors;
    this.view = body?.view;
    // An access-level refusal (src/web/middleware/access.js): the level the request needed.
    this.required = body?.required;
    // A refusal the page can act on (the settings changed since an audit entry: confirm to undo anyway).
    this.code = body?.code;
    this.laterChanges = body?.laterChanges;
    // What a mirror resume asks to confirm: the deletions that wait (src/web/routes/v2Mirror.js).
    this.deletes = body?.deletes;
    this.deleteCount = body?.deleteCount;
    this.token = body?.token;
    // Two staff at once (src/web/routes/v2Staff.js): the messages that came in while a reply was written (409), and
    // who has the ticket now when an assignment lost (409).
    this.messages = body?.messages;
    this.current = body?.current;
  }
}

/**
 * A server id for an API path. The id comes from the page URL, so a crafted link must not be
 * able to steer the dashboard's requests to another API path ("../account/…").
 */
function gid(guildId) {
  const id = String(guildId ?? '');
  if (!/^(fluxer:)?\d{17,20}$/.test(id)) throw new ApiError('Unknown server', { status: 400 });
  return encodeURIComponent(id);
}

let csrfTokenPromise = null;

/** The session's CSRF token, fetched once. `fresh: true` re-fetches it (a sign-in in another tab rotates it). */
export async function getCsrfToken({ fresh = false } = {}) {
  if (fresh) csrfTokenPromise = null;
  if (!csrfTokenPromise) {
    csrfTokenPromise = fetch('/api/v2/csrf', { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : { token: null }))
      .then((d) => d.token);
    // A failed fetch or a missing token must not stick for the life of the page.
    csrfTokenPromise.then(
      (token) => {
        if (!token) csrfTokenPromise = null;
      },
      () => {
        csrfTokenPromise = null;
      }
    );
  }
  return csrfTokenPromise;
}

export async function apiFetch(path, options = {}, retried = false) {
  const headers = { ...options.headers };
  const writing = options.method && options.method !== 'GET';
  if (writing) {
    const token = await getCsrfToken().catch(() => null);
    if (token) headers['x-csrf-token'] = token;
  }
  const res = await fetch(path, { ...options, headers, credentials: 'same-origin' });

  if (res.redirected && /\/auth\/(login|discord\/login|fluxer\/login)/.test(res.url)) {
    throw new ApiError('Not signed in', { status: 401, notAuthenticated: true });
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new ApiError(`Unexpected response (HTTP ${res.status})`, { status: res.status });
  }

  const data = await res.json();
  // The session's CSRF token changed (signed in again in another tab): fetch it again, once.
  if (writing && !retried && res.status === 403 && /CSRF/.test(data?.error ?? '')) {
    csrfTokenPromise = null;
    return apiFetch(path, options, true);
  }
  if (!res.ok) {
    throw new ApiError(data?.error || `Request failed (HTTP ${res.status})`, {
      status: res.status,
      notAuthenticated: res.status === 401,
      body: data,
    });
  }
  return data;
}

const postJson = (path, body) =>
  apiFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

export const getGuilds = () => apiFetch('/api/v2/guilds').then((d) => d.guilds);
// Look again for servers the bot joined since sign-in (the server switcher's "Refresh server list").
export const refreshGuildList = () => postJson('/api/v2/account/refresh-guilds', {});
export const getOverview = (guildId) => apiFetch(`/api/v2/guilds/${gid(guildId)}/overview`);
// The permission and role-hierarchy health check; `refresh` asks the server to look again now.
export const getGuildHealth = (guildId, { refresh = false } = {}) =>
  apiFetch(`/api/v2/guilds/${gid(guildId)}/health${refresh ? '?refresh=1' : ''}`);
export const setModuleEnabled = (guildId, moduleId, enabled) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/${moduleId}`, { enabled });
export const setModulesEnabledBulk = (guildId, ids, enabled) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/bulk`, { ids, enabled });
// The names of members by id, for the mentions already saved in a text.
export const getMemberNames = (guildId, ids) =>
  apiFetch(`/api/v2/guilds/${gid(guildId)}/members/names?ids=${ids.map(encodeURIComponent).join(',')}`);
// Members of the server by name (the ones Sylo has cached), for the @ suggestions in message fields.
export const searchMembers = (guildId, q) =>
  apiFetch(`/api/v2/guilds/${gid(guildId)}/members/search?q=${encodeURIComponent(q)}`);
// Inbox items of the server by number ("ticket 12", "#5"), for the command palette.
export const searchInbox = (guildId, q) =>
  apiFetch(`/api/v2/guilds/${gid(guildId)}/search/inbox?q=${encodeURIComponent(q)}`);
export const getPlatformInfo = (guildId) => apiFetch(`/api/v2/guilds/${gid(guildId)}/platform`);

// The setting limits of every module (see components/useModuleLimits.js).
export const getModuleLimits = () => apiFetch('/api/v2/modules/limits');

// Generic per-module config load/save — every module's V2 form (web-v2/src/
// moduleForms/) uses these same two calls, one dedicated backend route per
// module (see v2Api.js's "Per-module config" section) behind them.
export const getModuleConfig = (guildId, moduleId) =>
  apiFetch(`/api/v2/guilds/${gid(guildId)}/modules/${moduleId}/config`);
// The welcome image preview is a PNG, used as an <img src>. `v` busts the browser's 60 s cache.
export const welcomeCardPreviewUrl = (guildId, v = Date.now()) =>
  `/api/v2/guilds/${gid(guildId)}/modules/welcome/card-preview?v=${v}`;
export const saveModuleConfig = (guildId, moduleId, body) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/${moduleId}/config`, body);
export const setCountingCount = (guildId, current) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/counting/count`, { current });
export const resetCountingCount = (guildId) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/counting/count`, { reset: true });
export const releaseCountingPenalty = (guildId, userId) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/counting/penalty/release`, { userId });
export const endGiveaway = (guildId, id) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/giveaways/${id}/end`, {});
export const cancelGiveaway = (guildId, id) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/giveaways/${id}/cancel`, {});
export const rerollGiveaway = (guildId, id, count) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/giveaways/${id}/reroll`, { count });
export const createEvent = (guildId, body) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/events/events`, body);
export const updateEvent = (guildId, id, body) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/events/events/${id}`, body);
export const cancelEvent = (guildId, id) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/events/events/${id}/cancel`, {});
export const getSuggestions = (guildId, { status = 'all', sort = 'new' } = {}) =>
  apiFetch(
    `/api/v2/guilds/${gid(guildId)}/modules/suggestions/list?status=${encodeURIComponent(status)}&sort=${encodeURIComponent(sort)}`
  );
export const decideSuggestion = (guildId, number, action, reason) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/suggestions/${number}/decision`, { action, reason });
export const deleteSuggestion = (guildId, number) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/suggestions/${number}/delete`, {});
export const moveSuggestionBack = (guildId, number) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/suggestions/${number}/move-back`, {});
// Moves one batch (oldest first) after suggestion number `after` and answers
// { moved, remaining, failed, next, error? }; ask again with after = next while remaining > 0.
export const moveAllSuggestionsBack = (guildId, after = 0) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/suggestions/move-all-back`, { after });
// Bridge: the links of a server and what the page needs (GET), then the calls that change them. Every
// answer to a change carries the fresh `overview`.
export const getBridge = (guildId) => apiFetch(`/api/v2/guilds/${gid(guildId)}/modules/bridge/config`);
export const requestBridgeLink = (guildId, body) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/bridge/request`, body);
export const cancelBridgeRequest = (guildId, id) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/bridge/requests/${Number(id)}/cancel`, {});
export const acceptBridgeLink = (guildId, body) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/bridge/accept`, body);
export const setBridgeOptions = (guildId, id, options) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/bridge/links/${Number(id)}/options`, { options });
export const bridgeLinkAction = (guildId, id, action) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/bridge/links/${Number(id)}/${action}`, {});
export const getQuotes = (guildId, { q = '' } = {}) =>
  apiFetch(`/api/v2/guilds/${gid(guildId)}/modules/quote-board/list?q=${encodeURIComponent(q)}`);
export const deleteQuote = (guildId, number) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/quote-board/${number}/delete`, {});
export const publishIntroPrompt = (guildId, body) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/introductions/prompt/publish`, body);
// Live role: Sylo creates the role itself (a plain role just below its own); the answer is the settings page data.
export const createLiveRole = (guildId) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/live-role/create-role`, {});
export const unpublishIntroPrompt = (guildId) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/introductions/prompt/unpublish`, {});
export const getTempRoles = (guildId, { q = '', roleId = '' } = {}) =>
  apiFetch(
    `/api/v2/guilds/${gid(guildId)}/modules/temp-roles/list?q=${encodeURIComponent(q)}&roleId=${encodeURIComponent(roleId)}`
  );
export const searchTempRoleMembers = (guildId, q) =>
  apiFetch(`/api/v2/guilds/${gid(guildId)}/modules/temp-roles/members?q=${encodeURIComponent(q)}`);
export const addTempRole = (guildId, body) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/temp-roles/add`, body);
export const removeTempRole = (guildId, body) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/temp-roles/remove`, body);
export const getEconomyMembers = (guildId, { q = '', sort = 'total', dir = 'desc', page = 1 } = {}) =>
  apiFetch(
    `/api/v2/guilds/${gid(guildId)}/modules/economy/members?q=${encodeURIComponent(q)}&sort=${encodeURIComponent(sort)}&dir=${encodeURIComponent(dir)}&page=${Number(page) || 1}`
  );
export const getEconomyMember = (guildId, userId) =>
  apiFetch(`/api/v2/guilds/${gid(guildId)}/modules/economy/members/${encodeURIComponent(userId)}`);
// action: add | remove | set | reset-user (the same four as /eco); resolves to the member's new state.
export const adjustEconomyMember = (guildId, userId, body) =>
  postJson(
    `/api/v2/guilds/${gid(guildId)}/modules/economy/members/${encodeURIComponent(userId)}/adjust`,
    body
  );
// The shop, staff side: items, a member's inventory, the activity log.
const shopBase = (guildId) => `/api/v2/guilds/${gid(guildId)}/modules/economy`;
export const getShopItems = (guildId) => apiFetch(`${shopBase(guildId)}/shop/items`);
export const createShopItem = (guildId, body) => postJson(`${shopBase(guildId)}/shop/items`, body);
export const updateShopItem = (guildId, id, body) => postJson(`${shopBase(guildId)}/shop/items/${id}`, body);
export const setShopItemEnabled = (guildId, id, enabled) =>
  postJson(`${shopBase(guildId)}/shop/items/${id}/enabled`, { enabled });
export const reorderShopItems = (guildId, ids) => postJson(`${shopBase(guildId)}/shop/items/order`, { ids });
// The picture of a collectible: a multipart upload (the field "file"; the browser sets the content type).
export const uploadShopItemImage = (guildId, id, file) => {
  const body = new FormData();
  body.append('file', file);
  return apiFetch(`${shopBase(guildId)}/shop/items/${id}/image`, { method: 'POST', body });
};
export const deleteShopItemImage = (guildId, id) =>
  postJson(`${shopBase(guildId)}/shop/items/${id}/image/delete`, {});
export const deleteShopItem = (guildId, id) => postJson(`${shopBase(guildId)}/shop/items/${id}/delete`, {});
export const grantShopItem = (guildId, userId, body) =>
  postJson(`${shopBase(guildId)}/members/${encodeURIComponent(userId)}/inventory/grant`, body);
// action: revoke | refund | fulfil (body: { reason } or { note, fulfilled })
export const actOnInventoryRow = (guildId, userId, rowId, action, body = {}) =>
  postJson(`${shopBase(guildId)}/members/${encodeURIComponent(userId)}/inventory/${rowId}/${action}`, body);
export const getShopActivity = (guildId, { userId = '', itemId = '', page = 1 } = {}) =>
  apiFetch(
    `${shopBase(guildId)}/shop/activity?userId=${encodeURIComponent(userId)}&itemId=${encodeURIComponent(itemId)}&page=${Number(page) || 1}`
  );
// The server's own look on its public pages (Server settings → Public pages): the accent colour, the
// background, the uploaded picture (a multipart upload, the field "file") and the invite-background check.
const lookBase = (guildId) => `/api/v2/guilds/${gid(guildId)}/public-page-look`;
export const getPublicLook = (guildId) => apiFetch(lookBase(guildId));
export const savePublicLook = (guildId, body) => postJson(lookBase(guildId), body);
export const uploadPublicLookImage = (guildId, file) => {
  const body = new FormData();
  body.append('file', file);
  return apiFetch(`${lookBase(guildId)}/image`, { method: 'POST', body });
};
export const deletePublicLookImage = (guildId) => postJson(`${lookBase(guildId)}/image/delete`, {});
export const refreshPublicLookSplash = (guildId) => postJson(`${lookBase(guildId)}/splash/refresh`, {});
// The member-facing web shop (/v2/shop/<server>).
export const getWebShop = (guildId) => apiFetch(`/api/v2/shop/${gid(guildId)}`);
export const buyWebShopItem = (guildId, itemId, price, version) =>
  postJson(`/api/v2/shop/${gid(guildId)}/buy`, { itemId, price, version });
// Applications, staff side: forms, the panel, submissions, a member's history, the export.
const appsBase = (guildId) => `/api/v2/guilds/${gid(guildId)}/applications`;
export const saveApplicationForm = (guildId, id, body) =>
  postJson(id ? `${appsBase(guildId)}/forms/${id}` : `${appsBase(guildId)}/forms`, body);
export const deleteApplicationForm = (guildId, id) => postJson(`${appsBase(guildId)}/forms/${id}/delete`, {});
export const reorderApplicationForms = (guildId, ids) =>
  postJson(`${appsBase(guildId)}/forms/reorder`, { ids });
// The panels (5.4: several per server). Publishing with a body saves those settings first.
export const saveApplicationsPanel = (guildId, id, body) =>
  postJson(id ? `${appsBase(guildId)}/panels/${id}` : `${appsBase(guildId)}/panels`, body);
export const publishApplicationsPanel = (guildId, id, body) =>
  postJson(`${appsBase(guildId)}/panels/${id}/publish`, body);
export const unpublishApplicationsPanel = (guildId, id) =>
  postJson(`${appsBase(guildId)}/panels/${id}/unpublish`, {});
export const deleteApplicationsPanel = (guildId, id) =>
  postJson(`${appsBase(guildId)}/panels/${id}/delete`, {});
export const getApplicationSubmissions = (
  guildId,
  { formId = '', status = '', userId = '', page = 1 } = {}
) =>
  apiFetch(
    `${appsBase(guildId)}/submissions?formId=${encodeURIComponent(formId)}&status=${encodeURIComponent(status)}&userId=${encodeURIComponent(userId)}&page=${Number(page) || 1}`
  );
export const getApplicationSubmission = (guildId, id) => apiFetch(`${appsBase(guildId)}/submissions/${id}`);
export const decideApplication = (guildId, id, action, reason) =>
  postJson(`${appsBase(guildId)}/submissions/${id}/decide`, { action, reason });
export const retryApplicationRoles = (guildId, id) =>
  postJson(`${appsBase(guildId)}/submissions/${id}/retry-roles`, {});
export const deleteApplicationSubmission = (guildId, id) =>
  postJson(`${appsBase(guildId)}/submissions/${id}/delete`, {});
export const getApplicantHistory = (guildId, userId) =>
  apiFetch(`${appsBase(guildId)}/members/${encodeURIComponent(userId)}`);
// A download link (the browser sends the session cookie): answers of one form, optionally one status.
export const applicationsExportUrl = (guildId, { formId, status = '', format = 'csv' }) =>
  `${appsBase(guildId)}/export?formId=${encodeURIComponent(formId)}&status=${encodeURIComponent(status)}&format=${encodeURIComponent(format)}`;
// The member-facing web form (/v2/apply/<server>/<form>).
const applyBase = (guildId, formId) => `/api/v2/apply/${gid(guildId)}/${Number(formId) || 0}`;
export const getWebApply = (guildId, formId) => apiFetch(applyBase(guildId, formId));
export const submitWebApply = (guildId, formId, answers, version) =>
  postJson(`${applyBase(guildId, formId)}/submit`, { answers, version });
export const withdrawWebApply = (guildId, formId) => postJson(`${applyBase(guildId, formId)}/withdraw`, {});
// The member-facing web tickets (/v2/support/<token>): the token is the server's secret address, not a server id.
/** A support token for an API path: 32 hex characters, nothing else, so a crafted link cannot steer a request elsewhere. */
function supportToken(token) {
  const t = String(token ?? '');
  if (!/^[0-9a-f]{32}$/.test(t)) throw new ApiError('Unknown support link', { status: 404 });
  return t;
}
/** A ticket id for an API path: a whole number of at most 10 digits. */
function ticketId(id) {
  const n = String(id ?? '');
  if (!/^\d{1,10}$/.test(n)) throw new ApiError('Unknown conversation', { status: 404 });
  return n;
}
const supportBase = (token) => `/api/v2/support/${supportToken(token)}`;
/** The text of a message, and the one picture of it when there is one (multipart, as the server reads it). */
function supportBody({ content = '', file = null, ...rest }) {
  if (!file)
    return { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content, ...rest }) };
  const form = new FormData();
  for (const [k, v] of Object.entries(rest)) form.append(k, String(v));
  form.append('content', content);
  form.append('file', file, file.name || 'image');
  return { body: form };
}
// Async on purpose: a bad token or id is a rejected promise, never a throw inside a React effect.
export const getSupport = async (token) => apiFetch(supportBase(token));
export const startSupportTicket = async (token, { categoryId, content, file }) =>
  // The topic is also in the address, so the server can refuse a request that cannot start a ticket before it reads a picture.
  apiFetch(`${supportBase(token)}/tickets?categoryId=${encodeURIComponent(String(categoryId ?? ''))}`, {
    method: 'POST',
    ...supportBody({ categoryId, content, file }),
  });
export const getSupportTicket = async (token, id) =>
  apiFetch(`${supportBase(token)}/tickets/${ticketId(id)}`);
export const getSupportMessages = async (token, id, after = 0) =>
  apiFetch(`${supportBase(token)}/tickets/${ticketId(id)}/messages?after=${Number(after) || 0}`);
export const sendSupportMessage = async (token, id, { content, file }) =>
  apiFetch(`${supportBase(token)}/tickets/${ticketId(id)}/messages`, {
    method: 'POST',
    ...supportBody({ content, file }),
  });
export const sendSupportTyping = async (token, id) =>
  postJson(`${supportBase(token)}/tickets/${ticketId(id)}/typing`, {});
/** Where the live stream of the member page is (read by supportStream.js). */
export const supportStreamUrl = (token) => `${supportBase(token)}/stream`;
export const resetEconomy = (guildId, confirm) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/economy/reset`, { confirm });
export const setInviteBonus = (guildId, userId, bonus) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/invite-tracker/bonus`, { userId, bonus });

export const getComposedMessages = (guildId) => apiFetch(`/api/v2/guilds/${gid(guildId)}/messages`);
export const getComposedMessage = (guildId, id) => apiFetch(`/api/v2/guilds/${gid(guildId)}/messages/${id}`);
export const saveComposedMessage = (guildId, id, body) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/messages/${id}`, body);
export const unpublishComposedMessage = (guildId, id) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/messages/${id}/unpublish`, {});
export const deleteComposedMessage = (guildId, id) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/messages/${id}/delete`, {});

export const getInsights = (guildId, range) =>
  apiFetch(`/api/v2/guilds/${gid(guildId)}/insights?range=${range}`);
export const refreshInsights = (guildId) => postJson(`/api/v2/guilds/${gid(guildId)}/insights/refresh`, {});

export const getLeaderboard = (guildId, period) =>
  apiFetch(`/api/v2/guilds/${gid(guildId)}/leaderboard?period=${period}`);
export const setLeaderboardPublic = (guildId, publicLeaderboard) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/leaderboard/public`, { publicLeaderboard });
export const setLeaderboardVanity = (guildId, slug) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/leaderboard/vanity`, { slug });

export const getGuildSettings = (guildId) => apiFetch(`/api/v2/guilds/${gid(guildId)}/settings`);
export const saveGuildSettings = (guildId, body) => postJson(`/api/v2/guilds/${gid(guildId)}/settings`, body);
// Dashboard access: the signed-in person's level in the server, and the roles for each level.
export const getGuildAccess = (guildId) => apiFetch(`/api/v2/guilds/${gid(guildId)}/access`);
export const saveGuildAccess = (guildId, body) => postJson(`/api/v2/guilds/${gid(guildId)}/access`, body);

export const getPersonalizer = () => apiFetch('/api/v2/personalizer');
export const getPersonalizerPresence = () => apiFetch('/api/v2/personalizer/presence');
export const savePersonalizerIdentity = (body) => postJson('/api/v2/personalizer/identity', body);
export const savePersonalizerPresence = (body) => postJson('/api/v2/personalizer/presence', body);

// Readable by anyone signed in; saving/clearing is owner-only (enforced server-side).
export const getAnnouncement = () => apiFetch('/api/v2/announcement');
export const savePersonalizerAnnouncement = (body) => postJson('/api/v2/personalizer/announcement', body);
export const clearPersonalizerAnnouncement = () => postJson('/api/v2/personalizer/announcement/clear', {});

export const getHealth = () => apiFetch('/api/v2/health');
export const getStats = () => apiFetch('/api/v2/stats');
// The operators' update notice (GET /api/v2/update): a newer Sylo release, and what Wise Wren sees when it is set up.
export const getUpdate = ({ refresh = false } = {}) =>
  apiFetch(`/api/v2/update${refresh ? '?refresh=1' : ''}`);
export const approveUpdate = () => postJson('/api/v2/update/wren/approve', {});
export const getUpdateRun = (id) => apiFetch(`/api/v2/update/wren/runs/${encodeURIComponent(id)}`);
// A snapshot download is a plain link (the browser saves the file), not a fetch.
export const backupDownloadUrl = (name) => `/api/v2/health/backups/${encodeURIComponent(name)}`;
export const sendDevLogTest = () => postJson('/api/v2/health/dev-log-test', {});
export const sendDevLogErrorTest = () => postJson('/api/v2/health/dev-log-error-test', {});
export const createBackup = () => postJson('/api/v2/health/backups', {});
export const deleteBackup = (name) =>
  postJson(`/api/v2/health/backups/${encodeURIComponent(name)}/delete`, {});
// `acknowledgeSql`: the person was told that an uploaded Postgres dump runs its SQL with the rights
// of the database role (the server requires it for those). `confirm` names the snapshot.
export const restoreBackup = (name, { acknowledgeSql = false } = {}) =>
  postJson(`/api/v2/health/backups/${encodeURIComponent(name)}/restore`, {
    confirm: name,
    ...(acknowledgeSql ? { acknowledgeSql: true } : {}),
  });
export const importBackup = (file) =>
  apiFetch('/api/v2/health/backups/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
  });

// Read without signing in: the public pages (command list, roadmap) use these, so a visitor
// without a session never calls an endpoint that answers 401. The roadmap view carries the
// signed-in person's own votes when there is a session.
export const getPublicSession = () => apiFetch('/api/v2/public/session');
export const getPublicCommands = () => apiFetch('/api/v2/public/commands');
export const getRoadmap = () => apiFetch('/api/v2/public/roadmap');
export const voteRoadmapPost = (id) => postJson(`/api/v2/roadmap/${id}/vote`, {});
export const suggestRoadmapPost = (title, description) =>
  postJson('/api/v2/roadmap/suggest', { title, description });
export const getRoadmapAdmin = () => apiFetch('/api/v2/roadmap/admin');
export const createRoadmapPost = (title, description) =>
  postJson('/api/v2/roadmap/admin', { title, description });
export const approveRoadmapPost = (id) => postJson(`/api/v2/roadmap/admin/${id}/approve`, {});
export const rejectRoadmapPost = (id) => postJson(`/api/v2/roadmap/admin/${id}/reject`, {});
export const setRoadmapPostStatus = (id, status) =>
  postJson(`/api/v2/roadmap/admin/${id}/status`, { status });
export const editRoadmapPost = (id, title, description) =>
  postJson(`/api/v2/roadmap/admin/${id}/edit`, { title, description });
export const deleteRoadmapPost = (id) => postJson(`/api/v2/roadmap/admin/${id}/delete`, {});

export const getCleanupSchedules = (guildId) =>
  apiFetch(`/api/v2/guilds/${gid(guildId)}/modules/channel-cleanup/schedules`);
export const createCleanupSchedule = (guildId, body) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/channel-cleanup/schedules`, body);
export const updateCleanupSchedule = (guildId, id, body) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/channel-cleanup/schedules/${id}`, body);
export const deleteCleanupSchedule = (guildId, id) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/channel-cleanup/schedules/${id}/delete`, {});
export const toggleCleanupSchedule = (guildId, id) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/channel-cleanup/schedules/${id}/toggle`, {});

export const getGithubWatches = (guildId) =>
  apiFetch(`/api/v2/guilds/${gid(guildId)}/modules/github/watches`);
export const createGithubWatch = (guildId, body) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/github/watches`, body);
export const updateGithubWatch = (guildId, id, body) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/github/watches/${id}`, body);
export const deleteGithubWatch = (guildId, id) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/github/watches/${id}/delete`, {});
export const toggleGithubWatch = (guildId, id) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/github/watches/${id}/toggle`, {});
export const regenGithubSecret = (guildId, id) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/github/watches/${id}/regen-secret`, {});

export const getReminders = (guildId) => apiFetch(`/api/v2/guilds/${gid(guildId)}/modules/reminders/list`);
export const createReminder = (guildId, body) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/reminders/new`, body);
export const updateReminder = (guildId, id, body) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/reminders/${id}`, body);
export const deleteReminder = (guildId, id) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/reminders/${id}/delete`, {});
export const toggleReminder = (guildId, id) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/reminders/${id}/toggle`, {});
export const setReminderPings = (guildId, allowPings) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/reminders/settings`, { allowPings });
export const testReminder = (guildId, body) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/reminders/test`, body);

export const getWelcomeChannel = (guildId) =>
  apiFetch(`/api/v2/guilds/${gid(guildId)}/modules/welcome-channel/config`);
export const saveWelcomeChannel = (guildId, body) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/welcome-channel/config`, body);
export const publishWelcomeChannel = (guildId, body) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/welcome-channel/publish`, body);
export const unpublishWelcomeChannel = (guildId) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/welcome-channel/unpublish`, {});
export const createWelcomeReadOnlyChannel = (guildId) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/welcome-channel/create-channel`, {});

export const getGuildEmojis = (guildId) => apiFetch(`/api/v2/guilds/${gid(guildId)}/emojis`);
export const getRoles = (guildId) => apiFetch(`/api/v2/guilds/${gid(guildId)}/modules/roles/list`);
export const saveAutoroles = (guildId, autoroles) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/roles/autoroles`, { autoroles });
export const saveReactionRole = (guildId, body) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/roles/rr`, body);
export const deleteReactionRole = (guildId, id) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/roles/rr/${id}/delete`, {});

export const getCustomCommands = (guildId) =>
  apiFetch(`/api/v2/guilds/${gid(guildId)}/modules/custom-commands/list`);
export const saveCustomCommand = (guildId, body) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/custom-commands/cmd`, body);
export const deleteCustomCommand = (guildId, id) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/modules/custom-commands/cmd/${id}/delete`, {});

// Staff pages: tickets, appeals, moderation (see src/web/routes/v2Staff.js).
const g = (guildId) => `/api/v2/guilds/${gid(guildId)}`;
/** A ticket id for an API path: a whole number of at most 10 digits (it comes from a page address). */
function tid(id) {
  const n = String(id ?? '');
  if (!/^\d{1,10}$/.test(n)) throw new ApiError('Ticket not found', { status: 404 });
  return n;
}
const ticketsBase = (guildId) => `${g(guildId)}/tickets`;
/** The text of a ticket post, and the one picture of it when there is one (multipart, as the server reads it). */
function ticketBody({ file = null, ...fields }) {
  if (!file) return { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields) };
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null) form.append(k, String(v));
  form.append('file', file, file.name || 'image');
  return { body: form };
}
// Web tickets: the panels in the channels and the link to the member page (Edit access). Each answers with the new
// state of the settings page: { web, webInfo, ... }.
export const publishTicketPanel = (guildId, body) =>
  postJson(`${g(guildId)}/tickets-web/panels/publish`, body);
export const unpublishTicketPanel = (guildId, panelId) =>
  postJson(`${g(guildId)}/tickets-web/panels/${encodeURIComponent(panelId)}/unpublish`, {});
export const rotateTicketLink = (guildId) => postJson(`${g(guildId)}/tickets-web/link/rotate`, {});
/** The inbox: DM and web tickets in one list. `filters`: view (mine|unassigned|all), status (open|waiting|solved), category, q. */
export const getTickets = async (guildId, filters = {}) => {
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v) query.set(k, String(v));
  const text = query.toString();
  return apiFetch(`${ticketsBase(guildId)}${text ? `?${text}` : ''}`);
};
export const getTicket = async (guildId, id) => apiFetch(`${ticketsBase(guildId)}/${tid(id)}`);
/** What came after message `after` and note `notesAfter`. */
export const pollTicket = async (guildId, id, after = 0, notesAfter = 0) =>
  apiFetch(
    `${ticketsBase(guildId)}/${tid(id)}/messages?after=${Number(after) || 0}&notesAfter=${Number(notesAfter) || 0}`
  );
/** A staff reply: `seenUpTo` is the last message id the writer saw (a 409 when someone else answered since), `force` sends anyway. */
export const replyToTicket = async (guildId, id, { content, file, seenUpTo, force } = {}) =>
  apiFetch(`${ticketsBase(guildId)}/${tid(id)}/reply`, {
    method: 'POST',
    ...ticketBody({ content, file, seenUpTo, force: force ? true : undefined }),
  });
export const closeTicket = async (guildId, id, content) =>
  postJson(`${ticketsBase(guildId)}/${tid(id)}/close`, { content });
export const addTicketNote = async (guildId, id, content) =>
  postJson(`${ticketsBase(guildId)}/${tid(id)}/notes`, { content });
/** Give a ticket to someone (or null). `expected` is who the page believes has it now: a 409 when somebody else changed it first. */
export const assignTicket = async (guildId, id, { assigneeId, expected }) =>
  postJson(`${ticketsBase(guildId)}/${tid(id)}/assign`, { assigneeId, expected });
export const setTicketStatus = async (guildId, id, status, content = '') =>
  postJson(`${ticketsBase(guildId)}/${tid(id)}/status`, { status, content });
export const setTicketCategory = async (guildId, id, categoryId) =>
  postJson(`${ticketsBase(guildId)}/${tid(id)}/category`, { categoryId });
export const sendTicketTyping = async (guildId, id) =>
  postJson(`${ticketsBase(guildId)}/${tid(id)}/typing`, {});
export const getSavedReplies = async (guildId) => apiFetch(`${ticketsBase(guildId)}/saved-replies`);
export const createSavedReply = async (guildId, { title, body }) =>
  postJson(`${ticketsBase(guildId)}/saved-replies`, { title, body });
export const updateSavedReply = async (guildId, id, { title, body }) =>
  postJson(`${ticketsBase(guildId)}/saved-replies/${tid(id)}`, { title, body });
export const deleteSavedReply = async (guildId, id) =>
  postJson(`${ticketsBase(guildId)}/saved-replies/${tid(id)}/delete`, {});
/** Where the live stream of the inbox is (read by supportStream.js). */
export const ticketStreamUrl = (guildId) => `${ticketsBase(guildId)}/stream`;
export const ticketTranscriptUrl = (guildId, id) => `${ticketsBase(guildId)}/${tid(id)}/transcript`;

export const getAppealsReview = (guildId) => apiFetch(`${g(guildId)}/appeals`);
export const decideAppeal = (guildId, id, decision, reason) =>
  postJson(`${g(guildId)}/appeals/${id}/decide`, { decision, reason });

export const getCommands = (guildId) => apiFetch(`${g(guildId)}/commands`);
export const saveCommand = (guildId, name, body) => postJson(`${g(guildId)}/commands/${name}`, body);

export const getModeration = (guildId) => apiFetch(`${g(guildId)}/moderation`);
export const unbanMember = (guildId, userId) => postJson(`${g(guildId)}/moderation/unban`, { userId });
export const lockAllChannels = (guildId) => postJson(`${g(guildId)}/moderation/lock-all`, {});
export const unlockAllChannels = (guildId) => postJson(`${g(guildId)}/moderation/unlock-all`, {});
export const unlockChannel = (guildId, channelId) =>
  postJson(`${g(guildId)}/moderation/unlock-channel`, { channelId });
export const warnMember = (guildId, userId, reason) =>
  postJson(`${g(guildId)}/moderation/warn`, { userId, reason });
export const clearMemberWarnings = (guildId, userId) =>
  postJson(`${g(guildId)}/moderation/warnings/clear`, { userId });
export const editCaseReason = (guildId, n, reason) =>
  postJson(`${g(guildId)}/moderation/cases/${n}/reason`, { reason });
export const setCaseDeleted = (guildId, n, deleted) =>
  postJson(`${g(guildId)}/moderation/cases/${n}/${deleted ? 'delete' : 'restore'}`, {});

export const getAccount = () => apiFetch('/api/v2/account');
export const disconnectAccount = (platform) => postJson(`/api/v2/account/disconnect/${platform}`, {});
export const deleteAccount = () => postJson('/api/v2/account/delete', { confirm: true });
export const revokeDevice = (id) => postJson(`/api/v2/account/devices/${encodeURIComponent(id)}/revoke`, {});
export const getInvites = () => apiFetch('/api/v2/invites').then((d) => d.invites);

// "Send test message" for a module (posts to its channel from the saved config).
export const sendModuleTest = (guildId, moduleId) =>
  postJson(`${g(guildId)}/modules/${encodeURIComponent(moduleId)}/test`, {});

// Server data: audit log, config export, member data (see src/web/routes/v2GuildData.js).
// One page of the audit log (newest first): `action` limits it to one kind of change, `before` is the id of
// the last entry already shown.
export const getAuditLog = (guildId, { action, before, limit } = {}) => {
  const q = new URLSearchParams();
  if (action) q.set('action', action);
  if (before) q.set('before', String(before));
  if (limit) q.set('limit', String(limit));
  const qs = q.toString();
  return apiFetch(`/api/v2/guilds/${gid(guildId)}/audit${qs ? `?${qs}` : ''}`);
};
// What one audit entry changed (before and after, with names for the ids) and whether it can be undone,
// and the undo itself: `confirm: true` with the `token` of the view the person confirmed, once they have
// accepted that later changes are lost.
export const getAuditChange = (guildId, id) =>
  apiFetch(`/api/v2/guilds/${gid(guildId)}/audit/${encodeURIComponent(String(id))}/change`);
export const undoAuditChange = (guildId, id, { confirm = false, token = '' } = {}) =>
  postJson(
    `/api/v2/guilds/${gid(guildId)}/audit/${encodeURIComponent(String(id))}/undo`,
    confirm ? { confirm: true, token } : {}
  );
export const exportGuildConfig = (guildId) => apiFetch(`/api/v2/guilds/${gid(guildId)}/export`);
// Import of an export file: the preview changes nothing; apply needs `confirm` to be the word the preview names.
export const previewConfigImport = (guildId, file) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/import/preview`, { export: file });
export const applyConfigImport = (guildId, file, items, confirm) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/import/apply`, { export: file, items, confirm });
// "Duplicate" in the "⋯" menu of a list row. Each answers { ok, id, name }.
const duplicate = (guildId, path) => postJson(`/api/v2/guilds/${gid(guildId)}/${path}/duplicate`, {});
export const duplicateReminder = (guildId, id) => duplicate(guildId, `modules/reminders/${id}`);
export const duplicateComposedMessage = (guildId, id) => duplicate(guildId, `messages/${id}`);
export const duplicateReactionRole = (guildId, id) => duplicate(guildId, `modules/roles/rr/${id}`);
export const duplicateCustomCommand = (guildId, id) =>
  duplicate(guildId, `modules/custom-commands/cmd/${id}`);
export const duplicateShopItem = (guildId, id) => duplicate(guildId, `modules/economy/shop/items/${id}`);
// The setup wizard: what Sylo proposes for this server, and applying the ticked items.
export const getSetupSuggestion = (guildId) => apiFetch(`/api/v2/guilds/${gid(guildId)}/setup/suggest`);
export const applySetup = (guildId, body) => postJson(`/api/v2/guilds/${gid(guildId)}/setup/apply`, body);
// Mirror to Fluxer (src/mirror/): the state of this server's mirror, the dry run and the report, and the
// actions: ask, agree with the code, change options, start the copy, pause, resume, stop and remove.
export const getMirror = (guildId) => apiFetch(`/api/v2/guilds/${gid(guildId)}/mirror`);
export const getMirrorPreview = (guildId) => apiFetch(`/api/v2/guilds/${gid(guildId)}/mirror/preview`);
export const getMirrorReport = (guildId) => apiFetch(`/api/v2/guilds/${gid(guildId)}/mirror/report`);
// The Fluxer servers the signed-in person owns and Sylo is in: the choices for the mirror's target.
export const getMirrorFluxerServers = (guildId) =>
  apiFetch(`/api/v2/guilds/${gid(guildId)}/mirror/fluxer-servers`);
export const requestMirror = (guildId, targetGuildId, options) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/mirror/request`, {
    targetGuildId,
    ...(options ? { options } : {}),
  });
export const acceptMirror = (guildId, code) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/mirror/accept`, { code });
export const setMirrorOptions = (guildId, options) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/mirror/options`, options);
// The owner of the Fluxer server allows, or stops, real deletion (the Discord owner can only ask for it).
export const allowMirrorDeletes = (guildId, allow) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/mirror/deletes`, { allow });
export const startMirror = (guildId) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/mirror/start`, { confirm: true });
export const mirrorAction = (guildId, action, body = {}) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/mirror/${action}`, body);
export const getMemberData = (guildId, user) =>
  apiFetch(`/api/v2/guilds/${gid(guildId)}/member-data?user=${encodeURIComponent(user ?? '')}`);
export const forgetMemberData = (guildId, userId, reason) =>
  postJson(`/api/v2/guilds/${gid(guildId)}/member-data/forget`, { userId, reason, confirm: true });

// The bot owner's list of the servers the bot is in (operators only).
export const getOwnerServers = () => apiFetch('/api/v2/servers');
export const leaveServer = (key, { confirmName, block }) =>
  postJson(`/api/v2/servers/${encodeURIComponent(key)}/leave`, { confirmName, block });
export const unblockServer = (key) =>
  postJson(`/api/v2/servers/blocked/${encodeURIComponent(key)}/remove`, {});
