import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openSupportStream, parseStream } from '../supportStream.js';
import { IMAGE_LIMITS, prepareImage } from '../supportImage.js';

describe('parseStream', () => {
  it('reads events, a retry line and heartbeat comments, and keeps an unfinished event for later', () => {
    const text =
      'retry: 3000\n\n: heartbeat\n\nevent: message\ndata: {"ticketId":42,"id":7}\n\nevent: ticket\ndata: {"ticketId":42,"status":"open","waitingOn":"member"}\n\nevent: typ';
    const { events, rest } = parseStream(text);
    expect(events).toEqual([
      { retryMs: 3000 },
      { comment: true },
      { event: 'message', data: { ticketId: 42, id: 7 } },
      { event: 'ticket', data: { ticketId: 42, status: 'open', waitingOn: 'member' } },
    ]);
    expect(rest).toBe('event: typ');
  });

  it('skips an event whose data is not JSON, and takes CRLF line ends', () => {
    expect(parseStream('event: message\ndata: nope\n\n').events).toEqual([]);
    expect(parseStream('event: bye\r\ndata: {"reason":"access"}\r\n\r\n').events).toEqual([
      { event: 'bye', data: { reason: 'access' } },
    ]);
  });
});

/** A response whose body is read in pieces the test hands out. */
function fakeResponse({ status = 200, type = 'text/event-stream' } = {}) {
  const queue = [];
  let waiting = null;
  let ended = false;
  const reader = {
    read: () =>
      new Promise((resolve) => {
        if (queue.length) return resolve({ value: queue.shift(), done: false });
        if (ended) return resolve({ done: true });
        waiting = resolve;
        return undefined;
      }),
  };
  const enc = new TextEncoder();
  return {
    res: {
      ok: status === 200,
      status,
      headers: new Headers({ 'content-type': type }),
      body: { getReader: () => reader },
    },
    push(text) {
      const value = enc.encode(text);
      if (waiting) {
        const w = waiting;
        waiting = null;
        w({ value, done: false });
      } else queue.push(value);
    },
    end() {
      ended = true;
      if (waiting) {
        const w = waiting;
        waiting = null;
        w({ done: true });
      }
    },
  };
}
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe('openSupportStream', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const make = (responses, handlers = {}) => {
    const fetchFn = vi.fn(async () => {
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return next.res;
    });
    const calls = { open: 0, events: [], polls: 0, modes: [] };
    const close = openSupportStream(
      '/stream',
      {
        onOpen: () => (calls.open += 1),
        onEvent: (e, d) => calls.events.push([e, d]),
        onPoll: () => (calls.polls += 1),
        onMode: (m) => calls.modes.push(m),
        ...handlers,
      },
      { fetchFn }
    );
    return { fetchFn, calls, close };
  };

  it('opens, hands out the events, and asks the page to fetch on open', async () => {
    const r = fakeResponse();
    const { calls, fetchFn } = make([r]);
    await settle();
    expect(calls.open).toBe(1);
    expect(fetchFn).toHaveBeenCalledWith('/stream', expect.objectContaining({ credentials: 'same-origin' }));
    r.push('retry: 3000\n\n: hb\n\nevent: message\ndata: {"ticketId":1,"id":2}\n\n');
    await settle();
    expect(calls.events).toEqual([['message', { ticketId: 1, id: 2 }]]);
    expect(calls.modes).toEqual(['live']);
  });

  it('drops a connection that has sent nothing for 45 seconds and connects again after the retry wait', async () => {
    const first = fakeResponse();
    const second = fakeResponse();
    const { calls, fetchFn } = make([first, second]);
    await settle();
    first.push(': heartbeat\n\n'); // a heartbeat keeps it alive
    await settle();
    await vi.advanceTimersByTimeAsync(44_000);
    first.push(': heartbeat\n\n');
    await settle();
    await vi.advanceTimersByTimeAsync(44_000);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000); // 46 s without a byte
    await vi.advanceTimersByTimeAsync(3000); // the retry wait
    expect(fetchFn).toHaveBeenCalledTimes(2);
    await settle();
    expect(calls.open).toBe(2);
  });

  it('polls every 6 seconds after three failures in a row', async () => {
    const down = () => fakeResponse({ status: 502, type: 'text/html' });
    const { calls, fetchFn } = make([down(), down(), down(), down()]);
    await settle();
    await vi.advanceTimersByTimeAsync(3000);
    await vi.advanceTimersByTimeAsync(3000);
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(calls.modes.at(-1)).toBe('poll');
    expect(calls.polls).toBe(1); // at once
    await vi.advanceTimersByTimeAsync(6000);
    expect(calls.polls).toBe(2);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(calls.polls).toBe(4);
    expect(fetchFn).toHaveBeenCalledTimes(3); // and no more streaming
  });

  it('a network error and a stream that ends without a word count as failures too', async () => {
    const ended = fakeResponse();
    const { calls, fetchFn } = make([new TypeError('Failed to fetch'), ended, fakeResponse()]);
    await settle();
    await vi.advanceTimersByTimeAsync(3000);
    await settle();
    ended.end();
    await settle();
    await vi.advanceTimersByTimeAsync(3000);
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(calls.open).toBe(2);
  });

  it('a good connection resets the count of failures', async () => {
    const bad = () => new TypeError('x');
    const good = fakeResponse();
    const again = fakeResponse();
    const { calls, fetchFn } = make([bad(), bad(), good, bad(), again]);
    await settle();
    await vi.advanceTimersByTimeAsync(3000);
    await vi.advanceTimersByTimeAsync(3000);
    await settle();
    expect(calls.open).toBe(1);
    good.end(); // one failure again (not three: the good connection reset the count)
    await settle();
    await vi.advanceTimersByTimeAsync(3000); // a bad one: two failures
    await vi.advanceTimersByTimeAsync(3000);
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(5);
    expect(calls.open).toBe(2);
    expect(calls.modes).not.toContain('poll');
    expect(calls.modes.at(-1)).toBe('live');
  });

  it('bye "replaced": polls and does not reconnect (it would push the other tab out)', async () => {
    const r = fakeResponse();
    const { calls, fetchFn } = make([r]);
    await settle();
    r.push('event: bye\ndata: {"reason":"replaced"}\n\n');
    await settle();
    expect(calls.modes.at(-1)).toBe('poll');
    expect(calls.polls).toBe(1);
    await vi.advanceTimersByTimeAsync(6000);
    expect(calls.polls).toBe(2);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(calls.events).toEqual([]);
  });

  it('bye "timeout" and "error" are failures and the connection is made again', async () => {
    for (const reason of ['timeout', 'error']) {
      const a = fakeResponse();
      const b = fakeResponse();
      const { fetchFn, calls, close } = make([a, b]);
      await settle();
      a.push(`event: bye\ndata: {"reason":"${reason}"}\n\n`);
      await settle();
      await vi.advanceTimersByTimeAsync(3000);
      await settle();
      expect(fetchFn).toHaveBeenCalledTimes(2);
      expect(calls.open).toBe(2);
      close();
    }
  });

  it('any other bye ends the stream: one check, no reconnect', async () => {
    const r = fakeResponse();
    const { calls, fetchFn } = make([r]);
    await settle();
    r.push('event: bye\ndata: {"reason":"access"}\n\n');
    await settle();
    expect(calls.modes.at(-1)).toBe('over');
    expect(calls.polls).toBe(1);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(calls.polls).toBe(1);
  });

  it('a 404 (the server answers every refusal like that) ends the stream with one check', async () => {
    const { calls, fetchFn } = make([fakeResponse({ status: 404, type: 'application/json' })]);
    await settle();
    expect(calls.modes.at(-1)).toBe('over');
    expect(calls.polls).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('after "replaced" it keeps polling, and goes live again after a minute when the place is free', async () => {
    const first = fakeResponse();
    const second = fakeResponse();
    const { calls, fetchFn, close } = make([first, second]);
    await settle();
    first.push('event: bye\ndata: {"reason":"replaced"}\n\n');
    await settle();
    expect(calls.modes.at(-1)).toBe('poll');
    await vi.advanceTimersByTimeAsync(59_000);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(calls.modes.at(-1)).toBe('live');
    expect(calls.open).toBe(2);
    // Polling stopped: only the live stream is left.
    const polls = calls.polls;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls.polls).toBe(polls);
    close();
  });

  it('a failed try to go live again keeps polling and waits twice as long for the next', async () => {
    const first = fakeResponse();
    const { calls, fetchFn, close } = make([
      first,
      new Error('offline'),
      new Error('still offline'),
      fakeResponse(),
    ]);
    await settle();
    first.push('event: bye\ndata: {"reason":"replaced"}\n\n');
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(calls.modes.at(-1)).toBe('poll');
    const before = calls.polls;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls.polls).toBeGreaterThan(before); // polling went on
    expect(fetchFn).toHaveBeenCalledTimes(2); // and the next try is not yet due (120 s)
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(240_000);
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(4);
    expect(calls.modes.at(-1)).toBe('live');
    close();
  });

  it('a tab that keeps being replaced waits longer each time, so visible tabs do not push each other out in turn', async () => {
    const [first, second, third, fourth] = [fakeResponse(), fakeResponse(), fakeResponse(), fakeResponse()];
    const { fetchFn, close } = make([first, second, third, fourth]);
    await settle();
    first.push('event: bye\ndata: {"reason":"replaced"}\n\n');
    await settle();
    await vi.advanceTimersByTimeAsync(60_000); // the first retry: after a minute
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(2);
    // it connected, and was replaced again at once: the next wait is not a minute again, but two
    second.push('event: bye\ndata: {"reason":"replaced"}\n\n');
    await settle();
    await vi.advanceTimersByTimeAsync(119_000);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(3);
    third.push('event: bye\ndata: {"reason":"replaced"}\n\n');
    await settle();
    await vi.advanceTimersByTimeAsync(239_000); // and then four
    expect(fetchFn).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(4);
    close();
  });

  it('after "over" it looks again after a minute: access that came back opens the stream', async () => {
    const gone = fakeResponse({ status: 404, type: 'application/json' });
    const back = fakeResponse();
    const { calls, fetchFn, close } = make([gone, back]);
    await settle();
    expect(calls.modes.at(-1)).toBe('over');
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(calls.modes.at(-1)).toBe('live');
    close();
  });

  it('does not try to go live while the page is hidden', async () => {
    const first = fakeResponse();
    const { fetchFn, calls, close } = make([first, fakeResponse()]);
    await settle();
    first.push('event: bye\ndata: {"reason":"replaced"}\n\n');
    await settle();
    let state = 'hidden';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    await vi.advanceTimersByTimeAsync(180_000);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    state = 'visible';
    await vi.advanceTimersByTimeAsync(61_000);
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(calls.modes.at(-1)).toBe('live');
    close();
    delete document.visibilityState;
  });

  it('close() stops everything', async () => {
    const r = fakeResponse();
    const { calls, fetchFn, close } = make([r, fakeResponse()]);
    await settle();
    close();
    r.end();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(calls.polls).toBe(0);
  });
});

describe('prepareImage', () => {
  const file = (type, size = 10, name = 'a') => {
    const f = new File([new Uint8Array(4)], name, { type });
    Object.defineProperty(f, 'size', { value: size });
    return f;
  };

  it('takes PNG, JPEG, WebP and GIF and nothing else', async () => {
    for (const type of ['image/png', 'image/jpeg', 'image/webp', 'image/gif']) {
      expect((await prepareImage(file(type), { scale: async () => null })).ok).toBe(true);
    }
    for (const type of ['image/svg+xml', 'application/pdf', 'text/html', '']) {
      const out = await prepareImage(file(type));
      expect(out).toEqual({ ok: false, error: 'Use a PNG, JPEG, WebP or GIF image.' });
    }
    expect((await prepareImage(null)).ok).toBe(false);
  });

  it('refuses a picture over 8 MB: a GIF as it is, a still after it was scaled', async () => {
    expect(IMAGE_LIMITS.maxBytes).toBe(8 * 1024 * 1024);
    const over = IMAGE_LIMITS.maxBytes + 1;
    expect((await prepareImage(file('image/gif', over))).ok).toBe(false);
    expect((await prepareImage(file('image/gif', IMAGE_LIMITS.maxBytes))).ok).toBe(true);
    // a still is scaled first: a big photo that comes out small is sent, one that cannot be scaled is not
    const small = file('image/jpeg', 1000);
    expect(await prepareImage(file('image/jpeg', over), { scale: async () => small })).toEqual({
      ok: true,
      file: small,
    });
    const refused = await prepareImage(file('image/jpeg', over), { scale: async () => null });
    expect(refused.ok).toBe(false);
    expect(refused.error).toMatch(/larger than 8 MB/);
    // a scaler that fails is "cannot scale"
    expect(
      (await prepareImage(file('image/png', over), { scale: async () => Promise.reject(new Error('x')) })).ok
    ).toBe(false);
    expect(
      (await prepareImage(file('image/png', 5), { scale: async () => Promise.reject(new Error('x')) })).ok
    ).toBe(true);
  });
});
