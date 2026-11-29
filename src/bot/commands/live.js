// /live optout|optin — a member's own choice about the Live role (modules/liveRole.js). Opting out
// takes the role off at once and Sylo never gives it to them in this server again; opting in removes the
// stored opt-out, which is the only thing the module keeps about anyone. Discord only: Fluxer sends no
// presence, so the module does not exist there.
import { SlashCommandBuilder, InteractionContextType, MessageFlags } from 'discord.js';
import { getGuildModule } from '../../db/modules.js';
import { addLiveOptOut, removeLiveOptOut } from '../../db/liveRole.js';
import { guildKey, guildSupports } from '../../platform/platformOf.js';
import {
  liveRoleProblem,
  liveRoleReady,
  normaliseLiveRoleConfig,
  queueReconcile,
} from '../../modules/liveRole.js';

export const data = new SlashCommandBuilder()
  .setName('live')
  .setDescription('Choose whether Sylo gives you the live role while you stream.')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) =>
    s.setName('optout').setDescription('Never get the live role in this server; Sylo takes it off now.')
  )
  .addSubcommand((s) =>
    s.setName('optin').setDescription('Get the live role again while you stream (the default).')
  );

const eph = (interaction, content) =>
  interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

/** @param {import('discord.js').ChatInputCommandInteraction} interaction */
export async function execute(interaction) {
  if (!interaction.inGuild?.() || !interaction.guild) return eph(interaction, 'Use this in a server.');
  const guild = interaction.guild;
  if (!guildSupports(guild, 'presences')) {
    return eph(interaction, 'The live role is only on Discord: Fluxer does not tell bots who is streaming.');
  }
  const key = guildKey(guild);
  const sub = interaction.options.getSubcommand();
  const { enabled, config } = await getGuildModule(key, 'live-role');
  const cfg = normaliseLiveRoleConfig(config);

  if (sub === 'optout') {
    const added = await addLiveOptOut(key, interaction.user.id);
    // The role comes off now, not at the next presence update.
    let note = '';
    const role = cfg.roleId ? guild.roles.cache.get(cfg.roleId) : null;
    const member = interaction.member?.roles?.cache
      ? interaction.member
      : await guild.members.fetch(interaction.user.id).catch(() => null);
    // With an intent this Sylo does not request, the module does nothing, and that includes taking the role off.
    if (liveRoleReady() && role && member?.roles?.cache?.has(role.id)) {
      const problem = liveRoleProblem(guild, role);
      const ok =
        !problem &&
        (await member.roles.remove(role, 'Live role: the member opted out').then(
          (updated) => {
            if (Array.isArray(updated?._roles)) member._roles = [...updated._roles];
            return true;
          },
          () => false
        ));
      note = ok
        ? ' The live role was taken off you.'
        : ' Sylo could not take the live role off you: ask staff to remove it.';
    }
    return eph(
      interaction,
      (added
        ? 'Done: Sylo will not give you the live role in this server.'
        : 'You had already opted out: Sylo does not give you the live role in this server.') +
        note +
        ' Run /live optin to change your mind.'
    );
  }

  const removed = await removeLiveOptOut(key, interaction.user.id);
  // If they are streaming right now, the role comes back without waiting for the next stream.
  if (removed && enabled) queueReconcile(guild, { force: true }).catch(() => {});
  const off = enabled ? '' : ' The live role is not switched on in this server at the moment.';
  return eph(
    interaction,
    (removed
      ? 'Done: Sylo gives you the live role in this server while you stream.'
      : 'You have not opted out: Sylo gives you the live role in this server while you stream.') + off
  );
}
