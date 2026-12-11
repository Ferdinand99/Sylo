import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let fetchMock;
let api;

beforeEach(async () => {
  // api.js keeps the CSRF token in module state, so every test gets a fresh copy.
  vi.resetModules();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  api = await import('../api.js');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const csrfCalls = () => fetchMock.mock.calls.filter(([url]) => url === '/api/v2/csrf');
const postCalls = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');

describe('apiFetch CSRF handling', () => {
  it('sends the session token on a write and fetches it once', async () => {
    fetchMock.mockImplementation(async (url) =>
      url === '/api/v2/csrf' ? json({ token: 'tok-1' }) : json({ ok: true })
    );
    await api.apiFetch('/api/v2/x', { method: 'POST' });
    await api.apiFetch('/api/v2/x', { method: 'POST' });
    expect(csrfCalls()).toHaveLength(1);
    expect(postCalls()).toHaveLength(2);
    for (const [, init] of postCalls()) expect(init.headers['x-csrf-token']).toBe('tok-1');
  });

  it('does not fetch a token for a read', async () => {
    fetchMock.mockResolvedValue(json({ ok: true }));
    await api.apiFetch('/api/v2/x');
    expect(csrfCalls()).toHaveLength(0);
  });

  it('answers a 403 CSRF refusal by refetching the token and retrying the write once', async () => {
    const tokens = ['old-token', 'new-token'];
    let posts = 0;
    fetchMock.mockImplementation(async (url, init) => {
      if (url === '/api/v2/csrf') return json({ token: tokens.shift() });
      posts += 1;
      // The server refuses the first token (the session's token changed) and accepts the second.
      return init.headers['x-csrf-token'] === 'new-token'
        ? json({ saved: true })
        : json({ error: 'CSRF check failed — reload the page and try again.' }, 403);
    });

    await expect(api.apiFetch('/api/v2/x', { method: 'POST', body: '{}' })).resolves.toEqual({ saved: true });

    expect(posts).toBe(2);
    expect(csrfCalls()).toHaveLength(2);
    expect(postCalls().map(([, init]) => init.headers['x-csrf-token'])).toEqual(['old-token', 'new-token']);
  });

  it('surfaces the second CSRF refusal instead of retrying again', async () => {
    let n = 0;
    fetchMock.mockImplementation(async (url) => {
      if (url === '/api/v2/csrf') return json({ token: `tok-${++n}` });
      return json({ error: 'CSRF check failed — reload the page and try again.' }, 403);
    });

    const err = await api.apiFetch('/api/v2/x', { method: 'POST' }).catch((e) => e);

    expect(err).toBeInstanceOf(api.ApiError);
    expect(err.status).toBe(403);
    expect(err.message).toMatch(/CSRF/);
    expect(postCalls()).toHaveLength(2);
    expect(csrfCalls()).toHaveLength(2);
  });

  it('does not retry a 403 that is not a CSRF refusal', async () => {
    fetchMock.mockImplementation(async (url) =>
      url === '/api/v2/csrf' ? json({ token: 't' }) : json({ error: 'Not allowed for this server.' }, 403)
    );
    const err = await api.apiFetch('/api/v2/x', { method: 'POST' }).catch((e) => e);
    expect(err).toBeInstanceOf(api.ApiError);
    expect(err.status).toBe(403);
    expect(postCalls()).toHaveLength(1);
    expect(csrfCalls()).toHaveLength(1);
  });

  it('does not retry a GET', async () => {
    fetchMock.mockResolvedValue(json({ error: 'CSRF check failed' }, 403));
    await expect(api.apiFetch('/api/v2/x')).rejects.toMatchObject({ status: 403 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('gid() (server id in API paths)', () => {
  const discordId = '123456789012345678';
  const fluxerKey = `fluxer:${discordId}`;

  beforeEach(() => {
    fetchMock.mockResolvedValue(json({ ok: true }));
  });

  it('leaves a plain Discord id as it is', async () => {
    await api.getOverview(discordId);
    expect(fetchMock.mock.calls[0][0]).toBe(`/api/v2/guilds/${discordId}/overview`);
  });

  it('percent-encodes the colon of a Fluxer key', async () => {
    await api.getOverview(fluxerKey);
    expect(fetchMock.mock.calls[0][0]).toBe(`/api/v2/guilds/fluxer%3A${discordId}/overview`);
  });

  it('uses the encoded key in write paths too', async () => {
    fetchMock.mockImplementation(async (url) =>
      url === '/api/v2/csrf' ? json({ token: 't' }) : json({ config: {} })
    );
    await api.saveModuleConfig(fluxerKey, 'sticky', { stickies: [] });
    const [url, init] = postCalls()[0];
    expect(url).toBe(`/api/v2/guilds/fluxer%3A${discordId}/modules/sticky/config`);
    expect(init.body).toBe(JSON.stringify({ stickies: [] }));
  });

  it.each([
    ['a path traversal', '../account'],
    ['an encoded traversal', '123456789012345678/../x'],
    ['a too short id', '12345'],
    ['a prefix other than fluxer', 'discord:123456789012345678'],
    ['an empty id', ''],
    ['no id', undefined],
  ])('refuses %s without sending a request', (_name, bad) => {
    // gid() runs while the path is built, so the ApiError is thrown synchronously, not as a rejection.
    let err;
    try {
      api.getOverview(bad);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(api.ApiError);
    expect(err).toMatchObject({ status: 400, message: 'Unknown server' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the member web-ticket paths (the real helpers, with fetch stubbed)', () => {
  const TOKEN = '0123456789abcdef0123456789abcdef';
  const stub = () =>
    fetchMock.mockImplementation(async (url) =>
      url === '/api/v2/csrf' ? json({ token: 't' }) : json({ ok: true })
    );
  const urls = () => fetchMock.mock.calls.map(([url]) => url).filter((u) => u !== '/api/v2/csrf');

  it('puts a real ticket id into the path', async () => {
    stub();
    await api.getSupportTicket(TOKEN, 42);
    await api.getSupportMessages(TOKEN, '1234567890', 7);
    await api.sendSupportTyping(TOKEN, 5);
    await api.sendSupportMessage(TOKEN, 9, { content: 'hi' });
    await api.getSupport(TOKEN);
    await api.startSupportTicket(TOKEN, { categoryId: 'abc', content: 'hi' });
    expect(urls()).toEqual([
      `/api/v2/support/${TOKEN}/tickets/42`,
      `/api/v2/support/${TOKEN}/tickets/1234567890/messages?after=7`,
      `/api/v2/support/${TOKEN}/tickets/5/typing`,
      `/api/v2/support/${TOKEN}/tickets/9/messages`,
      `/api/v2/support/${TOKEN}`,
      `/api/v2/support/${TOKEN}/tickets?categoryId=abc`,
    ]);
  });

  it('answers a bad id or token with a rejected promise, never a throw, and sends nothing', async () => {
    stub();
    for (const bad of ['../x', '1e3', 'abc', 'd', '', '12345678901', -1, 1.5]) {
      let threw = false;
      let promise;
      try {
        promise = api.getSupportTicket(TOKEN, bad);
      } catch {
        threw = true;
      }
      expect(threw).toBe(false);
      await expect(promise).rejects.toThrow(/Unknown conversation/);
    }
    for (const call of [
      () => api.getSupport('not-a-token'),
      () => api.getSupportMessages('not-a-token', 1),
      () => api.sendSupportMessage('0123', 1, { content: 'x' }),
    ]) {
      let promise;
      expect(() => {
        promise = call();
      }).not.toThrow();
      await expect(promise).rejects.toThrow(/Unknown support link/);
    }
    expect(urls()).toEqual([]);
  });
});

describe('the staff ticket helpers', () => {
  const stub = () =>
    fetchMock.mockImplementation(async (url) =>
      url === '/api/v2/csrf' ? json({ token: 't' }) : json({ ok: true })
    );
  const GUILD = '123456789012345678';
  const base = `/api/v2/guilds/${GUILD}/tickets`;
  const urls = () => fetchMock.mock.calls.map(([url]) => url).filter((u) => u !== '/api/v2/csrf');

  it('asks for the filters it was given, and only those', async () => {
    stub();
    await api.getTickets(GUILD);
    await api.getTickets(GUILD, { view: 'mine', status: '', category: 'c1', q: 'a b&c' });
    expect(urls()).toEqual([base, `${base}?view=mine&category=c1&q=a+b%26c`]);
  });

  it('puts a whole-number ticket id into the path, and rejects anything else without a request', async () => {
    stub();
    await api.getTicket(GUILD, 42);
    await api.pollTicket(GUILD, 42, 7, 3);
    await api.assignTicket(GUILD, 42, { assigneeId: null, expected: null });
    await api.updateSavedReply(GUILD, 5, { title: 'a', body: 'b' });
    expect(urls()).toEqual([
      `${base}/42`,
      `${base}/42/messages?after=7&notesAfter=3`,
      `${base}/42/assign`,
      `${base}/saved-replies/5`,
    ]);
    for (const bad of ['../x', 'abc', '', 1.5, -1]) {
      await expect(api.getTicket(GUILD, bad)).rejects.toThrow(/Ticket not found/);
      await expect(api.deleteSavedReply(GUILD, bad)).rejects.toThrow(/Ticket not found/);
    }
    expect(urls()).toHaveLength(4);
  });

  it('sends a reply with a picture as a form, and says what the writer has seen', async () => {
    stub();
    const file = new File(['x'], 'shot.png', { type: 'image/png' });
    await api.replyToTicket(GUILD, 42, { content: 'see', file, seenUpTo: 9, force: true });
    const [, init] = fetchMock.mock.calls.find(([url]) => url === `${base}/42/reply`);
    expect(init.body).toBeInstanceOf(FormData);
    expect(init.body.get('content')).toBe('see');
    expect(init.body.get('seenUpTo')).toBe('9');
    expect(init.body.get('force')).toBe('true');
    expect(init.body.get('file').name).toBe('shot.png');
    await api.replyToTicket(GUILD, 42, { content: 'plain', seenUpTo: 9 });
    const [, json2] = fetchMock.mock.calls.filter(([url]) => url === `${base}/42/reply`)[1];
    expect(JSON.parse(json2.body)).toEqual({ content: 'plain', seenUpTo: 9 });
  });
});
