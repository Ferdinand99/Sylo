// The address of web tickets, /support/<token> (src/web/routes/support.js), through the real Express app with both logins
// on: the sign-in page for a visitor who is not signed in (the server, the platform's own login, the privacy text, the
// private headers), the one neutral not-found page that names no server, the redirect of a signed-in person to the page in
// the dashboard (also from a DM's /t/<id> link), the server's icon, the guard that sends a signed-out /v2/support call
// back here, and that the login only ever returns to this address.
import './helpers/trustLoopbackProxy.js';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  D_GUILD,
  F_GUILD,
  browser,
  profiles,
  setProfiles,
  signIn,
  startOAuthApp,
  stateOf,
  uid,
} from './helpers/oauthApp.js';
import { plainProblems } from './helpers/publicViews.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

await startOAuthApp();

const { runtime } = await import('../src/runtime.js');
const { setGuildModule } = await import('../src/db/modules.js');
const { normaliseTicketsConfig } = await import('../src/modules/tickets.js');
const { tokenFor, rotateToken } = await import('../src/db/ticketWeb.js');
const { setPublicLook } = await import('../src/db/publicLook.js');
const { _clearImageCache, _setImageFetcher } = await import('../src/modules/lib/eventImage.js');
const { purgeGuild } = await import('../src/db/purge.js');
const { v2Build } = await import('../src/web/routes/v2Client.js');

const FKEY = `fluxer:${F_GUILD}`;
const dGuild = runtime.clients.discord.guilds.cache.get(D_GUILD);
const fGuild = runtime.clients.fluxer.guilds.cache.get(F_GUILD);
dGuild.name = 'Pixel <b>Harbor</b>';
const ICON = `https://cdn.discordapp.com/icons/${D_GUILD}/a1b2c3.png?size=128`;
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('icon'),
]);

let clients = 0;
function ownBrowser() {
  const b = browser();
  const ip = `10.8.${Math.floor(++clients / 250)}.${clients % 250}`;
  return {
    ...b,
    get: (path, init = {}) => b.get(path, { ...init, headers: { ...init.headers, 'x-forwarded-for': ip } }),
  };
}

async function enable(key, web = {}, on = true) {
  await setGuildModule(key, 'tickets', {
    enabled: on,
    config: normaliseTicketsConfig({ web: { enabled: true, categories: [{ name: 'Help' }], ...web } }),
  });
}

beforeEach(async () => {
  for (const key of [D_GUILD, FKEY]) await purgeGuild(key);
  dGuild.iconURL = () => null;
  fGuild.iconURL = () => null;
  _clearImageCache();
  await enable(D_GUILD);
  await enable(FKEY);
});

const text = async (res) => [res.status, await res.text()];

test('a signed-out visitor gets the sign-in page of the server, with the platform it is on', async () => {
  const token = await tokenFor(D_GUILD);
  const b = ownBrowser();
  const res = await b.get(`/support/${token}`);
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(html, /Sign in with Discord/);
  assert.ok(html.includes('Pixel &lt;b&gt;Harbor&lt;/b&gt;'), 'the server name, escaped');
  assert.ok(!html.includes('<b>Harbor</b>'));
  assert.match(html, /Contact the staff/);
  // The login goes through the platform of the server and comes back to this address.
  assert.ok(html.includes(`href="/auth/discord/login?next=/support/${token}"`));
  // The corrected privacy text (the login asks for the server list too) and the link to the policy.
  assert.match(
    html,
    /Sylo gets your name, picture and server list from Discord, like any dashboard sign-in\./
  );
  assert.doesNotMatch(html, /only sees/i);
  assert.match(
    html,
    /<a href="https:\/\/github\.com\/Ferdinand99\/Sylo\/blob\/main\/docs\/privacy-policy\.md"[^>]*>How we handle your data<\/a>/
  );
  assert.match(html, /When staff reply, Sylo can send you a DM/);
  assert.match(html, /Powered by Sylo/);
  // Private, not indexed, no referrer.
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  assert.match(res.headers.get('x-robots-tag'), /noindex/);
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.match(res.headers.get('vary') ?? '', /Cookie/i);
  assert.match(html, /<meta name="robots" content="noindex/);
  // A page like the other public ones: no script, no inline style, no visit counter.
  assert.deepEqual(plainProblems(html), []);
  assert.doesNotMatch(html, /telemetry/);
});

test('a Fluxer server offers the Fluxer login', async () => {
  const token = await tokenFor(FKEY);
  const html = await (await ownBrowser().get(`/support/${token}`)).text();
  assert.match(html, /Sign in with Fluxer/);
  assert.ok(html.includes(`href="/auth/fluxer/login?next=/support/${token}"`));
  assert.match(html, /server list from Fluxer/);
  assert.doesNotMatch(html, /Sign in with Discord/);
});

test('the DM line is there only while "DM the member when staff reply" is on', async () => {
  const token = await tokenFor(D_GUILD);
  assert.match(await (await ownBrowser().get(`/support/${token}`)).text(), /send you a DM/);
  await enable(D_GUILD, { dmOnReply: false });
  assert.doesNotMatch(await (await ownBrowser().get(`/support/${token}`)).text(), /send you a DM/);
});

test('every address that has no page gets the same not-found page, which names no server', async () => {
  const token = await tokenFor(D_GUILD);
  const b = ownBrowser();
  const never = await text(await b.get('/support/0123456789abcdef0123456789abcdef'));
  assert.equal(never[0], 404);
  assert.ok(!never[1].includes('Pixel'), 'no server name');
  assert.match(never[1], /No support page here/);
  assert.match(never[1], /Powered by Sylo/);
  assert.deepEqual(plainProblems(never[1]), []);

  const same = async (path) => assert.deepEqual(await text(await b.get(path)), never, path);
  await same('/support/not-a-token');
  await same(`/support/${token.toUpperCase()}`);
  await same(`/support/${token.slice(1)}`);
  await same(`/support/${token}0`);
  await same(`/support/${token}/t/1`.replace(token, 'f'.repeat(32)));
  // web tickets off, the module off, and a replaced link
  await enable(D_GUILD, { enabled: false });
  await same(`/support/${token}`);
  await enable(D_GUILD, {}, false);
  await same(`/support/${token}`);
  await enable(D_GUILD);
  assert.equal((await b.get(`/support/${token}`)).status, 200);
  const fresh = await rotateToken(D_GUILD);
  await same(`/support/${token}`);
  assert.equal((await b.get(`/support/${fresh}`)).status, 200);
  const res = await b.get('/support/0123456789abcdef0123456789abcdef');
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  assert.match(res.headers.get('x-robots-tag'), /noindex/);
});

/** A signed-in browser (Discord or Fluxer). */
async function signedIn(platform = 'discord') {
  const id = uid('38000000000');
  setProfiles(platform === 'discord' ? { discordId: id } : { fluxerId: id });
  profiles.discord.guilds = [];
  profiles.fluxer.guilds = [];
  const b = ownBrowser();
  await signIn(b, platform);
  return b;
}

test('the signed-in pages may preview a chosen picture (blob images); the public and sign-in pages may not', async () => {
  const stubIndex = join(mkdtempSync(join(tmpdir(), 'sylo-support-shell-')), 'index.html');
  writeFileSync(stubIndex, '<!doctype html><title>stub shell</title>');
  const before = [v2Build.exists, v2Build.indexHtml];
  v2Build.exists = () => true;
  v2Build.indexHtml = stubIndex;
  try {
    const token = await tokenFor(D_GUILD);
    const b = await signedIn();
    const imgSrc = async (path, browserOf = b) => {
      const res = await browserOf.get(path, { headers: { accept: 'text/html' } });
      assert.equal(res.status, 200, path);
      const csp = res.headers.get('content-security-policy');
      return csp.split('; ').find((d) => d.startsWith('img-src '));
    };
    const WITH = "img-src 'self' data: https: blob:";
    const WITHOUT = "img-src 'self' data: https:";
    // The member's chat (from a draft or a ticket), the dashboard's root and a ticket page of the staff inbox.
    assert.equal(await imgSrc(`/v2/support/${token}`), WITH);
    assert.equal(await imgSrc(`/v2/support/${token}/t/42`), WITH);
    assert.equal(await imgSrc(`/v2/support/${token}/new/abc`), WITH);
    assert.equal(await imgSrc('/v2/'), WITH);
    assert.equal(await imgSrc('/v2/guilds/123/tickets/42'), WITH);
    // Not the public pages, the sign-in page of a visitor, or the pages of the classic dashboard.
    assert.equal(await imgSrc('/v2/commands'), WITHOUT);
    assert.equal(await imgSrc('/v2/roadmap'), WITHOUT);
    assert.equal(await imgSrc(`/support/${token}`, ownBrowser()), WITHOUT);
  } finally {
    [v2Build.exists, v2Build.indexHtml] = before;
  }
});

test('a signed-in person is sent on to the page in the dashboard, also from a link in a DM', async () => {
  const token = await tokenFor(D_GUILD);
  const b = await signedIn();
  const res = await b.get(`/support/${token}`);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), `/v2/support/${token}`);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  const t = await b.get(`/support/${token}/t/42`);
  assert.equal(t.headers.get('location'), `/v2/support/${token}/t/42`);
  // An id that is not a whole number that fits is just the overview.
  for (const id of ['abc', '0', '-1', '2147483648', '99999999999', '1.5']) {
    assert.equal(
      (await b.get(`/support/${token}/t/${id}`)).headers.get('location'),
      `/v2/support/${token}`,
      id
    );
  }
  // The wrong platform: a Discord-only account at a Fluxer server is shown the Fluxer sign-in, not sent on.
  const fToken = await tokenFor(FKEY);
  const wrong = await b.get(`/support/${fToken}`);
  assert.equal(wrong.status, 200);
  assert.match(await wrong.text(), /Sign in with Fluxer/);
  // And a Fluxer account is sent on for the Fluxer server.
  const f = await signedIn('fluxer');
  assert.equal((await f.get(`/support/${fToken}`)).headers.get('location'), `/v2/support/${fToken}`);
});

test('a signed-out call for a /v2/support page goes back to the support address, not to the general sign-in', async () => {
  const token = await tokenFor(D_GUILD);
  const b = ownBrowser();
  for (const path of [`/v2/support/${token}`, `/v2/support/${token}/t/7`, `/v2/support/${token}/new/123`]) {
    const res = await b.get(path);
    assert.equal(res.status, 302, path);
    assert.equal(res.headers.get('location'), `/support/${token}`, path);
  }
  // An unknown token goes the same way (the support address then answers with the not-found page).
  const stranger = 'f'.repeat(32);
  const res = await b.get(`/v2/support/${stranger}`);
  assert.equal(res.headers.get('location'), `/support/${stranger}`);
  // Anything else under /v2 still needs the general sign-in.
  const other = await b.get('/v2/guilds/123');
  assert.equal(other.status, 302);
  assert.match(other.headers.get('location'), /^\/auth\//);
  // A signed-in person goes on to the dashboard (the app shell, or 503 where the dashboard is not built).
  const me = await signedIn();
  const page = await me.get(`/v2/support/${token}`);
  assert.notEqual(page.status, 302);
  // The page the dashboard serves carries the private headers too (the address holds the secret).
  assert.match(page.headers.get('cache-control') ?? '', /no-store/);
  assert.match(page.headers.get('x-robots-tag') ?? '', /noindex/);
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  const deep = await me.get(`/v2/support/${token}/t/7`);
  assert.match(deep.headers.get('cache-control') ?? '', /no-store/);
});

test('the login returns to the support address, and only to a path on this site', async () => {
  const token = await tokenFor(D_GUILD);
  const b = ownBrowser();
  const id = uid('38000000000');
  setProfiles({ discordId: id });
  profiles.discord.guilds = [];
  const start = await b.get(`/auth/discord/login?next=/support/${token}`);
  assert.equal(start.status, 302);
  const back = await b.get(`/auth/discord/callback?code=abc&state=${stateOf(start)}`);
  assert.equal(back.status, 302);
  assert.equal(back.headers.get('location'), `/support/${token}`);
  // A next that is another site is not followed.
  const evil = ownBrowser();
  const s2 = await evil.get('/auth/discord/login?next=//evil.example/x');
  const b2 = await evil.get(`/auth/discord/callback?code=abc&state=${stateOf(s2)}`);
  assert.doesNotMatch(b2.headers.get('location') ?? '', /evil/);
});

test("the server's icon is served from Sylo, behind the same rules as the page", async () => {
  const token = await tokenFor(D_GUILD);
  dGuild.iconURL = () => ICON;
  _setImageFetcher(async () => ({
    status: 200,
    body: PNG,
    headers: new Headers({ 'content-type': 'image/png' }),
  }));
  const b = ownBrowser();
  const page = await (await b.get(`/support/${token}`)).text();
  assert.ok(page.includes(`src="/support/${token}/icon"`));
  assert.ok(!page.includes('cdn.discordapp.com'), 'the visitor browser never calls the platform CDN');
  const icon = await b.get(`/support/${token}/icon`);
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get('content-type'), 'image/png');
  assert.equal(icon.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await icon.arrayBuffer()), PNG);
  // A wrong or replaced link, or web off: the not-found page, as for the page itself.
  assert.equal((await b.get(`/support/${'a'.repeat(32)}/icon`)).status, 404);
  await enable(D_GUILD, { enabled: false });
  assert.equal((await b.get(`/support/${token}/icon`)).status, 404);
  // A server with no icon has none; the page falls back to initials.
  await enable(D_GUILD);
  dGuild.iconURL = () => null;
  assert.equal((await b.get(`/support/${token}/icon`)).status, 404);
  const bare = await (await b.get(`/support/${token}`)).text();
  assert.ok(!bare.includes('/icon"'));
  assert.match(bare, /support-initials">P/);
  _setImageFetcher(null);
});

test("the server's own look (accent) is on the sign-in page, and the not-found page has none", async () => {
  const token = await tokenFor(D_GUILD);
  await setPublicLook(D_GUILD, { accent: '#ff6600', background: 'none' });
  const html = await (await ownBrowser().get(`/support/${token}`)).text();
  assert.match(
    html,
    new RegExp(`<link rel="stylesheet" href="/support/${token}/look\\.[0-9a-f]{16}\\.css" />`)
  );
  assert.match(html, /<body class="has-look">/);
  const missing = await (await ownBrowser().get(`/support/${'a'.repeat(32)}`)).text();
  assert.doesNotMatch(missing, /\/look[/.]/);
  assert.doesNotMatch(missing, /has-look/);
  await setPublicLook(D_GUILD, { accent: '', background: 'none' });
});

// --- the look of the sign-in page does not reveal the server (N4) ---------------------------------------------------------

const LOOK_LINK = (token) => new RegExp(`href="(/support/${token}/look\\.[0-9a-f]{16}\\.css)"`);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([4, 0, 0, 0]), Buffer.from('WEBPVP8 data')]);

test('the look of the sign-in page is fetched at an address with the token in it, never the server id', async () => {
  const { putLookImage } = await import('../src/db/publicLook.js');
  const { imageHashOf } = await import('../src/lib/publicLook.js');
  const token = await tokenFor(D_GUILD);
  const hash = imageHashOf(WEBP);
  await putLookImage(D_GUILD, 'upload', { hash, mime: 'image/webp', data: WEBP });
  await setPublicLook(D_GUILD, { accent: '#ff6600', background: 'upload' });
  try {
    const b = ownBrowser();
    const html = await (await b.get(`/support/${token}`)).text();
    assert.ok(!html.includes(D_GUILD), 'the page does not hold the server id');
    assert.ok(!html.includes('/look/'), 'nor the dashboard look address, which does');
    const href = LOOK_LINK(token).exec(html)?.[1];
    assert.ok(href, 'the style sheet is linked under the token');

    // without a session, as the browser fetches it from the page
    const css = await ownBrowser().get(href);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /text\/css/);
    const body = await css.text();
    assert.match(body, /--accent: #ff6600/);
    assert.ok(!body.includes(D_GUILD), 'the style sheet does not hold the server id');
    const image = new RegExp(`url\\('(/support/${token}/look\\.[0-9a-f]{16}\\.webp)'\\)`).exec(body)?.[1];
    assert.ok(image, 'the background is at an address under the token as well');
    const pic = await ownBrowser().get(image);
    assert.equal(pic.status, 200);
    assert.equal(pic.headers.get('content-type'), 'image/webp');
    assert.equal(pic.headers.get('x-content-type-options'), 'nosniff');
    assert.match(pic.headers.get('content-security-policy'), /sandbox/);
    assert.ok(Buffer.from(await pic.arrayBuffer()).equals(WEBP));
    // the dashboard's own addresses are unchanged for the pages that are for signed-in people
    const { lookFor } = await import('../src/web/lib/publicLook.js');
    assert.match((await lookFor(D_GUILD)).css, new RegExp(`^/look/${D_GUILD}\\.`));
  } finally {
    await setPublicLook(D_GUILD, { accent: '', background: 'none' });
  }
});

test('the look addresses of the sign-in page answer only while the link works, with the same not-found as the page', async () => {
  const token = await tokenFor(D_GUILD);
  await setPublicLook(D_GUILD, { accent: '#ff6600', background: 'none' });
  try {
    const html = await (await ownBrowser().get(`/support/${token}`)).text();
    const href = LOOK_LINK(token).exec(html)[1];
    assert.equal((await ownBrowser().get(href)).status, 200);
    // another hash: the style sheet of an old look is not served
    const stale = href.replace(/look\.[0-9a-f]{16}/, 'look.0000000000000000');
    assert.equal((await ownBrowser().get(stale)).status, 404);
    // not hex, wrong length, another file name
    for (const bad of [
      `/support/${token}/look.zz.css`,
      `/support/${token}/look.${'a'.repeat(15)}.css`,
      `/support/${token}/look.0000000000000000.svg`,
      `/support/${token}/styles.css`,
    ]) {
      assert.equal((await ownBrowser().get(bad)).status, 404, bad);
    }
    // an unknown token gives the not-found page (and no look)
    const [status, body] = await text(await ownBrowser().get(href.replace(token, 'a'.repeat(32))));
    assert.equal(status, 404);
    assert.doesNotMatch(body, /--accent/);
    // web tickets off: the page and its look are gone together
    await enable(D_GUILD, {}, false);
    assert.equal((await ownBrowser().get(href)).status, 404);
    await enable(D_GUILD);
    assert.equal((await ownBrowser().get(href)).status, 200);
    // a new link: the old look address is dead with it, the new one works
    await rotateToken(D_GUILD);
    assert.equal((await ownBrowser().get(href)).status, 404);
    const fresh = await tokenFor(D_GUILD);
    const html2 = await (await ownBrowser().get(`/support/${fresh}`)).text();
    assert.equal((await ownBrowser().get(LOOK_LINK(fresh).exec(html2)[1])).status, 200);
  } finally {
    await setPublicLook(D_GUILD, { accent: '', background: 'none' });
  }
});
