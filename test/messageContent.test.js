import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attachmentKind,
  formatBytes,
  summariseMessage,
  deletedMessageFields,
  attachmentChanges,
  attachmentChangeFields,
  MessageSnapshots,
  wasEdited,
  channelLabel,
  CONTENT_UNAVAILABLE,
  UNKNOWN_CONTENT,
} from '../src/modules/lib/messageContent.js';

// A discord.js-shaped message: Collections are Maps, attachments say `name`.
const discordMessage = (over = {}) => ({
  id: '1',
  partial: false,
  content: '',
  attachments: new Map(),
  stickers: new Map(),
  embeds: [],
  ...over,
});
const att = (id, name, contentType, size, extra = {}) => ({
  id,
  name,
  contentType,
  size,
  url: `https://cdn/${name}`,
  ...extra,
});
const attachments = (...list) => new Map(list.map((a) => [a.id, a]));

const field = (fields, name) => fields.find((f) => f.name.startsWith(name));

test('attachmentKind: from the declared type, then the extension', () => {
  assert.equal(attachmentKind('image/png', 'x'), 'image');
  assert.equal(attachmentKind('video/mp4; codecs=avc1', 'x'), 'video');
  assert.equal(attachmentKind('audio/ogg', 'voice-message.ogg'), 'audio');
  assert.equal(attachmentKind('application/pdf', 'a.png'), 'file'); // a declared type wins over the name
  assert.equal(attachmentKind(null, 'cat.JPG'), 'image');
  assert.equal(attachmentKind(undefined, 'clip.webm'), 'video');
  assert.equal(attachmentKind('', 'song.mp3'), 'audio');
  assert.equal(attachmentKind(null, 'notes.txt'), 'file');
});

test('formatBytes: human units', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(1024), '1 KB');
  assert.equal(formatBytes(2.4 * 1024 * 1024), '2.4 MB');
  assert.equal(formatBytes(25 * 1024 * 1024), '25 MB');
  assert.equal(formatBytes(3 * 1024 ** 3), '3 GB');
  assert.equal(formatBytes(null), 'unknown size');
  assert.equal(formatBytes(-1), 'unknown size');
});

test('text only: the text, and nothing else', () => {
  const fields = deletedMessageFields(summariseMessage(discordMessage({ content: 'hello there' })));
  assert.deepEqual(fields, [{ name: 'Content', value: 'hello there' }]);
});

test('image only: the picture is listed instead of "none"', () => {
  const m = discordMessage({ attachments: attachments(att('a1', 'cat.png', 'image/png', 1536)) });
  const fields = deletedMessageFields(summariseMessage(m));
  assert.equal(field(fields, 'Content'), undefined, 'no empty "Content: none" next to the list');
  assert.deepEqual(field(fields, 'Attachments'), {
    name: 'Attachments (1)',
    value: 'Image — `cat.png` (1.5 KB)',
  });
});

test('mixed: text, an image, a video, a voice message and a file', () => {
  const m = discordMessage({
    content: 'look at these',
    attachments: attachments(
      att('a1', 'cat.png', 'image/png', 2048),
      att('a2', 'clip.mp4', 'video/mp4', 5 * 1024 * 1024),
      att('a3', 'voice-message.ogg', 'audio/ogg', 20 * 1024),
      att('a4', 'report.pdf', 'application/pdf', 300 * 1024)
    ),
  });
  const fields = deletedMessageFields(summariseMessage(m));
  assert.equal(field(fields, 'Content').value, 'look at these');
  assert.deepEqual(field(fields, 'Attachments').value.split('\n'), [
    'Image — `cat.png` (2 KB)',
    'Video — `clip.mp4` (5 MB)',
    'Audio — `voice-message.ogg` (20 KB)',
    'File — `report.pdf` (300 KB)',
  ]);
  assert.equal(field(fields, 'Attachments').name, 'Attachments (4)');
});

test('stickers and embeds are listed', () => {
  const m = discordMessage({
    stickers: new Map([['s1', { id: 's1', name: 'Wave' }]]),
    embeds: [
      { title: 'A video', url: 'https://example.com/v', data: { type: 'video' } },
      { data: { type: 'link', url: 'https://example.com/x' } },
    ],
  });
  const fields = deletedMessageFields(summariseMessage(m));
  assert.equal(field(fields, 'Content'), undefined);
  assert.deepEqual(field(fields, 'Stickers'), { name: 'Stickers (1)', value: '`Wave`' });
  assert.deepEqual(field(fields, 'Embeds'), {
    name: 'Embeds (2)',
    value: 'Embed — A video\nEmbed — https://example.com/x',
  });
});

test('a message with nothing in it says so', () => {
  assert.deepEqual(deletedMessageFields(summariseMessage(discordMessage())), [
    { name: 'Content', value: '*No text*' },
  ]);
});

test('a message that was not cached says the content is unknown, not "none"', () => {
  // discord.js partial and a Fluxer PartialMessage: content null, no files.
  for (const m of [
    { partial: true, content: null, attachments: new Map(), stickers: new Map(), embeds: [] },
    { partial: true, content: null },
  ]) {
    assert.deepEqual(deletedMessageFields(summariseMessage(m)), [
      { name: 'Content', value: UNKNOWN_CONTENT },
    ]);
  }
  assert.match(UNKNOWN_CONTENT, /wasn't in Sylo's cache/);
});

test('unknown text with known files: both are said', () => {
  const m = { partial: true, content: null, attachments: [att('a1', 'cat.png', 'image/png', 100)] };
  const fields = deletedMessageFields(summariseMessage(m));
  assert.match(field(fields, 'Content').value, /Text unknown/);
  assert.equal(field(fields, 'Attachments').value, 'Image — `cat.png` (100 B)');
});

test('Fluxer shape: filename, a plain array of stickers and camelCase embeds', () => {
  const m = {
    partial: false,
    content: 'hi',
    attachments: new Map([
      ['f1', { id: 'f1', filename: 'dog.webp', contentType: 'image/webp', size: 4096, url: 'u' }],
    ]),
    stickers: [{ id: 's', name: 'Hello' }],
    embeds: [{ type: 'rich', title: 'Fluxer embed', url: null }],
  };
  const fields = deletedMessageFields(summariseMessage(m));
  assert.equal(field(fields, 'Attachments').value, 'Image — `dog.webp` (4 KB)');
  assert.equal(field(fields, 'Stickers').value, '`Hello`');
  assert.equal(field(fields, 'Embeds').value, 'Embed — Fluxer embed');
});

test('file names cannot break out of their code span', () => {
  const m = discordMessage({ attachments: attachments(att('a1', 'a`b\nc.png', 'image/png', 10)) });
  const value = field(deletedMessageFields(summariseMessage(m)), 'Attachments').value;
  assert.equal(value, "Image — `a'b'c.png` (10 B)");
});

test('a long list is cut under the field limit with a count of the rest', () => {
  const list = Array.from({ length: 25 }, (_, i) => att(`a${i}`, `photo-${i}.png`, 'image/png', 1000));
  const field1 = field(
    deletedMessageFields(summariseMessage(discordMessage({ attachments: attachments(...list) }))),
    'Attachments'
  );
  assert.equal(field1.name, 'Attachments (25)');
  assert.ok(field1.value.length <= 1024);
  const lines = field1.value.split('\n');
  assert.equal(lines.length, 11);
  assert.equal(lines.at(-1), '…and 15 more');
});

test('long text is cut to the field limit', () => {
  const fields = deletedMessageFields(summariseMessage(discordMessage({ content: 'x'.repeat(3000) })));
  assert.equal(fields[0].value.length, 1024);
  assert.ok(fields[0].value.endsWith('…'));
});

test('edit: an attachment taken away is reported, one added too', () => {
  const before = discordMessage({
    content: 'same',
    attachments: attachments(
      att('a1', 'cat.png', 'image/png', 2048),
      att('a2', 'dog.png', 'image/png', 1024)
    ),
  });
  const after = discordMessage({
    content: 'same',
    attachments: attachments(att('a2', 'dog.png', 'image/png', 1024), att('a3', 'new.gif', 'image/gif', 512)),
  });
  const fields = attachmentChangeFields(attachmentChanges(before, after));
  assert.deepEqual(fields, [
    { name: 'Attachments removed (1)', value: 'Image — `cat.png` (2 KB)' },
    { name: 'Attachments added (1)', value: 'Image — `new.gif` (512 B)' },
  ]);
});

test('edit: no change in the files, no fields', () => {
  const m = discordMessage({ attachments: attachments(att('a1', 'cat.png', 'image/png', 1)) });
  assert.deepEqual(attachmentChangeFields(attachmentChanges(m, m)), []);
});

test('edit: cannot be told when the old or new message is partial or missing', () => {
  const full = discordMessage({ attachments: attachments(att('a1', 'cat.png', 'image/png', 1)) });
  assert.equal(attachmentChanges(null, full), null);
  assert.equal(attachmentChanges({ partial: true, content: null, attachments: new Map() }, full), null);
  assert.equal(attachmentChanges(full, { partial: true, content: 'x' }), null);
  assert.deepEqual(attachmentChangeFields(null), []);
});

test('snapshots: what a Fluxer message held comes back on its delete event', () => {
  const snaps = new MessageSnapshots();
  snaps.note({
    id: 'm1',
    partial: false,
    content: 'x',
    attachments: new Map([
      ['f1', { id: 'f1', filename: 'dog.webp', contentType: 'image/webp', size: 10, url: 'u' }],
    ]),
    stickers: [{ name: 'Hello' }],
    embeds: [],
  });
  snaps.note({
    id: 'm2',
    partial: false,
    content: 'plain',
    attachments: new Map(),
    stickers: [],
    embeds: [],
  });
  assert.equal(snaps.items.size, 1, 'a message with nothing extra is not kept');

  const partial = { id: 'm1', partial: true, content: null, guildId: 'g', marker: 7 };
  const restored = snaps.restore(partial);
  assert.equal(restored.marker, 7, 'the delete event keeps its own fields');
  const summary = summariseMessage(restored);
  assert.equal(summary.attachments[0].name, 'dog.webp');
  assert.equal(summary.attachments[0].kind, 'image');
  assert.equal(summary.stickers[0].name, 'Hello');
  assert.equal(snaps.items.size, 0, 'taken out once used');

  const other = { id: 'zzz', partial: true, content: null };
  assert.equal(snaps.restore(other), other, 'nothing remembered: the message as it is');
});

test('snapshots: an edit that removes the files forgets them, and the list is bounded', () => {
  const snaps = new MessageSnapshots(3);
  const withFile = (id) => ({
    id,
    partial: false,
    content: '',
    attachments: [att(id, `${id}.png`, 'image/png', 1)],
    stickers: [],
    embeds: [],
  });
  for (const id of ['a', 'b', 'c', 'd']) snaps.note(withFile(id));
  assert.deepEqual([...snaps.items.keys()], ['b', 'c', 'd'], 'the oldest goes first');
  snaps.note({ id: 'c', partial: false, content: 'now plain', attachments: [], stickers: [], embeds: [] });
  assert.deepEqual([...snaps.items.keys()], ['b', 'd']);
  snaps.note({ id: 'q', partial: true }); // a partial update says nothing
  assert.equal(snaps.items.size, 2);
});

test('a link preview that repeats a link in the text is not listed, other embeds are', () => {
  const m = discordMessage({
    content: 'see https://example.com/a for details',
    embeds: [
      { title: 'Example', url: 'https://example.com/a', data: { type: 'link' } },
      { title: 'A bot embed', data: { type: 'rich' } },
    ],
  });
  const summary = summariseMessage(m);
  assert.deepEqual(
    summary.embeds.map((e) => e.title),
    ['A bot embed']
  );
  // The text is unknown: nothing says the link was in it, so the preview is listed.
  const partial = summariseMessage({ partial: true, content: null, embeds: m.embeds });
  assert.equal(partial.embeds.length, 2);
});

test('text the platform does not send is told apart from a message without text', () => {
  const empty = summariseMessage(discordMessage());
  assert.equal(deletedMessageFields(empty, { contentAvailable: false })[0].value, CONTENT_UNAVAILABLE);
  assert.equal(deletedMessageFields(empty)[0].value, '*No text*');
  const withFile = summariseMessage(
    discordMessage({ attachments: attachments(att('a1', 'cat.png', 'image/png', 1)) })
  );
  assert.equal(deletedMessageFields(withFile, { contentAvailable: false })[0].value, CONTENT_UNAVAILABLE);
  // Text that arrived is shown as it is.
  assert.equal(
    deletedMessageFields(summariseMessage(discordMessage({ content: 'hi' })), { contentAvailable: false })[0]
      .value,
    'hi'
  );
});

test('wasEdited and channelLabel read both platforms', () => {
  assert.equal(wasEdited({ editedTimestamp: 1700000000000 }), true);
  assert.equal(wasEdited({ editedAt: new Date() }), true);
  assert.equal(wasEdited({ editedTimestamp: null, editedAt: null }), false);
  assert.equal(wasEdited(null), false);
  assert.equal(channelLabel({ channel: '<#1>', channelId: '2' }), '<#1>');
  assert.equal(channelLabel({ channel: null, channelId: '2' }), '<#2>');
  assert.equal(channelLabel({}), 'a channel');
});

test('snapshots: forget by id and by server', () => {
  const snaps = new MessageSnapshots();
  const withFile = (id, guildId) => ({
    id,
    guildId,
    partial: false,
    content: '',
    attachments: [att(id, `${id}.png`, 'image/png', 1)],
    stickers: [],
    embeds: [],
  });
  for (const [id, g] of [
    ['a', 'g1'],
    ['b', 'g1'],
    ['c', 'g2'],
  ])
    snaps.note(withFile(id, g));
  snaps.forget(['a', 'missing']);
  assert.deepEqual([...snaps.items.keys()], ['b', 'c']);
  snaps.forgetGuild('g1');
  assert.deepEqual([...snaps.items.keys()], ['c']);
});
