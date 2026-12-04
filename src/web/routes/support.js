// The address of web tickets, /support/<token>. Mounted before the sign-in wall (server.js), with the same kind of
// rate limit as the event pages. The member's own pages are the dashboard's (/v2/support/<token>, a React page that
// asks /api/v2/support/<token>, see v2Support.js); what is here is the part that has to work without a session:
//   - the sign-in page (EJS), for a visitor who is not signed in with the platform the server is on;
//   - the one neutral not-found page;
//   - the server's icon, so the sign-in page and the chat do not make the visitor's browser call the platform's CDN;
//   - the guard that sends a signed-out call for /v2/support/* back here instead of to the general sign-in.
//
// The address is a random 128-bit token (db/ticketWeb.js), per server. It does not reveal the server id, and an admin
// can replace it ("New link"), which kills every old link. There is a page, and an icon, only while all of this is true,
// checked on every request and never remembered:
//   - the instance has a sign-in (not open mode) and offers one for the platform the server is on;
//   - the token belongs to a server Sylo is in, whose Tickets module is on with web tickets on.
// Everything else gets the same not-found page, whatever the reason (an unknown or replaced token, the module off, web
// off, a platform without a sign-in here), and it holds no server name.
//
// A signed-in visitor (with the platform's identity) is sent on to the page in the dashboard; whether they may use it
// (they have to be a member of the server) is the API's decision, so the page never learns who is a member.
import { Router } from 'express';
import { config } from '../../config.js';
import { guildByKey, platformOfGuild } from '../../platform/platformOf.js';
import { TOKEN_RE, guildForToken } from '../../db/ticketWeb.js';
import { loadImage } from '../../modules/lib/eventImage.js';
import { webSettings } from '../../modules/ticketsWeb.js';
import { identityFor } from '../lib/accountAuth.js';
import { enabledProviders } from '../lib/oauthProviders.js';
import { cssFor, lookFor } from '../lib/publicLook.js';
import { readLookImage } from '../../db/publicLook.js';

/** Where "How we handle your data" goes: the privacy policy of the instances run by the Sylo project. */
export const PRIVACY_URL = 'https://github.com/Ferdinand99/Sylo/blob/main/docs/privacy-policy.md';

/**
 * Headers for everything these pages answer: the same address answers differently for different people, so nothing
 * is kept by a browser or a proxy, nothing is indexed, and the address does not travel as a referrer.
 */
function privateHeaders(res) {
  res.set({
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'Referrer-Policy': 'no-referrer',
  });
  res.vary('Cookie');
}

// A page of its own, not the dashboard's error page: that one loads the visit-count script, which would send the
// address, token included, to the stats service.
function notFound(res) {
  privateHeaders(res);
  return res.status(404).render('support-missing');
}

/**
 * What a token stands for right now, or null for the one not-found answer: `{ key, guild, platform, settings, provider }`.
 * Needs no sign-in: it is what the sign-in page itself is built from.
 */
async function openToken(token) {
  if (!config.authEnabled || !TOKEN_RE.test(String(token))) return null;
  const key = await guildForToken(token);
  const guild = key ? guildByKey(key) : null;
  if (!guild) return null;
  const settings = await webSettings(key);
  if (!settings.on) return null;
  const platform = platformOfGuild(guild);
  const provider = enabledProviders().find((p) => p.platform === platform);
  if (!provider) return null;
  return { key, guild, platform, settings, provider };
}

/** Is this request signed in with the browser session and an identity on `platform`? (An app token does not count.) */
const signedInOn = (req, platform) =>
  Boolean(req.account && !req.viaToken && identityFor(req.account, platform));

/** The first letters of a name, for a server without an icon. */
const initialsOf = (name) =>
  String(name ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0])
    .join('')
    .toUpperCase() || '?';

/** The address of the server's icon on the platform's CDN, or null. Only ever fetched by Sylo. */
export function iconLink(guild) {
  try {
    return guild.iconURL?.({ size: 128, extension: 'png', forceStatic: true }) ?? null;
  } catch {
    return null;
  }
}

/** The page: sign-in, or a redirect to the dashboard's page when the visitor is signed in. `ticketId` for a link from a DM. */
async function page(req, res, next, ticketId = null) {
  try {
    const { token } = req.params;
    const open = await openToken(token);
    if (!open) return notFound(res);
    privateHeaders(res);
    if (signedInOn(req, open.platform)) {
      const tail = ticketId ? `/t/${ticketId}` : '';
      return res.redirect(`/v2/support/${token}${tail}`);
    }
    return res.render('support-signin', {
      guildName: open.guild.name,
      icon: iconLink(open.guild) ? `/support/${token}/icon` : null,
      initials: initialsOf(open.guild.name),
      label: open.provider.label,
      // `token` has passed TOKEN_RE (32 hex characters), so the return path is always on this site.
      href: `/auth/${open.platform}/login?next=/support/${token}`,
      dmOnReply: open.settings.web.dmOnReply,
      privacyUrl: PRIVACY_URL,
      // The look is fetched at an address with the token in it, not the server id (which the link does not reveal).
      look: await lookFor(open.key, { token }),
    });
  } catch (err) {
    return next(err);
  }
}

const router = Router();

router.get('/:token', (req, res, next) => page(req, res, next));

// A link from a DM: the same, to one conversation. An id that is not a whole number that fits the database is just the
// overview (the page's own API decides whether the ticket is the person's).
router.get('/:token/t/:id', (req, res, next) => {
  const raw = String(req.params.id);
  const id = /^\d{1,10}$/.test(raw) && Number(raw) >= 1 && Number(raw) <= 2147483647 ? Number(raw) : null;
  return page(req, res, next, id);
});

// The server's icon: served from Sylo, behind the same rules as the page (but needing no sign-in, since the sign-in
// page shows it). A server without an icon, or one that cannot be fetched now, has none and the page shows initials.
router.get('/:token/icon', async (req, res, next) => {
  try {
    const open = await openToken(req.params.token);
    if (!open) return notFound(res);
    const image = await loadImage(iconLink(open.guild), open.key);
    if (!image) return notFound(res);
    res.set({
      'Content-Type': image.type,
      'Content-Length': String(image.body.length),
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'private, max-age=60',
    });
    res.vary('Cookie');
    return res.end(image.body);
  } catch (err) {
    return next(err);
  }
});

// The look of the server (style sheet and background picture) for the sign-in page, at addresses keyed by the link's token:
// the dashboard's own look addresses (/look/<server id>.<hash>.css) would tell anyone with the link which server this is.
// The same rules as the page: only while the token means something, the same one not-found answer otherwise.
const LOOK_FILE_RE = /^look\.([0-9a-f]{16})\.(css|webp)$/;
router.get('/:token/:file', async (req, res, next) => {
  try {
    const m = LOOK_FILE_RE.exec(String(req.params.file));
    if (!m) return next();
    const open = await openToken(req.params.token);
    if (!open) return notFound(res);
    const [, hash, kind] = m;
    const headers = {
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
      // The address holds the hash of what it serves, and only the visitor's own browser may keep it.
      'Cache-Control': 'private, max-age=3600',
    };
    if (kind === 'css') {
      const css = await cssFor(open.key, hash, { token: req.params.token });
      if (css == null) return notFound(res);
      res.set({ ...headers, 'Content-Type': 'text/css; charset=utf-8' });
      res.vary('Cookie');
      return res.send(css);
    }
    const image = await readLookImage(open.key, hash);
    if (!image) return notFound(res);
    // Sylo only ever stores WebP here; the stored column is not trusted as a type.
    res.set({ ...headers, 'Content-Type': 'image/webp', 'Content-Length': String(image.data.length) });
    res.vary('Cookie');
    return res.end(image.data);
  } catch (err) {
    return next(err);
  }
});

// Anything else under /support is the one not-found page too (not the sign-in redirect of the dashboard, which would
// say that this address exists).
router.use((_req, res) => notFound(res));

/**
 * In front of the dashboard's /v2/support/<token>... pages, which would send a signed-out visitor to the general sign-in:
 * a visitor who is not signed in with the server's platform (or whose token means nothing) is sent to /support/<token>
 * instead, where the sign-in page (or the not-found page) answers. A signed-in visitor goes on to the dashboard's page.
 */
export async function supportShellGuard(req, res, next) {
  try {
    const { token } = req.params;
    if (req.method !== 'GET' || !TOKEN_RE.test(String(token))) return next();
    const key = await guildForToken(token);
    const guild = key ? guildByKey(key) : null;
    privateHeaders(res);
    // A signed-in visitor gets the app's page too, with the same private headers: nothing kept, not indexed, and the
    // address (which holds the secret) not sent along as a referrer.
    if (guild && signedInOn(req, platformOfGuild(guild))) return next();
    return res.redirect(`/support/${token}`);
  } catch (err) {
    return next(err);
  }
}

export default router;
