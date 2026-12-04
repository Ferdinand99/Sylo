// Enforce the per-guild data-retention limits the Tickets and Moderation
// modules expose:
//   - transcriptRetentionDays (tickets)  — delete closed tickets (DM and web) and
//     their messages, internal notes and images (rows and files on disk) once they
//     are older than N days.
//   - infractionRetentionDays (moderation) — delete *inactive* cases (soft
//     deleted with /case delete, or resolved by an unban/untimeout) once they
//     are older than N days. Active cases and the visible history are never
//     touched.
// A guild with the setting at 0 (the default) is left alone. The sweep runs
// once a day, plus once shortly after boot.
//
// No registerPostgresBootstrap here — this file owns no table of its own, it
// only reads/deletes from tables bootstrapped by their owning files.
//
// sweepRetention used to run inside a db.transaction() (better-sqlite3's
// synchronous wrapper, incompatible with async — see the Phase 19 note in
// docs/roadmap.md). It doesn't need atomicity: every statement is a DELETE
// scoped to rows already past their guild's cutoff, so an interrupted sweep
// just leaves some past-cutoff rows for tomorrow's sweep to catch — not a
// correctness issue. So it runs as a plain sequence of awaited statements.
import { prepare } from './driver.js';
import { log } from '../lib/log.js';
// Owners of the tables swept below, for their Postgres bootstrap.
import './tickets.js';
import './cache.js';
import { sweepCodes, sweepMappings } from './bridge.js';
import { allFileIds, deleteOrphanRows, deleteTicketExtras, fileIdsForTickets } from './ticketWeb.js';
import { deleteFiles, sweepOrphans } from '../lib/ticketFiles.js';

const DAY_MS = 86_400_000;
const MAX_DAYS = 3650; // 10 years — matches the dashboard input cap

const ticketCfgRows = prepare("SELECT guild_id, config FROM guild_modules WHERE module_id = 'tickets'");
const modCfgRows = prepare("SELECT guild_id, config FROM guild_modules WHERE module_id = 'moderation'");

const oldClosedTickets = prepare(
  "SELECT id FROM tickets WHERE guild_id = ? AND status = 'closed' AND COALESCE(closed_at, last_at) < ?"
);
const delTicketMsgs = prepare('DELETE FROM ticket_messages WHERE ticket_id = ?');
const delTicket = prepare('DELETE FROM tickets WHERE id = ?');
// Image files are found through their rows, so the ids are read before the rows go.
// Messages whose ticket is gone (left behind by /forget before it took staff replies too):
// nothing else could ever find them again.
const delOrphanedTicketMsgs = prepare(
  'DELETE FROM ticket_messages WHERE ticket_id NOT IN (SELECT id FROM tickets)'
);
// Game-stats lookups: otherwise only replaced when the same name is looked up again.
const STATS_KEEP_MS = 30 * DAY_MS;
const delStaleStats = prepare('DELETE FROM stats_cache WHERE created_at < ?');
const delOldInactiveCases = prepare(
  'DELETE FROM infractions WHERE guild_id = ? AND active = 0 AND created_at < ?'
);

function retentionDays(configJson, key) {
  let cfg;
  try {
    cfg = JSON.parse(configJson) ?? {};
  } catch {
    return 0;
  }
  const n = Math.floor(Number(cfg[key]));
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_DAYS) : 0;
}

/**
 * Delete tickets / cases past their guild's configured retention window.
 * @param {number} [now] epoch ms, overridable for tests
 * Also drops ticket messages without a ticket, and game-stats lookups older than 30 days.
 * Web tickets take their notes, image rows and image files with them. Notes and image rows whose ticket is gone, and
 * image files no row names (older than an hour, so an upload that is being stored is safe), are removed too. An image
 * row whose file is missing is NOT removed: after a restore the page says "Image no longer available", and a volume
 * that is not mounted for a moment must not wipe the metadata.
 * @returns {{ closedTickets: number, ticketMessages: number, ticketNotes: number, ticketFiles: number, inactiveCases: number, orphanedTicketMessages: number, orphanedTicketData: number, orphanFiles: number, staleStats: number }}
 */
export async function sweepRetention(now = Date.now()) {
  let closedTickets = 0;
  let ticketMessages = 0;
  let ticketNotes = 0;
  let ticketFiles = 0;
  let inactiveCases = 0;

  for (const row of await ticketCfgRows.all()) {
    const days = retentionDays(row.config, 'transcriptRetentionDays');
    if (!days) continue;
    const cutoff = now - days * DAY_MS;
    for (const { id } of await oldClosedTickets.all(row.guild_id, cutoff)) {
      const fileIds = await fileIdsForTickets([id]);
      const extras = await deleteTicketExtras(id);
      ticketNotes += extras.notes;
      ticketFiles += extras.files;
      ticketMessages += (await delTicketMsgs.run(id)).changes;
      closedTickets += (await delTicket.run(id)).changes;
      // After the rows: a failure here leaves files nothing names, which the sweep below removes.
      await deleteFiles(row.guild_id, fileIds).catch((err) =>
        log.warn('retention', `could not delete ticket images from disk, the sweep will: ${err.message}`)
      );
    }
  }

  for (const row of await modCfgRows.all()) {
    const days = retentionDays(row.config, 'infractionRetentionDays');
    if (!days) continue;
    inactiveCases += (await delOldInactiveCases.run(row.guild_id, now - days * DAY_MS)).changes;
  }

  const orphanedTicketMessages = (await delOrphanedTicketMsgs.run()).changes;
  const orphans = await deleteOrphanRows();
  const orphanedTicketData = orphans.notes + orphans.files;
  let orphanFiles = 0;
  try {
    orphanFiles = (await sweepOrphans(await allFileIds())).removed;
  } catch (err) {
    log.warn('retention', `sweep of orphaned ticket images failed: ${err.message}`);
  }
  const staleStats = (await delStaleStats.run(now - STATS_KEEP_MS)).changes;

  // The bridge's message map keeps a message for 30 days (edits, deletes and replies follow it that
  // long), and a request nobody accepted is gone after its 15 minutes. Not part of the result: this
  // is housekeeping of a table the bridge owns.
  await sweepMappings(now);
  await sweepCodes(now);

  const result = {
    closedTickets,
    ticketMessages,
    ticketNotes,
    ticketFiles,
    inactiveCases,
    orphanedTicketMessages,
    orphanedTicketData,
    orphanFiles,
    staleStats,
  };
  if (result.closedTickets || result.inactiveCases) {
    log.info(
      'retention',
      `removed ${result.closedTickets} closed ticket(s) / ${result.ticketMessages} message(s) ` +
        `and ${result.inactiveCases} inactive case(s)`
    );
  }
  return result;
}

let started = false;

/** Start the daily retention sweep. Idempotent; call once at boot. */
export function startRetentionSchedule() {
  if (started) return;
  started = true;

  const run = async () => {
    try {
      await sweepRetention();
    } catch (err) {
      log.error('retention', `sweep failed: ${err.message}`);
    }
  };

  setTimeout(run, 5 * 60_000).unref(); // a first pass a few minutes after boot
  setInterval(run, DAY_MS).unref();
}
