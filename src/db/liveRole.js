// Live role opt-outs (src/modules/liveRole.js): the members who said, with /live optout, that Sylo must
// never give them the server's live role. This is the module's only stored data. What members stream,
// their status and stream links are never written anywhere: the role itself is the state.
//
//   guild_id   the server key (Discord only; the module does not run on Fluxer)
//   user_id    the member who opted out
//
// A row goes with /live optin, /forget, the dashboard's member-data erasure and the server's purge.
import { prepare, registerPostgresBootstrap } from './driver.js';

registerPostgresBootstrap(`
  CREATE TABLE IF NOT EXISTS live_role_optouts (
    guild_id TEXT NOT NULL,
    user_id  TEXT NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  );
`);

const s = {
  get: prepare('SELECT 1 AS x FROM live_role_optouts WHERE guild_id = ? AND user_id = ?'),
  add: prepare(
    'INSERT INTO live_role_optouts (guild_id, user_id) VALUES (?, ?) ON CONFLICT (guild_id, user_id) DO NOTHING'
  ),
  del: prepare('DELETE FROM live_role_optouts WHERE guild_id = ? AND user_id = ?'),
  all: prepare('SELECT user_id FROM live_role_optouts WHERE guild_id = ?'),
};

/** True when the member opted out of the live role in this server. */
export async function isLiveOptedOut(guildId, userId) {
  return Boolean(await s.get.get(guildId, userId));
}

/** Record an opt-out. Returns true when it is new, false when the member had opted out already. */
export async function addLiveOptOut(guildId, userId) {
  return (await s.add.run(guildId, userId)).changes > 0;
}

/** Remove an opt-out. Returns true when there was one. */
export async function removeLiveOptOut(guildId, userId) {
  return (await s.del.run(guildId, userId)).changes > 0;
}

/** The ids of every member who opted out in this server, for a reconcile pass. */
export async function liveOptOutIds(guildId) {
  return new Set((await s.all.all(guildId)).map((r) => r.user_id));
}
