// Both platform stacks load at startup, even when only Discord is enabled.
import './helpers/tmpDb.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { ChannelType, Client, PermissionFlagsBits, REST } from 'discord.js';
import { Agent, MockAgent } from 'undici';
import { startBot } from '../src/bot/index.js';
import '../src/bot/fluxerBot.js';
import { setGuildModule } from '../src/db/modules.js';
import { createWebhookTransport, forgetHook } from '../src/platform/webhooks.js';
import { setClient } from '../src/runtime.js';

const guildId = '910000000000000460';
const source = '910000000000000461';
const logChannel = '910000000000000462';
const bot = { id: '910000000000000463', username: 'bot', discriminator: '0', bot: true };
const user = { id: '910000000000000464', username: 'author', discriminator: '0' };
const image = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');

// Use the real discord.js REST transport. Only the destination is local.
async function receiver(t) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const type = req.headers['content-type'];
    requests.push({ type, body });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: '910000000000000465', channel_id: logChannel, author: bot }));
  });
  server.listen(0, 'localhost');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const { address, family, port } = server.address();
  const host = family === 'IPv6' ? `[${address}]` : address;
  return { api: `http://${host}:${port}`, requests };
}

async function receivedImage(request) {
  assert.match(request.type, /^multipart\/form-data;/);
  const form = await new Response(request.body, { headers: { 'content-type': request.type } }).formData();
  const file = form.get('files[0]');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), image);
  return JSON.parse(form.get('payload_json'));
}

test('a cached Discord message deletion posts the image and log together', async (t) => {
  const { api, requests } = await receiver(t);
  t.mock.method(REST.prototype, 'put', async () => []);
  t.mock.method(Client.prototype, 'login', async function () {
    this.rest.setToken('test');
    this.rest.options.api = api;
  });
  const client = await startBot();
  t.after(async () => {
    setClient(null);
    await client.destroy();
  });
  client.user = client.users._add(bot);
  client.guilds._add({
    id: guildId,
    name: 'Server',
    roles: [{ id: guildId, name: 'everyone', permissions: String(PermissionFlagsBits.Administrator) }],
    members: [
      { user: bot, roles: [] },
      { user, roles: [] },
    ],
    channels: [source, logChannel].map((id) => ({ id, guild_id: guildId, type: ChannelType.GuildText })),
  });
  await setGuildModule(guildId, 'logging', {
    enabled: true,
    config: { channel: logChannel, attachDeletedImages: true, events: { messageDelete: true } },
  });

  // Only the CDN is simulated. The real download path still checks the URL, type and size.
  const origin = 'https://cdn.discordapp.com';
  const path = '/attachments/1/2/cat.gif';
  const agent = new Agent();
  agent.dispatch = agent.dispatch.bind(agent);
  const cdn = new MockAgent({ agent });
  t.after(() => cdn.close());
  cdn.disableNetConnect();
  cdn.get(origin).intercept({ path }).reply(200, image);
  const dispatch = Agent.prototype.dispatch;
  t.mock.method(Agent.prototype, 'dispatch', function (opts, handler) {
    return opts.origin === origin ? cdn.dispatch(opts, handler) : dispatch.call(this, opts, handler);
  });

  const event = { id: '910000000000000466', channel_id: source, guild_id: guildId };
  client.actions.MessageCreate.handle({
    ...event,
    author: user,
    type: 0,
    content: '',
    timestamp: new Date().toISOString(),
    attachments: [
      { id: '1', filename: 'cat.gif', content_type: 'image/gif', size: image.length, url: origin + path },
    ],
  });
  // The handler posts in the background once the download completes.
  const posted = once(client.rest, 'response', { signal: AbortSignal.timeout(5000) });
  client.actions.MessageDelete.handle(event);
  await posted;
  assert.equal(requests.length, 1);
  const payload = await receivedImage(requests[0]);
  assert.match(payload.embeds[0].fields.at(-1).value, /Attached below: 1 image/);
});

test('a bridge webhook can upload a file to Discord', async (t) => {
  const { api, requests } = await receiver(t);
  const post = REST.prototype.post;
  t.mock.method(REST.prototype, 'post', function (...args) {
    this.options.api = api;
    return post.apply(this, args);
  });
  const hook = { id: '910000000000000467', token: 'test' };
  t.after(() => forgetHook(hook.id));
  await createWebhookTransport().send(guildId, hook, { files: [{ name: 'cat.gif', data: image }] });
  assert.equal(requests.length, 1);
  const payload = await receivedImage(requests[0]);
  assert.deepEqual(payload.allowed_mentions.parse, []);
});
