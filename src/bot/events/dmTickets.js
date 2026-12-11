// DM → ticket bridge. A DM to the bot opens (or appends to) a ticket, unless the member is answering
// a DM questionnaire (bot/lib/dmQuestionnaire.js), which takes their DMs first. When the
// user shares several ticket-enabled servers and has no open ticket, the bot
// asks which server with a select menu.
import { guildKey, guildByKey, platformOfClient, platformOfGuild } from '../../platform/platformOf.js';
import { config } from '../../config.js';
import { Events, StringSelectMenuBuilder, ActionRowBuilder } from 'discord.js';
import {
  lookupTicketGuilds,
  canOpenTicketIn,
  forgetNotMember,
  ingestUserDM,
  ticketIntake,
} from '../../modules/tickets.js';
import { getOpenTicket } from '../../db/tickets.js';
import { supportLink } from '../../modules/ticketsWeb.js';
import { escapeMarkdown } from 'discord.js';
import { registerComponent } from '../lib/components.js';
import { handleQuestionnaireMessage, looksLikeQuestionnairePrompt } from '../lib/dmQuestionnaire.js';
import { lateAnswerWindowMs } from '../../modules/applications.js';
import { log } from '../../lib/log.js';
import { sweepMap } from '../../lib/sweepMap.js';

const SELECT_ID = 'ticket-guild';
const pending = new Map(); // userId -> { content, attachments, at }
const PENDING_TTL = 10 * 60 * 1000;
sweepMap(pending, (p, now) => now - p.at > PENDING_TTL);

function stash(userId, payload) {
  pending.set(userId, { ...payload, at: Date.now() });
}
function takeStash(userId) {
  const p = pending.get(userId);
  pending.delete(userId);
  if (!p || Date.now() - p.at > PENDING_TTL) return null;
  return p;
}

// How far back a question of a questionnaire still counts as "the one this answer is for".
const STALE_PROMPT_MS = 30 * 60 * 1000;

/**
 * Sessions of a DM questionnaire live in memory, so after a restart a member's next answer finds
 * none. If the message just before this one is Sylo's own question (or preview), this is a late
 * answer: say so instead of sending personal answers to staff as a modmail ticket. Best effort: a
 * channel whose history cannot be read gets the normal ticket path.
 * @returns {Promise<boolean>} true when the message was dealt with
 */
async function lateQuestionnaireAnswer(message) {
  try {
    const recent = await message.channel?.messages?.fetch?.({ limit: 5, before: message.id });
    // The newest message of Sylo's own, whatever order the platform returns them in.
    const mine = [...(recent?.values?.() ?? [])]
      .filter((m) => m.author?.id === message.client?.user?.id)
      .sort((a, b) => (b.createdTimestamp ?? 0) - (a.createdTimestamp ?? 0))[0];
    if (!mine || !looksLikeQuestionnairePrompt(mine.content)) return false;
    // An application form may allow hours to answer, so the window is the longest of the member's servers.
    const window = await lateAnswerWindowMs(message.client, message.author?.id, STALE_PROMPT_MS);
    if (Date.now() - (mine.createdTimestamp ?? Date.now()) > window) return false;
  } catch {
    return false;
  }
  // The command is named for the platform the DM arrived on (Fluxer has no slash commands).
  const prefix = platformOfClient(message.client) === 'fluxer' ? config.commandPrefix : '/';
  await message
    .reply(
      `That looks like an answer to a questionnaire that has ended (it timed out, or Sylo restarted), so I did not send it to staff. Start it again from the server, for example with ${prefix}intro create. For an application, use ${prefix}apply start.`
    )
    .catch(() => {});
  return true;
}

/**
 * A DM for servers that have switched DM tickets off and web tickets on: nothing is opened, and the member is told
 * where to write instead (the link of each server, at most five).
 * @returns {Promise<boolean>} whether a reply went out
 */
async function replyWithWebLinks(message, guilds) {
  const lines = [];
  for (const guild of guilds.slice(0, 5)) {
    const link = await supportLink(guildKey(guild)).catch(() => null);
    if (link) lines.push(`**${escapeMarkdown(guild.name)}**: ${link}`);
  }
  if (!lines.length) return false;
  await message
    .reply({
      content: [
        `${lines.length === 1 ? 'That server takes' : 'Those servers take'} support requests on a web page, not by DM. Write to the staff here:`,
        ...lines,
      ].join('\n'),
      allowedMentions: { parse: [] },
    })
    .catch(() => {});
  return true;
}

async function handleDM(message) {
  const payload = {
    content: message.content ?? '',
    attachments: [...message.attachments.values()].map((a) => a.url),
  };
  if (!payload.content && payload.attachments.length === 0) return;

  // Only the servers on the platform this DM arrived on: a user id means nothing on the other one.
  const found = await lookupTicketGuilds(message.author, message.client);
  const { guilds, openGuilds, openComplete, openRemembered, rememberedGuilds, incomplete } = found;
  // A server that takes web tickets and no DM tickets can only be pointed to with its link, and the link needs
  // DASHBOARD_URL: without one such a server does not count (it would only be a picker entry that leads nowhere).
  const webGuilds = config.dashboardUrl ? found.webGuilds : [];

  // The open tickets come from the database, so they are certain. A follow-up goes to the one
  // server where the member has an open ticket, however much of the rest could be checked.
  if (openComplete && openGuilds.length === 1) {
    await ingestUserDM(openGuilds[0], message.author, payload);
    await message.react('✅').catch(() => {});
    return;
  }
  // Some servers could not be checked yet (the lookup is capped per message). Never open a new
  // ticket from that: the right server may be one of those. Ask for the message again; the
  // retry continues with the servers not checked yet.
  if (incomplete && openGuilds.length === 0) {
    await message
      .reply('I could not check all servers yet. Please send your message again in a few seconds.')
      .catch(() => {});
    return;
  }
  if (guilds.length === 0) {
    // DM tickets are off in the servers this member shares with Sylo, but web tickets are on in some.
    if (webGuilds.length && (await replyWithWebLinks(message, webGuilds))) return;
    await message
      .reply("I'm not set up to take messages for any server you're in right now.")
      .catch(() => {});
    return;
  }
  // Not when an open ticket server was skipped from memory ("left"): the member may have come back
  // to it, and a new ticket in the one other server could be the wrong one. They pick instead. The same when another
  // server of theirs takes web tickets and no DM tickets: the message may be meant for it, so they pick, and picking
  // that server gives them its link.
  if (openGuilds.length === 0 && guilds.length === 1 && !openRemembered && webGuilds.length === 0) {
    await ingestUserDM(guilds[0], message.author, payload);
    await message.react('✅').catch(() => {});
    return;
  }

  // Ambiguous — ask which server.
  stash(message.author.id, payload);
  const menu = new StringSelectMenuBuilder()
    .setCustomId(SELECT_ID)
    .setPlaceholder('Which server is this about?')
    .addOptions(
      // A server skipped from memory ("left") is offered too: the member may have come back to it.
      // A server that takes only web tickets is offered too (unless the member has an open DM ticket, which goes on).
      [
        ...new Set([
          ...(openGuilds.length ? openGuilds : guilds),
          ...rememberedGuilds,
          ...(openGuilds.length ? [] : webGuilds),
        ]),
      ]
        .slice(0, 25)
        .map((g) => ({
          label: (webGuilds.includes(g) && !guilds.includes(g)
            ? `${g.name.slice(0, 85)} (web page)`
            : g.name
          ).slice(0, 100),
          value: guildKey(g),
        }))
    );
  await message
    .reply({
      content: 'You can reach staff in more than one server. Pick one:',
      components: [new ActionRowBuilder().addComponents(menu)],
    })
    .catch(() => {});
}

async function handleSelect(interaction) {
  const picked = guildByKey(interaction.values[0]);
  const stashed = pending.get(interaction.user.id);
  if (!stashed || Date.now() - stashed.at > PENDING_TTL) {
    pending.delete(interaction.user.id);
    await interaction
      .update({ content: 'That request expired — send your message again.', components: [] })
      .catch(() => {});
    return;
  }
  // Only a server on the platform this menu was shown on: a user id means nothing on the other one (the menu
  // only offers those, so this guards against a value that was not from it). Then still one the member may
  // open a ticket in (a member there, tickets on): the menu could be old.
  const samePlatform = picked && platformOfGuild(picked) === platformOfClient(interaction.client);
  // A server that takes web tickets and no DM tickets: nothing is opened, the member gets its link.
  if (samePlatform) {
    const key = guildKey(picked);
    const intake = await ticketIntake(key);
    if (
      intake.on &&
      !intake.dm &&
      intake.web &&
      !(await getOpenTicket(key, interaction.user.id)) &&
      (await canOpenTicketIn(interaction.user, picked, { forWeb: true }))
    ) {
      const link = await supportLink(key).catch(() => null);
      if (link) {
        takeStash(interaction.user.id);
        await interaction
          .update({
            content: `**${escapeMarkdown(picked.name)}** takes support requests on a web page, not by DM. Write to the staff here: ${link}`,
            components: [],
          })
          .catch(() => {});
        return;
      }
    }
  }
  const guild = samePlatform && (await canOpenTicketIn(interaction.user, picked)) ? picked : null;
  if (!guild) {
    // The message stays stashed and the menu stays up, so the member can pick again.
    await interaction
      .reply({ content: 'I could not confirm that server right now. Pick it again in a moment.' })
      .catch(() => {});
    return;
  }
  const payload = takeStash(interaction.user.id);
  if (!payload) {
    await interaction
      .update({ content: 'That request expired — send your message again.', components: [] })
      .catch(() => {});
    return;
  }
  const ticket = await ingestUserDM(guild, interaction.user, payload);
  await interaction
    .update({
      content: `Opened ticket #${ticket.id} for **${guild.name}**. Just keep replying here.`,
      components: [],
    })
    .catch(() => {});
}

registerComponent('tickets', SELECT_ID, handleSelect);

/** @param {import('discord.js').Client} client */
export function register(client, { isCommand = () => false } = {}) {
  // A person who joins a server is no longer "not a member" there (Discord, with the intent on).
  client.on(Events.GuildMemberAdd, (member) => {
    if (member?.guild) forgetNotMember(member.id, guildKey(member.guild));
  });
  client.on(Events.MessageCreate, async (message) => {
    try {
      if (message.guild || message.author?.bot) return;
      if (message.partial) {
        try {
          await message.fetch();
        } catch {
          return;
        }
      }
      // A member in the middle of a DM questionnaire (Introductions, later applications) is answering
      // it: this message is an answer, and must never open or extend a modmail ticket. This comes
      // before the command check, so an answer that starts with the Fluxer prefix is still an answer.
      if (await handleQuestionnaireMessage(message)) return;
      // `!help` in a DM is a command for the router (Fluxer), not a ticket message.
      if (await isCommand(message)) return;
      if (await lateQuestionnaireAnswer(message)) return;
      await handleDM(message);
    } catch (err) {
      log.error('tickets', 'DM handler failed:', err);
    }
  });
}
