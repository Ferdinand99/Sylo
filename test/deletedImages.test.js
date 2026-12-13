import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchImageCopies, IMAGE_COPY_LIMITS } from '../src/modules/lib/deletedImages.js';

const att = (name, contentType, size, url = `https://cdn.example/${name}`) => ({
  id: name,
  name,
  contentType,
  size,
  url,
});
const ok = (bytes = 10) => ({ ok: true, status: 200, body: Buffer.alloc(bytes, 1) });
const fake = (handler) => {
  const calls = [];
  const download = async (url, opts) => {
    calls.push({ url, opts });
    return handler(url, opts);
  };
  return { download, calls };
};

test('fetches an image and names the copy', async () => {
  const { download, calls } = fake(() => ok(50));
  const out = await fetchImageCopies([att('cat.png', 'image/png', 50)], { download });
  assert.equal(out.files.length, 1);
  assert.equal(out.files[0].name, 'deleted-1-cat.png');
  assert.equal(out.files[0].attachment.length, 50);
  assert.deepEqual(out.skipped, []);
  assert.equal(calls[0].opts.maxBytes, IMAGE_COPY_LIMITS.maxFileBytes);
  assert.equal(calls[0].opts.timeoutMs, IMAGE_COPY_LIMITS.timeoutMs);
});

test('a file that is gone (404) is reported, not thrown', async () => {
  const { download } = fake(() => ({ ok: false, status: 404, body: Buffer.alloc(0) }));
  const out = await fetchImageCopies([att('cat.png', 'image/png', 50)], { download });
  assert.deepEqual(out.files, []);
  assert.deepEqual(out.skipped, [{ name: 'cat.png', reason: 'no longer available (HTTP 404)' }]);
});

test('a failed or timed-out download is reported', async () => {
  const { download } = fake((url) => {
    if (url.includes('slow')) throw new Error('This operation was aborted due to timeout');
    if (url.includes('boom')) throw new Error('ECONNRESET');
    return { ok: false, status: 500, body: Buffer.alloc(0) };
  });
  const out = await fetchImageCopies(
    [att('slow.png', 'image/png', 1), att('boom.png', 'image/png', 1), att('err.png', 'image/png', 1)],
    { download }
  );
  assert.deepEqual(out.files, []);
  assert.deepEqual(
    out.skipped.map((s) => [s.name, s.reason]),
    [
      ['slow.png', 'download timed out'],
      ['boom.png', 'download failed'],
      ['err.png', 'download failed (HTTP 500)'],
    ]
  );
});

test('an image over the size limit is not downloaded at all', async () => {
  const { download, calls } = fake(() => ok());
  const big = IMAGE_COPY_LIMITS.maxFileBytes + 1;
  const out = await fetchImageCopies([att('huge.png', 'image/png', big)], { download });
  assert.equal(calls.length, 0);
  assert.equal(out.files.length, 0);
  assert.match(out.skipped[0].reason, /^too large/);
});

test('a download that turns out larger than it said is dropped', async () => {
  const { download } = fake(() => ok(2000));
  const out = await fetchImageCopies([att('liar.png', 'image/png', 10)], {
    download,
    limits: { maxFileBytes: 1000 },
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
  const { download, calls } = fake(() => ok());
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

test('an image type Sylo does not copy (SVG, HEIC) is skipped with a reason', async () => {
  const { download, calls } = fake(() => ok());
  const out = await fetchImageCopies(
    [
      att('logo.svg', 'image/svg+xml', 10),
      att('photo.heic', 'image/heic', 10),
      att('x.png', 'image/png', 10),
    ],
    { download }
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(
    out.skipped.map((s) => [s.name, s.reason]),
    [
      ['logo.svg', 'not a supported image type'],
      ['photo.heic', 'not a supported image type'],
    ]
  );
  assert.equal(out.files.length, 1);
});

test('without a declared type the extension decides', async () => {
  const { download } = fake(() => ok());
  const out = await fetchImageCopies([att('a.JPG', '', 10), att('b.svg', '', 10)], { download });
  assert.equal(out.files.length, 1);
  assert.equal(out.skipped[0].name, 'b.svg');
});

test('at most maxFiles images, and the total stays under the cap', async () => {
  const { download } = fake(() => ok(100));
  const list = Array.from({ length: 6 }, (_, i) => att(`p${i}.png`, 'image/png', 100));
  const out = await fetchImageCopies(list, { download });
  assert.equal(out.files.length, IMAGE_COPY_LIMITS.maxFiles);
  assert.equal(out.skipped.length, 2);
  assert.match(out.skipped[0].reason, /only the first 4/);

  const out2 = await fetchImageCopies([att('a.png', 'image/png', 600), att('b.png', 'image/png', 600)], {
    download: fake(() => ok(600)).download,
    limits: { maxTotalBytes: 1000 },
  });
  assert.equal(out2.files.length, 1);
  assert.match(out2.skipped[0].reason, /size limit/);
});

test('an unusual file name cannot become a path', async () => {
  const { download } = fake(() => ok());
  const out = await fetchImageCopies([att('../../etc/pass wd.png', 'image/png', 10)], { download });
  assert.equal(out.files[0].name, 'deleted-1-.._.._etc_pass wd.png');
  assert.ok(!out.files[0].name.includes('/'));
});

test('no link, no download', async () => {
  const { download, calls } = fake(() => ok());
  const out = await fetchImageCopies([{ name: 'a.png', contentType: 'image/png', size: 1 }], { download });
  assert.equal(calls.length, 0);
  assert.deepEqual(out.skipped, [{ name: 'a.png', reason: 'no download link' }]);
});
