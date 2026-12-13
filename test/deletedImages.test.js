import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchImageCopies,
  IMAGE_COPY_LIMITS,
  COPIES_PER_MINUTE,
  MAX_CONCURRENT_COPIES,
  _resetCopyBudget,
} from '../src/modules/lib/deletedImages.js';

beforeEach(() => _resetCopyBudget());

const CDN = 'https://cdn.discordapp.com/attachments/1/2';
const att = (name, contentType, size, url = `${CDN}/${name}`) => ({ id: name, name, contentType, size, url });

// The first bytes of each format, padded to a size.
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const bytes = (head, n = 64) =>
  Buffer.concat([Buffer.from(head), Buffer.alloc(Math.max(0, n - head.length), 1)]);
const png = (n) => ({ status: 200, body: bytes(PNG, n) });
const jpeg = (n) => ({ status: 200, body: bytes([0xff, 0xd8, 0xff, 0xe0], n) });
const gif = (n) => ({ status: 200, body: bytes(Buffer.from('GIF89a'), n) });
const webp = (n = 64) => ({
  status: 200,
  body: Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(n)]),
});

const fake = (handler) => {
  const calls = [];
  const download = async (url, opts) => {
    calls.push({ url, opts });
    return handler(url, opts);
  };
  return { download, calls };
};

test('fetches an image, checks the bytes, and names the copy from what was found', async () => {
  const { download, calls } = fake(() => png(50));
  const out = await fetchImageCopies([att('cat.png', 'image/png', 50)], { download });
  assert.equal(out.files.length, 1);
  assert.equal(out.files[0].name, 'deleted-image-1.png');
  assert.equal(out.files[0].attachment.length, 50);
  assert.deepEqual(out.skipped, []);
  assert.equal(calls[0].url, `${CDN}/cat.png`);
  assert.equal(calls[0].opts.maxBytes, IMAGE_COPY_LIMITS.maxFileBytes);
  assert.ok(calls[0].opts.timeoutMs <= IMAGE_COPY_LIMITS.timeoutMs);
});

test('the copy takes its extension from the bytes, never from the uploaded name', async () => {
  const bodies = { 'a.png': jpeg(), 'b.jpg': gif(), 'c.gif': webp(), 'd.webp': png() };
  const { download } = fake((url) => bodies[url.split('/').pop()]);
  const out = await fetchImageCopies(
    [
      att('a.png', 'image/png', 64),
      att('b.jpg', 'image/jpeg', 64),
      att('c.gif', 'image/gif', 64),
      att('d.webp', 'image/webp', 64),
    ],
    { download }
  );
  assert.deepEqual(
    out.files.map((f) => f.name),
    ['deleted-image-1.jpg', 'deleted-image-2.gif', 'deleted-image-3.webp', 'deleted-image-4.png']
  );
});

test('a file that is not an image by its bytes is dropped, whatever it said', async () => {
  const { download } = fake(() => ({
    status: 200,
    body: Buffer.from('<html><script>alert(1)</script></html>'),
  }));
  const out = await fetchImageCopies([att('cat.png', 'image/png', 40)], { download });
  assert.deepEqual(out.files, []);
  assert.deepEqual(out.skipped, [{ name: 'cat.png', reason: 'not a supported image type' }]);
});

test('a file that is gone (404) is reported, not thrown', async () => {
  const { download } = fake(() => ({ status: 404, body: Buffer.alloc(0) }));
  const out = await fetchImageCopies([att('cat.png', 'image/png', 50)], { download });
  assert.deepEqual(out.files, []);
  assert.deepEqual(out.skipped, [{ name: 'cat.png', reason: 'no longer available (HTTP 404)' }]);
});

test('a failed, redirected or timed-out download is reported', async () => {
  const { download } = fake((url) => {
    if (url.includes('slow')) throw new Error('This operation was aborted due to timeout');
    if (url.includes('boom')) throw new Error('ECONNRESET');
    if (url.includes('moved')) return { status: 302, body: Buffer.alloc(0) };
    return { status: 500, body: Buffer.alloc(0) };
  });
  const out = await fetchImageCopies(
    [
      att('slow.png', 'image/png', 1),
      att('boom.png', 'image/png', 1),
      att('moved.png', 'image/png', 1),
      att('err.png', 'image/png', 1),
    ],
    { download }
  );
  assert.deepEqual(out.files, []);
  assert.deepEqual(
    out.skipped.map((s) => [s.name, s.reason]),
    [
      ['slow.png', 'download timed out'],
      ['boom.png', 'download failed'],
      ['moved.png', 'download failed (HTTP 302)'],
      ['err.png', 'download failed (HTTP 500)'],
    ]
  );
});

test('an image over the size limit is not downloaded at all', async () => {
  const { download, calls } = fake(() => png());
  const big = IMAGE_COPY_LIMITS.maxFileBytes + 1;
  const out = await fetchImageCopies([att('huge.png', 'image/png', big)], { download });
  assert.equal(calls.length, 0);
  assert.equal(out.files.length, 0);
  assert.match(out.skipped[0].reason, /^too large/);
});

test('the download is capped at what is left of the budget, so an unknown size cannot add up', async () => {
  const seen = [];
  const { download } = fake((url, opts) => {
    seen.push(opts.maxBytes);
    return png(3 * 1024 * 1024);
  });
  // No declared sizes: each download may use only what the earlier ones left.
  await fetchImageCopies(
    [
      att('a.png', 'image/png', undefined),
      att('b.png', 'image/png', undefined),
      att('c.png', 'image/png', undefined),
    ],
    { download }
  );
  assert.deepEqual(seen, [8 * 1024 * 1024, 5 * 1024 * 1024, 2 * 1024 * 1024]);
});

test('a download that turns out larger than it said is dropped', async () => {
  const { download } = fake(() => png(2000));
  const out = await fetchImageCopies([att('liar.png', 'image/png', 10)], {
    download,
    limits: { maxFileBytes: 1000, maxTotalBytes: 1000 },
  });
  assert.equal(out.files.length, 0);
  assert.match(out.skipped[0].reason, /size limit/);
});

test('the size cap of the download itself ends as "too large"', async () => {
  const { download } = fake(() => {
    throw new Error('Response too large (over 8388608 bytes)');
  });
  const out = await fetchImageCopies([att('liar.png', 'image/png', undefined)], { download });
  assert.deepEqual(out.skipped, [{ name: 'liar.png', reason: 'too large' }]);
});

test('only images: video, audio and files are never fetched', async () => {
  const { download, calls } = fake(() => png());
  const out = await fetchImageCopies(
    [
      att('clip.mp4', 'video/mp4', 10),
      att('voice.ogg', 'audio/ogg', 10),
      att('doc.pdf', 'application/pdf', 10),
      att('notes.txt', null, 10),
    ],
    { download }
  );
  assert.equal(calls.length, 0);
  assert.deepEqual(out, { files: [], skipped: [] }, 'not images, so not even mentioned as skipped');
});

test('an image type Sylo cannot check (SVG, HEIC, AVIF, BMP) is skipped with a reason', async () => {
  const { download, calls } = fake(() => png());
  const out = await fetchImageCopies(
    [
      att('logo.svg', 'image/svg+xml', 10),
      att('photo.heic', 'image/heic', 10),
      att('a.avif', 'image/avif', 10),
      att('b.bmp', 'image/bmp', 10),
      att('x.png', 'image/png', 10),
    ],
    { download }
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(
    out.skipped.map((s) => s.name),
    ['logo.svg', 'photo.heic', 'a.avif', 'b.bmp']
  );
  assert.ok(out.skipped.every((s) => s.reason === 'not a supported image type'));
  assert.equal(out.files.length, 1);
});

test('without a declared type the extension decides', async () => {
  const { download } = fake(() => jpeg());
  const out = await fetchImageCopies([att('a.JPG', '', 10), att('b.svg', '', 10)], { download });
  assert.equal(out.files.length, 1);
  assert.equal(out.skipped[0].name, 'b.svg');
});

test('at most maxFiles images, and the total stays under the cap', async () => {
  const { download } = fake(() => png(100));
  const list = Array.from({ length: 6 }, (_, i) => att(`p${i}.png`, 'image/png', 100));
  const out = await fetchImageCopies(list, { download });
  assert.equal(out.files.length, IMAGE_COPY_LIMITS.maxFiles);
  assert.equal(out.skipped.length, 2);
  assert.match(out.skipped[0].reason, /only the first 4/);

  const out2 = await fetchImageCopies([att('a.png', 'image/png', 600), att('b.png', 'image/png', 600)], {
    download: fake(() => png(600)).download,
    limits: { maxTotalBytes: 1000 },
  });
  assert.equal(out2.files.length, 1);
  assert.match(out2.skipped[0].reason, /size limit/);
});

test('on Discord only its own image servers are fetched', async () => {
  const { download, calls } = fake(() => png());
  const out = await fetchImageCopies(
    [
      att('ok.png', 'image/png', 10, 'https://cdn.discordapp.com/attachments/1/2/ok.png?ex=1'),
      att('media.png', 'image/png', 10, 'https://media.discordapp.net/attachments/1/2/media.png'),
      att('evil.png', 'image/png', 10, 'https://evil.example/a.png'),
      att('lan.png', 'image/png', 10, 'https://127.0.0.1/a.png'),
      att('plain.png', 'image/png', 10, 'http://cdn.discordapp.com/a.png'),
      att('cred.png', 'image/png', 10, 'https://user:pw@cdn.discordapp.com/a.png'),
      att('port.png', 'image/png', 10, 'https://cdn.discordapp.com:8443/a.png'),
    ],
    { download, guildId: '900000000000000001' }
  );
  assert.equal(calls.length, 2);
  assert.deepEqual(
    out.skipped.map((s) => s.name),
    ['evil.png', 'lan.png', 'plain.png', 'cred.png', 'port.png']
  );
});

test("on Fluxer the attachment's own https link is used", async () => {
  const { download, calls } = fake(() => png());
  const out = await fetchImageCopies(
    [
      att('a.png', 'image/png', 10, 'https://fluxerusercontent.com/a.png'),
      att('b.png', 'image/png', 10, 'http://fluxerusercontent.com/b.png'),
    ],
    { download, guildId: 'fluxer:900000000000000001' }
  );
  assert.equal(calls.length, 1);
  assert.equal(out.files.length, 1);
  assert.equal(out.skipped[0].name, 'b.png');
});

test('no link, no download', async () => {
  const { download, calls } = fake(() => png());
  const out = await fetchImageCopies([{ name: 'a.png', contentType: 'image/png', size: 1 }], { download });
  assert.equal(calls.length, 0);
  assert.equal(out.skipped.length, 1);
});

test('budget: a server over its per-minute share gets "too many deletions at once"', async () => {
  const { download, calls } = fake(() => png());
  for (let i = 0; i < COPIES_PER_MINUTE; i += 1) {
    const out = await fetchImageCopies([att('a.png', 'image/png', 10)], { download, guildId: 'g1' });
    assert.equal(out.files.length, 1);
  }
  const over = await fetchImageCopies([att('a.png', 'image/png', 10)], { download, guildId: 'g1' });
  assert.deepEqual(over, { files: [], skipped: [{ name: 'a.png', reason: 'too many deletions at once' }] });
  assert.equal(calls.length, COPIES_PER_MINUTE);

  // Another server has its own share.
  const other = await fetchImageCopies([att('a.png', 'image/png', 10)], { download, guildId: 'g2' });
  assert.equal(other.files.length, 1);
});

test('budget: only a few downloads run at once for all servers', async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const started = [];
  const download = async (url) => {
    started.push(url);
    await gate;
    return png();
  };
  const runs = Array.from({ length: MAX_CONCURRENT_COPIES + 2 }, (_, i) =>
    fetchImageCopies([att(`m${i}.png`, 'image/png', 10)], { download, guildId: `g${i}` })
  );
  await new Promise((r) => setImmediate(r));
  assert.equal(started.length, MAX_CONCURRENT_COPIES);
  release();
  const outs = await Promise.all(runs);
  const busy = outs.filter((o) => o.skipped[0]?.reason === 'too many deletions at once');
  assert.equal(busy.length, 2);
  assert.equal(outs.filter((o) => o.files.length === 1).length, MAX_CONCURRENT_COPIES);
});
