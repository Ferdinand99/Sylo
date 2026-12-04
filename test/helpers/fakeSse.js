// A response object that records what is written to it, for the tests of the live-update hub and of what publishes to it.
import { EventEmitter } from 'node:events';

/** A response that records what is written to it. */
export function fakeRes() {
  const res = new EventEmitter();
  Object.assign(res, {
    headersSent: false,
    destroyed: false,
    writableEnded: false,
    writableLength: 0,
    chunks: [],
    status: null,
    headers: null,
    fail: false,
    socket: { setTimeout() {}, setNoDelay() {} },
    writeHead(code, headers) {
      this.status = code;
      this.headers = headers;
      this.headersSent = true;
    },
    write(chunk) {
      if (this.fail) throw new Error('socket closed');
      this.chunks.push(String(chunk));
      return true;
    },
    flushHeaders() {},
    end() {
      this.writableEnded = true;
      this.emit('close');
    },
    destroy() {
      this.destroyed = true;
      this.emit('close');
    },
  });
  res.text = () => res.chunks.join('');
  /** The parsed events written so far. */
  res.events = () =>
    res
      .text()
      .split('\n\n')
      .filter((b) => b.startsWith('event: '))
      .map((b) => {
        const [e, d] = b.split('\n');
        return { event: e.slice(7), data: JSON.parse(d.slice(6)) };
      });
  return res;
}
