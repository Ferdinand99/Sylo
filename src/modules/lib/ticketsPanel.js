// The panel of web tickets: one message in a channel with the staff's text and a link button to the member page
// (<dashboard>/support/<token>). All panels of a server point at the same link. On Fluxer, which has no buttons yet,
// the platform bridge turns the link button into a markdown link under the message; nothing here knows the difference.
//
// This file builds the message and talks to the platform about it (find the channel, check what Sylo may do there,
// edit or delete a message); what to store, and when, is ticketsWeb.js.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import { log } from '../../lib/log.js';
import { isMessageGone, isPermissionDenied } from '../../platform/messageErrors.js';

export const PANEL_TITLE = 'Contact the staff';
export const DEFAULT_PANEL_TEXT = 'Need help or have a question? Open a conversation with the staff.';
export const DEFAULT_BUTTON_LABEL = 'Contact staff';
const PANEL_COLOR = 0x4aa3df;

/** What Sylo needs in the channel of a panel, with the name the dashboard shows. */
const NEEDED = [
  ['ViewChannel', 'View Channel'],
  ['ReadMessageHistory', 'Read Message History'],
  ['SendMessages', 'Send Messages'],
  ['EmbedLinks', 'Embed Links'],
];

/** The message of a panel. `link` is the member page's address. */
export function panelPayload({ link, text, buttonLabel }) {
  const embed = new EmbedBuilder()
    .setColor(PANEL_COLOR)
    .setTitle(PANEL_TITLE)
    .setDescription(text || DEFAULT_PANEL_TEXT);
  const button = new ButtonBuilder()
    .setStyle(ButtonStyle.Link)
    .setLabel(String(buttonLabel || DEFAULT_BUTTON_LABEL).slice(0, 80))
    .setURL(link);
  return {
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(button)],
    allowedMentions: { parse: [] },
  };
}

/** A text channel of the server by id, or null (not there, not text, or the lookup failed). */
export async function lookupTextChannel(guild, channelId) {
  if (!channelId) return null;
  try {
    const channel = guild.channels.cache.get(channelId) ?? (await guild.channels.fetch(channelId));
    return channel?.isTextBased?.() ? channel : null;
  } catch (err) {
    if (!isMessageGone(err)) log.warn('tickets', `could not look up a panel channel: ${err.message}`);
    return null;
  }
}

/** The names of what Sylo may not do in the channel that a panel needs (empty: all there). */
export function missingPermissions(guild, channel) {
  const me = guild.members?.me;
  const perms = me ? channel.permissionsFor?.(me) : null;
  if (!perms) return [];
  if (perms.has(NEEDED.map(([flag]) => flag))) return [];
  return NEEDED.filter(([flag]) => !perms.has(flag)).map(([, name]) => name);
}

/** A sentence for the missing permissions, or null. */
export function permissionProblem(guild, channel) {
  const missing = missingPermissions(guild, channel);
  if (!missing.length) return null;
  const where = channel.name ? `#${channel.name}` : 'that channel';
  return `Sylo needs ${missing.join(', ')} in ${where}.`;
}

/**
 * Why the panel in this channel would not work, as a sentence for the dashboard, or null: the channel is gone, or Sylo
 * lacks something there.
 */
export async function channelProblem(guild, channelId) {
  const channel = await lookupTextChannel(guild, channelId);
  if (!channel) return 'The channel is gone or is not a text channel.';
  return permissionProblem(guild, channel);
}

/**
 * Edit or delete a message by its id. 'ok', 'gone' (the platform says it does not exist), 'denied' (no access, for
 * good) or 'error' (anything else: a timeout, a 5xx). Only 'gone' means the message is not there.
 * @returns {Promise<'ok' | 'gone' | 'denied' | 'error'>}
 */
export async function actOnMessage(guild, channelId, messageId, action, payload) {
  if (!channelId || !messageId) return 'gone';
  let channel;
  try {
    channel = guild.channels.cache.get(channelId) ?? (await guild.channels.fetch(channelId));
  } catch (err) {
    if (isMessageGone(err)) return 'gone';
    return isPermissionDenied(err) ? 'denied' : 'error';
  }
  if (!channel) return 'gone';
  if (!channel.isTextBased?.()) return 'denied';
  try {
    if (action === 'edit') await channel.messages.edit(messageId, payload);
    else await channel.messages.delete(messageId);
    return 'ok';
  } catch (err) {
    if (isMessageGone(err)) return 'gone';
    log.warn('tickets', `could not ${action} a panel message: ${err.message}`);
    return isPermissionDenied(err) ? 'denied' : 'error';
  }
}
