// SQLite connection and schema migrations.
// The database is a single file (config.databasePath) so it can live on a
// mounted Docker volume and survive container restarts/updates.
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import Database from 'better-sqlite3';
import { config } from '../config.js';
import { log } from '../lib/log.js';

/** Absolute path to the live SQLite file. */
export const dbPath = resolve(process.cwd(), config.databasePath);

// Ensure the parent directory (e.g. ./data) exists before opening the file.
mkdirSync(dirname(dbPath), { recursive: true });

/** @type {import('better-sqlite3').Database} */
export const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

/**
 * Ordered list of migrations. Each entry's index + 1 is its schema version.
 * `user_version` tracks the highest applied migration so this is idempotent
 * and safe to run on every startup.
 * @type {Array<(database: import('better-sqlite3').Database) => void>}
 */
export const MIGRATIONS = [
  (database) => {
    database.exec(`
      CREATE TABLE guild_settings (
        guild_id      TEXT PRIMARY KEY,
        default_title TEXT,
        updated_at    INTEGER NOT NULL
      );

      CREATE TABLE stats_cache (
        cache_key  TEXT PRIMARY KEY,
        game       TEXT NOT NULL,
        title      TEXT NOT NULL,
        username   TEXT NOT NULL,
        platform   TEXT NOT NULL,
        payload    TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX idx_stats_cache_created_at ON stats_cache (created_at DESC);
    `);
  },

  // Moderation: per-guild mod-log channel + a warnings log.
  (database) => {
    database.exec(`
      ALTER TABLE guild_settings ADD COLUMN modlog_channel_id TEXT;

      CREATE TABLE warnings (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id     TEXT NOT NULL,
        user_id      TEXT NOT NULL,
        moderator_id TEXT NOT NULL,
        reason       TEXT NOT NULL,
        created_at   INTEGER NOT NULL
      );

      CREATE INDEX idx_warnings_guild_user ON warnings (guild_id, user_id);
    `);
  },

  // Module framework: per-guild module enable state + config, and per-guild
  // command overrides (enable/disable + channel/role restrictions).
  (database) => {
    database.exec(`
      CREATE TABLE guild_modules (
        guild_id   TEXT NOT NULL,
        module_id  TEXT NOT NULL,
        enabled    INTEGER NOT NULL DEFAULT 0,
        config     TEXT NOT NULL DEFAULT '{}',
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, module_id)
      );

      CREATE TABLE command_overrides (
        guild_id         TEXT NOT NULL,
        command_name     TEXT NOT NULL,
        enabled          INTEGER NOT NULL DEFAULT 1,
        allowed_channels TEXT NOT NULL DEFAULT '[]',
        allowed_roles    TEXT NOT NULL DEFAULT '[]',
        updated_at       INTEGER NOT NULL,
        PRIMARY KEY (guild_id, command_name)
      );
    `);
  },

  // Ticket / modmail system: users DM the bot, staff reply from the dashboard.
  (database) => {
    database.exec(`
      CREATE TABLE tickets (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id   TEXT NOT NULL,
        user_id    TEXT NOT NULL,
        status     TEXT NOT NULL DEFAULT 'open',
        created_at INTEGER NOT NULL,
        last_at    INTEGER NOT NULL,
        closed_at  INTEGER,
        closed_by  TEXT,
        staff_seen_at INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX idx_tickets_guild_status ON tickets (guild_id, status, last_at DESC);
      CREATE UNIQUE INDEX idx_tickets_open_user ON tickets (guild_id, user_id) WHERE status = 'open';

      CREATE TABLE ticket_messages (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id   INTEGER NOT NULL,
        author_id   TEXT NOT NULL,
        author_kind TEXT NOT NULL,
        content     TEXT NOT NULL DEFAULT '',
        attachments TEXT NOT NULL DEFAULT '[]',
        delivered   INTEGER NOT NULL DEFAULT 1,
        created_at  INTEGER NOT NULL
      );
      CREATE INDEX idx_ticket_messages_ticket ON ticket_messages (ticket_id, created_at);
    `);
  },

  // Message Creator: messages composed and sent as the bot from the dashboard.
  (database) => {
    database.exec(`
      CREATE TABLE composed_messages (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id   TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        message_id TEXT,
        spec       TEXT NOT NULL DEFAULT '{}',
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX idx_composed_guild ON composed_messages (guild_id, updated_at DESC);
    `);
  },

  // Counting mini-game: per-guild running count, record, and who counted last.
  (database) => {
    database.exec(`
      CREATE TABLE counting (
        guild_id        TEXT PRIMARY KEY,
        current         INTEGER NOT NULL DEFAULT 0,
        record          INTEGER NOT NULL DEFAULT 0,
        last_user_id    TEXT,
        last_message_id TEXT,
        updated_at      INTEGER NOT NULL
      );
    `);
  },

  // Scheduled messages: recurring posts to a channel on a fixed interval.
  (database) => {
    database.exec(`
      CREATE TABLE scheduled_messages (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id         TEXT NOT NULL,
        channel_id       TEXT NOT NULL,
        content          TEXT NOT NULL DEFAULT '',
        interval_minutes INTEGER NOT NULL,
        next_run_at      INTEGER NOT NULL,
        last_run_at      INTEGER,
        enabled          INTEGER NOT NULL DEFAULT 1,
        created_at       INTEGER NOT NULL
      );
      CREATE INDEX idx_sched_due ON scheduled_messages (enabled, next_run_at);
      CREATE INDEX idx_sched_guild ON scheduled_messages (guild_id, created_at);
    `);
  },

  // Leveling: per-member XP / level from chat activity.
  (database) => {
    database.exec(`
      CREATE TABLE leveling (
        guild_id    TEXT NOT NULL,
        user_id     TEXT NOT NULL,
        xp          INTEGER NOT NULL DEFAULT 0,
        level       INTEGER NOT NULL DEFAULT 0,
        messages    INTEGER NOT NULL DEFAULT 0,
        last_msg_at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (guild_id, user_id)
      );
      CREATE INDEX idx_leveling_rank ON leveling (guild_id, xp DESC);
    `);
  },

  // Config audit log: who changed what from the dashboard.
  (database) => {
    database.exec(`
      CREATE TABLE config_audit (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id   TEXT NOT NULL,
        actor      TEXT NOT NULL,
        action     TEXT NOT NULL,
        detail     TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_config_audit_guild ON config_audit (guild_id, created_at DESC);
    `);
  },

  // Bot-wide key/value settings (e.g. the presence / activity shown in Discord).
  (database) => {
    database.exec(`
      CREATE TABLE app_settings (
        key        TEXT PRIMARY KEY,
        value      TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
  },

  // AFK: members mark themselves away; Sylo replies to anyone who mentions them.
  (database) => {
    database.exec(`
      CREATE TABLE afk (
        guild_id  TEXT NOT NULL,
        user_id   TEXT NOT NULL,
        reason    TEXT NOT NULL DEFAULT 'AFK',
        since     INTEGER NOT NULL,
        old_nick  TEXT,
        PRIMARY KEY (guild_id, user_id)
      );
    `);
  },

  // Free games notifier: which offers have already been announced per guild.
  (database) => {
    database.exec(`
      CREATE TABLE free_games_posted (
        guild_id  TEXT NOT NULL,
        game_key  TEXT NOT NULL,
        posted_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, game_key)
      );
      CREATE INDEX idx_free_games_posted_at ON free_games_posted (posted_at);
    `);
  },

  // Ban appeals: a banned user opens a signed link, answers the guild's
  // questions, and staff accept or deny from the dashboard.
  (database) => {
    database.exec(`
      CREATE TABLE appeals (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id        TEXT NOT NULL,
        user_id         TEXT NOT NULL,
        user_tag        TEXT NOT NULL DEFAULT '',
        ban_reason      TEXT NOT NULL DEFAULT '',
        answers         TEXT NOT NULL DEFAULT '[]',
        status          TEXT NOT NULL DEFAULT 'open',
        decided_by      TEXT,
        decision_reason TEXT,
        created_at      INTEGER NOT NULL,
        decided_at      INTEGER
      );
      CREATE INDEX idx_appeals_guild_status ON appeals (guild_id, status, created_at DESC);
      CREATE UNIQUE INDEX idx_appeals_open_user ON appeals (guild_id, user_id) WHERE status = 'open';
    `);
  },

  // Appeals: store the single-use rejoin invite generated when one is accepted,
  // so the appeal page can show it when the user reopens their link.
  (database) => {
    database.exec('ALTER TABLE appeals ADD COLUMN invite_url TEXT;');
  },

  // Temporary voice channels ("join to create"): track the channels Sylo spawns
  // so it can delete them when empty and survive a restart.
  (database) => {
    database.exec(`
      CREATE TABLE temp_voice_channels (
        channel_id TEXT PRIMARY KEY,
        guild_id   TEXT NOT NULL,
        hub_id     TEXT NOT NULL,
        owner_id   TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_temp_voice_guild ON temp_voice_channels (guild_id);
    `);
  },

  // Server Settings page: extra dashboard-admin roles ("bot masters") and a
  // default embed colour for the guild.
  (database) => {
    database.exec(`
      ALTER TABLE guild_settings ADD COLUMN bot_master_roles TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE guild_settings ADD COLUMN embed_color INTEGER;
    `);
  },

  // Starboard: which source messages have a starboard post, and their star count.
  (database) => {
    database.exec(`
      CREATE TABLE starboard_posts (
        guild_id       TEXT NOT NULL,
        board_id       TEXT NOT NULL,
        source_msg_id  TEXT NOT NULL,
        source_chan_id TEXT NOT NULL,
        post_msg_id    TEXT,
        star_count     INTEGER NOT NULL DEFAULT 0,
        posted_at      INTEGER,
        PRIMARY KEY (guild_id, board_id, source_msg_id)
      );
      CREATE INDEX idx_starboard_post ON starboard_posts (post_msg_id);
      CREATE INDEX idx_starboard_guild ON starboard_posts (guild_id, board_id);
    `);
  },

  // Invite tracker: per-member tallies and a record of who invited each joiner.
  (database) => {
    database.exec(`
      CREATE TABLE invite_counts (
        guild_id  TEXT NOT NULL,
        user_id   TEXT NOT NULL,
        regular   INTEGER NOT NULL DEFAULT 0,
        leaves    INTEGER NOT NULL DEFAULT 0,
        bonus     INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (guild_id, user_id)
      );
      CREATE TABLE invite_joins (
        guild_id   TEXT NOT NULL,
        user_id    TEXT NOT NULL,
        inviter_id TEXT,
        code       TEXT,
        source     TEXT NOT NULL DEFAULT 'unknown',
        joined_at  INTEGER NOT NULL,
        counted    INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (guild_id, user_id)
      );
      -- The personal invite Sylo minted for a member via /invites, so joins on
      -- that (bot-created) code are still credited to that member.
      CREATE TABLE invite_personal (
        guild_id TEXT NOT NULL,
        user_id  TEXT NOT NULL,
        code     TEXT NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      );
      CREATE INDEX idx_invite_counts_guild ON invite_counts (guild_id);
      CREATE INDEX idx_invite_personal_code ON invite_personal (guild_id, code);
    `);
  },

  // Polls: one row per active poll message, ended polls are deleted.
  (database) => {
    database.exec(`
      CREATE TABLE polls (
        message_id  TEXT PRIMARY KEY,
        guild_id    TEXT NOT NULL,
        channel_id  TEXT NOT NULL,
        question    TEXT NOT NULL,
        options     TEXT NOT NULL,
        multiple    INTEGER NOT NULL DEFAULT 0,
        max_votes   INTEGER NOT NULL DEFAULT 0,
        ends_at     INTEGER,
        created_by  TEXT NOT NULL,
        created_at  INTEGER NOT NULL
      );
      CREATE INDEX idx_polls_guild ON polls (guild_id);
      CREATE INDEX idx_polls_ends ON polls (ends_at);
    `);
  },

  // Embed messages: give each saved composition a name.
  (database) => {
    database.exec("ALTER TABLE composed_messages ADD COLUMN name TEXT NOT NULL DEFAULT ''");
  },

  // Reminders (was "scheduled messages"): a name, an optional embed, and
  // single-vs-recurring scheduling with a start/end window and weekday filter.
  (database) => {
    database.exec(`
      ALTER TABLE scheduled_messages ADD COLUMN name TEXT NOT NULL DEFAULT '';
      ALTER TABLE scheduled_messages ADD COLUMN spec TEXT;
      ALTER TABLE scheduled_messages ADD COLUMN mode TEXT NOT NULL DEFAULT 'multiple';
      ALTER TABLE scheduled_messages ADD COLUMN days TEXT NOT NULL DEFAULT '0,1,2,3,4,5,6';
      ALTER TABLE scheduled_messages ADD COLUMN start_at INTEGER;
      ALTER TABLE scheduled_messages ADD COLUMN end_at INTEGER;
      ALTER TABLE scheduled_messages ADD COLUMN run_at INTEGER;
    `);
  },

  // Temporary voice channels: per-channel runtime state for the /voice-* commands.
  (database) => {
    database.exec(`
      ALTER TABLE temp_voice_channels ADD COLUMN name TEXT NOT NULL DEFAULT '';
      ALTER TABLE temp_voice_channels ADD COLUMN locked INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE temp_voice_channels ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE temp_voice_channels ADD COLUMN bans TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE temp_voice_channels ADD COLUMN text_channel_id TEXT;
      ALTER TABLE temp_voice_channels ADD COLUMN empty_since INTEGER;
    `);
  },

  // Twitch alerts: which stream we've already announced per (guild, login).
  (database) => {
    database.exec(`
      CREATE TABLE twitch_live (
        guild_id  TEXT NOT NULL,
        login     TEXT NOT NULL,
        stream_id TEXT NOT NULL,
        posted_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, login)
      );
    `);
  },

  // YouTube alerts: announced videos, and current-live state per (guild, channel).
  (database) => {
    database.exec(`
      CREATE TABLE youtube_video_seen (
        guild_id   TEXT NOT NULL,
        yt_channel TEXT NOT NULL,
        video_id   TEXT NOT NULL,
        seen_at    INTEGER NOT NULL,
        PRIMARY KEY (guild_id, yt_channel, video_id)
      );
      CREATE INDEX idx_yt_seen_chan ON youtube_video_seen (guild_id, yt_channel);
      CREATE TABLE youtube_live (
        guild_id   TEXT NOT NULL,
        yt_channel TEXT NOT NULL,
        video_id   TEXT NOT NULL,
        posted_at  INTEGER NOT NULL,
        PRIMARY KEY (guild_id, yt_channel)
      );
    `);
  },

  // Giveaways: one row per giveaway plus a row per entrant.
  (database) => {
    database.exec(`
      CREATE TABLE giveaways (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id         TEXT NOT NULL,
        channel_id       TEXT NOT NULL,
        message_id       TEXT,
        prize            TEXT NOT NULL,
        winners          INTEGER NOT NULL DEFAULT 1,
        host_id          TEXT NOT NULL,
        required_role_id TEXT,
        ends_at          INTEGER NOT NULL,
        ended            INTEGER NOT NULL DEFAULT 0,
        won_ids          TEXT NOT NULL DEFAULT '[]',
        created_at       INTEGER NOT NULL
      );
      CREATE INDEX idx_giveaways_guild ON giveaways (guild_id, ended, ends_at);
      CREATE TABLE giveaway_entries (
        giveaway_id INTEGER NOT NULL,
        user_id     TEXT NOT NULL,
        entered_at  INTEGER NOT NULL,
        PRIMARY KEY (giveaway_id, user_id)
      );
    `);
  },

  // 3.0: the "Reminders" module's stable id changes from the legacy
  // "scheduled-messages" to "reminders" (the name shown in the UI all along).
  (database) => {
    database
      .prepare("UPDATE guild_modules SET module_id = 'reminders' WHERE module_id = 'scheduled-messages'")
      .run();
  },

  // Vanity URL for a guild's public leaderboard (MEE6-style short link).
  (database) => {
    database.exec(`
      CREATE TABLE leaderboard_vanity (
        guild_id   TEXT PRIMARY KEY,
        slug       TEXT NOT NULL UNIQUE,
        updated_at INTEGER NOT NULL
      );
    `);
  },

  // 3.4: temporary bans that auto-expire, and saved channel-lock state so
  // /unlock restores the exact prior @everyone overwrite (not just "allow").
  (database) => {
    database.exec(`
      CREATE TABLE temp_bans (
        guild_id   TEXT NOT NULL,
        user_id    TEXT NOT NULL,
        mod_id     TEXT NOT NULL,
        reason     TEXT NOT NULL,
        unban_at   INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      );
      CREATE INDEX idx_temp_bans_due ON temp_bans (unban_at);

      CREATE TABLE channel_locks (
        guild_id      TEXT NOT NULL,
        channel_id    TEXT NOT NULL,
        prev_allow    TEXT NOT NULL DEFAULT '0',
        prev_deny     TEXT NOT NULL DEFAULT '0',
        had_overwrite INTEGER NOT NULL DEFAULT 0,
        locked_by     TEXT NOT NULL,
        locked_at     INTEGER NOT NULL,
        lockdown      INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (guild_id, channel_id)
      );
    `);
  },

  // 3.5: Birthdays module — one row per member per guild.
  (database) => {
    database.exec(`
      CREATE TABLE birthdays (
        guild_id   TEXT NOT NULL,
        user_id    TEXT NOT NULL,
        month      INTEGER NOT NULL,
        day        INTEGER NOT NULL,
        year       INTEGER,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      );
      CREATE INDEX idx_birthdays_md ON birthdays (month, day);
    `);
  },

  // 3.9: fold the scattered "have we posted this already" tables
  // (free_games_posted, twitch_live, youtube_live, youtube_video_seen) into one
  // generic posted_keys table, keyed by (guild_id, scope, key) with an optional
  // value (e.g. the announced stream/video id). Starboard keeps its own table —
  // it stores mutable state (star counts, the posted message id), not just a key.
  (database) => {
    database.exec(`
      CREATE TABLE posted_keys (
        guild_id  TEXT NOT NULL,
        scope     TEXT NOT NULL,
        key       TEXT NOT NULL,
        value     TEXT,
        posted_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, scope, key)
      );
      CREATE INDEX idx_posted_keys_prune ON posted_keys (scope, posted_at);

      INSERT INTO posted_keys (guild_id, scope, key, value, posted_at)
        SELECT guild_id, 'free-games', game_key, NULL, posted_at FROM free_games_posted;
      INSERT INTO posted_keys (guild_id, scope, key, value, posted_at)
        SELECT guild_id, 'twitch', login, stream_id, posted_at FROM twitch_live;
      INSERT INTO posted_keys (guild_id, scope, key, value, posted_at)
        SELECT guild_id, 'yt-live', yt_channel, video_id, posted_at FROM youtube_live;
      INSERT OR IGNORE INTO posted_keys (guild_id, scope, key, value, posted_at)
        SELECT guild_id, 'yt-video', yt_channel || ':' || video_id, NULL, seen_at FROM youtube_video_seen;

      DROP TABLE free_games_posted;
      DROP TABLE twitch_live;
      DROP TABLE youtube_live;
      DROP TABLE youtube_video_seen;
    `);
  },

  // 3.11: Server insights — one aggregate row per guild per UTC day. `channels`
  // is a JSON map of channelId -> message count for that day (for the "top
  // channels" chart). Populated only while the `insights` module is enabled.
  (database) => {
    database.exec(`
      CREATE TABLE guild_daily (
        guild_id       TEXT NOT NULL,
        day            TEXT NOT NULL,
        joins          INTEGER NOT NULL DEFAULT 0,
        leaves         INTEGER NOT NULL DEFAULT 0,
        messages       INTEGER NOT NULL DEFAULT 0,
        active_members INTEGER NOT NULL DEFAULT 0,
        channels       TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (guild_id, day)
      );
      CREATE INDEX idx_guild_daily_day ON guild_daily (day);
    `);
  },

  // 3.13: Server insights — voice-channel usage on the daily row, and a parallel
  // per-UTC-hour rollup (`guild_hourly`) so the dashboard can show the last
  // 24 / 48 hours. The hourly table is pruned aggressively (a few days).
  (database) => {
    database.exec(`
      ALTER TABLE guild_daily ADD COLUMN voice_minutes INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE guild_daily ADD COLUMN voice_active_members INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE guild_daily ADD COLUMN voice_peak INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE guild_daily ADD COLUMN voice_channels TEXT NOT NULL DEFAULT '{}';

      CREATE TABLE guild_hourly (
        guild_id             TEXT NOT NULL,
        hour                 TEXT NOT NULL,
        joins                INTEGER NOT NULL DEFAULT 0,
        leaves               INTEGER NOT NULL DEFAULT 0,
        messages             INTEGER NOT NULL DEFAULT 0,
        active_members       INTEGER NOT NULL DEFAULT 0,
        voice_minutes        INTEGER NOT NULL DEFAULT 0,
        voice_active_members INTEGER NOT NULL DEFAULT 0,
        voice_peak           INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (guild_id, hour)
      );
      CREATE INDEX idx_guild_hourly_hour ON guild_hourly (hour);
    `);
  },

  // 3.16: Leveling — voice XP folded into a member's total (kept broken out in
  // `voice_xp` for display), and a parallel per-period rollup that powers the
  // weekly / monthly leaderboards. `period` is `w:<ISO-year>-W<ww>` or
  // `m:<year>-<mm>` (UTC). Old periods are pruned by the module.
  (database) => {
    database.exec(`
      ALTER TABLE leveling ADD COLUMN voice_xp INTEGER NOT NULL DEFAULT 0;

      CREATE TABLE leveling_periods (
        guild_id TEXT NOT NULL,
        user_id  TEXT NOT NULL,
        period   TEXT NOT NULL,
        xp       INTEGER NOT NULL DEFAULT 0,
        messages INTEGER NOT NULL DEFAULT 0,
        voice_xp INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (guild_id, user_id, period)
      );
      CREATE INDEX idx_leveling_periods ON leveling_periods (guild_id, period, xp DESC);
    `);
  },

  // 3.16: leveling — also track total voice minutes per member, for display on
  // the rank card next to voice XP.
  (database) => {
    database.exec(`ALTER TABLE leveling ADD COLUMN voice_minutes INTEGER NOT NULL DEFAULT 0;`);
  },

  // 3.18: fold the flat `warnings` table into a numbered moderation case log
  // that covers every action (warn / note / timeout / kick / ban / …). Existing
  // warnings become `action='warn'` cases, numbered per guild by age.
  (database) => {
    database.exec(`
      CREATE TABLE infractions (
        guild_id     TEXT NOT NULL,
        case_number  INTEGER NOT NULL,
        user_id      TEXT NOT NULL,
        moderator_id TEXT NOT NULL DEFAULT '',
        action       TEXT NOT NULL,
        reason       TEXT NOT NULL DEFAULT '',
        detail       TEXT,
        active       INTEGER NOT NULL DEFAULT 1,
        created_at   INTEGER NOT NULL,
        PRIMARY KEY (guild_id, case_number)
      );
      CREATE INDEX idx_infractions_user ON infractions (guild_id, user_id, case_number DESC);

      INSERT INTO infractions
        (guild_id, case_number, user_id, moderator_id, action, reason, detail, active, created_at)
      SELECT guild_id,
             ROW_NUMBER() OVER (PARTITION BY guild_id ORDER BY created_at, id),
             user_id, moderator_id, 'warn', reason, NULL, 1, created_at
      FROM warnings;

      DROP INDEX IF EXISTS idx_warnings_guild_user;
      DROP TABLE warnings;
    `);
  },

  // Channel cleanup: per-channel weekly schedule that deletes messages older
  // than a threshold. `days` is a comma-separated 0-6 list (Sun=0), same
  // convention as scheduled_messages.days. `last_run_date` is a 'YYYY-MM-DD'
  // string (server-local TZ) guarding against firing twice in one day.
  (database) => {
    database.exec(`
      CREATE TABLE channel_cleanup_schedules (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id       TEXT NOT NULL,
        channel_id     TEXT NOT NULL,
        days           TEXT NOT NULL DEFAULT '0,1,2,3,4,5,6',
        time_hhmm      TEXT NOT NULL,
        max_age_hours  INTEGER NOT NULL,
        skip_pinned    INTEGER NOT NULL DEFAULT 1,
        enabled        INTEGER NOT NULL DEFAULT 1,
        last_run_date  TEXT,
        last_run_count INTEGER,
        created_at     INTEGER NOT NULL
      );
      CREATE INDEX idx_cleanup_enabled ON channel_cleanup_schedules (enabled);
      CREATE INDEX idx_cleanup_guild ON channel_cleanup_schedules (guild_id, created_at);
    `);
  },

  // Per-guild case-number counters, seeded from existing history. Lets
  // db/modCases.js claim the next case number with a single atomic
  // `INSERT ... ON CONFLICT DO UPDATE ... RETURNING` upsert (portable to
  // Postgres) instead of `SELECT MAX(case_number)+1` wrapped in a
  // better-sqlite3 transaction (which has no safe equivalent once statements
  // are async) — see docs/roadmap.md, Postgres migration line.
  (database) => {
    database.exec(`
      CREATE TABLE case_counters (
        guild_id    TEXT PRIMARY KEY,
        next_number INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO case_counters (guild_id, next_number)
      SELECT guild_id, MAX(case_number) FROM infractions GROUP BY guild_id;
    `);
  },

  // Counting "bench": when a member breaks the streak, the Counting module can
  // pull a configured access role off them and put it back after a fixed delay
  // (src/modules/counting.js sweeps `restore_at`). One row per (guild, user);
  // a re-offence just pushes `restore_at` further out. Not a moderation action
  // — it only ever touches the one role named in the module config.
  (database) => {
    database.exec(`
      CREATE TABLE counting_penalties (
        guild_id   TEXT NOT NULL,
        user_id    TEXT NOT NULL,
        role_id    TEXT NOT NULL,
        restore_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      );
      CREATE INDEX idx_counting_penalties_due ON counting_penalties (restore_at);
    `);
  },

  // GitHub → Discord: one row per (guild, repo) watch. `token` is the webhook
  // URL's path segment (identifies the row); `secret` verifies the inbound
  // payload's HMAC signature really came from GitHub for that repo. Both are
  // generated by Sylo — see src/db/githubWatches.js and
  // src/web/routes/githubWebhook.js.
  (database) => {
    database.exec(`
      CREATE TABLE github_watches (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id   TEXT NOT NULL,
        repo       TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        token      TEXT NOT NULL,
        secret     TEXT NOT NULL,
        events     TEXT NOT NULL,
        enabled    INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX idx_github_watches_token ON github_watches (token);
      CREATE INDEX idx_github_watches_guild ON github_watches (guild_id, created_at);
    `);
  },

  // Optional role to ping alongside a GitHub watch's posts — see
  // registerPostgresMigration(40, ...) in src/db/githubWatches.js for the
  // matching Postgres-side catch-up.
  (database) => {
    database.exec('ALTER TABLE github_watches ADD COLUMN role_id TEXT;');
  },

  // Optional changelog file to watch on a GitHub watch: when a push touches
  // this exact path, Sylo fetches it and posts just its latest `## ` entry,
  // instead of (or alongside) the generic "N commits pushed" line — see
  // registerPostgresMigration(41, ...) in src/db/githubWatches.js.
  (database) => {
    database.exec('ALTER TABLE github_watches ADD COLUMN changelog_path TEXT;');
  },

  // Per-account dashboard-version preference. No longer used (the classic dashboard was removed in
  // 5.0), but the table stays: migrations only go forward. See src/db/userPrefs.js. Keyed on the
  // Discord user id, not per guild.
  (database) => {
    database.exec(`
      CREATE TABLE user_prefs (
        user_id          TEXT PRIMARY KEY,
        dashboard_version TEXT NOT NULL DEFAULT 'v1',
        updated_at        INTEGER NOT NULL
      );
    `);
  },

  // Honeypot catch log — see src/db/honeypotCatches.js. Stores the member's
  // tag at catch time so the dashboard shows a real name even once the
  // account is no longer resolvable as a guild member.
  (database) => {
    database.exec(`
      CREATE TABLE honeypot_catches (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id   TEXT NOT NULL,
        user_id    TEXT NOT NULL,
        user_tag   TEXT NOT NULL,
        kind       TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        action     TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_honeypot_catches_guild ON honeypot_catches (guild_id, created_at DESC);
    `);
  },

  // Self-hosted roadmap + voting (replaces the Fider embed) — see
  // src/db/roadmap.js. Not guild-scoped: one shared board for the whole
  // hosted instance, keyed on the Discord user id who suggested/voted.
  (database) => {
    database.exec(`
      CREATE TABLE roadmap_posts (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        title       TEXT NOT NULL,
        description TEXT NOT NULL,
        status      TEXT NOT NULL DEFAULT 'pending',
        created_by  TEXT NOT NULL,
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL
      );
      CREATE INDEX idx_roadmap_posts_status ON roadmap_posts (status, created_at);

      CREATE TABLE roadmap_votes (
        post_id    INTEGER NOT NULL,
        user_id    TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (post_id, user_id)
      );
    `);
  },

  // Bot-wide audit log: who changed bot-level (not per-guild) settings from
  // the dashboard — identity/presence/announcement. See src/db/botAudit.js.
  (database) => {
    database.exec(`
      CREATE TABLE bot_audit (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        actor      TEXT NOT NULL,
        action     TEXT NOT NULL,
        detail     TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_bot_audit_created ON bot_audit (created_at DESC);
    `);
  },

  // Reaction-rendered buttons/select menus for platforms without native
  // components — see src/db/componentReactions.js.
  (database) => {
    database.exec(`
      CREATE TABLE component_reactions (
        guild_id   TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        emoji      TEXT NOT NULL,
        kind       TEXT NOT NULL,
        custom_id  TEXT NOT NULL,
        value      TEXT,
        expires_at INTEGER,
        PRIMARY KEY (message_id, emoji)
      );
      CREATE INDEX idx_component_reactions_expiry ON component_reactions (expires_at);
    `);
  },

  // Dashboard accounts that can hold a Discord and a Fluxer identity, plus
  // server-side sessions — see src/db/accounts.js.
  (database) => {
    database.exec(`
      CREATE TABLE accounts (
        id         TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE account_identities (
        platform          TEXT NOT NULL,
        platform_user_id  TEXT NOT NULL,
        account_id        TEXT NOT NULL,
        username          TEXT NOT NULL DEFAULT '',
        avatar            TEXT,
        guild_ids         TEXT NOT NULL DEFAULT '[]',
        guilds_fetched_at INTEGER NOT NULL DEFAULT 0,
        linked_at         INTEGER NOT NULL,
        PRIMARY KEY (platform, platform_user_id)
      );
      CREATE INDEX idx_account_identities_account ON account_identities (account_id);
      CREATE TABLE sessions (
        id         TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX idx_sessions_expires ON sessions (expires_at);
    `);
  },

  // API tokens for the Sylo app and the one-time codes it trades for one — see
  // src/db/apiTokens.js. Only SHA-256 hashes of either are stored.
  (database) => {
    database.exec(`
      CREATE TABLE api_tokens (
        id           TEXT PRIMARY KEY,
        account_id   TEXT NOT NULL,
        token_hash   TEXT NOT NULL UNIQUE,
        device_name  TEXT NOT NULL DEFAULT '',
        created_at   INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL,
        expires_at   INTEGER NOT NULL
      );
      CREATE INDEX idx_api_tokens_account ON api_tokens (account_id);
      CREATE INDEX idx_api_tokens_expires ON api_tokens (expires_at);
      CREATE TABLE mobile_codes (
        code_hash  TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        challenge  TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `);
  },

  // Push notifications for the Sylo app (internal/push-notifications-plan.md): the push fields on
  // an app token's row, so revoking a device ends its notifications, and the hosted relay's
  // registrations (src/db/pushRelay.js). See registerPostgresMigration(49, ...) in
  // src/db/apiTokens.js for the Postgres catch-up.
  (database) => {
    database.exec(`
      ALTER TABLE api_tokens ADD COLUMN push_token TEXT;
      ALTER TABLE api_tokens ADD COLUMN push_relay_token TEXT;
      ALTER TABLE api_tokens ADD COLUMN push_env TEXT;
      ALTER TABLE api_tokens ADD COLUMN push_origin TEXT;
      ALTER TABLE api_tokens ADD COLUMN push_muted TEXT NOT NULL DEFAULT '[]';
      CREATE TABLE push_relay_registrations (
        token_hash   TEXT PRIMARY KEY,
        device_token TEXT NOT NULL,
        environment  TEXT NOT NULL,
        instance     TEXT NOT NULL,
        created_at   INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX idx_push_relay_device ON push_relay_registrations (device_token, instance);
      CREATE INDEX idx_push_relay_used ON push_relay_registrations (last_used_at);
    `);
  },

  // When a relay registration last sent a notification (NULL until its first): one that never
  // sends is purged after 7 days rather than 90 — see registerPostgresMigration(50, ...) in
  // src/db/pushRelay.js.
  (database) => {
    database.exec(`
      ALTER TABLE push_relay_registrations ADD COLUMN sent_at INTEGER;
      UPDATE push_relay_registrations SET sent_at = last_used_at WHERE last_used_at > created_at;
    `);
  },

  // Pending "kick if not verified" deadlines, stored so a restart does not forget them
  // (src/db/verificationKicks.js, which bootstraps the same table on Postgres).
  (database) => {
    database.exec(`
      CREATE TABLE verification_kicks (
        guild_id TEXT NOT NULL,
        user_id  TEXT NOT NULL,
        due_at   INTEGER NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      );
      CREATE INDEX idx_verification_kicks_due ON verification_kicks (due_at);
    `);
  },

  // The stored dev log the Sylo app's Health page reads (src/db/devLogEntries.js), and which
  // dev-log events each app device is notified about (src/db/apiTokens.js). Postgres: the
  // bootstrap in devLogEntries.js and registerPostgresMigration(52, ...) in apiTokens.js.
  (database) => {
    database.exec(`
      CREATE TABLE dev_log_entries (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        level      TEXT NOT NULL,
        scope      TEXT NOT NULL,
        message    TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_dev_log_entries_created ON dev_log_entries (created_at DESC);
      ALTER TABLE api_tokens ADD COLUMN push_dev_log TEXT NOT NULL DEFAULT 'errors';
    `);
  },

  // YouTube WebSub subscriptions (src/db/youtubeWebsub.js, which bootstraps the same table on
  // Postgres). One row per YouTube channel, not per guild: the hub pushes once per channel and
  // Sylo fans it out to every guild that watches it.
  (database) => {
    database.exec(`
      CREATE TABLE youtube_websub (
        channel_id       TEXT PRIMARY KEY,
        secret           TEXT NOT NULL,
        wanted           INTEGER NOT NULL DEFAULT 1,
        lease_expires_at INTEGER,
        last_notified_at INTEGER
      );
      CREATE INDEX idx_youtube_websub_lease ON youtube_websub (lease_expires_at);
    `);
  },

  // Events (src/db/events.js, which bootstraps the same tables on Postgres): a row per event and a
  // row per member who signed up.
  (database) => {
    database.exec(`
      CREATE TABLE guild_events (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id         TEXT NOT NULL,
        channel_id       TEXT NOT NULL,
        message_id       TEXT,
        title            TEXT NOT NULL,
        description      TEXT NOT NULL DEFAULT '',
        location         TEXT NOT NULL DEFAULT '',
        image_url        TEXT NOT NULL DEFAULT '',
        start_at         INTEGER NOT NULL,
        end_at           INTEGER,
        time_zone        TEXT NOT NULL DEFAULT 'UTC',
        capacity         INTEGER,
        role_id          TEXT,
        reminder_minutes INTEGER NOT NULL DEFAULT 0,
        reminder_sent    INTEGER NOT NULL DEFAULT 0,
        host_id          TEXT NOT NULL,
        state            TEXT NOT NULL DEFAULT 'scheduled',
        created_at       INTEGER NOT NULL
      );
      CREATE INDEX idx_guild_events_guild ON guild_events (guild_id, state, start_at);
      CREATE TABLE guild_event_participants (
        event_id   INTEGER NOT NULL,
        user_id    TEXT NOT NULL,
        status     TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (event_id, user_id)
      );
      CREATE INDEX idx_guild_event_participants_user ON guild_event_participants (user_id);
    `);
  },

  // Suggestions (src/db/suggestions.js, which bootstraps the same tables on Postgres): a row per
  // suggestion, numbered per server, and a row per vote.
  (database) => {
    database.exec(`
      CREATE TABLE guild_suggestions (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id    TEXT NOT NULL,
        number      INTEGER NOT NULL,
        channel_id  TEXT NOT NULL,
        message_id  TEXT,
        author_id   TEXT,
        anonymous   INTEGER NOT NULL DEFAULT 0,
        title       TEXT NOT NULL DEFAULT '',
        body        TEXT NOT NULL,
        status      TEXT NOT NULL DEFAULT 'open',
        reason      TEXT NOT NULL DEFAULT '',
        decided_by  TEXT,
        decided_at  INTEGER,
        created_at  INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX idx_guild_suggestions_number ON guild_suggestions (guild_id, number);
      CREATE INDEX idx_guild_suggestions_author ON guild_suggestions (guild_id, author_id);
      CREATE TABLE guild_suggestion_votes (
        suggestion_id INTEGER NOT NULL,
        user_id       TEXT NOT NULL,
        vote          INTEGER NOT NULL,
        updated_at    INTEGER NOT NULL,
        PRIMARY KEY (suggestion_id, user_id)
      );
      CREATE INDEX idx_guild_suggestion_votes_user ON guild_suggestion_votes (user_id);
    `);
  },

  // Temporary roles (src/db/tempRoles.js, which bootstraps the same table on Postgres): a row per
  // member and role that Sylo has to take back once expires_at has passed.
  (database) => {
    database.exec(`
      CREATE TABLE guild_temp_roles (
        guild_id    TEXT NOT NULL,
        user_id     TEXT NOT NULL,
        role_id     TEXT NOT NULL,
        expires_at  INTEGER NOT NULL,
        added_by    TEXT,
        reason      TEXT NOT NULL DEFAULT '',
        created_at  INTEGER NOT NULL,
        PRIMARY KEY (guild_id, user_id, role_id)
      );
      CREATE INDEX idx_guild_temp_roles_expires ON guild_temp_roles (expires_at);
      CREATE INDEX idx_guild_temp_roles_user ON guild_temp_roles (user_id);
    `);
  },

  // Quote board (src/db/quotes.js, which bootstraps the same tables on Postgres): a row per saved
  // quote, numbered per server from a counter that only goes up.
  (database) => {
    database.exec(`
      CREATE TABLE guild_quotes (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id      TEXT NOT NULL,
        number        INTEGER NOT NULL,
        channel_id    TEXT NOT NULL,
        message_id    TEXT NOT NULL,
        author_id     TEXT NOT NULL,
        author_name   TEXT NOT NULL DEFAULT '',
        body          TEXT NOT NULL DEFAULT '',
        attachments   INTEGER NOT NULL DEFAULT 0,
        message_at    INTEGER NOT NULL,
        saved_by      TEXT,
        saved_at      INTEGER NOT NULL,
        public_source INTEGER NOT NULL DEFAULT 0
      );
      CREATE UNIQUE INDEX idx_guild_quotes_number ON guild_quotes (guild_id, number);
      CREATE UNIQUE INDEX idx_guild_quotes_message ON guild_quotes (guild_id, message_id);
      CREATE INDEX idx_guild_quotes_author ON guild_quotes (guild_id, author_id);
      CREATE INDEX idx_guild_quotes_saver ON guild_quotes (guild_id, saved_by);
      CREATE TABLE guild_quote_counters (
        guild_id    TEXT PRIMARY KEY,
        last_number INTEGER NOT NULL
      );
    `);
  },

  // Events: host_id may be NULL, so /forget can take a former host off the events they made.
  // SQLite cannot drop a NOT NULL, so the table is rebuilt (src/db/events.js mirrors this on
  // Postgres with an ALTER).
  (database) => {
    database.exec(`
      CREATE TABLE guild_events_new (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id         TEXT NOT NULL,
        channel_id       TEXT NOT NULL,
        message_id       TEXT,
        title            TEXT NOT NULL,
        description      TEXT NOT NULL DEFAULT '',
        location         TEXT NOT NULL DEFAULT '',
        image_url        TEXT NOT NULL DEFAULT '',
        start_at         INTEGER NOT NULL,
        end_at           INTEGER,
        time_zone        TEXT NOT NULL DEFAULT 'UTC',
        capacity         INTEGER,
        role_id          TEXT,
        reminder_minutes INTEGER NOT NULL DEFAULT 0,
        reminder_sent    INTEGER NOT NULL DEFAULT 0,
        host_id          TEXT,
        state            TEXT NOT NULL DEFAULT 'scheduled',
        created_at       INTEGER NOT NULL
      );
      INSERT INTO guild_events_new
        (id, guild_id, channel_id, message_id, title, description, location, image_url, start_at, end_at,
         time_zone, capacity, role_id, reminder_minutes, reminder_sent, host_id, state, created_at)
      SELECT id, guild_id, channel_id, message_id, title, description, location, image_url, start_at, end_at,
         time_zone, capacity, role_id, reminder_minutes, reminder_sent, host_id, state, created_at
      FROM guild_events;
      UPDATE sqlite_sequence SET seq = (SELECT seq FROM sqlite_sequence WHERE name = 'guild_events')
        WHERE name = 'guild_events_new';
      DROP TABLE guild_events;
      ALTER TABLE guild_events_new RENAME TO guild_events;
      CREATE INDEX idx_guild_events_guild ON guild_events (guild_id, state, start_at);
    `);
  },

  // Suggestions: a counter per server that only goes up (like guild_quote_counters), so deleting the
  // newest suggestion does not hand its number out again. Seeded from the numbers already in use.
  (database) => {
    database.exec(`
      CREATE TABLE guild_suggestion_counters (
        guild_id    TEXT PRIMARY KEY,
        last_number INTEGER NOT NULL
      );
      INSERT INTO guild_suggestion_counters (guild_id, last_number)
        SELECT guild_id, MAX(number) FROM guild_suggestions GROUP BY guild_id;
    `);
  },

  // WebSub: when Sylo last asked the hub to subscribe. A verification request is only answered
  // for a subscribe Sylo itself sent a few minutes ago (src/modules/youtubeWebsub.js).
  (database) => {
    database.exec('ALTER TABLE youtube_websub ADD COLUMN subscribe_requested_at INTEGER;');
  },

  // Push through Postal Pigeon (src/lib/pigeon.js): the device's handle on its app token's row,
  // when Pigeon first accepted a push to it, and the content behind each notification's
  // reference (src/db/pushEvents.js). Postgres: registerPostgresMigration(61, ...) in
  // src/db/apiTokens.js and the bootstrap in src/db/pushEvents.js.
  (database) => {
    database.exec(`
      ALTER TABLE api_tokens ADD COLUMN push_pigeon_handle TEXT;
      ALTER TABLE api_tokens ADD COLUMN push_pigeon_proven_at INTEGER;
      CREATE TABLE push_events (
        ref        TEXT PRIMARY KEY,
        token_id   TEXT NOT NULL REFERENCES api_tokens (id) ON DELETE CASCADE,
        payload    TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX idx_push_events_token ON push_events (token_id);
      CREATE INDEX idx_push_events_expires ON push_events (expires_at);
    `);
  },

  // Public event pages: every event gets a random token for its address (/events/<token>); the
  // event number runs in sequence and must not be one. 128 random bits as 32 hex characters, the
  // same as src/db/events.js makes for a new event. The events that exist already get one here.
  // Postgres: the column and its unique index are in the bootstrap in src/db/events.js, and
  // registerPostgresMigration(62, ...) there fills in the old rows.
  (database) => {
    database.exec('ALTER TABLE guild_events ADD COLUMN public_token TEXT;');
    const setToken = database.prepare('UPDATE guild_events SET public_token = ? WHERE id = ?');
    for (const { id } of database.prepare('SELECT id FROM guild_events').all()) {
      setToken.run(randomBytes(16).toString('hex'), id);
    }
    database.exec('CREATE UNIQUE INDEX idx_guild_events_token ON guild_events (public_token);');
  },

  // A command prefix per Fluxer server (null = the instance default, COMMAND_PREFIX).
  // Postgres: the ADD COLUMN IF NOT EXISTS in the bootstrap in src/db/guildSettings.js.
  (database) => {
    database.exec('ALTER TABLE guild_settings ADD COLUMN command_prefix TEXT;');
  },

  // Suggestions: where the copy in the log channel is (log mode "copy" keeps the original in the
  // suggestions channel and posts a copy in the log channel). NULL = no copy.
  // Postgres: the ADD COLUMN IF NOT EXISTS in the bootstrap and registerPostgresMigration(64, ...)
  // in src/db/suggestions.js.
  (database) => {
    database.exec(`
      ALTER TABLE guild_suggestions ADD COLUMN log_channel_id TEXT;
      ALTER TABLE guild_suggestions ADD COLUMN log_message_id TEXT;
    `);
  },

  // Introductions (src/db/introductions.js, which bootstraps the same table on Postgres): a
  // member's questionnaire answers and the card message they were posted in.
  (database) => {
    database.exec(`
      CREATE TABLE introductions (
        guild_id   TEXT NOT NULL,
        user_id    TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        message_id TEXT,
        answers    TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      );
      CREATE INDEX idx_introductions_message ON introductions (guild_id, message_id);
    `);
  },

  // Economy (src/db/economy.js, which bootstraps the same tables on Postgres): one account per
  // member per server, and the append-only ledger every balance change is written to. Amounts are
  // whole numbers; a member's cash + bank is capped (modules/lib/economyConfig.js).
  (database) => {
    database.exec(`
      CREATE TABLE economy_accounts (
        guild_id             TEXT NOT NULL,
        user_id              TEXT NOT NULL,
        cash                 INTEGER NOT NULL DEFAULT 0,
        bank                 INTEGER NOT NULL DEFAULT 0,
        daily_streak         INTEGER NOT NULL DEFAULT 0,
        last_daily_at        INTEGER NOT NULL DEFAULT 0,
        last_work_at         INTEGER NOT NULL DEFAULT 0,
        last_rob_at          INTEGER NOT NULL DEFAULT 0,
        last_robbed_at       INTEGER NOT NULL DEFAULT 0,
        last_message_earn_at INTEGER NOT NULL DEFAULT 0,
        created_at           INTEGER NOT NULL,
        updated_at           INTEGER NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      );
      CREATE INDEX idx_economy_accounts_total ON economy_accounts (guild_id, (cash + bank) DESC);
      CREATE TABLE economy_transactions (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id        TEXT NOT NULL,
        user_id         TEXT NOT NULL,
        kind            TEXT NOT NULL,
        amount          INTEGER NOT NULL,
        cash_after      INTEGER NOT NULL,
        bank_after      INTEGER NOT NULL,
        counterparty_id TEXT,
        actor_id        TEXT,
        reason          TEXT NOT NULL DEFAULT '',
        created_at      INTEGER NOT NULL
      );
      CREATE INDEX idx_economy_transactions_user ON economy_transactions (guild_id, user_id, id DESC);
      CREATE INDEX idx_economy_transactions_created ON economy_transactions (guild_id, created_at);
    `);
  },

  // Economy, second part (src/db/economy.js): an index on the ledger's time alone, for the daily
  // retention prune that spans every server, and the short cooldown tombstone /forget leaves behind
  // (see eraseMember: it stops /forget from being a way to reset cooldowns and the starting balance).
  (database) => {
    database.exec(`
      CREATE INDEX idx_economy_transactions_created_at ON economy_transactions (created_at);
      CREATE TABLE economy_cooldowns (
        guild_id      TEXT NOT NULL,
        user_id       TEXT NOT NULL,
        last_daily_at INTEGER NOT NULL DEFAULT 0,
        last_work_at  INTEGER NOT NULL DEFAULT 0,
        last_rob_at   INTEGER NOT NULL DEFAULT 0,
        expires_at    INTEGER NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      );
      CREATE INDEX idx_economy_cooldowns_expires ON economy_cooldowns (expires_at);
    `);
  },

  // Economy shop (src/db/economyShop.js, which bootstraps the same tables on Postgres): the items
  // staff sell, and what members own. An inventory row keeps a copy of the item's name, type and role,
  // so it still reads right after the item is deleted.
  (database) => {
    database.exec(`
      CREATE TABLE economy_items (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id         TEXT NOT NULL,
        name             TEXT NOT NULL,
        description      TEXT NOT NULL DEFAULT '',
        emoji            TEXT NOT NULL DEFAULT '',
        type             TEXT NOT NULL,
        role_id          TEXT,
        duration_ms      INTEGER,
        price            INTEGER NOT NULL,
        stock            INTEGER,
        sold             INTEGER NOT NULL DEFAULT 0,
        required_roles   TEXT NOT NULL DEFAULT '[]',
        per_member_limit INTEGER,
        enabled          INTEGER NOT NULL DEFAULT 1,
        sort_order       INTEGER NOT NULL DEFAULT 0,
        created_at       INTEGER NOT NULL,
        updated_at       INTEGER NOT NULL
      );
      CREATE INDEX idx_economy_items_guild ON economy_items (guild_id, sort_order, id);
      CREATE TABLE economy_inventory (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id     TEXT NOT NULL,
        user_id      TEXT NOT NULL,
        item_id      INTEGER NOT NULL,
        item_name    TEXT NOT NULL,
        item_type    TEXT NOT NULL,
        role_id      TEXT,
        price_paid   INTEGER NOT NULL DEFAULT 0,
        source       TEXT NOT NULL,
        status       TEXT NOT NULL,
        fulfilled_at INTEGER,
        fulfilled_by TEXT,
        note         TEXT NOT NULL DEFAULT '',
        created_at   INTEGER NOT NULL,
        updated_at   INTEGER NOT NULL
      );
      CREATE INDEX idx_economy_inventory_user ON economy_inventory (guild_id, user_id, id DESC);
      CREATE INDEX idx_economy_inventory_item ON economy_inventory (guild_id, item_id);
      CREATE INDEX idx_economy_inventory_created ON economy_inventory (guild_id, created_at);
    `);
  },

  // Giveaways with the Economy module (src/db/giveaways.js has the Postgres side, migration 69 there):
  // an entry fee, a currency prize for every winner, and whether the giveaway was cancelled.
  (database) => {
    database.exec(`
      ALTER TABLE giveaways ADD COLUMN entry_fee INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE giveaways ADD COLUMN prize_amount INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE giveaways ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0;
    `);
  },

  // Economy, part B fix round: what a shop purchase added to a temporary role (so a refund takes off
  // only that), a lease for a role grant that is still running (so the sweep leaves it alone), a
  // marker per refunded giveaway entry, a marker for paid currency prizes and one row per prize paid
  // (so a prize is never paid twice), and when a giveaway was last drawn. Rows made before this
  // migration: giveaways that ended count as paid; an inventory row with added_ms = 0 means "the time it
  // added is unknown" (a refund or revoke then ends the whole record, as it did before). The Postgres side is the bootstrap in src/db/economyShop.js and
  // src/db/giveaways.js (every statement there can run again).
  (database) => {
    database.exec(`
      ALTER TABLE economy_inventory ADD COLUMN added_ms INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE economy_inventory ADD COLUMN lease_until INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX idx_economy_inventory_pending ON economy_inventory (lease_until) WHERE status = 'pending';
      ALTER TABLE giveaway_entries ADD COLUMN refunded INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE giveaways ADD COLUMN prizes_paid INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE giveaways ADD COLUMN drawn_at INTEGER NOT NULL DEFAULT 0;
      -- Giveaways that were already drawn under the earlier code paid their prizes without a
      -- giveaway_prizes row: they count as paid, or the sweep would pay every winner again.
      UPDATE giveaways SET prizes_paid = 1 WHERE ended = 1;
      CREATE INDEX idx_giveaways_refunds ON giveaways (id) WHERE cancelled = 1 AND entry_fee > 0;
      CREATE INDEX idx_giveaways_prizes ON giveaways (id) WHERE ended = 1 AND cancelled = 0 AND prize_amount > 0 AND prizes_paid = 0;
      CREATE TABLE giveaway_prizes (
        giveaway_id INTEGER NOT NULL,
        user_id     TEXT NOT NULL,
        amount      INTEGER NOT NULL,
        paid_at     INTEGER NOT NULL,
        PRIMARY KEY (giveaway_id, user_id)
      );
    `);
  },

  // Economy, part B, last fixes: added_ms = -1 means "the time this purchase added is unknown" (every
  // temporary-role row that exists now was made before the column was filled in), 0 is a real value; and
  // a giveaway whose refund or prize payout fails is put back (sweep_at) so it does not block the others.
  // The Postgres side: the bootstrap in src/db/giveaways.js and registerPostgresMigration(71, ...) in
  // src/db/economyShop.js.
  (database) => {
    database.exec(`
      UPDATE economy_inventory SET added_ms = -1 WHERE item_type = 'temp_role';
      ALTER TABLE giveaways ADD COLUMN sweep_at INTEGER NOT NULL DEFAULT 0;
    `);
  },

  // Applications (src/db/applications.js, which bootstraps the same tables on Postgres): the forms, the
  // submissions and the cooldown after a denial. The partial unique index is what allows one pending
  // submission per form and member, whatever the code does.
  (database) => {
    database.exec(`
      CREATE TABLE applications_forms (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id   TEXT NOT NULL,
        name       TEXT NOT NULL,
        enabled    INTEGER NOT NULL DEFAULT 1,
        fill_mode  TEXT NOT NULL DEFAULT 'both',
        sort_order INTEGER NOT NULL DEFAULT 0,
        config     TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX idx_applications_forms_guild ON applications_forms (guild_id, sort_order, id);
      CREATE TABLE applications_submissions (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id        TEXT NOT NULL,
        form_id         INTEGER NOT NULL,
        form_name       TEXT NOT NULL DEFAULT '',
        pending_role_id TEXT,
        user_id         TEXT NOT NULL,
        status          TEXT NOT NULL DEFAULT 'pending',
        source          TEXT NOT NULL DEFAULT 'dm',
        questions       TEXT NOT NULL DEFAULT '[]',
        answers         TEXT NOT NULL DEFAULT '{}',
        channel_id      TEXT,
        message_id      TEXT,
        copy_channel_id TEXT,
        copy_message_id TEXT,
        thread_id       TEXT,
        decided_by      TEXT,
        reason          TEXT NOT NULL DEFAULT '',
        decided_at      INTEGER,
        roles_pending   TEXT NOT NULL DEFAULT '[]',
        dm_note         TEXT NOT NULL DEFAULT '',
        history         TEXT NOT NULL DEFAULT '[]',
        cleared         INTEGER NOT NULL DEFAULT 0,
        created_at      INTEGER NOT NULL,
        updated_at      INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX idx_applications_one_pending
        ON applications_submissions (guild_id, form_id, user_id) WHERE status = 'pending';
      CREATE INDEX idx_applications_sub_status ON applications_submissions (guild_id, status, id DESC);
      CREATE INDEX idx_applications_sub_user ON applications_submissions (guild_id, user_id, id DESC);
      CREATE INDEX idx_applications_sub_form ON applications_submissions (guild_id, form_id, status);
      CREATE INDEX idx_applications_sub_message ON applications_submissions (guild_id, message_id);
      CREATE INDEX idx_applications_sub_decided ON applications_submissions (decided_at) WHERE status <> 'pending';
      CREATE TABLE applications_cooldowns (
        guild_id TEXT NOT NULL,
        form_id  INTEGER NOT NULL,
        user_id  TEXT NOT NULL,
        until_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, form_id, user_id)
      );
      CREATE INDEX idx_applications_cooldowns_until ON applications_cooldowns (until_at);
    `);
  },

  // Welcome on role (src/db/welcomeSent.js, which bootstraps the same table on Postgres): who has been
  // welcomed in "when a member gets a role" mode, so the welcome is sent once per member and server.
  (database) => {
    database.exec(`
      CREATE TABLE welcome_sent (
        guild_id TEXT NOT NULL,
        user_id  TEXT NOT NULL,
        sent_at  INTEGER NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      );
    `);
  },

  // Collectibles in the Economy shop (src/db/economyShop.js, which adds the same columns on Postgres with
  // ADD COLUMN IF NOT EXISTS before the indexes): the picture and rarity of an item, whether a purchase is
  // announced, and on an inventory row the copy of the picture and rarity kept when the item is deleted.
  (database) => {
    database.exec(`
      ALTER TABLE economy_items ADD COLUMN image_id TEXT;
      ALTER TABLE economy_items ADD COLUMN rarity TEXT;
      ALTER TABLE economy_items ADD COLUMN announce INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE economy_inventory ADD COLUMN image_id TEXT;
      ALTER TABLE economy_inventory ADD COLUMN rarity TEXT;
      CREATE INDEX idx_economy_items_image ON economy_items (image_id) WHERE image_id IS NOT NULL;
      CREATE INDEX idx_economy_inventory_image ON economy_inventory (image_id) WHERE image_id IS NOT NULL;
    `);
  },

  // The pictures of collectibles (src/db/collectibleImages.js, which bootstraps the same table on Postgres):
  // the re-encoded WebP itself, so it is part of every backup. Referenced by economy_items.image_id and
  // economy_inventory.image_id.
  (database) => {
    database.exec(`
      CREATE TABLE collectible_images (
        id         TEXT PRIMARY KEY,
        guild_id   TEXT NOT NULL,
        mime       TEXT NOT NULL,
        bytes      INTEGER NOT NULL,
        data       BLOB NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_collectible_images_guild ON collectible_images (guild_id);
    `);
  },

  // One-time codes for connecting a second platform from the Sylo app (src/db/apiTokens.js, which
  // bootstraps the same table on Postgres). Only the code's hash is stored.
  (database) => {
    database.exec(`
      CREATE TABLE mobile_connect_codes (
        code_hash  TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        platform   TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX idx_mobile_connect_codes_account ON mobile_connect_codes (account_id);
    `);
  },

  // Adding a login from the app, second step (src/db/apiTokens.js and src/db/accounts.js, which carry
  // the same changes for Postgres): a connect code names the app token that asked; the platform
  // callback keeps the verified identity in a result code until that token completes the link; at
  // most one live connect code per account; and one login per platform and account is enforced, not
  // only checked (where two sign-ins at once left two, the one linked first stays).
  (database) => {
    database.exec(`
      ALTER TABLE mobile_connect_codes ADD COLUMN token_id TEXT;
      DELETE FROM mobile_connect_codes;
      -- The unique index below answers the same lookups as the plain one from migration 76.
      DROP INDEX idx_mobile_connect_codes_account;
      CREATE UNIQUE INDEX idx_mobile_connect_codes_one ON mobile_connect_codes (account_id);
      CREATE TABLE mobile_connect_results (
        code_hash        TEXT PRIMARY KEY,
        account_id       TEXT NOT NULL,
        token_id         TEXT NOT NULL,
        platform         TEXT NOT NULL,
        platform_user_id TEXT NOT NULL,
        username         TEXT NOT NULL DEFAULT '',
        avatar           TEXT,
        guild_ids        TEXT NOT NULL DEFAULT '[]',
        expires_at       INTEGER NOT NULL
      );
    `);
    const doubled = database
      .prepare(
        `DELETE FROM account_identities WHERE rowid NOT IN (
           SELECT rowid FROM (
             SELECT rowid, ROW_NUMBER() OVER (
               PARTITION BY account_id, platform ORDER BY linked_at, platform_user_id
             ) AS n FROM account_identities
           ) WHERE n = 1
         )`
      )
      .run().changes;
    // The count only: which logins were dropped is not written down.
    if (doubled > 0)
      log.warn('db', `Migration 77 removed ${doubled} doubled login(s), keeping the first of each`);
    database.exec(
      'CREATE UNIQUE INDEX idx_account_identities_one ON account_identities (account_id, platform)'
    );
  },

  // Change history (src/db/audit.js, which adds the same columns on Postgres with ADD COLUMN IF NOT EXISTS):
  // an audit entry for a settings save keeps the settings that changed, before and after, as JSON with the
  // secrets masked (change_json); an entry written by an undo says which entry it undoes (reverts_id).
  // Entries from before this migration have neither. The 500-entries-per-server cap and the purge that goes
  // with the server are the audit log's own. Each column is added only if it is missing, so a database that
  // already has them (this entry once ran at another position) still boots.
  (database) => {
    const have = new Set(
      database
        .prepare('PRAGMA table_info(config_audit)')
        .all()
        .map((c) => c.name)
    );
    if (!have.has('change_json')) database.exec('ALTER TABLE config_audit ADD COLUMN change_json TEXT');
    if (!have.has('reverts_id')) database.exec('ALTER TABLE config_audit ADD COLUMN reverts_id INTEGER');
  },

  // Dashboard access levels (src/db/guildSettings.js, which adds the same columns on Postgres with
  // ADD COLUMN IF NOT EXISTS): the roles that may use the dashboard with Inbox or View access. The
  // Edit roles are the bot-master roles (bot_master_roles). Migration 79, after the change history's 78
  // (#342). Each column is added only when it is missing, so a database that already ran this step
  // under another number is not broken by it.
  (database) => {
    const has = new Set(
      database
        .prepare('PRAGMA table_info(guild_settings)')
        .all()
        .map((c) => c.name)
    );
    for (const column of ['dashboard_inbox_roles', 'dashboard_view_roles']) {
      if (!has.has(column)) {
        database.exec(`ALTER TABLE guild_settings ADD COLUMN ${column} TEXT NOT NULL DEFAULT '[]';`);
      }
    }
  },

  // Who decided a ban appeal, by platform user id (src/db/appeals.js, which adds the same column on
  // Postgres with ADD COLUMN IF NOT EXISTS): decided_by is only a display name, so /forget could not find
  // the staff member on appeals they decided. Added only when missing.
  (database) => {
    const has = new Set(
      database
        .prepare('PRAGMA table_info(appeals)')
        .all()
        .map((c) => c.name)
    );
    if (!has.has('decided_by_user_id'))
      database.exec('ALTER TABLE appeals ADD COLUMN decided_by_user_id TEXT;');
  },

  // The server's own look on the public member pages (src/db/publicLook.js, which bootstraps the same tables
  // on Postgres): an accent colour and a background choice per server, and the picture of the background
  // (an upload, or a copy of the server's invite splash that Sylo keeps itself). One picture per source.
  (database) => {
    database.exec(`
      CREATE TABLE guild_public_look (
        guild_id   TEXT PRIMARY KEY,
        accent     TEXT NOT NULL DEFAULT '',
        background TEXT NOT NULL DEFAULT 'none',
        updated_at INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE public_look_images (
        guild_id   TEXT NOT NULL,
        source     TEXT NOT NULL,
        hash       TEXT NOT NULL,
        mime       TEXT NOT NULL,
        bytes      INTEGER NOT NULL,
        data       BLOB NOT NULL,
        origin     TEXT NOT NULL DEFAULT '',
        checked_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, source)
      );
    `);
  },
  // 82: the open tickets of one user across servers (the DM ticket lookup asks for them first). Postgres
  // creates the same index in its bootstrap (db/tickets.js).
  (database) => {
    database.exec(
      `CREATE INDEX IF NOT EXISTS idx_tickets_user_open ON tickets (user_id) WHERE status = 'open';`
    );
  },

  // Bridge (src/db/bridge.js, which bootstraps the same tables on Postgres): the links between a Discord
  // channel and a Fluxer channel, the one-time codes that start one (only the hash is kept) and the map
  // from a message to its copy on the other side (swept after 30 days by the retention job).
  (database) => {
    database.exec(`
      CREATE TABLE bridge_links (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_a           TEXT NOT NULL,
        channel_a         TEXT NOT NULL,
        guild_b           TEXT NOT NULL,
        channel_b         TEXT NOT NULL,
        status            TEXT NOT NULL DEFAULT 'active',
        paused_side       TEXT NOT NULL DEFAULT '',
        fail_reason       TEXT NOT NULL DEFAULT '',
        failure_count     INTEGER NOT NULL DEFAULT 0,
        options_a         TEXT NOT NULL DEFAULT '{}',
        options_b         TEXT NOT NULL DEFAULT '{}',
        hook_a_id         TEXT NOT NULL DEFAULT '',
        hook_a_token      TEXT NOT NULL DEFAULT '',
        hook_b_id         TEXT NOT NULL DEFAULT '',
        hook_b_token      TEXT NOT NULL DEFAULT '',
        requested_by_name TEXT NOT NULL DEFAULT '',
        accepted_by_name  TEXT NOT NULL DEFAULT '',
        owner_a           TEXT NOT NULL DEFAULT '',
        owner_b           TEXT NOT NULL DEFAULT '',
        created_at        INTEGER NOT NULL,
        updated_at        INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX idx_bridge_links_a ON bridge_links (guild_a, channel_a);
      CREATE UNIQUE INDEX idx_bridge_links_b ON bridge_links (guild_b, channel_b);
      CREATE INDEX idx_bridge_links_guild_b ON bridge_links (guild_b);
      CREATE TABLE bridge_codes (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id          TEXT NOT NULL,
        channel_id        TEXT NOT NULL,
        code_hash         TEXT NOT NULL,
        options           TEXT NOT NULL DEFAULT '{}',
        requested_by_name TEXT NOT NULL DEFAULT '',
        guild_owner       TEXT NOT NULL DEFAULT '',
        expires_at        INTEGER NOT NULL,
        created_at        INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX idx_bridge_codes_hash ON bridge_codes (code_hash);
      CREATE INDEX idx_bridge_codes_guild ON bridge_codes (guild_id);
      CREATE TABLE bridge_messages (
        link_id       INTEGER NOT NULL,
        origin        TEXT NOT NULL,
        a_message_id  TEXT NOT NULL,
        b_message_id  TEXT NOT NULL,
        copy_hook_id  TEXT NOT NULL DEFAULT '',
        content_hash  TEXT NOT NULL DEFAULT '',
        extra         TEXT NOT NULL DEFAULT '{}',
        created_at    INTEGER NOT NULL,
        PRIMARY KEY (link_id, a_message_id)
      );
      CREATE UNIQUE INDEX idx_bridge_messages_b ON bridge_messages (link_id, b_message_id);
      CREATE INDEX idx_bridge_messages_created ON bridge_messages (created_at);
    `);
  },

  // Migration 84 of the 5.3 line (it follows the bridge's 83; the entry is the next one in this list whichever
  // migrations sit before it): the server mirror (src/db/mirror.js, which bootstraps
  // the same tables on Postgres). Pairs of a Discord and a Fluxer server, the id map between their channels,
  // roles, emoji and stickers, and the queue of work that makes a copy resumable.
  (database) => {
    database.exec(`
      CREATE TABLE IF NOT EXISTS mirror_pairs (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        source_guild      TEXT NOT NULL,
        target_guild      TEXT NOT NULL,
        status            TEXT NOT NULL DEFAULT 'pending',
        resume_status     TEXT NOT NULL DEFAULT '',
        options           TEXT NOT NULL DEFAULT '{}',
        code_hash         TEXT NOT NULL DEFAULT '',
        code_expires_at   INTEGER NOT NULL DEFAULT 0,
        code_attempts     INTEGER NOT NULL DEFAULT 0,
        requested_by      TEXT NOT NULL DEFAULT '',
        source_consent_by TEXT NOT NULL DEFAULT '',
        source_consent_at INTEGER NOT NULL DEFAULT 0,
        target_consent_by TEXT NOT NULL DEFAULT '',
        target_consent_at INTEGER NOT NULL DEFAULT 0,
        source_consent_user TEXT NOT NULL DEFAULT '',
        target_consent_user TEXT NOT NULL DEFAULT '',
        pause_kind        TEXT NOT NULL DEFAULT '',
        paused_by         TEXT NOT NULL DEFAULT '',
        copy_run          INTEGER NOT NULL DEFAULT 0,
        copied_at         INTEGER NOT NULL DEFAULT 0,
        failures          INTEGER NOT NULL DEFAULT 0,
        last_error        TEXT NOT NULL DEFAULT '',
        created_at        INTEGER NOT NULL,
        updated_at        INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_mirror_pairs_source ON mirror_pairs (source_guild);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_mirror_pairs_target ON mirror_pairs (target_guild);

      CREATE TABLE IF NOT EXISTS mirror_ids (
        pair_id    INTEGER NOT NULL,
        kind       TEXT NOT NULL,
        source_id  TEXT NOT NULL,
        target_id  TEXT NOT NULL,
        owned      INTEGER NOT NULL DEFAULT 1,
        spec_hash  TEXT NOT NULL DEFAULT '',
        label      TEXT NOT NULL DEFAULT '',
        removed_at INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (pair_id, kind, source_id)
      );
      CREATE INDEX IF NOT EXISTS idx_mirror_ids_target ON mirror_ids (pair_id, kind, target_id);

      CREATE TABLE IF NOT EXISTS mirror_jobs (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        pair_id    INTEGER NOT NULL,
        run        INTEGER NOT NULL DEFAULT 0,
        phase      TEXT NOT NULL,
        op         TEXT NOT NULL,
        kind       TEXT NOT NULL,
        source_id  TEXT NOT NULL DEFAULT '',
        step_key   TEXT NOT NULL,
        status     TEXT NOT NULL DEFAULT 'pending',
        attempts   INTEGER NOT NULL DEFAULT 0,
        next_at    INTEGER NOT NULL DEFAULT 0,
        recovering INTEGER NOT NULL DEFAULT 0,
        first_claim_at INTEGER NOT NULL DEFAULT 0,
        payload    TEXT NOT NULL DEFAULT '{}',
        detail     TEXT NOT NULL DEFAULT '',
        notes      TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_mirror_jobs_pair ON mirror_jobs (pair_id, status, id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_mirror_jobs_open ON mirror_jobs (pair_id, step_key) WHERE status = 'pending';

      CREATE TABLE IF NOT EXISTS mirror_links (
        pair_id        INTEGER NOT NULL,
        source_channel TEXT NOT NULL,
        target_channel TEXT NOT NULL,
        link_id        INTEGER NOT NULL,
        created_at     INTEGER NOT NULL,
        PRIMARY KEY (pair_id, source_channel)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_mirror_links_link ON mirror_links (link_id);
    `);
  },

  // The mirror's next migration (after its tables above): when a pair's last error happened, so the Mirror page can
  // say so and a pause because Fluxer could not be reached knows when to check again (src/db/mirror.js adds the same
  // column on Postgres).
  // It looks before it adds, so it can run twice.
  (database) => {
    const has = database
      .prepare('PRAGMA table_info(mirror_pairs)')
      .all()
      .some((c) => c.name === 'last_error_at');
    if (!has) database.exec('ALTER TABLE mirror_pairs ADD COLUMN last_error_at INTEGER NOT NULL DEFAULT 0;');
  },

  // Live role (src/db/liveRole.js, which bootstraps the same table on Postgres): the members who opted out
  // with /live optout. Nothing else of the module is stored.
  (database) => {
    database.exec(`
      CREATE TABLE IF NOT EXISTS live_role_optouts (
        guild_id TEXT NOT NULL,
        user_id  TEXT NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      );
    `);
  },

  // 87 (5.4): Applications can have several panels (src/db/applications.js, which bootstraps the same table on
  // Postgres). Before, a server had one panel, kept in the module's settings (guild_modules.config:
  // panelChannelId, panelMessageId, panelText). It becomes the server's first panel: no title, the text as its
  // description, every open form (form_ids '[]'), so it looks and works as before. A server that never set up
  // a panel gets none. Postgres: registerPostgresMigration(87, PANELS_FROM_SETTINGS_SQL) does the same move.
  // It creates the table only when missing and moves only for a server without a panel, so it can run twice.
  (database) => {
    database.exec(`
      CREATE TABLE IF NOT EXISTS applications_panels (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id    TEXT NOT NULL,
        title       TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        channel_id  TEXT NOT NULL DEFAULT '',
        message_id  TEXT NOT NULL DEFAULT '',
        message_channel_id TEXT NOT NULL DEFAULT '',
        form_ids    TEXT NOT NULL DEFAULT '[]',
        sort_order  INTEGER NOT NULL DEFAULT 0,
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_applications_panels_guild ON applications_panels (guild_id, sort_order, id);
    `);
    const snowflake = (v) => (typeof v === 'string' && /^\d{17,20}$/.test(v) ? v : '');
    // Spaces, tabs and line breaks off both ends (a loop: what Postgres' btrim with the same characters does).
    const blank = new Set([' ', '\t', '\n', '\v', '\f', '\r']);
    const trimAscii = (text) => {
      let start = 0;
      let end = text.length;
      while (start < end && blank.has(text[start])) start += 1;
      while (end > start && blank.has(text[end - 1])) end -= 1;
      return text.slice(start, end);
    };
    const hasPanel = database.prepare('SELECT 1 FROM applications_panels WHERE guild_id = ? LIMIT 1');
    const insert = database.prepare(
      `INSERT INTO applications_panels
         (guild_id, title, description, channel_id, message_id, message_channel_id, form_ids, sort_order,
          created_at, updated_at)
       VALUES (?, '', ?, ?, ?, ?, '[]', 0, ?, ?)`
    );
    const rows = database
      .prepare("SELECT guild_id, config, updated_at FROM guild_modules WHERE module_id = 'applications'")
      .all();
    for (const row of rows) {
      let cfg;
      try {
        cfg = JSON.parse(row.config);
      } catch {
        continue; // not readable: nothing to move
      }
      if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) continue;
      const channelId = snowflake(cfg.panelChannelId);
      const messageId = snowflake(cfg.panelMessageId);
      // Read as the Postgres migration reads it (PANELS_FROM_SETTINGS_SQL): spaces, tabs and line breaks
      // trimmed at both ends, at most 500 characters (code points, as Postgres counts them).
      const text =
        typeof cfg.panelText === 'string' ? Array.from(trimAscii(cfg.panelText)).slice(0, 500).join('') : '';
      if (!channelId && !messageId && !text) continue;
      if (hasPanel.get(row.guild_id)) continue;
      const at = Number(row.updated_at) || Date.now();
      insert.run(row.guild_id, text, channelId, messageId, messageId ? channelId : '', at, at);
    }
  },

  // 88 (5.4): the private discussion thread an application can have with its applicant (src/db/applications.js:
  // chat_thread_id; Postgres adds the same column with ADD COLUMN IF NOT EXISTS in its bootstrap). Kept so the
  // thread can be closed on a decision and deleted with the application (/forget, retention, staff delete).
  // It looks before it adds, so it can run twice.
  (database) => {
    const has = database
      .prepare('PRAGMA table_info(applications_submissions)')
      .all()
      .some((c) => c.name === 'chat_thread_id');
    if (!has) database.exec('ALTER TABLE applications_submissions ADD COLUMN chat_thread_id TEXT;');
  },

  // 89: web tickets. A ticket is now a DM ticket or a web ticket (`source`), with the category it was opened in, who
  // has taken it, who the next move is up to, and when staff last wrote and the member last looked. Existing rows are
  // DM tickets waiting on staff, which is what the defaults say. The "one open ticket per member" index becomes a DM
  // index: a member may have an open DM ticket and any number of open web tickets. Postgres: the bootstrap in
  // db/tickets.js (and registerPostgresMigration(89) there for the dropped index).
  // It looks before it adds, so it can run twice.
  (database) => {
    const have = new Set(
      database
        .prepare('PRAGMA table_info(tickets)')
        .all()
        .map((c) => c.name)
    );
    for (const [name, ddl] of [
      ['source', "TEXT NOT NULL DEFAULT 'dm'"],
      ['category_id', "TEXT NOT NULL DEFAULT ''"],
      ['category_label', "TEXT NOT NULL DEFAULT ''"],
      ['assignee_id', 'TEXT'],
      ['waiting_on', "TEXT NOT NULL DEFAULT 'staff'"],
      ['last_staff_at', 'INTEGER NOT NULL DEFAULT 0'],
      ['member_seen_at', 'INTEGER NOT NULL DEFAULT 0'],
    ]) {
      if (!have.has(name)) database.exec(`ALTER TABLE tickets ADD COLUMN ${name} ${ddl};`);
    }
    database.exec(`
      DROP INDEX IF EXISTS idx_tickets_open_user;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_open_dm_user ON tickets (guild_id, user_id) WHERE status = 'open' AND source = 'dm';
      CREATE INDEX IF NOT EXISTS idx_tickets_member ON tickets (guild_id, user_id, source, last_at DESC);
      CREATE INDEX IF NOT EXISTS idx_tickets_assignee ON tickets (guild_id, assignee_id, status);
    `);
  },

  // 90: what belongs to web tickets besides the ticket and its messages: the internal staff notes (a table of their own,
  // so they cannot leak into the member's view), the metadata of the images (the bytes are files on disk), a server's
  // saved replies, and the token in the member page link. Postgres: the bootstrap in db/ticketWeb.js.
  (database) => {
    database.exec(`
      CREATE TABLE IF NOT EXISTS ticket_notes (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id  INTEGER NOT NULL,
        guild_id   TEXT NOT NULL,
        author_id  TEXT NOT NULL,
        content    TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ticket_notes_ticket ON ticket_notes (ticket_id, id);

      CREATE TABLE IF NOT EXISTS ticket_files (
        id            TEXT PRIMARY KEY,
        ticket_id     INTEGER NOT NULL,
        message_id    INTEGER NOT NULL DEFAULT 0,
        guild_id      TEXT NOT NULL,
        uploader_id   TEXT NOT NULL DEFAULT '',
        uploader_kind TEXT NOT NULL,
        mime          TEXT NOT NULL,
        bytes         INTEGER NOT NULL,
        width         INTEGER NOT NULL,
        height        INTEGER NOT NULL,
        created_at    INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ticket_files_ticket ON ticket_files (ticket_id);
      CREATE INDEX IF NOT EXISTS idx_ticket_files_guild ON ticket_files (guild_id);

      CREATE TABLE IF NOT EXISTS ticket_saved_replies (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id   TEXT NOT NULL,
        title      TEXT NOT NULL,
        body       TEXT NOT NULL,
        created_by TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ticket_saved_replies_guild ON ticket_saved_replies (guild_id, id);

      CREATE TABLE IF NOT EXISTS ticket_web_tokens (
        guild_id   TEXT PRIMARY KEY,
        token      TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL
      );
    `);
  },

  // 91: servers the bot leaves as soon as it is added to them (db/blockedServers.js, which says why the column is
  // not called guild_id). Postgres: the bootstrap there.
  (database) => {
    database.exec(`
      CREATE TABLE IF NOT EXISTS blocked_servers (
        server_key TEXT PRIMARY KEY,
        name       TEXT NOT NULL DEFAULT '',
        platform   TEXT NOT NULL,
        blocked_by TEXT NOT NULL DEFAULT '',
        blocked_at INTEGER NOT NULL
      );
    `);
  },
];

/** Highest schema version this build knows how to run. */
export const SCHEMA_VERSION = MIGRATIONS.length;

/** Timestamp slug for backup filenames, e.g. "2026-09-01-14-30-05-123" (ms keeps it unique). */
export function fileStamp(d = new Date()) {
  return d.toISOString().slice(0, 23).replace(/[:T.]/g, '-');
}

/** Force a WAL checkpoint, truncating the -wal sidecar. Best-effort. */
export function checkpoint() {
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
  } catch (err) {
    log.error('db', 'WAL checkpoint failed:', err.message);
  }
}

/** Write a compacted single-file snapshot of the database to destPath (sync). */
export function vacuumInto(destPath) {
  db.exec(`VACUUM INTO '${String(destPath).replace(/'/g, "''")}'`);
}

/** Snapshot the DB before a schema change so an aborted migration is recoverable. */
function preMigrationBackup(fromVersion) {
  try {
    const dir = config.backupDir
      ? resolve(process.cwd(), config.backupDir)
      : resolve(dirname(dbPath), 'backups');
    mkdirSync(dir, { recursive: true });
    const dest = resolve(dir, `sylo-premigrate-v${fromVersion}-${fileStamp()}.db`);
    vacuumInto(dest);
    log.info('db', `Pre-migration backup written: ${dest}`);
  } catch (err) {
    log.error('db', 'Pre-migration backup failed (continuing):', err.message);
  }
}

/**
 * Apply any migrations newer than the database's current `user_version`.
 * Runs inside a transaction per migration. Idempotent.
 */
export function migrate() {
  const current = db.pragma('user_version', { simple: true });
  // Only when there is existing data to protect — a brand-new DB has none.
  if (current > 0 && current < MIGRATIONS.length) preMigrationBackup(current);
  for (let version = current; version < MIGRATIONS.length; version += 1) {
    const run = db.transaction(() => {
      MIGRATIONS[version](db);
      db.pragma(`user_version = ${version + 1}`);
    });
    run();
    log.info('db', `Applied migration ${version + 1}`);
  }
}

// Run migrations as soon as the connection is opened. Modules such as
// db/cache.js prepare statements against these tables at import time, and the
// ESM import graph is evaluated before the entrypoint's body runs — so the
// schema must exist here, not later in main().
migrate();

// Surface a corrupt database file at startup rather than mid-request.
try {
  const check = db.pragma('quick_check', { simple: true });
  if (check !== 'ok') {
    log.error('db', `Integrity check failed: ${check}. Restore data/ from a backup.`);
  }
} catch (err) {
  log.error('db', 'Could not run integrity check:', err.message);
}

/** Close the database. Best-effort; used on shutdown paths. */
export function closeDb() {
  try {
    checkpoint();
    db.close();
  } catch {
    // Ignore — we are shutting down anyway.
  }
}
