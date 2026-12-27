// Fans gateway events out to enabled modules. A module registers handlers with
// on(moduleId, eventName, fn); dispatch(eventName, guildId, payload) then calls
// each handler whose module is enabled for that guild, passing the module's
// stored config.
import { isModuleEnabled, getGuildModule } from '../db/modules.js';
import { isBlockedServer } from '../db/blockedServers.js';
import { log } from '../lib/log.js';

/** @type {Map<string, Array<{ moduleId: string, fn: Function }>>} */
const handlers = new Map();

// Event names worth knowing: `messageCreate` is human chat; `commandMessageCreate` is a
// chat command (Fluxer), seen only by modules that must moderate it too (automod, honeypot);
// a module that moderates message content has to register for both.
/**
 * @param {string} moduleId
 * @param {string} eventName
 * @param {(payload: any, config: object, guildId: string) => any} fn
 */
export function on(moduleId, eventName, fn) {
  if (!handlers.has(eventName)) handlers.set(eventName, []);
  handlers.get(eventName).push({ moduleId, fn });
}

/**
 * @param {string} eventName
 * @param {string | null | undefined} guildId
 * @param {any} payload
 */
export async function dispatch(eventName, guildId, payload) {
  // A blocked server the bot is on its way out of: nothing is done with it, so nothing is stored.
  if (!guildId || isBlockedServer(guildId)) return;
  const list = handlers.get(eventName);
  if (!list) return;
  for (const { moduleId, fn } of list) {
    // The whole per-handler body — including the two DB reads, not just fn()
    // — is inside this try/catch: isModuleEnabled/getGuildModule are real
    // (if normally fast) async I/O now, not the synchronous SQLite read they
    // used to be, so a hiccup on either must not abort the loop for every
    // other handler of this event.
    try {
      if (!(await isModuleEnabled(guildId, moduleId))) continue;
      await fn(payload, (await getGuildModule(guildId, moduleId)).config, guildId);
    } catch (err) {
      log.error(`module:${moduleId}`, `${eventName} handler failed:`, err);
    }
  }
}
