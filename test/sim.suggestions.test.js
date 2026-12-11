// Suggestions (#424) from Discord to the dashboard against a SIMULATED Discord (helpers/simDiscord.js): members
// write /suggest, a plain message in the suggestions channel and press the vote buttons through the bot's own
// listeners; the dashboard API (the real Express app) then lists them with the full text and the author's name, also
// for somebody who has left the server. It runs on SQLite, and on Postgres when DATABASE_URL is set.
import './helpers/simDb.js';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Collection, Events } from 'discord.js';
import { closePostgres } from '../src/db/driver.js';
import { setGuildModule } from '../src/db/modules.js';
import { _resetUnknownProfiles } from '../src/web/lib/memberProfiles.js';
import { startWebApp } from './helpers/webApp.js';
import { v2Open } from './helpers/v2Open.js';
import { CH } from './helpers/fakeGuild.js';
import { simDiscord, componentsOf } from './helpers/simDiscord.js';

// A Postgres database is shared by every test file of a run: this file's server has an id of its own.
const GUILD = String(900000000000000000n + BigInt(process.pid) * 1_000_000n + BigInt(Math.floor(Math.random() * 1_000_000)));
const snowflake = (n) => String(300000000000000000n + BigInt(GUILD.slice(-6)) * 1000n + BigInt(n));
const ADA = snowflake(1); // in the server, cached
const BEA = snowflake(2); // in the server, but not in the cache (it is fetched)
const LENA = snowflake(3); // left the server, the account still exists
const GHOST = snowflake(4); // left, and the account is gone
const CARL = snowflake(5); // votes

let app;
let api;
let sim;
const fetched = [];

/** A member the way discord.js has one: a display name, an avatar, roles. */
const person = (id, name) => ({
  id,
  displayName: name,
  user: { id, username: name.toLowerCase(), globalName: name, bot: false, displayAvatarURL: () => `https://cdn.example/${id}.png` },
  roles: { cache: new Map() },
  permissions: { has: () => false },
  displayAvatarURL: () => `https://cdn.example/${id}.png`,
});

before(async () => {
  app = await startWebApp();
  // The fake server gets an id of its own, and the client finds it by that id.
  app.guild.id = GUILD;
  app.client.guilds.cache.clear();
  app.client.guilds.cache.set(GUILD, app.guild);
  app.guild.client = app.client;
  api = v2Open(app, GUILD);

  const ada = person(ADA, 'Ada');
  const bea = person(BEA, 'Bea');
  const carl = person(CARL, 'Carl');
  app.guild.members.cache.set(ADA, ada);
  app.guild.members.cache.set(CARL, carl);
  app.guild.members.fetch = async (id) => {
    fetched.push(`member:${id}`);
    if (id === BEA) return bea;
    if (id === ADA) return app.guild.members.cache.get(ADA) ?? Promise.reject(Object.assign(new Error('Unknown Member'), { code: 10007 }));
    throw Object.assign(new Error('Unknown Member'), { code: 10007 });
  };
  app.client.users.fetch = async (id) => {
    fetched.push(`user:${id}`);
    const known = { [ADA]: 'Ada', [BEA]: 'Bea', [LENA]: 'Lena', [CARL]: 'Carl' }[id];
    if (!known) throw Object.assign(new Error('Unknown User'), { code: 10013 });
    return {
      id,
      globalName: known,
      username: known.toLowerCase(),
      displayAvatarURL: () => `https://cdn.example/${id}.png`,
      send: async (payload) => app.sink.dms.push({ id, payload }),
    };
  };
  sim = await simDiscord(app.client);
  sim.watchGuild(app.guild);
  await setGuildModule(GUILD, 'suggestions', {
    enabled: true,
    config: { cooldownSeconds: 0, channel: CH.announce, messagesToSuggestions: true, dmAuthor: true },
  });
});
after(async () => {
  app.close();
  await closePostgres();
});

const list = async () => (await (await api.get('/modules/suggestions/list')).json()).suggestions;
const byText = (rows, text) => rows.find((r) => r.text === text);
const suggest = (id, member, options) =>
  sim.slash('suggest', { guild: app.guild, member, user: member.user, channel: app.guild.channels.cache.get(CH.general), options });

test('a long suggestion with line breaks reaches the dashboard in full, with the title, the author and the vote buttons', async () => {
  const ada = app.guild.members.cache.get(ADA);
  const tail = '\nSecond line\n\nThird paragraph <b>not markup</b> and a link https://example.com/a?b=c&d=e';
  const long = 'A long idea that goes on and on. '.repeat(40).slice(0, 1000 - tail.length) + tail;
  assert.equal(long.length, 1000, 'the longest suggestion Sylo accepts');
  const out = await suggest(ADA, ada, { text: long, title: 'Movie night' });
  assert.match(out.text, /Your suggestion \*\*#\d+\*\* is up/);

  const [post] = sim.calls('message.send').filter((c) => c.payload.embeds);
  assert.equal(post.channelId, CH.announce, 'posted in the suggestions channel, not where it was typed');
  const embed = post.payload.embeds[0].toJSON();
  assert.equal(embed.description, long, 'the post shows the whole text');
  assert.match(embed.title, /Movie night/);
  assert.deepEqual(
    componentsOf(post.payload).map((c) => c.custom_id.replace(/\d+$/, '#')),
    ['sug:up:#', 'sug:down:#']
  );

  const row = byText(await list(), long);
  assert.ok(row, 'the dashboard lists it');
  assert.equal(row.text, long, 'not cut, line breaks and markup characters as typed');
  assert.equal(row.title, 'Movie night');
  assert.equal(row.author, 'Ada');
  assert.equal(row.authorAvatar, `https://cdn.example/${ADA}.png`);
  assert.equal(row.status, 'open');
});

test('a text longer than the limit never reaches the bot: Discord refuses it first', async () => {
  const ada = app.guild.members.cache.get(ADA);
  sim.clear();
  const before = (await list()).length;
  await assert.rejects(suggest(ADA, ada, { text: 'x'.repeat(1001) }), /max_length is 1000/);
  await assert.rejects(suggest(ADA, ada, {}), /requires the option "text"/);
  assert.equal(sim.calls('message.send').length, 0);
  assert.equal((await list()).length, before);
});

test('a plain message in the suggestions channel becomes a suggestion and the original goes', async () => {
  const carl = app.guild.members.cache.get(CARL);
  sim.clear();
  let deleted = 0;
  const message = {
    id: 'plain-1',
    guild: app.guild,
    guildId: GUILD,
    channelId: CH.announce,
    channel: app.guild.channels.cache.get(CH.announce),
    author: carl.user,
    member: carl,
    content: 'Please add a quiet voice channel',
    attachments: new Collection(),
    reply: async () => ({ delete: async () => {} }),
    delete: async () => {
      deleted += 1;
    },
  };
  await sim.emit(Events.MessageCreate, message);
  assert.equal(deleted, 1, 'the original message is removed');
  assert.equal(sim.calls('message.send').length, 1, 'the suggestion post replaces it');
  const row = byText(await list(), 'Please add a quiet voice channel');
  assert.equal(row.author, 'Carl');
});

test('author names: cached, fetched, left the server, and gone; the id is only the last resort', async () => {
  _resetUnknownProfiles();
  const bea = app.guild.members.cache.get(BEA);
  assert.equal(bea, undefined, 'Bea is not in the cache');
  await suggest(BEA, person(BEA, 'Bea'), { text: 'from a member that is not cached' });
  await suggest(LENA, person(LENA, 'Lena'), { text: 'from somebody who then leaves' });
  await suggest(GHOST, person(GHOST, 'Ghost'), { text: 'from an account that is gone' });
  // Two of them leave the server: the gateway says so, and the cache forgets them.
  await sim.emit(Events.GuildMemberRemove, person(LENA, 'Lena'));
  await sim.emit(Events.GuildMemberRemove, person(GHOST, 'Ghost'));
  _resetUnknownProfiles();

  const rows = await list();
  const bySuggestion = (text) => rows.find((r) => r.text === text);
  const cached = rows.find((r) => r.authorId === ADA);
  assert.equal(cached.author, 'Ada');
  const fetchedMember = bySuggestion('from a member that is not cached');
  assert.equal(fetchedMember.author, 'Bea', 'a member missing from the cache is fetched, not shown as an id');
  assert.equal(fetchedMember.authorLookup, null);
  const left = bySuggestion('from somebody who then leaves');
  assert.equal(left.author, 'Lena', 'someone who left still has a name');
  assert.equal(left.authorAvatar, `https://cdn.example/${LENA}.png`);
  const gone = bySuggestion('from an account that is gone');
  assert.equal(gone.author, GHOST, 'the id is the reserve');
  assert.equal(gone.authorAvatar, null);
  assert.equal(gone.authorLookup, 'missing');
});

test('votes from the buttons, a staff decision from the dashboard, the author is told and the post follows', async () => {
  const carl = app.guild.members.cache.get(CARL);
  const ada = app.guild.members.cache.get(ADA);
  const target = (await list()).find((r) => r.authorId === ADA);

  const up = await sim.press(`sug:up:${target.id}`, { guild: app.guild, member: carl, user: carl.user });
  assert.match(up.text, /voted/i);
  assert.equal(up.ephemeral, true, 'the answer is only for the voter');
  const vote2 = await sim.press(`sug:up:${target.id}`, { guild: app.guild, member: ada, user: ada.user });
  assert.match(vote2.text, /voted/i);
  assert.equal((await list()).find((r) => r.id === target.id).up, 2);

  // The same member pressing the other way changes the vote, it does not add one.
  await sim.press(`sug:down:${target.id}`, { guild: app.guild, member: carl, user: carl.user });
  const afterSwitch = (await list()).find((r) => r.id === target.id);
  assert.equal(afterSwitch.up, 1);
  assert.equal(afterSwitch.down, 1);

  sim.clear();
  app.sink.dms.length = 0;
  const res = await api.post(`/modules/suggestions/${target.number}/decision`, {
    action: 'approve',
    reason: 'Good idea, we will do it.\nSecond line',
  });
  assert.equal(res.status, 200);
  const decided = (await res.json()).suggestion;
  assert.equal(decided.status, 'approved');
  assert.equal(decided.reason, 'Good idea, we will do it.\nSecond line');
  assert.equal(decided.author, 'Ada');
  const dm = app.sink.dms.find((d) => d.id === ADA);
  assert.ok(dm, 'the author gets a DM');
  assert.match(JSON.stringify(dm.payload), /Good idea, we will do it\./);
  const edits = sim.calls('message.edit');
  assert.equal(edits.length >= 1, true, 'the post in the channel is edited to the new status');
  assert.deepEqual(componentsOf(edits.at(-1).payload), [], 'a decided suggestion has no vote buttons');
});
