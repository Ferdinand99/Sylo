// A server Sylo is done with, or getting out of: it is blocked, an operator's leave request for it is
// running, or its data is being purged. Nothing may be answered, shown or stored for it then, or a write
// would land behind the purge.
import { isBlockedServer } from '../db/blockedServers.js';

/** guild key -> how many leaves and purges of it are running. */
const held = new Map();

/**
 * Close a server until the returned function is called (calling it again does nothing).
 * @param {string} key  the guild key
 * @returns {() => void}
 */
export function closeServer(key) {
  held.set(key, (held.get(key) ?? 0) + 1);
  let open = false;
  return () => {
    if (open) return;
    open = true;
    const left = held.get(key) - 1;
    if (left > 0) held.set(key, left);
    else held.delete(key);
  };
}

export const isClosedServer = (key) => held.has(key) || isBlockedServer(key);
