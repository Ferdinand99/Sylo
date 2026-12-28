// Runs a command from a chat message (`!ban @user spam`, or `@Sylo ban @user spam`)
// the way interactionCreate.js runs one from a slash command: the same command
// modules, the same per-guild overrides, the same error handling. Checks, in
// order: guild-only, the command's default member permissions (a platform with
// no slash commands has no permission gating of its own, so it is enforced
// here), per-guild overrides, then argument parsing and resolution.
import { MessageFlags, PermissionFlagsBits, InteractionContextType } from 'discord.js';
import { overrideBlockReason } from '../events/interactionCreate.js';
import { MessageInteraction } from './MessageInteraction.js';
import { parseArgs, ParseError } from './parser.js';
import { resolveOptions } from './resolve.js';
import { usageLines } from './usage.js';
import { handleCustomSlash } from '../lib/customCommandSync.js';
import { moderationOutcome } from '../../modules/lib/messageModeration.js';
import { effectiveCommandPrefix } from '../../platform/commandPrefix.js';
import { guildKeyOf, platformOfClient } from '../../platform/platformOf.js';
import { hasActiveQuestionnaire } from '../lib/dmQuestionnaire.js';
import { log } from '../../lib/log.js';
import { inc } from '../../lib/metrics.js';
import { isClosedServer } from '../../lib/closedServers.js';

const NO_ARGS = { subcommand: null, values: {} };

/**
 * The prefix that applies to this message: the server's own, else `fallback` (the instance
 * default). A DM has no server, so it always gets the default.
 * @param {any} message
 * @param {string} fallback
 * @returns {Promise<string>}
 */
export async function prefixFor(message, fallback) {
  // By guild id as well as guild object: a Fluxer guild that is not cached still has its prefix.
  return effectiveCommandPrefix(guildKeyOf(message), fallback);
}

/**
 * Split a message into command name + argument text, or null when it isn't a
 * command. Accepts a leading mention of the bot or the prefix. The mention is tried first,
 * so it works whatever the prefix is (a prefix such as `<` would otherwise swallow it).
 * @param {string} content
 * @param {string} prefix
 * @param {string | null | undefined} botId
 * @returns {{ name: string, rest: string } | null}
 */
export function splitCommand(content, prefix, botId) {
  let body = null;
  if (botId && /^\d+$/.test(botId)) {
    const m = new RegExp(`^<@!?${botId}>\\s*`).exec(content);
    if (m) body = content.slice(m[0].length);
  }
  if (body == null && content.startsWith(prefix)) body = content.slice(prefix.length);
  if (body == null) return null;
  const m = /^([a-z0-9_-]+)(?:\s+|$)/i.exec(body);
  if (!m) return null;
  return { name: m[1].toLowerCase(), rest: body.slice(m[0].length) };
}

/**
 * A guild's custom commands have no slash form on a platform without slash commands, so
 * `!name some text` runs them: the text becomes the `text` option, as it does on Discord.
 */
async function runCustomCommand(message, split) {
  if (!message.guild) return;
  const parsed = {
    subcommand: null,
    values: split.rest.trim() ? { text: { type: 3, value: split.rest.trim() } } : {},
  };
  const interaction = new MessageInteraction({ message, commandName: split.name, parsed, resolved: {} });
  try {
    // One fixed label: /health and /metrics are public and must not list a server's own command names.
    if (await handleCustomSlash(interaction)) inc('sylo_commands_total', { command: 'custom' });
  } catch (err) {
    log.error('bot', `Custom command "${split.name}" failed:`, err);
  }
}

/**
 * Is this message a command Sylo will run? Modules that react to ordinary chat
 * (AFK, leveling, counting) must not treat it as chat, just as they never see a slash
 * command. Moderation (automod, honeypot) still scans it: see `commandMessageCreate`.
 * @param {any} message
 * @param {{ commands: Map<string, unknown>, prefix: string, botId?: string }} opts  `prefix`: the one that applies to this message (see prefixFor)
 */
export function isCommandMessage(message, { commands, prefix, botId = message.client?.user?.id }) {
  if (message.author?.bot || typeof message.content !== 'string') return false;
  const split = splitCommand(message.content, prefix, botId);
  return Boolean(split && commands.has(split.name));
}

/**
 * @param {any} message  the incoming message
 * @param {{ commands: Map<string, { data: any, execute: Function }>, prefix: string, botId?: string }} opts  `prefix`: the instance default; a server's own prefix wins
 */
export async function handleMessage(
  message,
  { commands, prefix: defaultPrefix, botId = message.client?.user?.id }
) {
  if (message.author?.bot || typeof message.content !== 'string') return;
  // Nothing is answered for a server Sylo is leaving or has blocked.
  const key = guildKeyOf(message);
  if (key && isClosedServer(key)) return;
  // A DM written in the middle of a DM questionnaire is an answer, even when it looks like a command.
  if (!message.guild && hasActiveQuestionnaire(platformOfClient(message.client), message.author?.id)) return;
  const prefix = await prefixFor(message, defaultPrefix);
  const split = splitCommand(message.content, prefix, botId);
  if (!split) return;
  // Moderation gets the message first: one automod deleted or the honeypot punished does not run.
  if (await moderationOutcome(message)) return;
  const command = commands.get(split.name);
  if (!command) return runCustomCommand(message, split);

  const schema = command.data.toJSON();
  const init = { message, commandName: split.name };
  const early = new MessageInteraction({ ...init, parsed: NO_ARGS, resolved: {} });
  const refuse = (text) =>
    early.reply({ content: `⚠️ ${text}`, flags: MessageFlags.Ephemeral }).catch(() => {});

  if (!message.guild && schema.contexts && !schema.contexts.includes(InteractionContextType.BotDM)) {
    return refuse('This command can only be used in a server.');
  }

  if (schema.default_member_permissions && message.guild) {
    const perms = message.member?.permissions;
    const needed = BigInt(schema.default_member_permissions);
    if (!(perms?.has(needed) || perms?.has(PermissionFlagsBits.Administrator))) {
      return refuse("You don't have permission to use this command.");
    }
  }

  const blocked = await overrideBlockReason(early);
  if (blocked) return refuse(blocked);

  let parsed;
  let resolved;
  try {
    parsed = parseArgs(schema, split.rest, { rest: command.prefixRest });
    resolved = await resolveOptions(parsed.values, { client: message.client, guild: message.guild });
  } catch (err) {
    if (!(err instanceof ParseError)) throw err;
    const usage = usageLines(prefix, schema)
      .map((l) => `\`${l}\``)
      .join('\n');
    return refuse(`${err.message}\nUsage: ${usage}`);
  }

  const interaction = new MessageInteraction({ ...init, parsed, resolved });
  inc('sylo_commands_total', { command: split.name });
  try {
    await command.execute(interaction);
  } catch (err) {
    log.error('bot', `Command "${split.name}" threw:`, err);
    const payload = {
      content: '⚠️ Something went wrong running that command. Please try again later.',
      flags: MessageFlags.Ephemeral,
    };
    try {
      if (interaction.deferred || interaction.replied) await interaction.followUp(payload);
      else await interaction.reply(payload);
    } catch {
      // Nothing more we can do.
    }
  }
}

/**
 * Listen for prefix commands on a chat client.
 * @param {{ on: Function }} client
 * @param {{ commands: Map<string, { data: any, execute: Function }>, prefix: string }} opts
 */
export function attachPrefixCommands(client, { commands, prefix }) {
  client.on('messageCreate', (message) => {
    handleMessage(message, { commands, prefix }).catch((err) =>
      log.error('bot', 'prefix command failed:', err)
    );
  });
}
