import './helpers/tmpDb.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/db/index.js';
import { purgeGuild, forgetUser, describeUserData, exportUserData } from '../src/db/purge.js';

const G = '111111111111111111';
const OTHER = '222222222222222222';
const U = '333333333333333333';

function seed(guildId, userId) {
  const now = Date.now();
  db.prepare(
    'INSERT OR REPLACE INTO guild_settings (guild_id, modlog_channel_id, updated_at) VALUES (?,?,?)'
  ).run(guildId, '9', now);
  db.prepare(
    'INSERT OR REPLACE INTO guild_modules (guild_id, module_id, enabled, config, updated_at) VALUES (?,?,?,?,?)'
  ).run(guildId, 'leveling', 1, '{}', now);
  db.prepare(
    'INSERT INTO infractions (guild_id, case_number, user_id, moderator_id, action, reason, created_at) VALUES (?,?,?,?,?,?,?)'
  ).run(guildId, 1, userId, 'mod', 'warn', 'x', now);
  db.prepare(
    'INSERT OR REPLACE INTO leveling (guild_id, user_id, xp, level, messages, last_msg_at) VALUES (?,?,?,?,?,?)'
  ).run(guildId, userId, 500, 3, 20, now);
  db.prepare(
    'INSERT OR REPLACE INTO counting (guild_id, current, record, last_user_id, last_message_id, updated_at) VALUES (?,?,?,?,?,?)'
  ).run(guildId, 5, 9, userId, 'm', now);
  const t = db
    .prepare('INSERT INTO tickets (guild_id, user_id, status, created_at, last_at) VALUES (?,?,?,?,?)')
    .run(guildId, userId, 'open', now, now);
  db.prepare(
    'INSERT INTO ticket_messages (ticket_id, author_id, author_kind, content, created_at) VALUES (?,?,?,?,?)'
  ).run(t.lastInsertRowid, userId, 'user', 'hi', now);
  // A staff reply in the member's ticket: it often quotes them, and goes with the ticket.
  db.prepare(
    'INSERT INTO ticket_messages (ticket_id, author_id, author_kind, content, created_at) VALUES (?,?,?,?,?)'
  ).run(t.lastInsertRowid, 'staff1', 'staff', 'you said hi', now);
  db.prepare(
    'INSERT INTO scheduled_messages (guild_id, channel_id, content, interval_minutes, next_run_at, created_at) VALUES (?,?,?,?,?,?)'
  ).run(guildId, '9', 'x', 60, now, now);
  db.prepare('INSERT INTO config_audit (guild_id, actor, action, detail, created_at) VALUES (?,?,?,?,?)').run(
    guildId,
    'a',
    'x',
    '',
    now
  );
  db.prepare('INSERT OR REPLACE INTO afk (guild_id, user_id, reason, since) VALUES (?,?,?,?)').run(
    guildId,
    userId,
    'brb',
    now
  );
  db.prepare(
    'INSERT OR REPLACE INTO birthdays (guild_id, user_id, month, day, year, created_at) VALUES (?,?,?,?,?,?)'
  ).run(guildId, userId, 6, 15, null, now);
  const g = db
    .prepare(
      'INSERT INTO giveaways (guild_id, channel_id, prize, host_id, ends_at, created_at) VALUES (?,?,?,?,?,?)'
    )
    .run(guildId, '9', 'nitro', userId, now + 1000, now);
  db.prepare('INSERT INTO giveaway_entries (giveaway_id, user_id, entered_at) VALUES (?,?,?)').run(
    g.lastInsertRowid,
    userId,
    now
  );
}

const countFor = (table, guildId) =>
  db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE guild_id = ?`).get(guildId).n;

test('purgeGuild removes every guild-scoped row and leaves other guilds alone', async () => {
  seed(G, U);
  seed(OTHER, U);

  await purgeGuild(G);

  for (const t of [
    'guild_settings',
    'guild_modules',
    'infractions',
    'leveling',
    'counting',
    'tickets',
    'scheduled_messages',
    'config_audit',
    'afk',
    'birthdays',
    'giveaways',
  ]) {
    assert.equal(countFor(t, G), 0, `${t} should be empty for purged guild`);
  }
  for (const [table, sub] of [
    ['ticket_messages', 'tickets'],
    ['giveaway_entries', 'giveaways'],
  ]) {
    assert.equal(
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM ${table} WHERE ${table === 'ticket_messages' ? 'ticket_id' : 'giveaway_id'} IN (SELECT id FROM ${sub} WHERE guild_id = ?)`
        )
        .get(G).n,
      0,
      `${table} should be gone`
    );
  }
  assert.equal(countFor('leveling', OTHER), 1, 'other guild untouched');
  assert.equal(countFor('afk', OTHER), 1, 'other guild afk untouched');
});

test('forgetUser deletes only that member’s data in that guild', async () => {
  db.exec(
    'DELETE FROM leveling; DELETE FROM infractions; DELETE FROM tickets; DELETE FROM ticket_messages; DELETE FROM counting; DELETE FROM afk; DELETE FROM birthdays; DELETE FROM giveaways; DELETE FROM giveaway_entries;'
  );
  seed(G, U);
  const KEEP = '444444444444444444';
  db.prepare(
    'INSERT OR REPLACE INTO leveling (guild_id, user_id, xp, level, messages, last_msg_at) VALUES (?,?,?,?,?,?)'
  ).run(G, KEEP, 10, 0, 1, Date.now());
  db.prepare('INSERT OR REPLACE INTO afk (guild_id, user_id, reason, since) VALUES (?,?,?,?)').run(
    G,
    KEEP,
    'x',
    Date.now()
  );
  const gid = db.prepare('SELECT id FROM giveaways WHERE guild_id = ?').get(G).id;
  db.prepare('INSERT INTO giveaway_entries (giveaway_id, user_id, entered_at) VALUES (?,?,?)').run(
    gid,
    KEEP,
    Date.now()
  );

  const result = await forgetUser(G, U);

  // Moderation cases are kept: a member cannot wipe their record (or reset warn thresholds).
  assert.equal(result.keptCases, 1);
  assert.equal(countFor('infractions', G), 1, 'the case is still there');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ticket_messages').get().n, 0, 'staff replies go too');
  assert.equal(result.leveling, 1);
  assert.equal(result.tickets, 1);
  assert.equal(result.ticketMessages, 2, "the member's message and the staff reply");
  assert.equal(result.afk, 1);
  assert.equal(result.birthdays, 1);
  assert.equal(result.giveawayEntries, 1);
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM leveling WHERE guild_id = ?').get(G).n,
    1,
    'other member kept'
  );
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM afk WHERE guild_id = ?').get(G).n,
    1,
    'other member afk kept'
  );
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM giveaway_entries').get().n,
    1,
    'other member giveaway entry kept'
  );
  assert.equal(
    db.prepare('SELECT last_user_id FROM counting WHERE guild_id = ?').get(G).last_user_id,
    null,
    'counting lock cleared'
  );
});

test('describeUserData counts what forgetUser would remove, then reads zero after', async () => {
  db.exec(
    'DELETE FROM leveling; DELETE FROM infractions; DELETE FROM tickets; DELETE FROM ticket_messages; DELETE FROM counting; DELETE FROM afk; DELETE FROM birthdays; DELETE FROM giveaways; DELETE FROM giveaway_entries;'
  );
  seed(G, U);

  const before = await describeUserData(G, U);
  const byKey = Object.fromEntries(before.items.map((i) => [i.key, i.count]));
  assert.equal(byKey.warnings, 1);
  assert.equal(byKey.leveling, 1);
  assert.equal(byKey.tickets, 1);
  assert.equal(byKey.ticketMessages, 2);
  assert.equal(byKey.afk, 1);
  assert.equal(byKey.birthdays, 1);
  assert.equal(byKey.giveawayEntries, 1);
  assert.equal(byKey.countingLast, 1);
  assert.ok(before.total >= 8);

  await forgetUser(G, U);

  const after = await describeUserData(G, U);
  assert.equal(after.erasable, 0, 'nothing erasable left after forgetUser');
  assert.equal(after.items.find((i) => i.key === 'warnings').count, 1, 'moderation cases are kept');
  assert.equal(after.items.find((i) => i.key === 'warnings').kept, true);
});

test('exportUserData exposes exactly the sources describeUserData counts', async () => {
  const exportKeys = Object.keys((await exportUserData(G, U)).data).sort();
  const describeKeys = (await describeUserData(G, U)).items.map((i) => i.key).sort();
  assert.deepEqual(exportKeys, describeKeys);
});

test('exportUserData returns the rows, then reads empty after forgetUser', async () => {
  db.exec(
    'DELETE FROM leveling; DELETE FROM leveling_periods; DELETE FROM infractions; DELETE FROM tickets; DELETE FROM ticket_messages; DELETE FROM counting; DELETE FROM afk; DELETE FROM birthdays; DELETE FROM giveaways; DELETE FROM giveaway_entries; DELETE FROM appeals; DELETE FROM invite_counts;'
  );
  seed(G, U);
  db.prepare(
    'INSERT INTO leveling_periods (guild_id, user_id, period, xp, messages, voice_xp) VALUES (?,?,?,?,?,?)'
  ).run(G, U, 'w:2026-W01', 120, 8, 0);
  db.prepare(
    'INSERT INTO appeals (guild_id, user_id, user_tag, ban_reason, answers, status, created_at) VALUES (?,?,?,?,?,?,?)'
  ).run(G, U, 'user#1', 'spam', '["sorry"]', 'open', Date.now());
  db.prepare('INSERT INTO invite_counts (guild_id, user_id, regular, leaves, bonus) VALUES (?,?,?,?,?)').run(
    G,
    U,
    3,
    1,
    0
  );

  const dump = await exportUserData(G, U);
  assert.equal(dump.guildId, G);
  assert.equal(dump.userId, U);
  assert.ok(dump.total >= 8, `expected several rows, got ${dump.total}`);
  assert.equal(dump.data.warnings.length, 1);
  assert.equal(dump.data.warnings[0].reason, 'x', 'carries the real row, not a count');
  assert.equal(dump.data.leveling[0].xp, 500);
  assert.equal(dump.data.levelingPeriods.length, 1);
  assert.equal(dump.data.appeals[0].ban_reason, 'spam');
  assert.equal(dump.data.inviteCounts[0].regular, 3);
  assert.equal(dump.data.countingLast.length, 1, 'reference rows are included');
  assert.ok(
    dump.summary.some((s) => s.key === 'warnings' && s.label && s.count === 1),
    'summary pairs a label with each count'
  );

  assert.equal(
    'moderator_id' in dump.data.warnings[0],
    false,
    "the moderator's id is theirs, not the member's"
  );

  await forgetUser(G, U);
  const left = await exportUserData(G, U);
  assert.deepEqual(
    left.summary.filter((s) => s.count > 0).map((s) => s.key),
    ['warnings'],
    'only the kept moderation cases are left'
  );
});

// Safety records name the member too: they are exported, and kept by /forget like cases.
test('exportUserData includes honeypot catches, counting penalties and temp bans', async () => {
  const now = Date.now();
  db.exec('DELETE FROM honeypot_catches; DELETE FROM counting_penalties; DELETE FROM temp_bans;');
  db.prepare(
    'INSERT INTO honeypot_catches (guild_id, user_id, user_tag, kind, channel_id, action, created_at) VALUES (?,?,?,?,?,?,?)'
  ).run(G, U, 'user#1', 'message', '9', 'ban', now);
  db.prepare(
    'INSERT INTO counting_penalties (guild_id, user_id, role_id, restore_at, created_at) VALUES (?,?,?,?,?)'
  ).run(G, U, '8', now + 1000, now);
  db.prepare(
    'INSERT INTO temp_bans (guild_id, user_id, mod_id, reason, unban_at, created_at) VALUES (?,?,?,?,?,?)'
  ).run(G, U, 'mod', 'r', now + 1000, now);
  const dump = await exportUserData(G, U);
  assert.equal(dump.data.honeypotCatches.length, 1);
  assert.equal(dump.data.countingPenalties.length, 1);
  assert.equal(dump.data.tempBans.length, 1);
  assert.equal('mod_id' in dump.data.tempBans[0], false);
  await forgetUser(G, U);
  assert.equal((await exportUserData(G, U)).data.tempBans.length, 1, 'kept');
});

test("invitedOthers lists join times, not the other members' ids", async () => {
  db.exec('DELETE FROM invite_joins;');
  db.prepare(
    'INSERT INTO invite_joins (guild_id, user_id, inviter_id, source, joined_at, counted) VALUES (?,?,?,?,?,?)'
  ).run(G, '555555555555555555', U, 'invite', Date.now(), 1);
  const dump = await exportUserData(G, U);
  assert.equal(dump.data.invitedOthers.length, 1);
  assert.equal('user_id' in dump.data.invitedOthers[0], false);
});

// --- the columns that hold a person's id, beyond the member's own rows -------------------------

const G2 = '555555555555555555';
const U2 = '666666666666666666';
const STAFF = '777777777777777777';

function seedOwned(guildId, userId) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO polls (message_id, guild_id, channel_id, question, options, created_by, created_at) VALUES (?,?,?,?,?,?,?)'
  ).run('m-' + guildId, guildId, '9', 'q?', '["a","b"]', userId, now);
  db.prepare(
    'INSERT INTO giveaways (guild_id, channel_id, prize, host_id, ends_at, created_at) VALUES (?,?,?,?,?,?)'
  ).run(guildId, '9', 'prize', userId, now + 1000, now);
  db.prepare(
    'INSERT INTO temp_voice_channels (channel_id, guild_id, hub_id, owner_id, created_at) VALUES (?,?,?,?,?)'
  ).run('vc-' + guildId, guildId, 'hub', userId, now);
  db.prepare('INSERT OR REPLACE INTO verification_kicks (guild_id, user_id, due_at) VALUES (?,?,?)').run(
    guildId,
    userId,
    now + 1000
  );
  // Staff side: this person closed someone else's ticket and decided someone else's appeal.
  db.prepare(
    'INSERT INTO tickets (guild_id, user_id, status, created_at, last_at, closed_at, closed_by) VALUES (?,?,?,?,?,?,?)'
  ).run(guildId, STAFF, 'closed', now, now, now, userId);
  db.prepare(
    'INSERT INTO appeals (guild_id, user_id, status, decided_by, created_at) VALUES (?,?,?,?,?)'
  ).run(guildId, STAFF, 'denied', userId, now);
}

test('forgetUser also takes the member off polls, giveaways, voice channels and the staff-side columns', async () => {
  seedOwned(G2, U2);
  db.prepare(
    'INSERT INTO infractions (guild_id, case_number, user_id, moderator_id, action, reason, created_at) VALUES (?,?,?,?,?,?,?)'
  ).run(G2, 1, STAFF, U2, 'warn', 'x', Date.now());

  const before = Object.fromEntries((await describeUserData(G2, U2)).items.map((i) => [i.key, i.count]));
  for (const key of [
    'pollsCreated',
    'giveawaysHosted',
    'tempVoiceOwned',
    'verificationKicks',
    'ticketsClosed',
    'appealsDecided',
    'moderatorCases',
  ]) {
    assert.equal(before[key], 1, key);
  }

  const result = await forgetUser(G2, U2);
  assert.equal(result.pollsCreated, 1);
  assert.equal(result.giveawaysHosted, 1);
  assert.equal(result.tempVoiceOwned, 1);
  assert.equal(result.verificationKicks, 1);
  assert.equal(result.ticketsClosed, 1);
  assert.equal(result.appealsDecided, 1);

  // The poll, giveaway, channel, ticket and appeal stay; the person comes off them.
  assert.equal(db.prepare('SELECT created_by FROM polls WHERE guild_id = ?').get(G2).created_by, '');
  assert.equal(db.prepare('SELECT host_id FROM giveaways WHERE guild_id = ?').get(G2).host_id, '');
  assert.equal(
    db.prepare('SELECT owner_id FROM temp_voice_channels WHERE guild_id = ?').get(G2).owner_id,
    ''
  );
  assert.equal(countFor('verification_kicks', G2), 0);
  assert.equal(db.prepare('SELECT closed_by FROM tickets WHERE guild_id = ?').get(G2).closed_by, null);
  assert.equal(db.prepare('SELECT decided_by FROM appeals WHERE guild_id = ?').get(G2).decided_by, null);
  // The moderation case is a safety record: it stays, with its moderator.
  assert.equal(
    db.prepare('SELECT moderator_id FROM infractions WHERE guild_id = ?').get(G2).moderator_id,
    U2
  );

  const after = await describeUserData(G2, U2);
  assert.equal(after.erasable, 0);
  assert.equal(after.items.find((i) => i.key === 'moderatorCases').kept, true);
  const exported = await exportUserData(G2, U2);
  assert.deepEqual(exported.data.pollsCreated, []);
  assert.deepEqual(Object.keys(exported.data).sort(), after.items.map((i) => i.key).sort());
});

// Every column that holds a user id is either erased by forgetUser, kept on purpose, or belongs to
// the signed-in dashboard account (removed by the account delete). A new column that holds a user
// id fails here until someone decides which, so it cannot quietly escape /forget and /mydata.
const USER_ID_COLUMNS = {
  // handled: erased or anonymised by forgetUser, and listed by describeUserData / exportUserData
  'tickets.user_id': 'handled',
  'tickets.closed_by': 'handled',
  'ticket_messages.author_id': 'handled',
  'tickets.assignee_id': 'handled',
  'ticket_notes.author_id': 'handled',
  'ticket_files.uploader_id': 'handled',
  'ticket_saved_replies.created_by': 'handled',
  'counting.last_user_id': 'handled',
  'leveling.user_id': 'handled',
  'leveling_periods.user_id': 'handled',
  'afk.user_id': 'handled',
  'birthdays.user_id': 'handled',
  'appeals.user_id': 'handled',
  'appeals.decided_by': 'handled',
  'appeals.decided_by_user_id': 'handled',
  'temp_voice_channels.owner_id': 'handled',
  'invite_counts.user_id': 'handled',
  'invite_joins.user_id': 'handled',
  'invite_joins.inviter_id': 'handled',
  'invite_personal.user_id': 'handled',
  'polls.created_by': 'handled',
  'giveaways.host_id': 'handled',
  'giveaway_entries.user_id': 'handled',
  'giveaway_prizes.user_id': 'handled',
  'verification_kicks.user_id': 'handled',
  'guild_event_participants.user_id': 'handled',
  'guild_events.host_id': 'handled',
  'guild_suggestions.author_id': 'handled',
  'guild_suggestions.decided_by': 'handled',
  'guild_suggestion_votes.user_id': 'handled',
  'guild_temp_roles.user_id': 'handled',
  'guild_temp_roles.added_by': 'handled',
  'introductions.user_id': 'handled',
  'welcome_sent.user_id': 'handled',
  'live_role_optouts.user_id': 'handled',
  'applications_submissions.user_id': 'handled',
  'applications_submissions.decided_by': 'handled',
  'applications_cooldowns.user_id':
    'kept: cooldown after a denial, so /forget cannot skip it (listed by describeUserData)',
  'economy_accounts.user_id': 'handled',
  'economy_transactions.user_id': 'handled',
  'economy_transactions.counterparty_id': 'handled',
  'economy_transactions.actor_id': 'handled',
  'economy_inventory.user_id': 'handled',
  'economy_cooldowns.user_id':
    'kept: 7-day cooldown record, so /forget cannot reset cooldowns (listed by describeUserData)',
  'guild_quotes.author_id': 'handled',
  'guild_quotes.saved_by': 'handled',
  // kept on purpose: safety records, and the staff side of them
  'infractions.user_id': 'kept: moderation case',
  'infractions.moderator_id': 'kept: moderation case (listed by describeUserData)',
  'temp_bans.user_id': 'kept: safety record',
  'honeypot_catches.user_id': 'kept: safety record',
  'counting_penalties.user_id': 'kept: safety record',
  'config_audit.actor': 'kept: a display name in the server config log, not an id',
  // the dashboard account, not a server member: removed by the account delete
  'user_prefs.user_id': 'account',
  'roadmap_posts.created_by': 'account',
  'roadmap_votes.user_id': 'account',
  'bot_audit.actor': 'account (the operator)',
  'account_identities.platform_user_id': 'account',
  // a login the Sylo app is adding, kept for two minutes until the app completes it (or it expires)
  'mobile_connect_results.platform_user_id': 'account',
};

test('every column that holds a user id is handled by forgetUser, kept on purpose, or account data', () => {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((r) => r.name);
  const found = [];
  for (const t of tables) {
    for (const c of db.prepare(`PRAGMA table_info(${t})`).all()) {
      if (
        /(user|author|host|owner|saved|decided|closed|moderator|added|inviter|counterparty|actor|assignee|uploader)_(id|by)$|^created_by$|^actor$/.test(
          c.name
        )
      ) {
        found.push(`${t}.${c.name}`);
      }
    }
  }
  const undecided = found.filter((f) => !(f in USER_ID_COLUMNS));
  assert.deepEqual(
    undecided,
    [],
    `these columns hold a user id but are not covered by forgetUser (src/db/purge.js) nor listed here: ${undecided.join(', ')}`
  );
  const stale = Object.keys(USER_ID_COLUMNS).filter((f) => !found.includes(f));
  assert.deepEqual(stale, [], `listed here but no longer in the schema: ${stale.join(', ')}`);
});

// The copies of a staff member's id that live on other members' records, in the formats the bot writes at
// runtime: the dashboard stores "<name> (dashboard)" next to the id, an application history holds `by`
// entries, and a staff reply in somebody else's ticket carries the staff id as its author.
test('forgetUser takes a staff member off the appeals, application histories and ticket replies of other members', async () => {
  const GS = '555000000000000001';
  const MEMBER = '555000000000000002';
  const STAFF_ID = '555000000000000003';
  const OTHER_STAFF = '555000000000000004';
  const now = Date.now();
  const insertAppeal = db.prepare(
    'INSERT INTO appeals (guild_id, user_id, status, decided_by, decided_by_user_id, created_at) VALUES (?,?,?,?,?,?)'
  );
  insertAppeal.run(GS, MEMBER, 'denied', 'StaffName (dashboard)', STAFF_ID, now);
  insertAppeal.run(GS, MEMBER, 'denied', 'Other (dashboard)', OTHER_STAFF, now);
  // An appeal decided before the id was stored: only the display name is there.
  insertAppeal.run(GS, MEMBER, 'denied', 'StaffName (dashboard)', null, now);
  insertAppeal.run(GS, MEMBER, 'denied', 'Dashboard', null, now);

  const t = db
    .prepare('INSERT INTO tickets (guild_id, user_id, status, created_at, last_at) VALUES (?,?,?,?,?)')
    .run(GS, MEMBER, 'open', now, now);
  const insertMsg = db.prepare(
    'INSERT INTO ticket_messages (ticket_id, author_id, author_kind, content, created_at) VALUES (?,?,?,?,?)'
  );
  insertMsg.run(t.lastInsertRowid, STAFF_ID, 'staff', 'reply one', now);
  insertMsg.run(t.lastInsertRowid, OTHER_STAFF, 'staff', 'reply two', now);
  // "Ticket closed by staff." is written with the staff id as its author, kind 'system'
  insertMsg.run(t.lastInsertRowid, STAFF_ID, 'system', 'Ticket closed by staff.', now);

  const history = JSON.stringify([
    { at: now, by: MEMBER, action: 'submitted', note: 'dm' },
    { at: now, by: STAFF_ID, action: 'denied', note: '' },
    { at: now, by: null, action: 'roles_failed', note: 'denied' },
  ]);
  db.prepare(
    'INSERT INTO applications_submissions (guild_id, form_id, form_name, user_id, status, history, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)'
  ).run(GS, 1, 'Staff', MEMBER, 'denied', history, now, now);

  const before = Object.fromEntries(
    (await describeUserData(GS, STAFF_ID)).items.map((i) => [i.key, i.count])
  );
  assert.equal(before.appealsDecided, 1);
  assert.equal(before.ticketStaffMessages, 2, 'the reply and the close note');

  const result = await forgetUser(GS, STAFF_ID, { names: ['StaffName'] });
  assert.equal(result.appealsDecided, 2, 'by id, and the one that only has the name');
  assert.equal(result.ticketStaffMessages, 2);
  assert.equal(result.applicationHistory, 1);

  const appeals = db
    .prepare('SELECT decided_by, decided_by_user_id FROM appeals WHERE guild_id = ? ORDER BY id')
    .all(GS);
  assert.deepEqual(appeals, [
    { decided_by: null, decided_by_user_id: null },
    { decided_by: 'Other (dashboard)', decided_by_user_id: OTHER_STAFF },
    { decided_by: null, decided_by_user_id: null },
    { decided_by: 'Dashboard', decided_by_user_id: null },
  ]);
  const messages = db
    .prepare('SELECT author_id, content FROM ticket_messages WHERE ticket_id = ? ORDER BY id')
    .all(t.lastInsertRowid);
  assert.deepEqual(messages, [
    { author_id: '', content: 'reply one' },
    { author_id: OTHER_STAFF, content: 'reply two' },
    { author_id: '', content: 'Ticket closed by staff.' },
  ]);
  const kept = JSON.parse(
    db.prepare('SELECT history FROM applications_submissions WHERE guild_id = ?').get(GS).history
  );
  assert.deepEqual(
    kept.map((e) => e.by),
    [MEMBER, null, null]
  );
  assert.equal((await describeUserData(GS, STAFF_ID)).erasable, 0);
});

test('exportUserData does not name the staff who handled the member’s ticket, appeal or application', async () => {
  const GE = '555000000000000011';
  const MEMBER = '555000000000000012';
  const STAFF_ID = '555000000000000013';
  const now = Date.now();
  db.prepare(
    'INSERT INTO tickets (guild_id, user_id, status, created_at, last_at, closed_at, closed_by) VALUES (?,?,?,?,?,?,?)'
  ).run(GE, MEMBER, 'closed', now, now, now, STAFF_ID);
  db.prepare(
    'INSERT INTO appeals (guild_id, user_id, status, decided_by, decided_by_user_id, created_at) VALUES (?,?,?,?,?,?)'
  ).run(GE, MEMBER, 'denied', 'DummyMod (dashboard)', STAFF_ID, now);
  db.prepare(
    'INSERT INTO applications_submissions (guild_id, form_id, form_name, user_id, status, decided_by, history, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)'
  ).run(
    GE,
    1,
    'Staff',
    MEMBER,
    'denied',
    STAFF_ID,
    JSON.stringify([
      { at: now, by: MEMBER, action: 'submitted', note: 'dm' },
      { at: now, by: STAFF_ID, action: 'denied', note: '' },
    ]),
    now,
    now
  );

  const dump = await exportUserData(GE, MEMBER);
  const text = JSON.stringify(dump);
  assert.ok(!text.includes(STAFF_ID), 'the staff id is nowhere in the export');
  assert.ok(!text.includes('DummyMod'), 'nor the staff display name');
  assert.equal(dump.data.tickets.length, 1);
  assert.equal(dump.data.appeals.length, 1);
  const history = JSON.parse(dump.data.applications[0].history);
  assert.deepEqual(
    history.map((e) => e.by),
    [MEMBER, null],
    'the member’s own entry stays'
  );
});
