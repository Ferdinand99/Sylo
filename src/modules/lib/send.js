// Helper for modules that post to a configured channel.
import { clientFor } from '../../runtime.js';
import { splitPlatformGuildId } from '../../lib/platformId.js';

/**
 * Resolve a text-based channel the bot can post in, or null. Never throws.
 * `guildId` is a bare Discord id or a "fluxer:<id>" one (src/lib/platformId.js).
 */
async function usableChannel(guildId, channelId) {
  if (!channelId) return null;
  const parsed = splitPlatformGuildId(guildId);
  if (!parsed) return null;
  const guild = clientFor(parsed.platform)?.guilds.cache.get(parsed.rawId);
  if (!guild) return null;
  try {
    const channel = guild.channels.cache.get(channelId) ?? (await guild.channels.fetch(channelId));
    if (!channel?.isTextBased()) return null;
    const me = guild.members.me;
    if (me && !channel.permissionsFor(me)?.has(['ViewChannel', 'SendMessages', 'EmbedLinks'])) return null;
    return channel;
  } catch {
    return null;
  }
}

/**
 * Can Sylo post in this channel, and attach files there? Never throws. A platform that does not report
 * permissions counts as allowing files (the send then tells).
 * @returns {Promise<{ usable: boolean, canAttach: boolean }>}
 */
export async function channelAccess(guildId, channelId) {
  const channel = await usableChannel(guildId, channelId);
  if (!channel) return { usable: false, canAttach: false };
  try {
    const parsed = splitPlatformGuildId(guildId);
    const me = clientFor(parsed.platform)?.guilds.cache.get(parsed.rawId)?.members.me;
    const perms = me ? channel.permissionsFor(me) : null;
    return { usable: true, canAttach: perms ? perms.has('AttachFiles') : true };
  } catch {
    return { usable: true, canAttach: true };
  }
}

/** Keep the send error for callers that need to diagnose a failed post. Never log the raw error. */
export async function postToChannelResult(guildId, channelId, payload) {
  const channel = await usableChannel(guildId, channelId);
  if (!channel) return { message: null, error: null };
  try {
    const msg = await channel.send(payload);
    return { message: { channelId, messageId: msg.id }, error: null };
  } catch (error) {
    return { message: null, error };
  }
}

/**
 * Send to a channel and return a reference to the message, or null on any
 * failure (missing channel, no permission, …). Never throws.
 * @returns {Promise<{ channelId: string, messageId: string } | null>}
 */
export async function postToChannel(guildId, channelId, payload) {
  return (await postToChannelResult(guildId, channelId, payload)).message;
}

/**
 * Send content/embeds to a channel by id in a guild. No-op (never throws) when
 * the channel is missing, not text-based, or the bot lacks permission.
 * @returns {Promise<boolean>} whether the message was sent
 */
export async function sendToChannel(guildId, channelId, payload) {
  return (await postToChannel(guildId, channelId, payload)) != null;
}

/** Delete a message posted earlier. Quietly no-ops if it's already gone. */
export async function deleteChannelMessage(guildId, channelId, messageId) {
  if (!messageId) return false;
  const channel = await usableChannel(guildId, channelId);
  if (!channel) return false;
  try {
    await channel.messages.delete(messageId);
    return true;
  } catch {
    return false;
  }
}

/** Edit a message posted earlier. Quietly no-ops if it's gone / not ours. */
export async function editChannelMessage(guildId, channelId, messageId, payload) {
  if (!messageId) return false;
  const channel = await usableChannel(guildId, channelId);
  if (!channel) return false;
  try {
    await channel.messages.edit(messageId, payload);
    return true;
  } catch {
    return false;
  }
}
