// The message part of the server logging module: the delete and edit entries, and the
// "attach a copy of deleted images" option (off by default).
import './helpers/tmpDb.js';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { runtime } from '../src/runtime.js';
import { dispatch } from '../src/modules/dispatch.js';
import { setGuildModule } from '../src/db/modules.js';
import { normaliseLoggingConfig, logDeletedMessage } from '../src/modules/logging.js';
import { UNKNOWN_CONTENT } from '../src/modules/lib/messageContent.js';

const GID = '910000000000000450';
const LOG_CH = '910000000000000451';

let sent;
let failFiles;
let allowAttach;
beforeEach(() => {
  sent = [];
  failFiles = false;
  allowAttach = true;
  const channel = {
    id: LOG_CH,
    isTextBased: () => true,
    // The send check asks for a list (view, send, embed); the file check for 'AttachFiles' alone.
    permissionsFor: () => ({ has: (p) => (Array.isArray(p) ? true : p !== 'AttachFiles' || allowAttach) }),
    send: async (payload) => {
      if (failFiles && payload.files) throw new Error('Missing Permissions');
      sent.push(payload);
      return { id: `m${sent.length}` };
    },
  };
  const guild = {
    id: GID,
    members: { me: { id: 'bot' } },
    channels: { cache: new Map([[LOG_CH, channel]]), fetch: async () => channel },
  };
  runtime.clients.discord = { guilds: { cache: new Map([[GID, guild]]) } };
});
afterEach(() => {
  runtime.clients.discord = null;
});

const CONFIG = {
  channel: LOG_CH,
  attachDeletedImages: false,
  events: { messageDelete: true, messageEdit: true },
};
const fieldsOf = (payload) => payload.embeds[0].data.fields ?? [];
const field = (payload, name) => fieldsOf(payload).find((f) => f.name.startsWith(name));

const att = (id, name, contentType, size) => ({
  id,
  name,
  contentType,
  size,
  url: `https://cdn.discordapp.com/attachments/1/2/${name}`,
});
const message = (over = {}) => ({
  id: '1',
  partial: false,
  author: { tag: 'sam#0', bot: false },
  channel: '<#chan>',
  content: '',
  attachments: new Map(),
  stickers: new Map(),
  embeds: [],
  ...over,
});
const withFiles = (...list) => new Map(list.map((a) => [a.id, a]));
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const png = (bytes) => ({
  status: 200,
  body: Buffer.concat([Buffer.from(PNG_HEAD), Buffer.alloc(Math.max(0, bytes - 8), 7)]),
});

test('the image copies are off by default and stay as saved when an input does not say', () => {
  assert.equal(normaliseLoggingConfig({}).attachDeletedImages, false);
  assert.equal(normaliseLoggingConfig({ channel: LOG_CH }, undefined).attachDeletedImages, false);
  assert.equal(normaliseLoggingConfig({ attachDeletedImages: true }).attachDeletedImages, true);
  assert.equal(normaliseLoggingConfig({}, { attachDeletedImages: true }).attachDeletedImages, true);
  assert.equal(
    normaliseLoggingConfig({ attachDeletedImages: false }, { attachDeletedImages: true }).attachDeletedImages,
    false
  );
  // Only a real true turns it on: the text "false" (an import) and other truthy values do not.
  assert.equal(normaliseLoggingConfig({ attachDeletedImages: 'false' }).attachDeletedImages, false);
  assert.equal(normaliseLoggingConfig({ attachDeletedImages: 'yes' }).attachDeletedImages, false);
  assert.equal(normaliseLoggingConfig({ attachDeletedImages: 1 }).attachDeletedImages, false);
  assert.equal(normaliseLoggingConfig({}, { attachDeletedImages: 'true' }).attachDeletedImages, false);
  assert.equal(normaliseLoggingConfig({ channel: 'nope' }).channel, '');
});

test('delete, image only: the entry lists the picture and never says "none"', async () => {
  let downloads = 0;
  await logDeletedMessage(
    message({ attachments: withFiles(att('a1', 'cat.png', 'image/png', 2048)) }),
    CONFIG,
    GID,
    {
      download: async () => {
        downloads += 1;
        return png(10);
      },
    }
  );
  assert.equal(sent.length, 1);
  assert.equal(field(sent[0], 'Attachments').value, 'Image — `cat.png` (2 KB)');
  assert.ok(!JSON.stringify(sent[0].embeds[0].data).includes('none'));
  assert.equal(sent[0].files, undefined, 'no file attached while the option is off');
  assert.equal(downloads, 0, 'and nothing is downloaded');
});

test('delete, text and a sticker', async () => {
  await logDeletedMessage(
    message({ content: 'hi all', stickers: new Map([['s', { name: 'Wave' }]]) }),
    CONFIG,
    GID
  );
  assert.equal(field(sent[0], 'Content').value, 'hi all');
  assert.equal(field(sent[0], 'Stickers').value, '`Wave`');
});

test('delete, a message that was not cached says so', async () => {
  await logDeletedMessage(
    { id: '9', partial: true, content: null, author: null, channel: '<#chan>' },
    CONFIG,
    GID
  );
  assert.equal(field(sent[0], 'Content').value, UNKNOWN_CONTENT);
  assert.match(sent[0].embeds[0].data.description, /by unknown/);
});

test('option on: a copy of the image goes with the entry', async () => {
  const msg = message({ attachments: withFiles(att('a1', 'cat.png', 'image/png', 100)) });
  await logDeletedMessage(msg, { ...CONFIG, attachDeletedImages: true }, GID, {
    download: async () => png(100),
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].files.length, 1);
  assert.equal(sent[0].files[0].name, 'deleted-image-1.png');
  assert.equal(sent[0].files[0].attachment.length, 100);
  assert.match(field(sent[0], 'Image copies').value, /Attached below: 1 image/);
});

test('option on, picture already gone: the entry is posted without it and says so', async () => {
  const msg = message({ attachments: withFiles(att('a1', 'cat.png', 'image/png', 100)) });
  await logDeletedMessage(msg, { ...CONFIG, attachDeletedImages: true }, GID, {
    download: async () => ({ ok: false, status: 404, body: Buffer.alloc(0) }),
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].files, undefined);
  assert.match(field(sent[0], 'Image copies').value, /`cat\.png` \(no longer available \(HTTP 404\)\)/);
  assert.equal(field(sent[0], 'Attachments').value, 'Image — `cat.png` (100 B)');
});

test('option on, download throws: the entry still goes out', async () => {
  const msg = message({ attachments: withFiles(att('a1', 'cat.png', 'image/png', 100)) });
  await logDeletedMessage(msg, { ...CONFIG, attachDeletedImages: true }, GID, {
    download: async () => {
      throw new Error('ECONNRESET');
    },
  });
  assert.equal(sent.length, 1);
  assert.match(field(sent[0], 'Image copies').value, /download failed/);
});

test('option on, over the size cap: listed, not downloaded', async () => {
  let downloads = 0;
  const msg = message({ attachments: withFiles(att('a1', 'huge.png', 'image/png', 50 * 1024 * 1024)) });
  await logDeletedMessage(msg, { ...CONFIG, attachDeletedImages: true }, GID, {
    download: async () => {
      downloads += 1;
      return png(1);
    },
  });
  assert.equal(downloads, 0);
  assert.equal(sent[0].files, undefined);
  assert.match(field(sent[0], 'Image copies').value, /too large \(50 MB\)/);
  assert.equal(field(sent[0], 'Attachments').value, 'Image — `huge.png` (50 MB)');
});

test('option on, not an image: nothing is fetched and there is no "Image copies" note', async () => {
  let downloads = 0;
  const msg = message({
    attachments: withFiles(att('v', 'clip.mp4', 'video/mp4', 1000), att('d', 'a.pdf', 'application/pdf', 10)),
  });
  await logDeletedMessage(msg, { ...CONFIG, attachDeletedImages: true }, GID, {
    download: async () => {
      downloads += 1;
      return png(1);
    },
  });
  assert.equal(downloads, 0);
  assert.equal(field(sent[0], 'Image copies'), undefined);
  assert.equal(field(sent[0], 'Attachments').value.split('\n').length, 2);
});

test('option on, the channel refuses the files for some reason: the entry is posted without them', async () => {
  failFiles = true;
  const msg = message({ attachments: withFiles(att('a1', 'cat.png', 'image/png', 100)) });
  await logDeletedMessage(msg, { ...CONFIG, attachDeletedImages: true }, GID, {
    download: async () => png(100),
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].files, undefined);
  assert.match(field(sent[0], 'Image copies').value, /did not accept the files/);
  assert.ok(!field(sent[0], 'Image copies').value.includes('Attached below'));
});

test('option on, no Attach Files permission: nothing is downloaded and the entry says why', async () => {
  allowAttach = false;
  let downloads = 0;
  const msg = message({ attachments: withFiles(att('a1', 'cat.png', 'image/png', 100)) });
  await logDeletedMessage(msg, { ...CONFIG, attachDeletedImages: true }, GID, {
    download: async () => {
      downloads += 1;
      return png(100);
    },
  });
  assert.equal(downloads, 0, 'the permission is checked before any download');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].files, undefined);
  assert.match(field(sent[0], 'Image copies').value, /Attach Files permission/);
});

test('option on, the log channel is gone: nothing is downloaded', async () => {
  let downloads = 0;
  runtime.clients.discord.guilds.cache.get(GID).channels.cache.clear();
  runtime.clients.discord.guilds.cache.get(GID).channels.fetch = async () => null;
  const msg = message({ attachments: withFiles(att('a1', 'cat.png', 'image/png', 100)) });
  await logDeletedMessage(msg, { ...CONFIG, attachDeletedImages: true }, GID, {
    download: async () => {
      downloads += 1;
      return png(100);
    },
  });
  assert.equal(downloads, 0);
});

test("option on, a link that is not the platform's own is not fetched", async () => {
  let downloads = 0;
  const bad = { ...att('a1', 'cat.png', 'image/png', 100), url: 'https://evil.example/cat.png' };
  await logDeletedMessage(
    message({ attachments: withFiles(bad) }),
    { ...CONFIG, attachDeletedImages: true },
    GID,
    {
      download: async () => {
        downloads += 1;
        return png(100);
      },
    }
  );
  assert.equal(downloads, 0);
  assert.match(
    field(sent[0], 'Image copies').value,
    /`cat\.png` \(not on the platform's own image servers\)/
  );
});

test('a file name with a backtick cannot break the "Not attached" note', async () => {
  const msg = message({ attachments: withFiles(att('a1', 'a`b.png', 'image/png', 100)) });
  await logDeletedMessage(msg, { ...CONFIG, attachDeletedImages: true }, GID, {
    download: async () => ({ status: 404, body: Buffer.alloc(0) }),
  });
  assert.match(field(sent[0], 'Image copies').value, /^Not attached: `a'b\.png` \(/);
});

test('Discord without the Message Content intent: the entry says the text is not available', async () => {
  await logDeletedMessage(message({ content: '' }), CONFIG, GID, { intentMessageContent: false });
  assert.equal(field(sent[0], 'Content').value, '*Content not available (Message Content intent is off)*');
  sent.length = 0;
  await logDeletedMessage(message({ content: '' }), CONFIG, GID, { intentMessageContent: true });
  assert.equal(field(sent[0], 'Content').value, '*No text*');
});

// --- through the dispatcher, the way the gateway reaches the module ---

test('the delete handler logs an image-only message, and skips a bot', async () => {
  await setGuildModule(GID, 'logging', { enabled: true, config: CONFIG });
  const msg = message({ attachments: withFiles(att('a1', 'cat.png', 'image/png', 2048)) });
  await dispatch('messageDelete', GID, msg);
  assert.equal(sent.length, 1);
  assert.equal(field(sent[0], 'Attachments (1)').value, 'Image — `cat.png` (2 KB)');
  await dispatch('messageDelete', GID, message({ author: { tag: 'bot#0', bot: true } }));
  assert.equal(sent.length, 1);
});

test('the delete handler with the option on does not hold up the dispatcher', async () => {
  await setGuildModule(GID, 'logging', { enabled: true, config: { ...CONFIG, attachDeletedImages: true } });
  // A video only: nothing to download, so no network, but the entry still goes the detached way.
  const msg = message({ attachments: withFiles(att('v', 'clip.mp4', 'video/mp4', 1000)) });
  await dispatch('messageDelete', GID, msg);
  for (let i = 0; i < 50 && !sent.length; i += 1) await new Promise((r) => setImmediate(r));
  assert.equal(sent.length, 1);
  assert.equal(field(sent[0], 'Attachments').value, 'Video — `clip.mp4` (1000 B)');
});

test('the edit handler: an edit that only removed an attachment is logged', async () => {
  await setGuildModule(GID, 'logging', { enabled: true, config: CONFIG });
  const before = message({
    content: 'same',
    attachments: withFiles(att('a1', 'cat.png', 'image/png', 2048), att('a2', 'dog.png', 'image/png', 10)),
  });
  const after = message({
    content: 'same',
    attachments: withFiles(att('a2', 'dog.png', 'image/png', 10)),
    url: 'https://x/m',
  });
  await dispatch('messageUpdate', GID, { old: before, new: after });
  assert.equal(sent.length, 1);
  assert.equal(field(sent[0], 'Before'), undefined, 'the text did not change');
  assert.equal(field(sent[0], 'Attachments removed (1)').value, 'Image — `cat.png` (2 KB)');
});

test('the edit handler: a text edit shows Before and After, an added attachment too', async () => {
  await setGuildModule(GID, 'logging', { enabled: true, config: CONFIG });
  const before = message({ content: 'old text' });
  const after = message({
    content: 'new text',
    attachments: withFiles(att('a1', 'new.gif', 'image/gif', 512)),
    url: 'https://x/m',
  });
  await dispatch('messageUpdate', GID, { old: before, new: after });
  assert.equal(field(sent[0], 'Before').value, 'old text');
  assert.equal(field(sent[0], 'After').value, 'new text');
  assert.equal(field(sent[0], 'Attachments added (1)').value, 'Image — `new.gif` (512 B)');
});

test('the edit handler: nothing changed, nothing logged', async () => {
  await setGuildModule(GID, 'logging', { enabled: true, config: CONFIG });
  const same = message({ content: 'same', url: 'https://x/m' });
  await dispatch('messageUpdate', GID, { old: same, new: same });
  assert.equal(sent.length, 0);
});

test('the edit handler: an old message Sylo never had is logged only when the new one was edited', async () => {
  await setGuildModule(GID, 'logging', { enabled: true, config: CONFIG });
  // Not edited (a link preview, a pin): not logged. Fluxer hands over null, discord.js a partial.
  await dispatch('messageUpdate', GID, { old: null, new: message({ content: 'hello', url: 'https://x/m' }) });
  await dispatch('messageUpdate', GID, {
    old: { partial: true, content: null },
    new: message({ content: 'hello', url: 'https://x/m', editedTimestamp: null }),
  });
  assert.equal(sent.length, 0);

  await dispatch('messageUpdate', GID, {
    old: null,
    new: message({ content: 'edited', url: 'https://x/m', editedTimestamp: 1700000000000 }),
  });
  assert.equal(sent.length, 1);
  assert.equal(field(sent[0], 'Before').value, UNKNOWN_CONTENT);
  assert.equal(field(sent[0], 'After').value, 'edited');
  assert.equal(field(sent[0], 'Attachments removed'), undefined, 'cannot tell, so says nothing');

  // Fluxer: `editedAt`.
  await dispatch('messageUpdate', GID, {
    old: null,
    new: message({ content: 'again', url: 'https://x/m', editedAt: new Date() }),
  });
  assert.equal(sent.length, 2);
});

test('the edit handler: no "undefined" when the new message has no author, link or channel object', async () => {
  await setGuildModule(GID, 'logging', { enabled: true, config: CONFIG });
  await dispatch('messageUpdate', GID, {
    old: message({ content: 'old' }),
    new: { id: '1', partial: true, content: 'new', channelId: '123', author: null, editedTimestamp: 1 },
  });
  assert.equal(sent.length, 1);
  const description = sent[0].embeds[0].data.description;
  assert.ok(!description.includes('undefined'), description);
  assert.equal(description, 'In <#123> by unknown');
});
