// Discord client bootstrap: build the client, load commands and events,
// register slash commands, and log in.
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client, GatewayIntentBits, Partials } from 'discord.js';
import { config } from '../config.js';
import { setClient } from '../runtime.js';
import { loadCommands, loadContextMenus } from './loadCommands.js';
import { registerCommands } from './registerCommands.js';
import { resolveShardOptions } from './lib/shards.js';
import { log } from '../lib/log.js';
import { isStaleInteractionError } from '../lib/discordErrors.js';
import { discordRest } from '../platform/discordRest.js';

/** Build the gateway intent list from config. */
function buildIntents() {
  const intents = [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildModeration, // ban add/remove, audit-log-adjacent events
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMessageReactions, // reaction roles
    GatewayIntentBits.GuildVoiceStates, // temporary "join to create" voice channels
    GatewayIntentBits.GuildInvites, // invite tracker
    GatewayIntentBits.DirectMessages, // ticket / modmail
  ];
  if (config.intentGuildMembers) intents.push(GatewayIntentBits.GuildMembers);
  if (config.intentMessageContent) intents.push(GatewayIntentBits.MessageContent);
  if (config.intentGuildPresences) intents.push(GatewayIntentBits.GuildPresences); // live role, online count
  return intents;
}

const eventsDir = join(dirname(fileURLToPath(import.meta.url)), 'events');

/**
 * Wrap an event handler so a rejection is logged here, with the event's name, instead of
 * surfacing as an anonymous unhandled rejection. A stale interaction (10062 / 40060) is dropped.
 */
export function guardedListener(eventName, execute) {
  return async (...args) => {
    try {
      await execute(...args);
    } catch (err) {
      if (isStaleInteractionError(err)) return;
      log.error('bot', `Event "${eventName}" handler failed:`, err);
    }
  };
}

/**
 * Wire up every event module in ./events onto the client. A module either
 * exports { name, execute[, once] } for a single listener, or a
 * register(client) function that attaches its own listeners.
 */
export async function loadEvents(client) {
  const files = readdirSync(eventsDir).filter((f) => f.endsWith('.js') && !f.startsWith('_'));
  for (const file of files) {
    const mod = await import(pathToFileURL(join(eventsDir, file)).href);
    if (typeof mod.register === 'function') {
      mod.register(client);
      continue;
    }
    if (!mod.name || typeof mod.execute !== 'function') {
      log.warn('bot', `Skipping event ${file}: missing "name"/"execute" or "register" export`);
      continue;
    }
    const listener = guardedListener(mod.name, mod.execute);
    if (mod.once) client.once(mod.name, listener);
    else client.on(mod.name, listener);
  }
}

/**
 * Create the client, load everything, register commands, and log in.
 * Resolves once login is initiated; the "ready" event finishes the handshake.
 * @returns {Promise<import('discord.js').Client>}
 */
export async function startBot() {
  const client = new Client({
    rest: discordRest,
    intents: buildIntents(),
    // Internal sharding — every shard runs in this process, sharing one cache
    // and one DB connection. 'auto' stays at 1 shard until ~2,500+ guilds.
    ...resolveShardOptions(config.discordShardCount),
    // Needed to receive reaction/message events for messages not in cache.
    partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.GuildMember, Partials.User],
    // A message without its own allowedMentions may ping users only, never @everyone, @here or
    // roles: some replies echo user text (a lock reason, an AFK note).
    allowedMentions: { parse: ['users'], repliedUser: true },
  });

  const commands = await loadCommands();
  client.commands = commands;
  const contextMenus = await loadContextMenus();
  client.contextMenus = contextMenus;
  await loadEvents(client);

  // Surface library-level errors on the dashboard instead of letting them bubble.
  client.on('error', (err) => log.error('bot', 'gateway client error', err));
  client.on('shardError', (err) => log.error('bot', 'shard error', err));
  client.on('shardReady', (id) => log.info('bot', `shard ${id} connected`));

  try {
    await registerCommands(commands, contextMenus);
  } catch (err) {
    // Non-fatal: the bot can still run with previously-registered commands.
    log.error('bot', 'Slash command registration failed:', err.message);
  }

  // Registered before login, like the Fluxer client: while Discord is still connecting,
  // "every connected platform is ready" must already count it as not ready, or a sweep reads
  // its guilds as gone (see allClientsReady).
  setClient(client);
  try {
    await client.login(config.discordToken);
  } catch (err) {
    setClient(null); // a client that never connected must not hold sweeps back
    if (err?.code === 'DisallowedIntents' || /disallowed intents/i.test(err?.message ?? '')) {
      log.error(
        'bot',
        'Login failed: this bot requests privileged intents that are not enabled. ' +
          'Enable "Server Members Intent", "Message Content Intent" and "Presence Intent" on the Discord ' +
          'Developer Portal (Bot page) for this application — verified bots may also need Discord approval. ' +
          'To run without them for now, set INTENT_GUILD_MEMBERS=false, INTENT_MESSAGE_CONTENT=false and/or ' +
          'INTENT_GUILD_PRESENCES=false.'
      );
    }
    throw err;
  }
  return client;
}
