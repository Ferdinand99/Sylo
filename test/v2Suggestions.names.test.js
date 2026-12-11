// The author of a suggestion in the dashboard list: the display name and avatar, not the raw user id.
// The member cache only holds members Sylo has seen since it started, so the route looks further (a member
// fetch, then the account itself for someone who left) and falls back to the id only when nobody is found.
import { startWebApp } from './helpers/webApp.js';
import { v2Open } from './helpers/v2Open.js';
import { GID, CH } from './helpers/fakeGuild.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSuggestion } from '../src/db/suggestions.js';
import { setGuildModule } from '../src/db/modules.js';
import { _resetUnknownProfiles } from '../src/web/lib/memberProfiles.js';

const CACHED = '100000000000000001';
const FETCHED = '100000000000000002';
const LEFT = '100000000000000003';
const GONE = '100000000000000004';
const ANON = '100000000000000005';

let app;
let api;
const fetched = [];
test.before(async () => {
  app = await startWebApp();
  api = v2Open(app, GID);
  app.guild.client = app.client; // the fake guild lacks the back-reference a real one has
  app.guild.members.cache.set(CACHED, {
    id: CACHED,
    displayName: 'Cached Carl',
    user: { username: 'carl' },
    displayAvatarURL: () => 'https://cdn.example/carl.png',
  });
  app.guild.members.fetch = async (id) => {
    fetched.push(`member:${id}`);
    if (id === FETCHED) {
      return {
        id,
        displayName: 'Fetched Fiona',
        user: { username: 'fiona' },
        displayAvatarURL: () => 'https://cdn.example/fiona.png',
      };
    }
    throw Object.assign(new Error('Unknown Member'), { code: 10007 });
  };
  app.client.users.fetch = async (id) => {
    fetched.push(`user:${id}`);
    if (id === LEFT) {
      return {
        id,
        globalName: 'Lena Left',
        username: 'lena',
        displayAvatarURL: () => 'https://cdn.example/lena.png',
      };
    }
    throw Object.assign(new Error('Unknown User'), { code: 10013 });
  };
  for (const [authorId, body, over] of [
    [CACHED, 'one'],
    [FETCHED, 'two'],
    [LEFT, 'three'],
    [GONE, 'four'],
    [ANON, 'five', { anonymous: true }],
  ]) {
    await createSuggestion({ guildId: GID, channelId: CH.general, authorId, body, ...over });
  }
});
test.after(() => app.close());

const list = async () => (await (await api.get('/modules/suggestions/list')).json()).suggestions;
const byBody = (rows, body) => rows.find((r) => r.text === body);

test('a cached member, a member that has to be fetched, one who left and an unknown account', async () => {
  const rows = await list();
  const cached = byBody(rows, 'one');
  assert.equal(cached.author, 'Cached Carl');
  assert.equal(cached.authorAvatar, 'https://cdn.example/carl.png');
  assert.equal(cached.authorId, CACHED, 'the id stays available next to the name');

  const member = byBody(rows, 'two');
  assert.equal(
    member.author,
    'Fetched Fiona',
    'a member missing from the cache is fetched, not shown as an id'
  );
  assert.equal(member.authorAvatar, 'https://cdn.example/fiona.png');

  const left = byBody(rows, 'three');
  assert.equal(left.author, 'Lena Left', 'someone who left the server still has a name');
  assert.equal(left.authorAvatar, 'https://cdn.example/lena.png');

  const gone = byBody(rows, 'four');
  assert.equal(gone.author, GONE, 'the id is the last resort');
  assert.equal(gone.authorAvatar, null);
  assert.equal(gone.authorLookup, 'missing', 'the platform has no such account');
  assert.equal(cached.authorLookup, null, 'a name was found');
});

test('an account nobody can find is not asked again on every load', async () => {
  fetched.length = 0;
  await list();
  assert.equal(fetched.filter((f) => f.endsWith(GONE)).length, 0, 'remembered as unknown for a while');
  _resetUnknownProfiles();
  await list();
  assert.ok(fetched.includes(`user:${GONE}`), 'asked again once the memory is cleared');
});

test('the same lookup serves the config call and a decision answer', async () => {
  const viaConfig = (await (await api.get('/modules/suggestions/config')).json()).suggestions;
  assert.equal(byBody(viaConfig, 'two').author, 'Fetched Fiona');
  const rows = await list();
  const number = byBody(rows, 'two').number;
  await setGuildModule(GID, 'suggestions', { enabled: true, config: {} });
  const res = await api.post(`/modules/suggestions/${number}/decision`, { action: 'consider' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.suggestion.author, 'Fetched Fiona');
  assert.equal(body.suggestion.authorAvatar, 'https://cdn.example/fiona.png');
});

test('the API never cuts the text of a suggestion', async () => {
  const long = `${'A long idea. '.repeat(60)}\nSecond line\n\nThird paragraph <b>not markup</b>`;
  await createSuggestion({
    guildId: GID,
    channelId: CH.general,
    authorId: CACHED,
    title: 'Long',
    body: long,
  });
  const row = (await list()).find((r) => r.title === 'Long');
  assert.equal(row.text, long, 'the API never cuts the text');
});

test('a temporary platform error shows the id for that load only, and is not remembered as "not found"', async () => {
  const TEMP = '100000000000000006';
  await createSuggestion({ guildId: GID, channelId: CH.general, authorId: TEMP, body: 'temp' });
  const realMembers = app.guild.members.fetch;
  const realUsers = app.client.users.fetch;
  let up = false;
  app.guild.members.fetch = async (id) => {
    if (id !== TEMP) return realMembers(id);
    if (!up) throw Object.assign(new Error('Service Unavailable'), { status: 503 });
    return { id, displayName: 'Back Bea', user: { username: 'bea' } };
  };
  app.client.users.fetch = async (id) => {
    if (id !== TEMP) return realUsers(id);
    throw Object.assign(new Error('Service Unavailable'), { status: 503 });
  };
  try {
    const during = byBody(await list(), 'temp');
    assert.equal(during.author, TEMP);
    assert.equal(during.authorLookup, 'unavailable', 'not "missing": nothing says the account is gone');
    up = true;
    const after = byBody(await list(), 'temp');
    assert.equal(after.author, 'Back Bea', 'asked again on the next load');
    assert.equal(after.authorLookup, null);
  } finally {
    app.guild.members.fetch = realMembers;
    app.client.users.fetch = realUsers;
  }
});
