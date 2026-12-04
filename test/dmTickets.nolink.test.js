// An instance with no DASHBOARD_URL cannot give anybody a link to a web page, so a server that takes web tickets and no DM
// tickets does not count in the DM flow: a member with one DM-on server and one web-only server is not asked to pick
// (the pick would lead nowhere), and the DM opens the ticket in the DM-on server as it did before web tickets.
import './helpers/tmpDb.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

// Assigned, not defaulted: a DASHBOARD_URL from a local .env file must not leak into this test.
process.env.DASHBOARD_URL = '';
const { setGuildModule } = await import('../src/db/modules.js');
const { getOpenTicket, ticketMessages } = await import('../src/db/tickets.js');
const { normaliseTicketsConfig, _resetTicketLookup } = await import('../src/modules/tickets.js');
const { register } = await import('../src/bot/events/dmTickets.js');
const { runtime } = await import('../src/runtime.js');
const { config } = await import('../src/config.js');

let nextId = 871000000000000000n;
const USER = { id: '881000000000000001', bot: false, tag: 'ada#0001', send: async () => {} };

async function server({ dm, web, name }) {
  const guild = {
    id: String(nextId++),
    name,
    client: {},
    memberCount: 5000,
    channels: { cache: new Map(), fetch: async () => null },
    members: {
      cache: new Map([[USER.id, { id: USER.id, partial: false }]]),
      fetch: async () => {
        throw Object.assign(new Error('Unknown Member'), { code: 10007 });
      },
    },
  };
  const cfg = {};
  if (dm !== undefined) cfg.dmEnabled = dm;
  if (web !== undefined) cfg.web = { enabled: web, categories: [{ name: 'Help' }] };
  await setGuildModule(guild.id, 'tickets', { enabled: true, config: normaliseTicketsConfig(cfg) });
  return guild;
}
const clientOf = (guilds) => ({ guilds: { cache: new Map(guilds.map((g) => [g.id, g])) } });
async function sendDm(guilds, content) {
  _resetTicketLookup();
  const replies = [];
  const client = new EventEmitter();
  register(client);
  client.emit('messageCreate', {
    guild: null,
    partial: false,
    content,
    author: USER,
    attachments: new Map(),
    client: { ...clientOf(guilds), user: { id: '555555555555555555' } },
    reply: async (x) => replies.push(x),
    react: async () => {},
  });
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
  return replies;
}

test('without DASHBOARD_URL a web-only server is ignored: the DM goes straight to the one server that takes DM tickets', async (t) => {
  assert.ok(!config.dashboardUrl, 'the test runs without DASHBOARD_URL');
  const a = await server({ name: 'Dockside' });
  const b = await server({ dm: false, web: true, name: 'Tide Pool' });
  runtime.client = clientOf([a, b]);
  t.after(() => {
    runtime.client = null;
  });
  const replies = await sendDm([a, b], 'a message for Dockside');
  assert.equal(replies.length, 0, 'no picker: there is nothing to ask');
  const ticket = await getOpenTicket(a.id, USER.id);
  assert.deepEqual(
    (await ticketMessages(ticket.id)).map((m) => m.content),
    ['a message for Dockside']
  );
  assert.equal(await getOpenTicket(b.id, USER.id), undefined);
});

test('without DASHBOARD_URL a member of only a web-only server is told the bot takes nothing for them', async (t) => {
  const b = await server({ dm: false, web: true, name: 'Tide Pool' });
  runtime.client = clientOf([b]);
  t.after(() => {
    runtime.client = null;
  });
  const replies = await sendDm([b], 'hello?');
  assert.equal(replies.length, 1);
  assert.match(String(replies[0]), /not set up to take messages/);
});
