// Once Discord is connected, leave any blocked server that added the bot while it was offline.
import { Events } from 'discord.js';
import { guildKey } from '../../platform/platformOf.js';
import { leaveBlockedServers } from '../lib/blockedServers.js';

export const name = Events.ClientReady;
export const once = true;

/** @param {import('discord.js').Client} client */
export function execute(client) {
  return leaveBlockedServers(client.guilds.cache.values(), guildKey);
}
