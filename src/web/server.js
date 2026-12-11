// Express app for the Sylo web dashboard.
// Runs in the same process as the bot and reads live bot state from ../runtime.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { isPrivateAddress } from '../lib/safeFetch.js';
import { isLocalHostname } from '../lib/localHost.js';
import { LimitError } from '../lib/limits.js';
import { RoleGrantError } from './middleware/roleGrants.js';
import { config } from '../config.js';
import { log } from '../lib/log.js';
import { mountAuth, requireAuth } from './middleware/auth.js';
import { assetLimit, isBuiltAsset, rateLimit } from './middleware/rateLimit.js';
import { csrf } from './middleware/csrf.js';
import { classicRedirect } from './middleware/classicRedirect.js';
import { ownerOnlyModules } from './middleware/ownerOnlyModules.js';
import { mobileApiRouter, mobileAuthRouter } from './routes/mobile.js';
import { createPushRelayRouter } from './routes/pushRelay.js';
import { defaultApnsClient } from '../lib/push.js';
import { requestLog } from './middleware/requestLog.js';
import healthRouter from './routes/health.js';
import metricsRouter from './routes/metrics.js';
import leaderboardRouter, { vanityRouter } from './routes/leaderboard.js';
import quotesRouter from './routes/quotes.js';
import economyBoardRouter from './routes/economyBoard.js';
import eventPageRouter from './routes/events.js';
import collectibleImageRouter from './routes/collectibleImage.js';
import publicLookRouter from './routes/publicLook.js';
import verifyRouter from './routes/verify.js';
import appealRouter from './routes/appeal.js';
import supportRouter, { supportShellGuard } from './routes/support.js';
import supportApiRouter, { supportApiLimit } from './routes/v2Support.js';
import githubWebhookRouter from './routes/githubWebhook.js';
import youtubeWebhookRouter from './routes/youtubeWebhook.js';
import { websubBase, websubEnabled } from '../modules/youtubeWebsub.js';
import v2ApiRouter from './routes/v2Api.js';
import v2ClientRouter, { v2Build, v2PublicClientRouter } from './routes/v2Client.js';
import v2PublicRouter from './routes/v2Public.js';
import telemetryRouter from './routes/telemetry.js';
import { securityHeaders } from './lib/securityHeaders.js';
import roadmapRouter from './routes/roadmap.js';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Express's `trust proxy`: which peers may tell us the client's address (X-Forwarded-For)
 * and protocol. Behind a reverse proxy (DASHBOARD_URL set) that is one hop, and only a peer on
 * this machine or the local network: if the port is also reachable from the internet, a
 * client talking to it directly must not pick its own address. TRUST_PROXY overrides this
 * (`false`, a hop count, or addresses/subnets as Express takes them).
 */
export function trustProxySetting({ dashboardUrl, trustProxy }) {
  if (trustProxy != null) {
    if (/^(false|no|off|0)$/i.test(trustProxy)) return false;
    if (/^\d+$/.test(trustProxy)) return Number(trustProxy);
    return trustProxy;
  }
  if (!dashboardUrl) return false;
  return (addr, i) => i === 0 && isPrivateAddress(addr);
}

/**
 * A warning for the default proxy trust, or null. With DASHBOARD_URL set and no TRUST_PROXY, any
 * client whose connection comes from a private address may choose its own address with
 * X-Forwarded-For. That is right behind a reverse proxy on this machine or network, but when the
 * port is published straight from Docker with no proxy, every outside client arrives from the
 * Docker bridge gateway (a private address) and so can pick its own rate-limit bucket. Said at
 * startup for a public https DASHBOARD_URL, where a proxy is expected and so is the exposure.
 * @param {{ dashboardUrl?: string | null, trustProxy?: string | null }} settings
 * @returns {string | null}
 */
export function defaultProxyTrustWarning({ dashboardUrl, trustProxy }) {
  if (trustProxy != null || !dashboardUrl || websubBase(dashboardUrl) === null) return null;
  return (
    'TRUST_PROXY is not set, so X-Forwarded-For is believed from any peer on a private address ' +
    '(this machine, the local network, the Docker bridge). If Sylo is reachable without a reverse ' +
    'proxy in front (for example a published Docker port), a client can choose its own address ' +
    'and slip past the per-client rate limits. Set TRUST_PROXY to your proxy address or a hop ' +
    'count; see "Behind a reverse proxy" in docs/self-hosting.md.'
  );
}

// Hosts open mode answers on (see refuseRemoteHostsInOpenMode).

/** In open mode, is this Host a local name or address? */
function isLocalHost(hostHeader) {
  // The Host header itself, without its port: never X-Forwarded-Host (req.hostname), which a
  // rebound page's script can set when it reaches Sylo from a trusted (private) address.
  const raw = String(hostHeader ?? '')
    .trim()
    .toLowerCase();
  const host = raw.startsWith('[') ? raw.slice(1, raw.indexOf(']')) : raw.replace(/:\d+$/, '');
  if (!host) return false;
  if (isLocalHostname(host)) return true; // an address typed by hand, as on a LAN, or a local name
  try {
    return Boolean(config.dashboardUrl) && new URL(config.dashboardUrl).hostname.toLowerCase() === host;
  } catch {
    return false;
  }
}

/**
 * Open mode has no login, so a web page could use the dashboard of anyone on its visitor's
 * network through DNS rebinding: its own domain re-pointed at a LAN address, where Origin and
 * Host are both the attacker's name and the CSRF origin check passes. Answer only on local
 * names and IP addresses, and on DASHBOARD_URL's host.
 */
export function refuseRemoteHostsInOpenMode(req, res, next) {
  if (config.authEnabled || isLocalHost(req.get('host'))) return next();
  res
    .status(403)
    .type('text/plain')
    .send(
      'This Sylo dashboard has no login (open mode), so it only answers on local addresses. ' +
        'Set DASHBOARD_URL to the address you use, or turn on a login.'
    );
}

/** A path with a broken %-escape cannot be routed or decoded: a 400, before anything throws. */
function refuseMalformedPaths(req, res, next) {
  try {
    decodeURIComponent(req.path);
  } catch {
    return res.status(400).type('text/plain').send('Malformed URL.');
  }
  next();
}

/**
 * Where a request went, for logs: the mount path and route pattern ("/webhooks/github/:token"),
 * never the path the client sent. Mount segments that are not plain words (ids) are masked.
 */
export function routeLabel(req) {
  const mount = String(req.baseUrl ?? '')
    .split('/')
    .map((seg) => (seg === '' || /^[a-z][a-z0-9_-]{0,30}$/i.test(seg) ? seg : ':id'))
    .join('/');
  return `${mount}${req.route?.path ?? '(unmatched)'}`;
}

// Central error handler — keep the server up, record the error for the dashboard.
// Express recognises an error handler by its 4-arg signature, so `_next` must
// be present even though it is unused.
export function centralErrorHandler(err, req, res, _next) {
  // The person's own doing, not a server error: a per-server ceiling (src/lib/limits.js) or a
  // role they may not hand out (src/web/middleware/roleGrants.js). The reason reaches them as
  // JSON or an error page.
  if (err instanceof LimitError || err instanceof RoleGrantError) {
    const status = err.status;
    const heading = err instanceof LimitError ? 'Limit reached' : 'Role not allowed';
    if (req.originalUrl.startsWith('/api/') || !req.accepts('html')) {
      return res.status(status).json({ error: err.message });
    }
    return res.status(status).render('error', { title: heading, heading, message: err.message });
  }
  // A write to a web ticket that gave up waiting for the ticket's lock: "busy, try again", not a server fault.
  if (err?.name === 'TicketBusyError') {
    res.set('Retry-After', '2');
    return res.status(503).json({ error: err.message, reason: 'busy' });
  }
  // A request the client got wrong, not a server fault: a body over the cap (413) or one that
  // does not parse (400), from the body parsers. Anyone can send these, so they must not reach
  // log.error (dev-log channel, operators' phones, /health): answer and move on.
  const status = err?.status ?? err?.statusCode;
  if (err?.expose === true && Number.isInteger(status) && status >= 400 && status < 500) {
    log.debug('web', `${req.method} ${routeLabel(req)} ${status} ${err.type ?? ''}`.trim());
    if (res.headersSent) return res.end();
    return res.status(status).json({ error: status === 413 ? 'Payload too large' : 'Bad request' });
  }
  // The route pattern, never the raw path: the path is the caller's to choose (a unique message
  // per request) and in a webhook URL it holds a secret token.
  log.error('web', `${req.method} ${routeLabel(req)}`, err);
  res.status(500).json({ error: 'Internal server error' });
}

/** Build (but do not start) the Express app. Exposed for testing. */
export function createApp() {
  const app = express();

  app.set('trust proxy', trustProxySetting(config));
  // A proxy that reaches Sylo from a public address (Cloudflare straight to the port, a proxy on
  // another server) is not trusted by default: say so once, since logins then fail quietly
  // (no secure cookie over what looks like http) and every client shares one rate limit.
  let warnedProxy = false;
  app.use((req, _res, next) => {
    if (
      !warnedProxy &&
      config.dashboardUrl &&
      config.trustProxy == null &&
      req.headers['x-forwarded-for'] &&
      !isPrivateAddress(String(req.socket?.remoteAddress ?? '').replace(/^::ffff:/, ''))
    ) {
      warnedProxy = true;
      log.warn(
        'web',
        `X-Forwarded-For arrived from ${req.socket.remoteAddress}, a public address, and was ignored. ` +
          'If that is your reverse proxy, set TRUST_PROXY to its address (or a hop count).'
      );
    }
    next();
  });

  app.set('view engine', 'ejs');
  app.set('views', join(here, 'views'));
  app.disable('x-powered-by');

  // First in the chain: per-request debug log + the HTTP request counter.
  app.use(requestLog);
  // No page may be framed by another site (clickjacking), only the dashboard's own scripts and
  // styles run (Content-Security-Policy), https is remembered (HSTS, under an https
  // DASHBOARD_URL), the browser must not guess content types, and other sites get only the
  // origin as referrer. See lib/securityHeaders.js.
  app.use(securityHeaders(config));
  app.use(refuseMalformedPaths);
  app.use(refuseRemoteHostsInOpenMode);

  // Ahead of the global body parsers below: this route needs the exact raw
  // request bytes to verify GitHub's HMAC signature, and a body parser can
  // only consume the request stream once. It's also unauthenticated by
  // design (GitHub can't carry a dashboard session) — signature verification
  // inside the route is what stands in for auth here.
  app.use('/webhooks/github', githubWebhookRouter);
  // YouTube's WebSub hub calls back here (verification GET, Atom POST signed per subscription).
  // Same reasoning as above, and only with a public https DASHBOARD_URL: without one no hub could
  // reach it and nothing is ever subscribed. It stays behind the open-mode host refusal: the hub
  // calls the DASHBOARD_URL host, which that refusal lets through.
  if (websubEnabled()) app.use('/webhooks/youtube', youtubeWebhookRouter);

  app.use(express.static(join(here, 'public')));
  // Error reports and visit counts for the dashboard and the public pages; does nothing unless configured.
  app.use('/telemetry.js', telemetryRouter);
  // The pictures of collectibles: no login (Discord and Fluxer fetch them for embeds), an unguessable id. Here,
  // ahead of the session and the CSRF check, so an answer never carries a cookie (it is cacheable by anyone).
  // Its own limit, higher than the pages below: one collection page shows up to ten pictures, fetched in a burst.
  app.use('/c', rateLimit({ windowMs: 60_000, max: 240 }), collectibleImageRouter);
  // The look of a server's public pages (style sheet and background picture): no login, named by content hash.
  app.use('/look', rateLimit({ windowMs: 60_000, max: 240 }), publicLookRouter);
  // Per-client ceiling on everything below. It runs ahead of the body parsers: a request whose
  // body fails to parse (too large, broken JSON) is answered by the parser's own error, so a
  // limiter behind them would never count it. Generous for normal clicking, but stops a stuck
  // script, a flood of junk requests or a compromised session from hammering config saves,
  // backups or "send as bot". Unauthenticated traffic is capped too, not just signed-in sessions.
  app.use(assetLimit);
  app.use(rateLimit({ windowMs: 60_000, max: 300, skip: isBuiltAsset }));
  app.use(express.urlencoded({ extended: false, limit: '256kb' }));
  app.use(express.json({ limit: '256kb' }));
  // Express 5 leaves req.body undefined for a request without a body; handlers read fields.
  app.use((req, _res, next) => {
    req.body ??= {};
    next();
  });

  // Session + res.locals + /auth/* routes. No-op guards in open mode.
  mountAuth(app);

  // CSRF protection for state-changing requests (a no-op in open mode, which has
  // no session). Exempts /auth, /verify and /appeal, which carry signed tokens.
  app.use(csrf);

  // Signing in to the Sylo app: the browser part and the code-for-token exchange. Both run
  // before requireAuth (the exchange is how the app becomes signed in).
  app.use('/auth/mobile', mobileAuthRouter);
  app.use('/api/mobile', mobileApiRouter);
  // The push relay for self-hosted instances, only where the app's APNs key is (the hosted Sylo).
  if (config.apnsEnabled) {
    app.use('/api/push-relay/v1', createPushRelayRouter({ apns: defaultApnsClient() }));
  }

  // Old dashboard addresses (/account, /health, /guilds/<key>/tickets/5 ...) open the matching page
  // in the dashboard (/v2) with a permanent redirect. Ahead of the public /health route: only a
  // browser visit (Accept: text/html) moves, the JSON for monitors stays.
  app.use(classicRedirect);

  // Public routes: healthcheck, metrics, the shareable leaderboard, the quote and event pages, and
  // member verification.
  app.use('/health', healthRouter);
  app.use('/metrics', rateLimit({ windowMs: 60_000, max: 30 }), metricsRouter);
  app.use('/leaderboard', rateLimit({ windowMs: 60_000, max: 40 }), leaderboardRouter);
  app.use('/lb', rateLimit({ windowMs: 60_000, max: 40 }), vanityRouter);
  app.use('/quotes', rateLimit({ windowMs: 60_000, max: 40 }), quotesRouter);
  app.use('/economy', rateLimit({ windowMs: 60_000, max: 40 }), economyBoardRouter);
  app.use('/events', rateLimit({ windowMs: 60_000, max: 40 }), eventPageRouter);
  app.use('/verify', rateLimit({ windowMs: 60_000, max: 20 }), verifyRouter);
  app.use('/appeal', rateLimit({ windowMs: 60_000, max: 15 }), appealRouter);
  app.use('/roadmap', rateLimit({ windowMs: 60_000, max: 60 }), roadmapRouter);
  // Web tickets: the address a member opens (/support/<token>: the sign-in page, the not-found page and the server's
  // icon) and the API behind the member's pages. Both sit ahead of the sign-in wall on purpose: a visitor who is not
  // signed in is answered by these (the sign-in page, or the same 404 as everyone who may not use them), not by the
  // general sign-in. Every check is in the routes (routes/support.js, routes/v2Support.js).
  app.use('/support', rateLimit({ windowMs: 60_000, max: 40 }), supportRouter);
  app.use('/api/v2/support/:token', supportApiLimit, supportApiRouter);
  // The dashboard's public data (command list, roadmap): read-only, limited like the other public
  // pages. Only /api/v2/public is public; the rest of /api/v2 is mounted after requireAuth.
  app.use('/api/v2/public', rateLimit({ windowMs: 60_000, max: 60 }), v2PublicRouter);

  // The new dashboard's built files and its two public pages (/v2/commands, /v2/roadmap), which
  // work without a session. Every other /v2 path is mounted after requireAuth, below.
  app.use('/v2', v2PublicClientRouter);
  // The member's web ticket pages: a visitor who is not signed in goes back to /support/<token>, not to the
  // general sign-in.
  app.use('/v2/support/:token', supportShellGuard);
  // Everything below requires a signed-in user when auth is enabled.
  app.use(requireAuth);
  app.get('/', (req, res) => res.redirect('/v2'));
  // The web shop's own address, /shop/<server>, opens the shop page of the dashboard. Behind the login
  // like everything here; the page asks the API, which answers one 404 to anyone who may not use it.
  app.get('/shop/:guildId', (req, res) => {
    if (!/^(fluxer:)?\d{1,25}$/.test(req.params.guildId)) return res.redirect('/v2');
    return res.redirect(`/v2/shop/${encodeURIComponent(req.params.guildId)}`);
  });
  // The same for the web form of an application: /apply/<server>/<form> opens the page of the dashboard.
  app.get('/apply/:guildId/:formId', (req, res) => {
    if (!/^(fluxer:)?\d{1,25}$/.test(req.params.guildId) || !/^\d{1,15}$/.test(req.params.formId)) {
      return res.redirect('/v2');
    }
    return res.redirect(
      `/v2/apply/${encodeURIComponent(req.params.guildId)}/${encodeURIComponent(req.params.formId)}`
    );
  });
  app.use('/api/v2/guilds/:guildId', ownerOnlyModules);
  app.use('/api/v2', v2ApiRouter);
  app.use('/v2', v2ClientRouter);

  // Nothing answered: a page of our own instead of Express's bare "Cannot GET". Code that asks for
  // JSON (or anything under /api/) gets JSON. Behind requireAuth like the routes above, so a
  // signed-out visitor is sent to sign in first, as for every other address; whoever sees this
  // page is signed in (or on an open Sylo), so it has the dashboard footer and way back.
  app.use((req, res) => {
    if (req.originalUrl.startsWith('/api/') || !req.accepts('html')) {
      return res.status(404).json({ error: 'Not found' });
    }
    res.status(404).render('error', {
      title: 'Page not found',
      heading: 'Page not found',
      message: "There's nothing at this address.",
    });
  });

  app.use(centralErrorHandler);

  return app;
}

/**
 * Start the dashboard HTTP server.
 * @param {number} port
 * @returns {Promise<import('node:http').Server>}
 */
export function startWeb(port) {
  const app = createApp();
  const proxyWarning = defaultProxyTrustWarning(config);
  if (proxyWarning) log.warn('web', proxyWarning);
  if (!v2Build.exists()) {
    log.warn('web', 'The dashboard is not built, so /v2 answers 503: run npm run build:v2.');
  }
  return new Promise((resolve) => {
    const server = app.listen(port, () => {
      log.info('web', `Dashboard listening on http://localhost:${port}`);
      resolve(server);
    });
  });
}
