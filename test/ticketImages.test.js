// Images in a web ticket: what a hostile or careless upload can and cannot do. Nothing is stored as it came in
// (a valid GIF excepted), the kind comes from the first bytes, the size from the header, and 8 MB + 1 is refused.
import './helpers/tmpDb.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import {
  ImageError,
  TICKET_IMAGE,
  acceptTicketImage,
  isMultipartRequest,
  processTicketImage,
} from '../src/lib/ticketImages.js';
import { sniffImage } from '../src/lib/collectibleImage.js';
import { imageDimensions } from '../src/lib/imageSize.js';
import { HTML, SVG, makePicture, pngClaiming, upload } from './helpers/collectibleFixtures.js';

/** The famous 1x1 GIF, with the logical screen size changed when asked. */
function makeGif(width = 1, height = 1) {
  const gif = Buffer.from(
    '47494638396101000100800000000000ffffff21f90401000000002c00000000010001000002024401003b',
    'hex'
  );
  gif.writeUInt16LE(width, 6);
  gif.writeUInt16LE(height, 8);
  return gif;
}

const refused = async (bytes, pattern, status) => {
  await assert.rejects(
    () => processTicketImage(bytes),
    (err) => {
      assert.ok(err instanceof ImageError, `an ImageError, not ${err}`);
      if (pattern) assert.match(err.message, pattern);
      if (status) assert.equal(err.status, status);
      return true;
    }
  );
};

async function requestOf(form, extra = {}) {
  const probe = new Response(form);
  const body = Buffer.from(await probe.arrayBuffer());
  const req = Readable.from([body]);
  req.headers = {
    'content-type': probe.headers.get('content-type'),
    'content-length': String(body.length),
    ...extra,
  };
  return req;
}

test('the limits are the plan’s: 8 MB, 2560 pixels, quality 85, GIF up to 4096', () => {
  assert.equal(TICKET_IMAGE.maxBytes, 8 * 1024 * 1024);
  assert.equal(TICKET_IMAGE.maxSide, 2560);
  assert.equal(TICKET_IMAGE.quality, 85);
  assert.equal(TICKET_IMAGE.maxGifSide, 4096);
});

test('PNG, JPEG and WebP are stored as a new WebP', async () => {
  for (const format of ['png', 'jpeg', 'webp']) {
    const out = await processTicketImage(await makePicture(64, 32, format));
    assert.equal(out.mime, 'image/webp');
    assert.equal(out.ext, 'webp');
    assert.equal(sniffImage(out.buf), 'webp', `${format} is re-encoded`);
    assert.deepEqual(imageDimensions(out.buf), { width: 64, height: 32 });
    assert.deepEqual([out.width, out.height], [64, 32]);
  }
});

test('a picture is kept up to 2560 pixels on its long side, never enlarged', async () => {
  const wide = await processTicketImage(await makePicture(4000, 3000, 'jpeg'));
  assert.deepEqual([wide.width, wide.height], [2560, 1920], 'a 12 megapixel photo is scaled down');
  assert.deepEqual(imageDimensions(wide.buf), { width: 2560, height: 1920 });
  const small = await processTicketImage(await makePicture(1200, 800));
  assert.deepEqual([small.width, small.height], [1200, 800], 'a 1200 pixel picture is not touched');
});

test('a ".png" that is really HTML, an SVG and other formats are refused, whatever they are called', async () => {
  const message = /PNG, JPEG, WebP or GIF/;
  await refused(HTML, message);
  await refused(SVG, message);
  await refused(Buffer.from('%PDF-1.7\n' + 'x'.repeat(100)), message);
  await refused(Buffer.from('BM' + 'x'.repeat(40)), message);
  await refused(Buffer.alloc(0), /Choose an image/);
  // by the wire: the name and the content type the browser sent change nothing
  const asPng = await requestOf(upload(HTML, { name: 'screenshot.png', type: 'image/png' }));
  await assert.rejects(
    () => acceptTicketImage(asPng, { owner: 'g' }),
    (err) => err instanceof ImageError && err.status === 400
  );
  const real = await makePicture(20, 20);
  const asText = await requestOf(upload(real, { name: 'notes.txt', type: 'text/plain' }));
  const out = await acceptTicketImage(asText, { owner: 'g' });
  assert.equal(out.mime, 'image/webp', 'a real picture is accepted whatever it is called');
});

test('a GIF header in front of a script is refused', async () => {
  await refused(Buffer.from('GIF89a<script>alert(1)</script>' + ' '.repeat(40)), /not a valid GIF/);
  await refused(Buffer.from('GIF89a' + 'x'.repeat(40)), /not a valid GIF/);
  await refused(Buffer.concat([Buffer.from('GIF89a'), HTML]), /not a valid GIF/);
  await refused(Buffer.from('GIF87b' + 'x'.repeat(40)), /PNG, JPEG, WebP or GIF/);
});

test('a valid GIF is stored as it came in, and what follows its trailer is cut off', async () => {
  const gif = makeGif();
  const plain = await processTicketImage(gif);
  assert.equal(plain.mime, 'image/gif');
  assert.equal(plain.ext, 'gif');
  assert.ok(plain.buf.equals(gif), 'a valid GIF is byte for byte what came in');
  assert.deepEqual([plain.width, plain.height], [1, 1]);

  const zip = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.from('ZIP-PAYLOAD-SECRET'), Buffer.alloc(32)]);
  const polyglot = await processTicketImage(Buffer.concat([gif, zip]));
  assert.ok(polyglot.buf.equals(gif), 'the zip behind the trailer is gone');
  assert.equal(polyglot.buf.includes(Buffer.from('PK\x03\x04')), false);
});

test('a GIF that is too large in pixels, or cut off, is refused', async () => {
  await processTicketImage(makeGif(4096, 4096));
  await refused(makeGif(4097, 10), /too large in pixels/);
  await refused(makeGif(10, 5000), /too large in pixels/);
  await refused(makeGif(65535, 65535), /too large in pixels/);
  const gif = makeGif();
  await refused(gif.subarray(0, gif.length - 1), /incomplete/);
});

test('a JPEG with a zip behind it is stored as a new WebP without the zip', async () => {
  const jpeg = await makePicture(48, 48, 'jpeg');
  const zip = Buffer.concat([
    Buffer.from('PK\x03\x04'),
    Buffer.from('polyglot-zip-contents.txt'),
    Buffer.from('ZIP-PAYLOAD-SECRET'),
    Buffer.from('PK\x05\x06'),
    Buffer.alloc(18),
  ]);
  const out = await processTicketImage(Buffer.concat([jpeg, zip]));
  assert.equal(sniffImage(out.buf), 'webp');
  assert.ok(!out.buf.equals(Buffer.concat([jpeg, zip])), 'the stored bytes are new');
  assert.equal(out.buf.includes(Buffer.from('PK\x03\x04')), false);
  assert.equal(out.buf.includes(Buffer.from('ZIP-PAYLOAD-SECRET')), false);
  assert.equal(out.buf.includes(Buffer.from('polyglot-zip-contents')), false);
});

/** A JPEG with an Exif segment that holds a GPS position (59 deg 54 min 0 s N). */
function jpegWithGps(jpeg) {
  const le16 = (n) => Buffer.from([n & 0xff, n >> 8]);
  const le32 = (n) => Buffer.from([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff]);
  const entry = (tag, type, count, value) => Buffer.concat([le16(tag), le16(type), le32(count), value]);
  const rationals = Buffer.concat([le32(59), le32(1), le32(54), le32(1), le32(0), le32(1)]);
  const ifd0 = Buffer.concat([le16(1), entry(0x8825, 4, 1, le32(26)), le32(0)]);
  const gps = Buffer.concat([
    le16(2),
    entry(1, 2, 2, Buffer.from('N\0\0\0')),
    entry(2, 5, 3, le32(26 + 2 + 24 + 4)),
    le32(0),
    rationals,
  ]);
  const tiff = Buffer.concat([Buffer.from('II*\0'), le32(8), ifd0, gps]);
  const body = Buffer.concat([Buffer.from('Exif\0\0'), tiff]);
  const segment = Buffer.concat([
    Buffer.from([0xff, 0xe1]),
    Buffer.from([(body.length + 2) >> 8, (body.length + 2) & 0xff]),
    body,
  ]);
  return { bytes: Buffer.concat([jpeg.subarray(0, 2), segment, jpeg.subarray(2)]), rationals };
}

test('EXIF with a GPS position is gone from what is stored', async () => {
  const { bytes, rationals } = jpegWithGps(await makePicture(48, 48, 'jpeg'));
  assert.ok(bytes.includes(Buffer.from('Exif')), 'the fixture has the Exif segment');
  assert.ok(bytes.includes(rationals), 'and the position');
  const out = await processTicketImage(bytes);
  assert.equal(sniffImage(out.buf), 'webp');
  assert.equal(out.buf.includes(Buffer.from('Exif')), false);
  assert.equal(out.buf.includes(Buffer.from('II*\0')), false);
  assert.equal(out.buf.includes(rationals), false, 'the GPS position is not in the new file');
  assert.equal(out.buf.includes(Buffer.from('EXIF')), false);
  assert.equal(out.buf.includes(Buffer.from('XMP')), false);
});

test('metadata chunks of a PNG are gone too', async () => {
  const picture = await makePicture(32, 32);
  const iend = picture.indexOf(Buffer.from('IEND')) - 4;
  const text = Buffer.concat([
    Buffer.from([0, 0, 0, 22]),
    Buffer.from('tEXtComment\0SECRET-METADATA'),
    Buffer.alloc(4),
  ]);
  const out = await processTicketImage(
    Buffer.concat([picture.subarray(0, iend), text, picture.subarray(iend), Buffer.from('APPENDED-PAYLOAD')])
  );
  assert.equal(out.buf.includes(Buffer.from('SECRET-METADATA')), false);
  assert.equal(out.buf.includes(Buffer.from('APPENDED-PAYLOAD')), false);
});

test('a decompression bomb is refused from its header, before anything is decoded', async () => {
  await refused(pngClaiming(30000, 30000), /too large in pixels/, 400);
  await refused(pngClaiming(8192, 8192), /too large in pixels/, 400);
  await refused(pngClaiming(5000, 4000), /too large in pixels/, 400); // 20 megapixels
  await refused(pngClaiming(100000, 1), /too large in pixels/, 400);
  await refused(pngClaiming(0, 0), /too large in pixels|not a valid image/, 400);
});

test('a truncated or damaged picture is refused or comes out as a valid WebP, never as the bytes it came in', async () => {
  for (const format of ['png', 'jpeg', 'webp']) {
    const whole = await makePicture(96, 96, format);
    for (const cut of [20, 40, Math.floor(whole.length / 2), whole.length - 8]) {
      const part = whole.subarray(0, cut);
      try {
        const out = await processTicketImage(part);
        assert.equal(sniffImage(out.buf), 'webp', `${format} cut at ${cut}`);
        assert.ok(!out.buf.equals(part));
      } catch (err) {
        assert.ok(err instanceof ImageError, `${format} cut at ${cut}: an ImageError, not ${err}`);
        assert.equal(err.status, 400);
      }
    }
  }
  // a PNG whose data is not zlib at all
  const png = await makePicture(32, 32);
  const damaged = Buffer.from(png);
  damaged.fill(0x41, 40, Math.min(damaged.length - 20, 80));
  await assert.rejects(() => processTicketImage(damaged), ImageError);
});

test('8 MB + 1 is refused with 413, 8 MB is not refused for its size', async () => {
  const header = pngClaiming(10, 10);
  const over = Buffer.concat([header, Buffer.alloc(TICKET_IMAGE.maxBytes + 1 - header.length)]);
  assert.equal(over.length, TICKET_IMAGE.maxBytes + 1);
  await refused(over, /larger than 8 MB/, 413);
  // exactly 8 MB gets past the size check (this one is then refused as a picture, not for its size)
  const exact = Buffer.concat([header, Buffer.alloc(TICKET_IMAGE.maxBytes - header.length)]);
  await assert.rejects(
    () => processTicketImage(exact),
    (err) => err instanceof ImageError && err.status !== 413
  );
});

test('an upload is read with its text fields, and the size is limited before the body is held', async () => {
  const picture = await makePicture(16, 16, 'jpeg');
  const form = upload(picture, { name: 'a.jpg', type: 'image/jpeg' });
  form.append('content', 'look at this');
  form.append('seenUpTo', '12');
  const out = await acceptTicketImage(await requestOf(form), { owner: 'g' });
  assert.equal(out.mime, 'image/webp');
  assert.deepEqual(out.fields, { content: 'look at this', seenUpTo: '12' });
  assert.equal(isMultipartRequest(await requestOf(form)), true);
  assert.equal(isMultipartRequest({ headers: { 'content-type': 'application/json' } }), false);
  assert.equal(isMultipartRequest({ headers: {} }), false);

  // a declared length far over the limit is refused without reading the body
  const big = await requestOf(upload(picture), { 'content-length': String(100 * 1024 * 1024) });
  await assert.rejects(
    () => acceptTicketImage(big),
    (err) => err instanceof ImageError && err.status === 413 && /8 MB/.test(err.message)
  );
  // a body that lies about its length is cut off at the limit
  const liar = await requestOf(upload(Buffer.concat([picture, Buffer.alloc(TICKET_IMAGE.maxBytes)])), {
    'content-length': '100',
  });
  await assert.rejects(
    () => acceptTicketImage(liar),
    (err) => err instanceof ImageError && err.status === 413
  );
  // a file just past 8 MB inside an envelope that fits is refused for the file's own size
  const just = await requestOf(upload(Buffer.concat([picture, Buffer.alloc(TICKET_IMAGE.maxBytes)])));
  await assert.rejects(
    () => acceptTicketImage(just),
    (err) => err instanceof ImageError && err.status === 413
  );
  // no file at all: the text alone is not an image upload
  const textOnly = new FormData();
  textOnly.append('content', 'hello');
  const textReq = await requestOf(textOnly);
  await assert.rejects(() => acceptTicketImage(textReq), /Choose an image/);
});

test('a form with many text fields keeps a bounded number of them, and never a file as a field', async () => {
  const form = upload(await makePicture(8, 8));
  for (let i = 0; i < 40; i++) form.append(`f${i}`, 'x');
  form.append('other', new Blob(['not text'], { type: 'text/plain' }), 'other.txt');
  form.append('__proto__', 'polluted');
  const out = await acceptTicketImage(await requestOf(form));
  assert.ok(Object.keys(out.fields).length <= 16);
  assert.equal('other' in out.fields, false);
  assert.equal(Object.hasOwn(out.fields, '__proto__'), false);
  assert.equal({}.polluted, undefined);
});
