// Bridges Fluxer gateway events to the module dispatch layer: the counterpart
// of events/moduleEvents.js for the Discord client. The event names match
// discord.js's, but several payloads do not (reactions arrive as one object, a
// role delete may carry no role, bulk deletes list ids), and every guild is
// keyed "fluxer:<id>". Voice states come from the tracker in platform/voiceStates.js.
import { dispatch as realDispatch } from '../modules/dispatch.js';
import { purgeGuild } from '../db/purge.js';
import { clearTempBan } from '../db/tempBans.js';
import { makePlatformGuildId } from '../lib/platformId.js';
import { fluxerReactionAdd } from '../platform/fluxerEvents.js';
import { beginModeration } from '../modules/lib/messageModeration.js';
import { log } from '../lib/log.js';
import { MessageSnapshots } from '../modules/lib/messageContent.js';
import { getGuildModule } from '../db/modules.js';
import { syncAdminSnapshot, syncNewOwner } from './lib/adminSnapshot.js';
import { noteGuildJoin } from './lib/guildJoins.js';
import { restoreOldRoles } from '../platform/compat.js';
import { leaveBlockedServers, refuseBlockedServer } from './lib/blockedServers.js';

const keyOf = (rawGuildId) => (rawGuildId ? makePlatformGuildId('fluxer', rawGuildId) : null);

const WANTED_TTL_MS = 30_000;

/**
 * Does this server's logging report deleted or edited messages? Asked for every message, so the answer is
 * kept for 30 seconds. A settings change takes up to that long to reach what the bridge remembers.
 */
function makeLoggingWanted() {
  /** @type {Map<string, { at: number, value: boolean }>} */
  const cache = new Map();
  return async (key) => {
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && now - hit.at < WANTED_TTL_MS) return hit.value;
    let value;
    try {
      const { enabled, config } = await getGuildModule(key, 'logging');
      value = Boolean(
        enabled && config?.channel && (config.events?.messageDelete || config.events?.messageEdit)
      );
    } catch {
      value = false;
    }
    if (cache.size > 5000) cache.clear();
    cache.set(key, { at: now, value });
    return value;
  };
}

/**
 * @param {import('node:events').EventEmitter & { user?: any, channels?: any, users?: any }} client
 * @param {{ dispatch?: typeof realDispatch, purge?: typeof purgeGuild, isCommand?: (message: any) => boolean | Promise<boolean>, voice?: { track: Function }, loggingWanted?: (guildKey: string) => boolean | Promise<boolean> }} [opts]
 */
export function registerFluxerModuleEvents(
  client,
  { dispatch = realDispatch, purge = purgeGuild, isCommand = () => false, voice, loggingWanted } = {}
) {
  // Run a handler without letting a throw or rejection escape into the gateway.
  const on = (event, handler) =>
    client.on(event, async (...args) => {
      try {
        await handler(...args);
      } catch (err) {
        log.error('fluxer', `${event} handler failed:`, err);
      }
    });
  // What a message held (files, stickers, embeds): the SDK's delete event no longer has it (see MessageSnapshots).
  // Only kept for servers whose logging reports deleted or edited messages.
  const snapshots = new MessageSnapshots();
  const wanted = loggingWanted ?? makeLoggingWanted();
  const noteMessage = async (message) => {
    const key = keyOf(message?.guildId);
    if (key && (await wanted(key))) snapshots.note(message);
  };
  const send = (name, rawGuildId, payload) => {
    const key = keyOf(rawGuildId);
    return key ? dispatch(name, key, payload) : undefined;
  };

  on('guildMemberAdd', (member) => send('guildMemberAdd', member.guild?.id ?? member.guildId, member));
  on('guildMemberRemove', async (member) => {
    // The gateway sends only the user id for a member Sylo hadn't cached, so a
    // leave message would read "undefined" for the name.
    let full = member;
    if (member.user && !member.user.username) {
      const user = await client.users.fetch(member.id ?? member.user.id).catch(() => null);
      if (user) full = Object.create(member, { user: { value: user, enumerable: true } });
    }
    return send('guildMemberRemove', member.guild?.id ?? member.guildId, full);
  });
  on('guildMemberUpdate', (oldMember, newMember) => {
    // The signed-in person's list of servers they run follows their rights (src/bot/lib/adminSnapshot.js).
    const key = keyOf(newMember.guild?.id ?? newMember.guildId);
    if (newMember.guild) void syncAdminSnapshot('fluxer', key, newMember.guild, newMember);
    // A role Sylo gave the cached member is already in the SDK's "before" copy: put the old roles back.
    restoreOldRoles(oldMember, newMember);
    return send('guildMemberUpdate', newMember.guild?.id ?? newMember.guildId, {
      old: oldMember ?? newMember,
      new: newMember,
    });
  });
  on('guildUpdate', (before, after) => {
    const guild = after ?? before;
    if (!guild?.ownerId || before?.ownerId === guild.ownerId) return;
    return syncNewOwner('fluxer', keyOf(guild.id), guild.ownerId);
  });

  on('guildBanAdd', (ban) => send('guildBanAdd', ban.guildId, ban));
  on('guildBanRemove', async (ban) => {
    // Not a module's business: a lifted ban ends its temporary-ban timer whether or not any module is on.
    const key = keyOf(ban.guildId);
    const userId = ban.user?.id ?? ban.userId;
    if (key && userId) await clearTempBan(key, userId);
    return send('guildBanRemove', ban.guildId, ban);
  });

  // Voice states are tracked by us (members carry none); each change is a module event.
  voice?.track(client, (oldState, newState) =>
    send('voiceStateUpdate', newState.guildId, { old: oldState, new: newState })
  );

  on('messageDelete', (message) => send('messageDelete', message.guildId, snapshots.restore(message)));
  on('messageDeleteBulk', ({ ids, channelId, guildId }) => {
    snapshots.forget(ids);
    const channel = client.channels.get?.(channelId) ?? client.channels.cache?.get(channelId) ?? null;
    const messages = new Map(ids.map((id) => [id, { id, channelId, guildId, partial: true }]));
    return send('messageDeleteBulk', guildId, { messages, channel });
  });
  on('messageUpdate', async (oldMessage, newMessage) => {
    await noteMessage(newMessage);
    return send('messageUpdate', newMessage.guildId, { old: oldMessage, new: newMessage });
  });
  on('messageCreate', async (message) => {
    if (!message.guildId) return;
    await noteMessage(message);
    // `messageCreateAny` also carries bot / app / webhook messages — only the
    // sticky module opts into those. `messageCreate` stays human-only.
    // A command is not chat: AFK, leveling and counting never see one. It is still a
    // message a member posted, so the moderation modules (automod, honeypot) get it as
    // `commandMessageCreate`; otherwise `!afk <invite> @everyone` would walk past them.
    const human = !message.author?.bot;
    const work = (async () => {
      await send('messageCreateAny', message.guildId, message);
      if (human)
        await send(
          (await isCommand(message)) ? 'commandMessageCreate' : 'messageCreate',
          message.guildId,
          message
        );
    })();
    // The command router waits for this before running a command (see messageModeration.js).
    if (human) beginModeration(message, work);
    await work;
  });

  on('guildRoleCreate', (role) => send('roleCreate', role.guildId, role));
  on('guildRoleDelete', (role, guildId, roleId) =>
    send('roleDelete', guildId, role ?? { id: roleId, guildId, name: null })
  );

  on('inviteCreate', (invite) => send('inviteCreate', invite.guildSnapshot?.id, invite));
  on('inviteDelete', (payload) => send('inviteDelete', payload.guildId, payload));
  on('guildCreate', (guild) => {
    // A blocked server is left instead (see lib/blockedServers.js); nothing is noted or dispatched.
    const refused = refuseBlockedServer(keyOf(guild.id), guild, { purge });
    if (refused) return refused;
    // The dashboard looks for the new server on the lists of the people who run it (src/web/lib/guildListRefresh.js).
    noteGuildJoin('fluxer', keyOf(guild.id), guild, { ready: client.isReady?.() !== false });
    return send('guildCreate', guild.id, guild);
  });
  // Blocked servers that added the bot while it was offline, or that were unavailable when it connected.
  on('guildAvailable', (guild) => refuseBlockedServer(keyOf(guild.id), guild, { purge }) ?? undefined);
  on('ready', () =>
    leaveBlockedServers(client.guilds?.cache?.values() ?? [], (guild) => keyOf(guild.id), { purge })
  );
  on('guildDelete', async (guild) => {
    // Also fires when a guild merely becomes unavailable; don't wipe data then.
    if (guild.available === false) return;
    const key = keyOf(guild.id);
    snapshots.forgetGuild(guild.id);
    await purge(key, guild);
    log.info('fluxer', `Left guild ${key} (${guild.name ?? 'unknown'}) — purged stored data`);
  });

  on('channelCreate', (channel) => send('channelCreate', channel.guildId, channel));
  on('channelDelete', (channel) => send('channelDelete', channel.guildId, channel));

  const forwardReaction = (name) => async (payload) => {
    const pair = await fluxerReactionAdd(client, payload); // null for Sylo's own reactions
    if (!pair) return;
    return send(name, pair.reaction.message.guildId, { reaction: pair.reaction, user: pair.user });
  };
  on('messageReactionAdd', forwardReaction('reactionAdd'));
  on('messageReactionRemove', forwardReaction('reactionRemove'));
}
