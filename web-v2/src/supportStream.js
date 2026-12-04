// The live connection of the member's web ticket pages: ONE stream per page (a browser allows six connections per
// origin on HTTP/1.1), read with fetch so that the server's heartbeat (an SSE comment, which EventSource never shows
// to a script) can be watched. What it carries is only "something changed" (ids, a status, a name for "is typing"):
// the page fetches the content from the normal endpoints, which do the access check. It never needs to be perfect,
// because the page falls back to polling at the pace the dashboard has always had.
//
//   - on open the page fetches everything after the last message it knows (`onOpen`);
//   - no byte (not even a heartbeat) for 45 seconds: the connection is dropped and made again after the server's
//     `retry:` (3 seconds);
//   - three failures in a row (a refused connection, a drop, a lost heartbeat): polling every 6 seconds (`onPoll`);
//   - `bye { reason: 'replaced' }`: another tab of this person took the place. Polling, and no quick reconnect (it would
//     push the other tab out, and the two would take turns);
//   - `bye { reason: 'timeout' | 'error' }`: the server could not tell if the person still has access. Counted as
//     a failure, and the connection is made again;
//   - any other `bye` (access is gone, web tickets were switched off, the link was replaced): the stream is over, the
//     page checks once and shows what the server then says (a "not found" when access is gone);
//   - polling and "over" are not forever: the page tries the live connection again after a wait that doubles each time
//     (a minute, then two, up to ten), and only while the page is visible. A tab that was pushed out by another one
//     therefore comes back when that one has closed, and a person whose access was restored is not stuck.
//
// There is no replay: the page knows which message ids it has, and asks for the rest.

export const STREAM_DEFAULTS = Object.freeze({
  /** Without a byte for this long the connection counts as dead. */
  watchdogMs: 45_000,
  /** The wait before a new connection when the server has not said (its `retry:` is 3000). */
  retryMs: 3000,
  /** Failures in a row before the page polls instead. */
  maxFailures: 3,
  /** The poll interval. */
  pollMs: 6000,
  /** How long polling (or "over") lasts before live is tried again; doubles on each new failure. */
  liveRetryMs: 60_000,
  /** The longest wait between two tries of the live connection. */
  liveRetryMaxMs: 10 * 60_000,
});

/**
 * Read the events out of a piece of an event stream. Returns what was complete and what is left over for the next
 * piece. A comment line (the heartbeat) has `comment: true`; a `retry:` line sets `retryMs`.
 * @param {string} buffer
 * @returns {{ events: Array<{ event?: string, data?: unknown, comment?: boolean, retryMs?: number }>, rest: string }}
 */
export function parseStream(buffer) {
  const events = [];
  const blocks = buffer.split(/\r?\n\r?\n/);
  const rest = blocks.pop() ?? '';
  for (const block of blocks) {
    let event = 'message';
    const data = [];
    let seen = false;
    let comment = false;
    let retryMs;
    for (const line of block.split(/\r?\n/)) {
      if (!line) continue;
      if (line.startsWith(':')) {
        comment = true;
      } else if (line.startsWith('event:')) {
        event = line.slice(6).trim();
        seen = true;
      } else if (line.startsWith('data:')) {
        data.push(line.slice(5).replace(/^ /, ''));
        seen = true;
      } else if (line.startsWith('retry:')) {
        const n = Number(line.slice(6).trim());
        if (Number.isFinite(n) && n >= 0) retryMs = n;
      }
    }
    if (seen && data.length) {
      try {
        events.push({ event, data: JSON.parse(data.join('\n')) });
      } catch {
        // an event that is not JSON is not one of ours: skip it
      }
    } else if (retryMs !== undefined) {
      events.push({ retryMs });
    } else if (comment) {
      events.push({ comment: true });
    }
  }
  return { events, rest };
}

/**
 * Open the stream and keep it open (or poll). Returns `close()`.
 * @param {string} url
 * @param {{
 *   onOpen?: () => void,
 *   onEvent?: (event: string, data: any) => void,
 *   onPoll?: () => void,
 *   onMode?: (mode: 'live' | 'poll' | 'over') => void,
 * }} handlers
 * @param {{ fetchFn?: typeof fetch, watchdogMs?: number, retryMs?: number, maxFailures?: number, pollMs?: number }} [options]
 */
export function openSupportStream(url, handlers = {}, options = {}) {
  const { onOpen, onEvent, onPoll, onMode } = handlers;
  const o = { ...STREAM_DEFAULTS, ...options };
  const fetchFn = options.fetchFn ?? ((...args) => fetch(...args));
  let closed = false;
  let failures = 0;
  let retryMs = o.retryMs;
  let controller = null;
  let watchdog = null;
  let retryTimer = null;
  let pollTimer = null;
  let liveRetryTimer = null;
  let liveBackoff = o.liveRetryMs;
  // Once another tab of this person took this one's place, a quick retry would take the place back from it, and the
  // tabs would push each other out in turn. From then on the wait only grows; it never goes back to the short one.
  let wasReplaced = false;
  let mode = null;

  const setMode = (next) => {
    if (mode === next) return;
    mode = next;
    onMode?.(next);
  };

  const stopTimers = () => {
    clearTimeout(watchdog);
    clearTimeout(retryTimer);
    watchdog = retryTimer = null;
  };

  /** Try the live connection again after the current wait, if the page is visible then (else look again later). */
  function scheduleLiveRetry() {
    if (closed) return;
    clearTimeout(liveRetryTimer);
    liveRetryTimer = setTimeout(() => {
      if (closed) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        scheduleLiveRetry();
        return;
      }
      liveBackoff = Math.min(liveBackoff * 2, o.liveRetryMaxMs);
      // One failure of this try sends it back to polling (or "over"); polling goes on until the connection is made.
      failures = o.maxFailures - 1;
      connect();
    }, liveBackoff);
  }

  function startPolling() {
    stopTimers();
    controller?.abort();
    setMode('poll');
    scheduleLiveRetry();
    if (pollTimer || closed) return;
    pollTimer = setInterval(() => onPoll?.(), o.pollMs);
    onPoll?.();
  }

  function fail() {
    if (closed) return;
    stopTimers();
    controller?.abort();
    // A try of the live connection from polling (or "over") that failed: stay as we were, try again later.
    if (mode === 'poll' || mode === 'over') {
      scheduleLiveRetry();
      return;
    }
    failures += 1;
    if (failures >= o.maxFailures) {
      startPolling();
      return;
    }
    retryTimer = setTimeout(connect, retryMs);
  }

  const armWatchdog = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(fail, o.watchdogMs);
  };

  /** What a `bye` means (see the top of the file). */
  function onBye(reason) {
    if (reason === 'timeout' || reason === 'error') return fail();
    stopTimers();
    controller?.abort();
    if (reason === 'replaced') {
      wasReplaced = true;
      return startPolling();
    }
    // Access is gone (or the feature was switched off): no more streaming; one check shows what the server says, and
    // live is tried again later.
    setMode('over');
    onPoll?.();
    scheduleLiveRetry();
    return undefined;
  }

  async function connect() {
    if (closed) return;
    controller = new AbortController();
    const mine = controller;
    try {
      armWatchdog();
      const res = await fetchFn(url, {
        credentials: 'same-origin',
        signal: mine.signal,
        headers: { Accept: 'text/event-stream' },
      });
      if (closed || mine.signal.aborted) return;
      const type = res.headers?.get?.('content-type') ?? '';
      if (!res.ok || !res.body || !type.includes('text/event-stream')) {
        // 404: the server answers every refusal like that, and polling will show it; 429: too many connections.
        if (res.status === 404) {
          stopTimers();
          setMode('over');
          onPoll?.();
          scheduleLiveRetry();
          return;
        }
        fail();
        return;
      }
      failures = 0;
      if (!wasReplaced) liveBackoff = o.liveRetryMs;
      clearTimeout(liveRetryTimer);
      clearInterval(pollTimer);
      pollTimer = null;
      setMode('live');
      onOpen?.();
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (closed || mine.signal.aborted) return;
        if (done) break;
        armWatchdog();
        buffer += decoder.decode(value, { stream: true });
        const { events, rest } = parseStream(buffer);
        buffer = rest.length > 65_536 ? '' : rest;
        for (const e of events) {
          if (e.retryMs !== undefined) retryMs = e.retryMs;
          if (e.event === 'bye') {
            onBye(e.data?.reason);
            return;
          }
          if (e.event) onEvent?.(e.event, e.data);
        }
      }
      // The server ended the stream without a word.
      if (!closed && !mine.signal.aborted) fail();
    } catch {
      if (!closed && !mine.signal.aborted) fail();
    }
  }

  connect();

  return function close() {
    closed = true;
    stopTimers();
    clearTimeout(liveRetryTimer);
    clearInterval(pollTimer);
    pollTimer = null;
    controller?.abort();
  };
}
