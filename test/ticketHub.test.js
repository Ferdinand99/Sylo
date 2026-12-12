// The live-update hub: events are "something changed" with ids and never content, they stay inside their topic and
// their access level, the number of streams is bounded, and nothing is left behind when a stream goes away.
import './helpers/tmpDb.js';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  HEARTBEAT_MS,
  KEEPALIVE_MS,
  MAX_BUFFERED_BYTES,
  MAX_STREAMS,
  MAX_STREAMS_PER_KIND,
  MAX_STREAMS_PER_OWNER,
  RECHECK_TIMEOUT_MS,
  RETRY_MS,
  _heartbeatTimer,
  _hubStats,
  _resetHub,
  closeGuild,
  closeTopic,
  closeUserStreams,
  hasMemberStream,
  memberTopic,
  openSse,
  publishMember,
  publishStaff,
  staffTopic,
  subscribe,
} from '../src/web/lib/ticketHub.js';
import { fakeRes } from './helpers/fakeSse.js';

const G = '900000000000000001';
const G2 = '900000000000000002';
const FG = 'fluxer:900000000000000003';

afterEach(() => _resetHub());

const settle = () => new Promise((r) => setImmediate(r));

test('a stream starts as an event stream with the headers and the retry time the plan names', () => {
  const res = fakeRes();
  const un = subscribe(memberTopic(G, '111'), res, { owner: 'o' });
  assert.equal(typeof un, 'function');
  assert.equal(res.status, 200);
  assert.equal(res.headers['Content-Type'], 'text/event-stream');
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.equal(res.headers['X-Accel-Buffering'], 'no');
  assert.equal(res.text(), `retry: ${RETRY_MS}\n\n`);
  assert.equal(RETRY_MS, 3000);
  assert.equal(HEARTBEAT_MS, 25_000);
  // openSse twice does not write twice
  openSse(res);
  assert.equal(res.text(), `retry: 3000\n\n`);
});

test('a member event reaches that member in that server and nobody else', () => {
  const mine = fakeRes();
  const mineTab2 = fakeRes();
  const otherMember = fakeRes();
  const otherServer = fakeRes();
  const staff = fakeRes();
  subscribe(memberTopic(G, '111'), mine, { owner: 'acc-1' });
  subscribe(memberTopic(G, '111'), mineTab2, { owner: 'acc-1' });
  subscribe(memberTopic(G, '222'), otherMember, { owner: 'acc-2' });
  subscribe(memberTopic(G2, '111'), otherServer, { owner: 'acc-4' });
  subscribe(staffTopic(G), staff, { owner: 'acc-3', level: 'edit' });

  assert.equal(publishMember(G, '111', 'message', { ticketId: 7, id: 41 }), 2);
  assert.deepEqual(mine.events(), [{ event: 'message', data: { ticketId: 7, id: 41 } }]);
  assert.deepEqual(mineTab2.events(), mine.events());
  assert.deepEqual(otherMember.events(), []);
  assert.deepEqual(otherServer.events(), [], 'the same user id in another server is another topic');
  assert.deepEqual(staff.events(), [], 'a member event never reaches the staff stream');
  assert.equal(publishMember(G, '999', 'message', { ticketId: 7, id: 41 }), 0, 'nobody is listening for 999');
});

test('a staff event reaches that server’s staff streams only, never a member stream', () => {
  const staff = fakeRes();
  const otherStaff = fakeRes();
  const member = fakeRes();
  subscribe(staffTopic(G), staff, { owner: 'a', level: 'inbox' });
  subscribe(staffTopic(G2), otherStaff, { owner: 'b', level: 'edit' });
  subscribe(memberTopic(G, '111'), member, { owner: 'c' });
  assert.equal(publishStaff(G, 'ticket', { ticketId: 3, change: 'created' }), 1);
  assert.deepEqual(staff.events(), [{ event: 'ticket', data: { ticketId: 3, change: 'created' } }]);
  assert.deepEqual(otherStaff.events(), []);
  assert.deepEqual(member.events(), []);
});

test('an event never carries message content: only its own fields are sent', () => {
  const member = fakeRes();
  const staff = fakeRes();
  subscribe(memberTopic(G, '111'), member, { owner: 'm' });
  subscribe(staffTopic(G), staff, { owner: 's', level: 'edit' });
  publishMember(G, '111', 'message', {
    ticketId: 7,
    id: 41,
    content: 'SECRET TEXT',
    text: 'SECRET TEXT',
    attachments: ['https://x/SECRET'],
    note: 'internal',
  });
  publishStaff(G, 'message', { ticketId: 7, id: 41, content: 'SECRET TEXT', preview: 'SECRET TEXT' });
  publishStaff(G, 'note', { ticketId: 7, id: 5, content: 'SECRET NOTE' });
  publishStaff(G, 'typing', { ticketId: 7, side: 'member', name: 'Ada', draft: 'SECRET TEXT' });
  publishMember(G, '111', 'typing', { ticketId: 7, name: 'Nova', draft: 'SECRET TEXT' });
  publishMember(G, '111', 'ticket', {
    ticketId: 7,
    status: 'open',
    waitingOn: 'member',
    content: 'SECRET TEXT',
  });
  for (const res of [member, staff]) {
    assert.ok(res.events().length > 0);
    assert.equal(res.text().includes('SECRET'), false, 'no text of any kind went out');
  }
  assert.deepEqual(member.events()[0].data, { ticketId: 7, id: 41 });
});

test('an event with a missing or wrong field, or an unknown name, is dropped', () => {
  const member = fakeRes();
  const staff = fakeRes();
  subscribe(memberTopic(G, '111'), member, { owner: 'm' });
  subscribe(staffTopic(G), staff, { owner: 's', level: 'edit' });
  for (const [event, data] of [
    ['message', { ticketId: 7 }],
    ['message', { ticketId: '7', id: 1 }],
    ['message', { ticketId: 7.5, id: 1 }],
    ['message', { ticketId: -1, id: 1 }],
    ['message', null],
    ['message', 'text'],
    ['ticket', { ticketId: 7, status: 'deleted', waitingOn: 'staff' }],
    ['ticket', { ticketId: 7, status: 'open', waitingOn: 'nobody' }],
    ['typing', { ticketId: 7, name: '' }],
    ['typing', { ticketId: 7, name: 42 }],
    ['note', { ticketId: 7, id: 1 }], // a note is not a member event
    ['unknown', { ticketId: 7, id: 1 }],
    ['__proto__', { ticketId: 7, id: 1 }],
    ['constructor', { ticketId: 7, id: 1 }],
  ]) {
    assert.equal(publishMember(G, '111', event, data), 0, `${event} ${JSON.stringify(data)}`);
  }
  for (const [event, data] of [
    ['ticket', { ticketId: 7, change: 'deleted' }],
    ['typing', { ticketId: 7, side: 'both', name: 'x' }],
    ['message', { id: 1 }],
    ['bye-bye', {}],
  ]) {
    assert.equal(publishStaff(G, event, data), 0, `${event} ${JSON.stringify(data)}`);
  }
  assert.deepEqual(member.events(), []);
  assert.deepEqual(staff.events(), []);
});

test('the name in "is typing" is one short line, whatever was passed', () => {
  const res = fakeRes();
  subscribe(memberTopic(G, '111'), res, { owner: 'o' });
  publishMember(G, '111', 'typing', { ticketId: 1, name: 'Nova\nevent: bye\ndata: {}\n\n' });
  publishMember(G, '111', 'typing', { ticketId: 1, name: 'x'.repeat(500) });
  const events = res.events();
  assert.equal(events.length, 2, 'no extra event can be forged through the name');
  assert.ok(events.every((e) => e.event === 'typing'));
  assert.ok(!events[0].data.name.includes('\n'));
  assert.equal([...events[1].data.name].length, 80);
});

test('a note and "is typing" reach Inbox and higher, never View; a View stream still hears that a ticket moved', () => {
  const view = fakeRes();
  const inbox = fakeRes();
  const edit = fakeRes();
  subscribe(staffTopic(G), view, { owner: 'v', level: 'view' });
  subscribe(staffTopic(G), inbox, { owner: 'i', level: 'inbox' });
  subscribe(staffTopic(G), edit, { owner: 'e', level: 'edit' });
  const none = fakeRes();
  subscribe(staffTopic(G), none, { owner: 'n' }); // no level given: the lowest
  assert.equal(publishStaff(G, 'note', { ticketId: 1, id: 2 }), 2);
  assert.equal(publishStaff(G, 'typing', { ticketId: 1, side: 'member', name: 'Ada' }), 2);
  assert.equal(publishStaff(G, 'ticket', { ticketId: 1, change: 'message' }), 4);
  assert.equal(publishStaff(G, 'message', { ticketId: 1, id: 3 }), 4);
  assert.deepEqual(
    view.events().map((e) => e.event),
    ['ticket', 'message']
  );
  assert.deepEqual(
    none.events().map((e) => e.event),
    ['ticket', 'message']
  );
  assert.deepEqual(
    inbox.events().map((e) => e.event),
    ['note', 'typing', 'ticket', 'message']
  );
  // a caller can raise what an event needs, never lower it
  assert.equal(publishStaff(G, 'ticket', { ticketId: 1, change: 'status' }, { minLevel: 'edit' }), 1);
  assert.equal(
    publishStaff(G, 'note', { ticketId: 1, id: 9 }, { minLevel: 'view' }),
    2,
    'a note still needs Inbox'
  );
});

test('two member streams per account: a third closes the oldest one instead of being refused', () => {
  assert.deepEqual({ ...MAX_STREAMS_PER_KIND }, { member: 2, staff: 3 });
  assert.equal(MAX_STREAMS_PER_OWNER, 5, 'both kinds together stay within the five a browser can spare');
  const open = [];
  for (let i = 0; i < 2; i++) {
    const res = fakeRes();
    const un = subscribe(memberTopic(G, '111'), res, { owner: 'acc-1' });
    assert.equal(typeof un, 'function');
    open.push({ res, un });
  }
  const third = fakeRes();
  assert.equal(typeof subscribe(memberTopic(G, '111'), third, { owner: 'acc-1' }), 'function');
  assert.equal(third.status, 200, 'the new stream is open');
  assert.deepEqual(
    open[0].res.events(),
    [{ event: 'bye', data: { reason: 'replaced' } }],
    'the oldest was told'
  );
  assert.equal(open[0].res.writableEnded, true);
  assert.equal(open[1].res.writableEnded, false, 'the other stays');
  assert.equal(_hubStats().streams, 2);
  // the account counts across servers and topics, and others are not affected
  assert.equal(typeof subscribe(memberTopic(G, '222'), fakeRes(), { owner: 'acc-2' }), 'function');
  const other = fakeRes();
  assert.equal(typeof subscribe(memberTopic(G2, '111'), other, { owner: 'acc-1' }), 'function');
  assert.equal(open[1].res.writableEnded, true, 'the next oldest of acc-1 made room');
  assert.equal(_hubStats().streams, 3);
  // a dead connection that never closed does not lock the account out: tabs keep opening
  for (let i = 0; i < 20; i++) {
    assert.equal(typeof subscribe(memberTopic(G, '111'), fakeRes(), { owner: 'acc-1' }), 'function');
  }
  assert.equal(_hubStats().streams, 3, 'acc-1 never holds more than two member streams');
  // maxPerOwner can lower the share for an owner
  const lone = fakeRes();
  subscribe(memberTopic(G, '333'), lone, { owner: 'acc-3', maxPerOwner: 1 });
  const next = fakeRes();
  subscribe(memberTopic(G, '333'), next, { owner: 'acc-3', maxPerOwner: 1 });
  assert.equal(lone.writableEnded, true);
});

test('member streams and staff streams of one account have a cap each, and together never pass five', () => {
  const members = [];
  const inboxes = [];
  for (let i = 0; i < MAX_STREAMS_PER_KIND.member; i++) {
    const m = fakeRes();
    subscribe(memberTopic(G, '444'), m, { owner: 'acc-5' });
    members.push(m);
  }
  for (let i = 0; i < MAX_STREAMS_PER_KIND.staff; i++) {
    const st = fakeRes();
    subscribe(staffTopic(G), st, { owner: 'acc-5', level: 'inbox' });
    inboxes.push(st);
  }
  for (const res of [...members, ...inboxes]) assert.equal(res.writableEnded, false, 'a full set fits');
  assert.equal(_hubStats().streams, 5);
  // one more inbox tab replaces the oldest inbox tab only
  subscribe(staffTopic(G), fakeRes(), { owner: 'acc-5', level: 'inbox' });
  assert.deepEqual(inboxes[0].events(), [{ event: 'bye', data: { reason: 'replaced' } }]);
  for (const res of [...members, ...inboxes.slice(1)]) assert.equal(res.writableEnded, false);
  // and one more member tab replaces the oldest member tab only
  subscribe(memberTopic(G, '444'), fakeRes(), { owner: 'acc-5' });
  assert.deepEqual(members[0].events(), [{ event: 'bye', data: { reason: 'replaced' } }]);
  for (const res of [...members.slice(1), ...inboxes.slice(1)]) assert.equal(res.writableEnded, false);
  assert.equal(_hubStats().streams, 5, 'never more than five for one account');
});

test('maxPerOwner must be a whole number of at least 1: NaN does not switch the cap off', () => {
  for (const bad of [Number.NaN, 0, -1, 1.5, Infinity, '2', null, {}]) {
    const res = fakeRes();
    assert.throws(
      () => subscribe(memberTopic(G, '555'), res, { owner: 'acc-6', maxPerOwner: bad }),
      TypeError,
      String(bad)
    );
    assert.equal(res.headersSent, false, 'nothing was written');
  }
  assert.equal(_hubStats().streams, 0);
  assert.equal(
    typeof subscribe(memberTopic(G, '555'), fakeRes(), { owner: 'acc-6', maxPerOwner: 2 }),
    'function'
  );
  assert.equal(
    typeof subscribe(memberTopic(G, '555'), fakeRes(), { owner: 'acc-6', maxPerOwner: undefined }),
    'function'
  );
});

test('the owner is required: without one the share would be everybody on the topic', () => {
  for (const owner of [undefined, null, '', 5, {}]) {
    const res = fakeRes();
    assert.throws(() => subscribe(staffTopic(G), res, { owner, level: 'inbox' }), TypeError, String(owner));
    assert.equal(res.headersSent, false);
  }
  assert.throws(() => subscribe(staffTopic(G), fakeRes()), TypeError);
  assert.equal(_hubStats().streams, 0);
  // six staff of one server, each with their own account, are six streams
  for (let i = 0; i < 6; i++) {
    assert.equal(typeof subscribe(staffTopic(G), fakeRes(), { owner: `staff-${i}` }), 'function');
  }
  assert.equal(_hubStats().streams, 6);
});

test('the socket gets TCP keep-alive, so a peer that vanished is found sooner', () => {
  const calls = [];
  const res = fakeRes();
  res.socket.setKeepAlive = (...args) => calls.push(args);
  subscribe(memberTopic(G, '111'), res, { owner: 'o' });
  assert.deepEqual(calls, [[true, KEEPALIVE_MS]]);
});

test('the recheck keeps a stream only on an explicit allow; every other answer ends it', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const answers = [
    // [answer, kind of stream, keeps?]
    [true, 'member', true],
    [{ ok: true }, 'member', true],
    [{ ok: true, extra: 1 }, 'staff', true],
    ['view', 'staff', true],
    ['inbox', 'staff', true],
    ['edit', 'staff', true],
    ['view', 'member', false], // a level name means nothing for a member stream
    ['login', 'staff', false], // what ticketAccessLevel says for a session that is gone
    ['none', 'staff', false],
    ['admin', 'staff', false],
    ['ok', 'staff', false],
    ['true', 'member', false],
    [{}, 'member', false],
    [{ allowed: true }, 'staff', false],
    [{ ok: 'yes' }, 'member', false],
    [{ ok: false }, 'member', false],
    [1, 'member', false],
    [[], 'staff', false],
    [false, 'member', false],
    [null, 'member', false],
    [undefined, 'staff', false],
    [0, 'member', false],
    ['', 'staff', false],
  ];
  const streams = answers.map(([answer, kind], i) => {
    const res = fakeRes();
    const topic = kind === 'staff' ? staffTopic(G) : memberTopic(G, String(1000 + i));
    subscribe(topic, res, { owner: `o-${i}`, level: 'inbox', everyMs: 1000, recheck: async () => answer });
    return res;
  });
  t.mock.timers.tick(1000);
  await settle();
  answers.forEach(([answer, kind, keeps], i) => {
    assert.equal(streams[i].writableEnded, !keeps, `${kind} stream, answer ${JSON.stringify(answer)}`);
    if (!keeps) assert.deepEqual(streams[i].events(), [{ event: 'bye', data: { reason: 'access' } }]);
  });
});

test('a recheck that never answers closes the stream after the timeout, and one that is slow but answers does not', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  assert.equal(RECHECK_TIMEOUT_MS, 10_000);
  const hung = fakeRes();
  subscribe(memberTopic(G, '111'), hung, { owner: 'a', everyMs: 1000, recheck: () => new Promise(() => {}) });
  const slow = fakeRes();
  let calls = 0;
  subscribe(memberTopic(G, '222'), slow, {
    owner: 'b',
    everyMs: 1000,
    recheckTimeoutMs: 5000,
    recheck: () => {
      calls++;
      return new Promise((resolve) => setTimeout(() => resolve(true), 2000));
    },
  });
  // Virtual time moves in steps with the promises settled in between, as real time does.
  const step = async (ms) => {
    for (let spent = 0; spent < ms; spent += 100) {
      t.mock.timers.tick(Math.min(100, ms - spent));
      await settle();
    }
  };
  await step(1000); // both checks start
  assert.equal(hung.writableEnded, false);
  await step(9_899);
  assert.equal(hung.writableEnded, false, 'not before the timeout');
  await step(101);
  assert.deepEqual(hung.events(), [{ event: 'bye', data: { reason: 'timeout' } }]);
  assert.equal(hung.writableEnded, true);
  // the slow one answered in time and is checked again
  assert.equal(slow.writableEnded, false);
  await step(5000);
  await step(5000);
  assert.ok(calls >= 2, `checked again (${calls})`);
  assert.equal(slow.writableEnded, false);
  assert.equal(_hubStats().streams, 1);
});

test('a recheck that answers after its timeout cannot bring a closed stream back or close another one', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  let answer;
  const res = fakeRes();
  subscribe(memberTopic(G, '111'), res, {
    owner: 'a',
    everyMs: 1000,
    recheckTimeoutMs: 100,
    recheck: () => new Promise((resolve) => (answer = resolve)),
  });
  const other = fakeRes();
  subscribe(memberTopic(G, '222'), other, { owner: 'b' });
  t.mock.timers.tick(1000);
  await settle();
  t.mock.timers.tick(100);
  await settle();
  assert.equal(res.writableEnded, true);
  answer(true);
  await settle();
  assert.deepEqual(_hubStats(), { streams: 1, topics: 1, owners: 1, heartbeat: true, timers: 0 });
  assert.equal(other.writableEnded, false);
});

test('closeUserStreams closes every member stream of one person, in one server or in all', () => {
  const a = fakeRes();
  const b = fakeRes();
  const c = fakeRes();
  const d = fakeRes();
  const staff = fakeRes();
  subscribe(memberTopic(G, '111'), a, { owner: 'a' });
  subscribe(memberTopic(G2, '111'), b, { owner: 'a2' });
  subscribe(memberTopic(G, '1111'), c, { owner: 'c' }); // another user whose id ends the same way
  subscribe(memberTopic(FG, '111'), d, { owner: 'a3' });
  subscribe(staffTopic(G), staff, { owner: 's' });
  assert.equal(closeUserStreams('111', G), 1);
  assert.deepEqual(a.events(), [{ event: 'bye', data: { reason: 'forgotten' } }]);
  assert.equal(b.writableEnded, false, 'another server is untouched');
  assert.equal(c.writableEnded, false, 'a user id that only ends the same is another user');
  assert.equal(closeUserStreams('111'), 2, 'in every server');
  assert.equal(b.writableEnded, true);
  assert.equal(d.writableEnded, true);
  assert.equal(c.writableEnded, false);
  assert.equal(staff.writableEnded, false);
  assert.equal(closeUserStreams('999'), 0);
  assert.equal(_hubStats().streams, 2);
});

test('at most 1000 streams in the whole process', () => {
  assert.equal(MAX_STREAMS, 1000);
  for (let i = 0; i < MAX_STREAMS; i++) {
    assert.equal(
      typeof subscribe(memberTopic(G, String(i + 1)), fakeRes(), { owner: `acc-${i}` }),
      'function',
      `stream ${i}`
    );
  }
  assert.equal(_hubStats().streams, 1000);
  const extra = fakeRes();
  assert.equal(subscribe(staffTopic(G), extra, { owner: 'one-more' }), null);
  assert.equal(extra.headersSent, false);
  assert.equal(_hubStats().streams, 1000);
});

test('a closed response unsubscribes: nothing is left in any table, and the heartbeat stops', () => {
  const a = fakeRes();
  const b = fakeRes();
  subscribe(memberTopic(G, '111'), a, { owner: 'x' });
  subscribe(staffTopic(G), b, { owner: 'y', level: 'inbox', recheck: async () => true, everyMs: 60_000 });
  assert.equal(hasMemberStream(G, '111'), true);
  assert.deepEqual(_hubStats(), { streams: 2, topics: 2, owners: 2, heartbeat: true, timers: 1 });
  a.emit('close');
  assert.equal(hasMemberStream(G, '111'), false);
  b.emit('error', new Error('reset'));
  assert.deepEqual(_hubStats(), { streams: 0, topics: 0, owners: 0, heartbeat: false, timers: 0 });
  assert.equal(_heartbeatTimer(), null);
  assert.equal(a.listenerCount('close'), 0, 'the hub stopped listening to the response');
  assert.equal(b.listenerCount('error'), 0);
  // events to a topic nobody listens to cost nothing
  assert.equal(publishMember(G, '111', 'message', { ticketId: 1, id: 1 }), 0);
});

test('a stream that goes away clears its access-check timer', () => {
  const cleared = [];
  const realClear = globalThis.clearTimeout;
  globalThis.clearTimeout = (handle) => {
    cleared.push(handle);
    return realClear(handle);
  };
  try {
    const res = fakeRes();
    const un = subscribe(memberTopic(G, '111'), res, {
      owner: 'x',
      everyMs: 60_000,
      recheck: async () => true,
    });
    assert.equal(_hubStats().timers, 1);
    un();
    assert.equal(cleared.length, 1, 'the pending check was cancelled, not left to fire later');
    const other = fakeRes();
    subscribe(memberTopic(G, '222'), other, { owner: 'y', everyMs: 60_000, recheck: async () => true });
    other.emit('close');
    assert.equal(cleared.length, 2);
  } finally {
    globalThis.clearTimeout = realClear;
  }
});

test('the unsubscribe function ends the response, and calling it again does nothing', () => {
  const res = fakeRes();
  const un = subscribe(memberTopic(G, '111'), res, { owner: 'x' });
  un();
  assert.equal(res.writableEnded, true);
  assert.deepEqual(_hubStats(), { streams: 0, topics: 0, owners: 0, heartbeat: false, timers: 0 });
  un();
  un();
  assert.deepEqual(_hubStats().streams, 0);
  // a second stream of the same account was not counted away by the repeated calls
  const first = fakeRes();
  const second = fakeRes();
  const unFirst = subscribe(memberTopic(G, '111'), first, { owner: 'x' });
  subscribe(memberTopic(G, '111'), second, { owner: 'x' });
  unFirst();
  unFirst();
  assert.equal(_hubStats().streams, 1);
  assert.equal(publishMember(G, '111', 'message', { ticketId: 1, id: 1 }), 1);
});

test('the heartbeat is a comment every 25 seconds, and its timer does not keep the process alive', (t) => {
  // the real timer is unref()ed
  const probe = fakeRes();
  subscribe(memberTopic(G, '111'), probe, { owner: 'p' });
  const timer = _heartbeatTimer();
  assert.ok(timer, 'a heartbeat runs while a stream is open');
  assert.equal(timer.hasRef(), false, 'the heartbeat timer is unref()ed');
  _resetHub();
  assert.equal(_heartbeatTimer(), null, 'and it is cleared when no stream is left');

  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const a = fakeRes();
  const b = fakeRes();
  subscribe(memberTopic(G, '111'), a, { owner: 'a' });
  subscribe(staffTopic(G), b, { owner: 'b' });
  t.mock.timers.tick(HEARTBEAT_MS - 1);
  assert.equal(a.text().includes(': hb'), false);
  t.mock.timers.tick(1);
  assert.ok(a.text().endsWith(': hb\n\n'));
  assert.ok(b.text().endsWith(': hb\n\n'));
  t.mock.timers.tick(HEARTBEAT_MS);
  assert.equal(a.text().split(': hb').length - 1, 2);
});

test('the access check runs every interval: a stream that lost access gets "bye" and is closed', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  let allowed = true;
  let calls = 0;
  const res = fakeRes();
  subscribe(memberTopic(G, '111'), res, {
    owner: 'm',
    everyMs: 60_000,
    recheck: async () => {
      calls++;
      return allowed;
    },
  });
  t.mock.timers.tick(59_999);
  await settle();
  assert.equal(calls, 0);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(calls, 1);
  assert.equal(res.writableEnded, false, 'access is still there');
  assert.equal(_hubStats().timers, 1, 'the next check is scheduled');
  allowed = false;
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(calls, 2);
  assert.deepEqual(res.events(), [{ event: 'bye', data: { reason: 'access' } }]);
  assert.equal(res.writableEnded, true);
  assert.deepEqual(_hubStats(), { streams: 0, topics: 0, owners: 0, heartbeat: false, timers: 0 });
  t.mock.timers.tick(10 * 60_000);
  await settle();
  assert.equal(calls, 2, 'no more checks for a closed stream');
});

test('a recheck can name the reason, can change a staff stream’s level, and one that throws closes the stream', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const named = fakeRes();
  subscribe(memberTopic(G, '111'), named, {
    owner: 'n',
    everyMs: 1000,
    recheck: async () => ({ ok: false, reason: 'left_server' }),
  });
  const bad = fakeRes();
  subscribe(memberTopic(G, '222'), bad, {
    owner: 'b',
    everyMs: 1000,
    recheck: async () => {
      throw new Error('database down');
    },
  });
  const level = fakeRes();
  let now = 'inbox';
  subscribe(staffTopic(G), level, { owner: 'l', level: 'inbox', everyMs: 1000, recheck: async () => now });
  assert.equal(publishStaff(G, 'note', { ticketId: 1, id: 1 }), 1);
  now = 'view';
  t.mock.timers.tick(1000);
  await settle();
  assert.deepEqual(named.events(), [{ event: 'bye', data: { reason: 'left_server' } }]);
  assert.deepEqual(bad.events(), [{ event: 'bye', data: { reason: 'error' } }], 'not knowing is not access');
  assert.equal(level.writableEnded, false, 'the staff stream stays, with the new level');
  assert.equal(publishStaff(G, 'note', { ticketId: 1, id: 2 }), 0, 'it no longer gets notes');
  assert.equal(publishStaff(G, 'ticket', { ticketId: 1, change: 'status' }), 1);
});

test('a recheck that takes long is not started again on top of itself', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  let running = 0;
  let max = 0;
  let release;
  const res = fakeRes();
  subscribe(memberTopic(G, '111'), res, {
    owner: 'slow',
    everyMs: 1000,
    recheck: () => {
      running++;
      max = Math.max(max, running);
      return new Promise((resolve) => {
        release = () => {
          running--;
          resolve(true);
        };
      });
    },
  });
  t.mock.timers.tick(1000);
  await settle();
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(max, 1);
  release();
  await settle();
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(max, 1);
  // a stream that closed while its check was running is not revived by the answer
  const un = subscribe(memberTopic(G, '333'), fakeRes(), {
    owner: 'late',
    everyMs: 1000,
    recheck: () => new Promise((resolve) => setTimeout(() => resolve(true), 10)),
  });
  t.mock.timers.tick(1000);
  un();
  t.mock.timers.tick(10);
  await settle();
  assert.equal(_hubStats().owners, 1, 'only the first stream is left');
});

test('a client that does not read is dropped when its buffer grows, and a failing write removes the stream', () => {
  const slow = fakeRes();
  subscribe(memberTopic(G, '111'), slow, { owner: 's' });
  slow.writableLength = MAX_BUFFERED_BYTES + 1;
  assert.equal(publishMember(G, '111', 'message', { ticketId: 1, id: 1 }), 0);
  assert.equal(slow.destroyed, true, 'its socket is destroyed');
  assert.equal(_hubStats().streams, 0);

  const broken = fakeRes();
  subscribe(memberTopic(G, '222'), broken, { owner: 'b' });
  broken.fail = true;
  assert.equal(publishMember(G, '222', 'message', { ticketId: 1, id: 1 }), 0);
  assert.equal(_hubStats().streams, 0);

  const gone = fakeRes();
  subscribe(memberTopic(G, '333'), gone, { owner: 'g' });
  gone.destroyed = true; // closed without an event
  assert.equal(publishMember(G, '333', 'message', { ticketId: 1, id: 1 }), 0);
  assert.equal(_hubStats().streams, 0);
});

test('a stream that fails is dropped without taking the others down', () => {
  const good = fakeRes();
  const bad = fakeRes();
  subscribe(memberTopic(G, '111'), bad, { owner: 'bad' });
  subscribe(memberTopic(G, '111'), good, { owner: 'good' });
  bad.fail = true;
  assert.equal(publishMember(G, '111', 'message', { ticketId: 1, id: 1 }), 1);
  assert.equal(good.events().length, 1);
  assert.deepEqual(_hubStats().streams, 1);
});

test('only the two topic shapes are accepted', () => {
  for (const topic of [
    'member:1:2\nevent: x',
    'member:abc:2',
    'member:1',
    'staff:',
    'staff:1:2',
    'everything',
    'member:fluxer:fluxer:1:2',
    '',
    undefined,
  ]) {
    const res = fakeRes();
    assert.throws(() => subscribe(topic, res), TypeError, String(topic));
    assert.equal(res.headersSent, false);
  }
  assert.equal(
    typeof subscribe(memberTopic(FG, '5'), fakeRes(), { owner: 'f' }),
    'function',
    'a Fluxer server key is fine'
  );
  assert.equal(publishMember(FG, '5', 'message', { ticketId: 1, id: 1 }), 1);
  assert.equal(publishMember('not a key', '5', 'message', { ticketId: 1, id: 1 }), 0);
  assert.equal(publishStaff('x:y', 'ticket', { ticketId: 1, change: 'created' }), 0);
});

test('closeTopic and closeGuild end streams with "bye"', () => {
  const a = fakeRes();
  const b = fakeRes();
  const c = fakeRes();
  const d = fakeRes();
  const e = fakeRes();
  subscribe(memberTopic(G, '1'), a, { owner: 'a' });
  subscribe(memberTopic(G, '2'), b, { owner: 'b' });
  subscribe(staffTopic(G), c, { owner: 'c' });
  subscribe(memberTopic(G2, '1'), d, { owner: 'd' });
  subscribe(memberTopic(FG, '1'), e, { owner: 'e' });
  assert.equal(closeTopic(memberTopic(G, '1'), 'forgotten'), 1);
  assert.deepEqual(a.events(), [{ event: 'bye', data: { reason: 'forgotten' } }]);
  assert.equal(closeGuild(G, 'web_off'), 2);
  assert.deepEqual(b.events(), [{ event: 'bye', data: { reason: 'web_off' } }]);
  assert.deepEqual(c.events(), [{ event: 'bye', data: { reason: 'web_off' } }]);
  assert.equal(d.writableEnded, false, 'another server is untouched');
  assert.equal(e.writableEnded, false);
  assert.equal(closeGuild(FG), 1);
  assert.equal(_hubStats().streams, 1);
});

test('no memory is left behind after many streams come and go', async () => {
  for (let round = 0; round < 3; round++) {
    const open = [];
    for (let i = 0; i < 300; i++) {
      const res = fakeRes();
      const topic = i % 3 === 0 ? staffTopic(G) : memberTopic(G, String(1000 + i));
      const un = subscribe(topic, res, {
        owner: `acc-${i % 50}`,
        level: 'inbox',
        everyMs: 60_000,
        recheck: async () => true,
        maxPerOwner: 100,
      });
      if (un) open.push({ res, un });
    }
    assert.ok(_hubStats().streams > 0);
    // half leave by closing the response, half by the unsubscribe function
    open.forEach(({ res, un }, i) => (i % 2 ? res.emit('close') : un()));
    await settle();
    assert.deepEqual(_hubStats(), { streams: 0, topics: 0, owners: 0, heartbeat: false, timers: 0 });
  }
  assert.equal(_heartbeatTimer(), null);
});

test('_resetHub forgets everything, including the timers', () => {
  for (let i = 0; i < 5; i++) {
    subscribe(memberTopic(G, String(i + 1)), fakeRes(), {
      owner: `o${i}`,
      everyMs: 1000,
      recheck: async () => true,
    });
  }
  assert.equal(_hubStats().timers, 5);
  _resetHub();
  assert.deepEqual(_hubStats(), { streams: 0, topics: 0, owners: 0, heartbeat: false, timers: 0 });
});
