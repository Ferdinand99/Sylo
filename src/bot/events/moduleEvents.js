// Bridges Discord gateway events to the module dispatch layer. Each listener
// forwards (eventName, guildId, payload) to dispatch(), which calls every
// enabled module's handler for that guild.
import { guildKey, guildKeyOf } from '../../platform/platformOf.js';
import { Events } from 'discord.js';
import { dispatch } from '../../modules/dispatch.js';
import { clearTempBan } from '../../db/tempBans.js';
import { streamingChanged } from '../../modules/liveRole.js';
import { refuseBlockedServer } from '../lib/blockedServers.js';
import '../../modules/index.js'; // side-effect: registers module handlers

/**
 * Every listener returns the promise of its dispatch. discord.js ignores a listener's return value, so this changes
 * nothing at run time; the simulated Discord of the tests (test/helpers/simDiscord.js) waits for it.
 * @param {import('discord.js').Client} client
 */
export function register(client) {
  client.on(Events.GuildMemberAdd, (member) => dispatch('guildMemberAdd', guildKeyOf(member), member));
  client.on(Events.GuildMemberRemove, (member) => dispatch('guildMemberRemove', guildKeyOf(member), member));
  client.on(Events.GuildMemberUpdate, (oldM, newM) =>
    dispatch('guildMemberUpdate', guildKeyOf(newM), { old: oldM, new: newM })
  );

  client.on(Events.GuildBanAdd, (ban) => dispatch('guildBanAdd', guildKeyOf(ban), ban));
  client.on(Events.GuildBanRemove, (ban) => {
    // Not a module's business: a lifted ban ends its temporary-ban timer whether or not any module is on,
    // or the stale timer would lift a later ban.
    void clearTempBan(guildKeyOf(ban), ban.user?.id).catch(() => {});
    return dispatch('guildBanRemove', guildKeyOf(ban), ban);
  });

  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    const guildId = guildKeyOf(newState) ?? guildKeyOf(oldState);
    return dispatch('voiceStateUpdate', guildId, { old: oldState, new: newState });
  });

  client.on(Events.MessageDelete, (message) => {
    if (guildKeyOf(message)) return dispatch('messageDelete', guildKeyOf(message), message);
    return undefined;
  });
  client.on(Events.MessageBulkDelete, (messages, channel) => {
    if (channel?.guildId) return dispatch('messageDeleteBulk', guildKeyOf(channel), { messages, channel });
    return undefined;
  });
  client.on(Events.MessageUpdate, (oldMsg, newMsg) => {
    if (guildKeyOf(newMsg))
      return dispatch('messageUpdate', guildKeyOf(newMsg), { old: oldMsg, new: newMsg });
    return undefined;
  });
  client.on(Events.MessageCreate, (message) => {
    if (!guildKeyOf(message)) return undefined;
    // `messageCreateAny` also carries bot / app / webhook messages — only the
    // sticky module opts into those. `messageCreate` stays human-only.
    return Promise.all([
      dispatch('messageCreateAny', guildKeyOf(message), message),
      message.author?.bot ? undefined : dispatch('messageCreate', guildKeyOf(message), message),
    ]);
  });

  client.on(Events.GuildRoleCreate, (role) => dispatch('roleCreate', guildKeyOf(role), role));
  client.on(Events.GuildRoleDelete, (role) => dispatch('roleDelete', guildKeyOf(role), role));

  client.on(Events.InviteCreate, (invite) => dispatch('inviteCreate', guildKeyOf(invite), invite));
  client.on(Events.InviteDelete, (invite) => dispatch('inviteDelete', guildKeyOf(invite), invite));
  // A blocked server is left instead (see ../lib/blockedServers.js); no module hears of it.
  client.on(
    Events.GuildCreate,
    (guild) => refuseBlockedServer(guildKey(guild), guild) ?? dispatch('guildCreate', guildKey(guild), guild)
  );
  // A server became available: after a Discord outage, and also for every server while the bot connects (a
  // handler that only cares about outages waits for every platform to be ready).
  // Also for a blocked server that was unavailable when the bot connected.
  client.on(
    Events.GuildAvailable,
    (guild) =>
      refuseBlockedServer(guildKey(guild), guild) ?? dispatch('guildAvailable', guildKey(guild), guild)
  );

  // Presence updates (Presence intent) are the busiest event by far, and a dispatch reads the database, so
  // only the ones that can change the live role go through: a stream that starts or ends. Nothing from a
  // presence is stored.
  client.on(Events.PresenceUpdate, (oldPresence, newPresence) => {
    if (!newPresence?.guild || !streamingChanged(oldPresence, newPresence)) return undefined;
    return dispatch('presenceUpdate', guildKey(newPresence.guild), { old: oldPresence, new: newPresence });
  });

  client.on(Events.ChannelCreate, (channel) => {
    if (guildKeyOf(channel)) return dispatch('channelCreate', guildKeyOf(channel), channel);
    return undefined;
  });
  client.on(Events.ChannelDelete, (channel) => {
    if (guildKeyOf(channel)) return dispatch('channelDelete', guildKeyOf(channel), channel);
    return undefined;
  });

  const forwardReaction = (event) => async (reaction, user) => {
    // A reaction on an uncached message arrives partial; guildId is null until
    // the message is fetched.
    try {
      if (reaction.partial) await reaction.fetch();
      if (reaction.message.partial) await reaction.message.fetch();
    } catch {
      return;
    }
    const guildId = guildKeyOf(reaction.message);
    if (guildId) return dispatch(event, guildId, { reaction, user });
    return undefined;
  };
  client.on(Events.MessageReactionAdd, forwardReaction('reactionAdd'));
  client.on(Events.MessageReactionRemove, forwardReaction('reactionRemove'));
}
