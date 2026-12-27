// The single InteractionCreate listener. Message-component interactions
// (buttons, selects) go to the component router; slash commands are routed to
// their command module with per-guild overrides applied. Every handler is
// wrapped so a thrown error is logged and shown to the user, never crashing the
// process.
import { Events, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { getCommandOverride } from '../../db/commandOverrides.js';
import { handleCustomSlash } from '../lib/customCommandSync.js';
import { routeComponent } from '../lib/components.js';
import { log } from '../../lib/log.js';
import { inc } from '../../lib/metrics.js';
import { isClosedServer } from '../../lib/closedServers.js';
import { guildKeyOf } from '../../platform/platformOf.js';

export const name = Events.InteractionCreate;

/**
 * Check a per-guild command override. Returns a user-facing block reason, or
 * null when the command may run.
 *
 * A full disable applies to everyone (admins included) — if a server turns a
 * command off, it's off. Channel / role restrictions are bypassed by
 * administrators.
 * @param {import('discord.js').ChatInputCommandInteraction} interaction
 */
export async function overrideBlockReason(interaction) {
  if (!interaction.inGuild()) return null;

  const ov = await getCommandOverride(interaction.guildId, interaction.commandName);
  if (!ov) return null;

  if (!ov.enabled) return 'This command is disabled in this server.';

  if (interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return null;

  if (ov.allowedChannels.length && !ov.allowedChannels.includes(interaction.channelId)) {
    return `This command can only be used in: ${ov.allowedChannels.map((c) => `<#${c}>`).join(', ')}.`;
  }

  if (ov.allowedRoles.length) {
    const roles = interaction.member?.roles;
    const ids = roles?.cache ? [...roles.cache.keys()] : Array.isArray(roles) ? roles : [];
    if (!ov.allowedRoles.some((r) => ids.includes(r))) {
      return 'You do not have a role allowed to use this command here.';
    }
  }

  return null;
}

/**
 * A message menu command ("Save quote"): same per-guild override check and error handling as a
 * slash command.
 * @param {import('discord.js').MessageContextMenuCommandInteraction} interaction
 */
async function runContextMenu(interaction) {
  const menu = interaction.client.contextMenus?.get(interaction.commandName);
  // /health and /metrics are public: only built-in names are labels, never a name somebody configured.
  inc('sylo_commands_total', { command: menu ? interaction.commandName : 'custom' });
  if (!menu) {
    log.warn('bot', `Received unknown menu command: ${interaction.commandName}`);
    return;
  }
  const blocked = await overrideBlockReason(interaction);
  if (blocked) {
    await interaction.reply({ content: `⚠️ ${blocked}`, flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }
  try {
    await menu.execute(interaction);
  } catch (err) {
    log.error('bot', `Menu command "${interaction.commandName}" threw:`, err);
    const payload = {
      content: '⚠️ Something went wrong running that command. Please try again later.',
      flags: MessageFlags.Ephemeral,
    };
    try {
      if (interaction.deferred || interaction.replied) await interaction.followUp(payload);
      else await interaction.reply(payload);
    } catch {
      // The interaction token may have expired; nothing more we can do.
    }
  }
}

/** @param {import('discord.js').Interaction} interaction */
export async function execute(interaction) {
  // Nothing is answered for a server Sylo is leaving or has blocked (src/lib/closedServers.js). A DM has none.
  const key = guildKeyOf(interaction);
  if (key && isClosedServer(key)) return;
  if (interaction.isMessageComponent()) {
    await routeComponent(interaction);
    return;
  }
  // Suggestions while a member types an option that has autocomplete (/buy <item>).
  if (interaction.isAutocomplete?.()) {
    const command = interaction.client.commands.get(interaction.commandName);
    if (typeof command?.autocomplete === 'function') {
      await command
        .autocomplete(interaction)
        .catch((err) => log.warn('bot', `autocomplete failed: ${err.message}`));
    }
    return;
  }
  if (interaction.isMessageContextMenuCommand?.()) {
    await runContextMenu(interaction);
    return;
  }
  if (!interaction.isChatInputCommand()) return;

  const command = interaction.client.commands.get(interaction.commandName);
  // /health and /metrics are public: only built-in names are labels. A guild's custom command (or an
  // unknown name) is counted under one fixed label, so no server's configuration shows there.
  inc('sylo_commands_total', { command: command ? interaction.commandName : 'custom' });
  if (!command) {
    try {
      if (await handleCustomSlash(interaction)) return;
    } catch (err) {
      log.error('bot', `Custom slash command "${interaction.commandName}" failed:`, err);
      return;
    }
    log.warn('bot', `Received unknown command: ${interaction.commandName}`);
    return;
  }

  const blocked = await overrideBlockReason(interaction);
  if (blocked) {
    await interaction.reply({ content: `⚠️ ${blocked}`, flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }

  try {
    await command.execute(interaction);
  } catch (err) {
    log.error('bot', `Command "${interaction.commandName}" threw:`, err);

    const payload = {
      content: '⚠️ Something went wrong running that command. Please try again later.',
      flags: MessageFlags.Ephemeral,
    };
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp(payload);
      } else {
        await interaction.reply(payload);
      }
    } catch {
      // The interaction token may have expired; nothing more we can do.
    }
  }
}
