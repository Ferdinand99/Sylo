// Leaving a server, on either platform.
import { platformOfGuild, rawGuildId } from './platformOf.js';

// Neither SDK takes the server out of its cache until the gateway says it is gone, so what Sylo has just
// left is remembered here. A later join brings a new guild object, or calls `markJoined`.
const left = new WeakSet();

/** Leave the server. Rejects when the platform refuses (the bot owns it, or the request fails). */
export async function leaveServer(guild) {
  // @fluxerjs/core has no guild.leave(); a bot needs none of leaveGuild's verification options.
  if (platformOfGuild(guild) === 'fluxer') await guild.client.user.leaveGuild(rawGuildId(guild));
  else await guild.leave();
  left.add(guild);
}

export const hasLeft = (guild) => left.has(guild);

export const markJoined = (guild) => void left.delete(guild);
