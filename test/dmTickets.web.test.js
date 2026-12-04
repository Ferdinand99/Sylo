// DM tickets next to web tickets: with "DM tickets" switched off a DM to the bot opens nothing, an open DM ticket goes on,
// and a member of a server that takes web tickets is told where to write.
import './helpers/tmpDb.js';
import './helpers/dashboardUrl.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setGuildModule } from '../src/db/modules.js';
import { createTicket, getOpenTicket, ticketMessages } from '../src/db/tickets.js';
import { guildForToken } from '../src/db/ticketWeb.js';
import {
  canOpenTicketIn,
  lookupTicketGuilds,
  normaliseTicketsConfig,
  ticketIntake,
  _resetTicketLookup,
} from '../src/modules/tickets.js';
import { supportLink } from '../src/modules/ticketsWeb.js';
import { register } from '../src/bot/events/dmTickets.js';

let nextId = 870000000000000000n;
const USER = { id: '880000000000000001', bot: false, tag: 'ada#0001', send: async () => {} };

/** A fake server with the member cached, and the tickets module saved with these settings. */
async function server({ dm, web, name = 'Pixel Harbor', enabled = true, member = true } = {}) {
  const guild = {
    id: String(nextId++),
    name,
    client: {},
    memberCount: 5000,
    channels: { cache: new Map(), fetch: async () => null },
    members: {
      cache: new Map(member ? [[USER.id, { id: USER.id, partial: false }]] : []),
      fetch: async () => {
        throw Object.assign(new Error('Unknown Member'), { code: 10007 });
      },
    },
  };
  const cfg = {};
  if (dm !== undefined) cfg.dmEnabled = dm;
  if (web !== undefined) cfg.web = { enabled: web, categories: [{ name: 'Help' }] };
  await setGuildModule(guild.id, 'tickets', { enabled, config: normaliseTicketsConfig(cfg) });
  return guild;
}
const clientOf = (guilds) => ({ guilds: { cache: new Map(guilds.map((g) => [g.id, g])) } });
const ids = (guilds) => guilds.map((g) => g.id);
const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};

function dmFrom(guilds, replies, content = 'hello, I need help') {
  return {
    guild: null,
    partial: false,
    content,
    author: USER,
    attachments: new Map(),
    client: { ...clientOf(guilds), user: { id: '555555555555555555' } },
    reply: async (x) => replies.push(x),
    react: async () => {},
  };
}
async function sendDm(guilds, content) {
  _resetTicketLookup();
  const replies = [];
  const client = new EventEmitter();
  register(client);
  client.emit('messageCreate', dmFrom(guilds, replies, content));
  await settle();
  return replies;
}

test('ticketIntake: what a server takes', async () => {
  assert.deepEqual(await ticketIntake((await server({})).id), { on: true, dm: true, web: false });
  assert.deepEqual(await ticketIntake((await server({ dm: false })).id), { on: true, dm: false, web: false });
  assert.deepEqual(await ticketIntake((await server({ dm: false, web: true })).id), {
    on: true,
    dm: false,
    web: true,
  });
  assert.deepEqual(await ticketIntake((await server({ web: true })).id), { on: true, dm: true, web: true });
  assert.deepEqual(await ticketIntake((await server({ enabled: false, web: true })).id), {
    on: false,
    dm: false,
    web: false,
  });
  assert.deepEqual(
    await ticketIntake('999999999999999999'),
    { on: false, dm: false, web: false },
    'a server that never saved it'
  );
});

test('the lookup offers a server for a new DM ticket only when DM tickets are on there', async () => {
  const on = await server({});
  const off = await server({ dm: false });
  const webOnly = await server({ dm: false, web: true });
  const both = await server({ web: true });
  const r = await lookupTicketGuilds(USER, clientOf([on, off, webOnly, both]));
  assert.deepEqual(ids(r.guilds).sort(), ids([on, both]).sort());
  assert.deepEqual(
    ids(r.webGuilds),
    [webOnly.id],
    'a server with DM off and web on is only offered as a web link'
  );
  assert.deepEqual(r.openGuilds, []);
});

test('an open DM ticket goes on when DM tickets are switched off', async () => {
  const off = await server({ dm: false, web: true });
  await createTicket(off.id, USER.id);
  _resetTicketLookup();
  const r = await lookupTicketGuilds(USER, clientOf([off]));
  assert.deepEqual(ids(r.openGuilds), [off.id]);
  assert.deepEqual(ids(r.guilds), [off.id]);
  const replies = await sendDm([off], 'a follow-up');
  assert.deepEqual(replies, [], 'no link, the DM goes into the ticket');
  const ticket = await getOpenTicket(off.id, USER.id);
  assert.deepEqual(
    (await ticketMessages(ticket.id)).map((m) => m.content),
    ['a follow-up']
  );
});

test('with DM tickets off and web tickets on, a DM opens nothing and the member gets the web link', async () => {
  const off = await server({ dm: false, web: true, name: 'Tide *Pool*' });
  const replies = await sendDm([off], 'I need help');
  assert.equal(await getOpenTicket(off.id, USER.id), undefined, 'no DM ticket was opened');
  assert.equal(replies.length, 1);
  const link = await supportLink(off.id);
  assert.match(link, /^https:\/\/sylo\.example\.test\/support\/[0-9a-f]{32}$/);
  assert.equal(await guildForToken(link.split('/').pop()), off.id);
  assert.match(replies[0].content, /support requests on a web page, not by DM/);
  assert.ok(replies[0].content.includes(link));
  assert.ok(replies[0].content.includes('**Tide \\*Pool\\***'), 'the server name is escaped');
  assert.deepEqual(replies[0].allowedMentions, { parse: [] });
  assert.equal(replies[0].content.includes('I need help'), false, 'the text of the DM is not echoed');
  // the same link every time (one token per server)
  assert.equal(await supportLink(off.id), link);
});

test('with DM tickets off and web tickets off, the member is told Sylo is not set up for them', async () => {
  const off = await server({ dm: false });
  const replies = await sendDm([off]);
  assert.equal(await getOpenTicket(off.id, USER.id), undefined);
  assert.equal(replies.length, 1);
  assert.match(replies[0], /not set up to take messages/);
});

test('several web-only servers are all listed, at most five', async () => {
  const guilds = [];
  for (let i = 0; i < 7; i++) guilds.push(await server({ dm: false, web: true, name: `Harbor ${i}` }));
  const replies = await sendDm(guilds);
  assert.equal(replies.length, 1);
  assert.match(replies[0].content, /^Those servers take/);
  assert.equal(replies[0].content.split('\n').length, 6, 'a line of text and five servers');
});

test('a server where the member is not a member is not mentioned', async () => {
  const stranger = await server({ dm: false, web: true, member: false });
  const replies = await sendDm([stranger]);
  assert.equal(replies.length, 1);
  assert.match(replies[0], /not set up to take messages/);
  assert.equal((await lookupTicketGuilds(USER, clientOf([stranger]))).webGuilds.length, 0);
});

test('a DM to a server with DM tickets on opens a ticket, also when web tickets are on', async () => {
  const both = await server({ web: true });
  const replies = await sendDm([both], 'hello');
  assert.deepEqual(replies, []);
  assert.ok(await getOpenTicket(both.id, USER.id));
});

test('picking a server in the menu: DM tickets off means no new ticket, an open DM ticket still counts', async () => {
  const off = await server({ dm: false, web: true });
  const on = await server({});
  assert.equal(await canOpenTicketIn(USER, off), false);
  assert.equal(await canOpenTicketIn(USER, on), true);
  await createTicket(off.id, USER.id);
  assert.equal(await canOpenTicketIn(USER, off), true, 'an open DM ticket goes on');
  const gone = await server({ enabled: false });
  assert.equal(await canOpenTicketIn(USER, gone), false);
});
