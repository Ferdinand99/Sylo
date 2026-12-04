import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDsn, telemetryScript, telemetrySettings } from '../src/web/lib/telemetry.js';
import { browser, startOAuthApp } from './helpers/oauthApp.js';

const DSN = 'https://f04dcbeafd74f7a73da598f91d152c1f@kestrel.example.com/2';

test('parseDsn takes a DSN and refuses anything else', () => {
  assert.deepEqual(parseDsn(DSN), {
    dsn: DSN,
    key: 'f04dcbeafd74f7a73da598f91d152c1f',
    origin: 'https://kestrel.example.com',
    envelope: 'https://kestrel.example.com/api/2/envelope/',
  });
  assert.equal(
    parseDsn('https://f04dcbeafd74f7a73da598f91d152c1f@sentry.example.com/sub/42')?.envelope,
    'https://sentry.example.com/sub/api/42/envelope/'
  );
  for (const bad of [
    null,
    '',
    'not a url',
    'https://kestrel.example.com/2', // no key
    'https://f04dcbeafd74f7a73da598f91d152c1f@kestrel.example.com/', // no project
    'https://f04dcbeafd74f7a73da598f91d152c1f:secret@kestrel.example.com/2', // a secret key
    'ftp://f04dcbeafd74f7a73da598f91d152c1f@kestrel.example.com/2',
    'https://not-hex@kestrel.example.com/2',
  ]) {
    assert.equal(parseDsn(bad), null, String(bad));
  }
});

test('without a DSN the script does nothing', () => {
  const settings = telemetrySettings({
    dsn: null,
    visitStats: true,
    environment: 'production',
    release: 'sylo@1.0.0',
  });
  assert.equal(settings, null);
  const script = telemetryScript(settings);
  assert.doesNotMatch(script, /Sentry|k\.js|load\(/);
});

test('with a DSN the script reports errors, and counts visits only when asked', () => {
  const base = { dsn: DSN, environment: 'production', release: 'sylo@4.8.1' };
  const errorsOnly = telemetryScript(telemetrySettings({ ...base, visitStats: false }));
  assert.match(errorsOnly, /\/vendor\/sentry\.min\.js/);
  assert.match(errorsOnly, /"release":"sylo@4\.8\.1"/);
  assert.match(errorsOnly, /component: 'dashboard'/);
  assert.match(errorsOnly, /sendDefaultPii: false/);
  // The page address (query and fragment carry OAuth codes and link tokens) is scrubbed.
  assert.match(errorsOnly, /beforeSend: function \(event\)/);
  assert.match(errorsOnly, /beforeBreadcrumb: scrubCrumb/);
  assert.match(errorsOnly, /denyUrls:/);
  assert.match(errorsOnly, /"visits":null/);

  const withVisits = telemetrySettings({ ...base, visitStats: true });
  assert.deepEqual(withVisits.visits, {
    src: 'https://kestrel.example.com/js/k.js',
    key: 'f04dcbeafd74f7a73da598f91d152c1f',
  });
});

test('the settings cannot break out of the script', () => {
  const script = telemetryScript(
    telemetrySettings({
      dsn: DSN,
      visitStats: false,
      environment: '</script><script>alert(1)</script>',
      release: 'x',
    })
  );
  assert.doesNotMatch(script, /<\/script>/);
});

test('/telemetry.js is served before sign-in and is off by default', async () => {
  await startOAuthApp();
  const res = await browser().get('/telemetry.js');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /javascript/);
  assert.match(await res.text(), /off on this instance/);
});

test('the member web ticket pages report nothing, since their address holds the secret link of the server', async () => {
  const { runInNewContext } = await import('node:vm');
  const script = telemetryScript(
    telemetrySettings({ dsn: DSN, visitStats: true, environment: 'production', release: 'sylo@1' })
  );
  const run = (pathname) => {
    const loaded = [];
    const window = {
      location: { href: `https://sylo.example.com${pathname}`, pathname },
      Sentry: { init() {} },
    };
    const document = {
      head: { appendChild: (el) => (loaded.push(el.src), el.onload?.()) },
      createElement: () => ({ setAttribute() {} }),
    };
    runInNewContext(script, { window, document, URL });
    return loaded;
  };
  const token = '0123456789abcdef0123456789abcdef';
  for (const path of [
    `/v2/support/${token}`,
    `/v2/support/${token}/t/42`,
    `/support/${token}`,
    '/v2/support',
    // the pages answer in any letter case, so the early return does too
    `/v2/Support/${token}`,
    `/V2/SUPPORT/${token}/t/42`,
    `/Support/${token}`,
  ]) {
    assert.deepEqual(run(path), [], path);
  }
  // every other page still reports
  assert.ok(run('/v2/guilds/123').length > 0);
  assert.ok(
    run('/v2/supporters').length > 0,
    'only the support pages, not a page that starts with the same letters'
  );
});

test('the generated script scrubs query strings and fragments from reports and breadcrumbs', async () => {
  const { runInNewContext } = await import('node:vm');
  const script = telemetryScript(
    telemetrySettings({ dsn: DSN, visitStats: false, environment: 'production', release: 'sylo@1' })
  );
  let init;
  const window = {
    location: { href: 'https://sylo.example.com/auth/error?code=SECRET&state=ST' },
    Sentry: { init: (options) => (init = options) },
  };
  const document = {
    head: { appendChild: (el) => el.onload?.() },
    createElement: () => ({ setAttribute() {} }),
  };
  runInNewContext(script, { window, document, URL });

  assert.equal(typeof init.beforeSend, 'function', 'the SDK is started with a beforeSend');
  const event = init.beforeSend({
    request: {
      url: 'https://sylo.example.com/auth/error?code=SECRET&state=ST#frag',
      query_string: 'code=SECRET',
      headers: { Referer: 'https://x/?token=T', Cookie: 'sid=1', 'User-Agent': 'ua' },
    },
    breadcrumbs: [
      { category: 'navigation', data: { from: '/a?code=1', to: '/b?t=2#x' } },
      { category: 'fetch', data: { url: 'https://sylo.example.com/api/v2/x?token=T' } },
    ],
  });
  assert.equal(event.request.url, 'https://sylo.example.com/auth/error');
  assert.equal(event.request.query_string, undefined);
  assert.deepEqual(event.request.headers, { 'User-Agent': 'ua' });
  assert.equal(event.breadcrumbs[0].data.from, 'https://sylo.example.com/a');
  assert.equal(event.breadcrumbs[0].data.to, 'https://sylo.example.com/b');
  assert.equal(event.breadcrumbs[1].data.url, 'https://sylo.example.com/api/v2/x');
  // The breadcrumb hook scrubs as events are recorded, and the Sentry v8 shape ({ values }) too.
  assert.equal(init.beforeBreadcrumb({ data: { url: '/p?code=1' } }).data.url, 'https://sylo.example.com/p');
  const v8 = init.beforeSend({ breadcrumbs: { values: [{ data: { url: '/q?t=1' } }] } });
  assert.equal(v8.breadcrumbs.values[0].data.url, 'https://sylo.example.com/q');
});

const TOKEN = '0123456789abcdef0123456789abcdef';

/** The generated script run in a page that is NOT a member page (a dashboard page), as a browser would: its Sentry options. */
async function startOnDashboardPage({ visits = false } = {}) {
  const { runInNewContext } = await import('node:vm');
  const script = telemetryScript(
    telemetrySettings({ dsn: DSN, visitStats: visits, environment: 'production', release: 'sylo@1' })
  );
  let init;
  const attrs = [];
  const window = {
    location: { href: 'https://sylo.example.com/v2/guilds/1/m/tickets', pathname: '/v2/guilds/1/m/tickets' },
    Sentry: { init: (options) => (init = options) },
  };
  const document = {
    head: { appendChild: (el) => el.onload?.() },
    createElement: () => {
      const el = { setAttribute: (k, v) => attrs.push([el.src, k, v]) };
      return el;
    },
  };
  runInNewContext(script, { window, document, URL });
  return { init, attrs };
}

test('a report, a breadcrumb or a transaction that names a member page never carries its token', async () => {
  const { init } = await startOnDashboardPage();
  const link = `https://sylo.example.com/v2/support/${TOKEN}/t/42?x=1#f`;
  const event = init.beforeSend({
    request: { url: link, query_string: 'x=1', headers: { Referer: link } },
    transaction: `/v2/support/${TOKEN}`,
    message: `could not load /api/v2/support/${TOKEN}/tickets`,
    exception: {
      values: [
        {
          type: 'ApiError',
          value: `GET /api/v2/support/${TOKEN.toUpperCase()}/stream failed`,
          stacktrace: {
            frames: [{ filename: `https://sylo.example.com/support/${TOKEN}/x.js`, abs_path: link }],
          },
        },
      ],
    },
    tags: { page: `support/${TOKEN}` },
    breadcrumbs: [
      { category: 'navigation', data: { from: '/v2/guilds/1/m/tickets', to: `/v2/support/${TOKEN}` } },
      {
        category: 'fetch',
        data: { url: `/api/v2/support/${TOKEN}/tickets/7/messages?after=3`, method: 'GET' },
      },
      { category: 'console', message: `opened support/${TOKEN}?t=SECRET` },
    ],
  });
  const text = JSON.stringify(event);
  assert.ok(!text.includes(TOKEN), 'the token is nowhere in the event');
  assert.ok(!text.toUpperCase().includes(TOKEN.toUpperCase()), 'not in another case either');
  assert.equal(event.request.url, 'https://sylo.example.com/v2/support/:token/t/42');
  assert.equal(event.transaction, '/v2/support/:token');
  assert.equal(
    event.breadcrumbs[0].data.to,
    '/v2/support/:token'.replace('/v2', 'https://sylo.example.com/v2')
  );
  assert.equal(
    event.breadcrumbs[1].data.url,
    'https://sylo.example.com/api/v2/support/:token/tickets/7/messages'
  );
  assert.ok(!text.includes('SECRET'), 'a credential in a query is still scrubbed');

  // the breadcrumb hook alone (the SDK runs it as the crumb is made, before any event)
  const crumb = init.beforeBreadcrumb({
    category: 'navigation',
    data: { from: `/v2/support/${TOKEN}`, to: `/v2/support/${TOKEN}/t/9`, extra: `support/${TOKEN}` },
  });
  assert.ok(!JSON.stringify(crumb).includes(TOKEN));
  // a path that only looks similar is left alone
  const other = init.beforeSend({ transaction: '/v2/guilds/123/support/abc' });
  assert.equal(other.transaction, '/v2/guilds/123/support/abc');
});

test('Keen Kestrel does not count the member pages: the snippet is told to exclude them, also for later navigations', async () => {
  const { attrs } = await startOnDashboardPage({ visits: true });
  const kestrel = attrs.filter(([src]) => String(src).endsWith('/js/k.js'));
  const exclude = kestrel.find(([, k]) => k === 'data-exclude')?.[2];
  assert.ok(exclude, 'data-exclude is set');
  // k.js turns each comma-separated pattern into ^pattern$ with * as .* and tests it against the current path when it
  // would send a page view (a reload or a pushState); the same rule here
  const skips = (path) =>
    exclude
      .split(',')
      .map(
        (p) =>
          new RegExp(
            `^${p
              .trim()
              .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
              .replace(/\*/g, '.*')}$`
          )
      )
      .some((re) => re.test(path));
  assert.ok(skips(`/v2/support/${TOKEN}`));
  assert.ok(skips(`/v2/support/${TOKEN}/t/42`));
  assert.ok(skips(`/support/${TOKEN}`));
  assert.ok(!skips('/v2/guilds/123/tickets'));
  assert.ok(!skips('/v2/supporters'));
});
