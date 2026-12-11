// Images in a web ticket: what a hostile or careless upload can and cannot do. Nothing is stored as it came in
// (a valid GIF excepted), the kind comes from the first bytes, the size from the header, and 8 MB + 1 is refused.
import './helpers/tmpDb.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Readable } from 'node:stream';
import {
  ImageError,
  TICKET_IMAGE,
  UPLOAD_LIMITS,
  _uploadsInFlight,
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
    () => acceptTicketImage(asPng, { owner: 'g', user: 'u' }),
    (err) => err instanceof ImageError && err.status === 400
  );
  const real = await makePicture(20, 20);
  const asText = await requestOf(upload(real, { name: 'notes.txt', type: 'text/plain' }));
  const out = await acceptTicketImage(asText, { owner: 'g', user: 'u' });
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
  const out = await acceptTicketImage(await requestOf(form), { owner: 'g', user: 'u' });
  assert.equal(out.mime, 'image/webp');
  assert.deepEqual(out.fields, { content: 'look at this', seenUpTo: '12' });
  assert.equal(isMultipartRequest(await requestOf(form)), true);
  assert.equal(isMultipartRequest({ headers: { 'content-type': 'application/json' } }), false);
  assert.equal(isMultipartRequest({ headers: {} }), false);

  // a declared length far over the limit is refused without reading the body
  const big = await requestOf(upload(picture), { 'content-length': String(100 * 1024 * 1024) });
  await assert.rejects(
    () => acceptTicketImage(big, { user: 'u' }),
    (err) => err instanceof ImageError && err.status === 413 && /8 MB/.test(err.message)
  );
  // a body that lies about its length is cut off at the limit
  const liar = await requestOf(upload(Buffer.concat([picture, Buffer.alloc(TICKET_IMAGE.maxBytes)])), {
    'content-length': '100',
  });
  await assert.rejects(
    () => acceptTicketImage(liar, { user: 'u' }),
    (err) => err instanceof ImageError && err.status === 413
  );
  // a file just past 8 MB inside an envelope that fits is refused for the file's own size
  const just = await requestOf(upload(Buffer.concat([picture, Buffer.alloc(TICKET_IMAGE.maxBytes)])));
  await assert.rejects(
    () => acceptTicketImage(just, { user: 'u' }),
    (err) => err instanceof ImageError && err.status === 413
  );
  // no file at all: the text alone is not an image upload
  const textOnly = new FormData();
  textOnly.append('content', 'hello');
  const textReq = await requestOf(textOnly);
  await assert.rejects(() => acceptTicketImage(textReq, { user: 'u' }), /Choose an image/);
});

test('a form with many text fields keeps a bounded number of them, and never a file as a field', async () => {
  const form = upload(await makePicture(8, 8));
  for (let i = 0; i < 40; i++) form.append(`f${i}`, 'x');
  form.append('other', new Blob(['not text'], { type: 'text/plain' }), 'other.txt');
  form.append('__proto__', 'polluted');
  const out = await acceptTicketImage(await requestOf(form), { user: 'u' });
  assert.ok(Object.keys(out.fields).length <= 16);
  assert.equal('other' in out.fields, false);
  assert.equal(Object.hasOwn(out.fields, '__proto__'), false);
  assert.equal({}.polluted, undefined);
});

// --- GIF: only the picture is kept -----------------------------------------------------------------------------------

const le16 = (n) => Buffer.from([n & 0xff, n >> 8]);
const gifHead = (w = 1, h = 1) =>
  Buffer.concat([
    Buffer.from('GIF89a'),
    le16(w),
    le16(h),
    Buffer.from([0x80, 0, 0]),
    Buffer.from('000000ffffff', 'hex'),
  ]);
/** An image block that claims width x height pixels (the data is a stub: nothing here decodes it). */
const gifFrame = (w = 1, h = 1) =>
  Buffer.concat([
    Buffer.from([0x2c, 0, 0, 0, 0]),
    le16(w),
    le16(h),
    Buffer.from([0x00, 0x02, 0x02, 0x44, 0x01, 0x00]),
  ]);
/** An extension block: introducer, label, then the sub-blocks, then the terminator. */
const gifExt = (label, ...subs) =>
  Buffer.concat([
    Buffer.from([0x21, label]),
    ...subs.map((b) => Buffer.concat([Buffer.from([b.length]), b])),
    Buffer.from([0]),
  ]);
const graphicControl = Buffer.from([0x21, 0xf9, 0x04, 0x01, 0x0a, 0x00, 0x00, 0x00]);
const netscape = Buffer.concat([
  Buffer.from([0x21, 0xff, 0x0b]),
  Buffer.from('NETSCAPE2.0'),
  Buffer.from([0x03, 0x01, 0x00, 0x00, 0x00]),
]);
const TRAILER = Buffer.from([0x3b]);
const gifOf = (...parts) => Buffer.concat([...parts, TRAILER]);

test('a GIF loses every block that is not the picture: XMP with a GPS position, comments, plain text and unknown blocks', async () => {
  const xmp = gifExt(
    0xff,
    Buffer.from('XMP DataXMP'),
    Buffer.from(
      '<x:xmpmeta><exif:GPSLatitude>59,54.0N</exif:GPSLatitude><exif:GPSLongitude>10,45.0E</exif:GPSLongitude></x:xmpmeta>'
    )
  );
  const comment = gifExt(0xfe, Buffer.from('SECRET-COMMENT <script>alert(1)</script>'));
  const plainText = gifExt(0x01, Buffer.alloc(12, 1), Buffer.from('SECRET-PLAIN-TEXT'));
  const unknown = gifExt(0x99, Buffer.from('SECRET-UNKNOWN-BLOCK'));
  const icc = gifExt(0xff, Buffer.from('ICCRGBG1012'), Buffer.from('SECRET-PROFILE'));
  const dirty = gifOf(gifHead(), xmp, comment, netscape, plainText, graphicControl, unknown, icc, gifFrame());
  const clean = gifOf(gifHead(), netscape, graphicControl, gifFrame());
  assert.ok(dirty.includes(Buffer.from('GPSLatitude')), 'the fixture carries the position');
  const out = await processTicketImage(dirty);
  assert.equal(out.mime, 'image/gif');
  assert.ok(out.buf.equals(clean), 'what is left is the header, the loop and timing blocks and the frame');
  for (const word of ['GPSLatitude', 'GPSLongitude', 'XMP', 'SECRET', 'script', 'ICCRGB']) {
    assert.equal(out.buf.includes(Buffer.from(word)), false, word);
  }
  assert.equal(imageDimensions(out.buf) !== null, true, 'and it is still a GIF with a size');
  // a GIF made only of those blocks is byte for byte what came in
  const animated = gifOf(
    gifHead(),
    netscape,
    graphicControl,
    gifFrame(),
    graphicControl,
    gifFrame(),
    graphicControl,
    gifFrame()
  );
  assert.ok((await processTicketImage(animated)).buf.equals(animated));
});

test('a graphic control or loop block of the wrong shape is dropped, since it could carry anything', async () => {
  const fatGraphicControl = gifExt(0xf9, Buffer.from([1, 2, 3, 4]), Buffer.from('SECRET-IN-CONTROL'));
  const longGraphicControl = gifExt(0xf9, Buffer.from('SECRET-LONG-CONTROL'));
  const fatLoop = gifExt(
    0xff,
    Buffer.from('NETSCAPE2.0'),
    Buffer.from([1, 0, 0]),
    Buffer.from('SECRET-LOOP-TAIL')
  );
  const out = await processTicketImage(
    gifOf(gifHead(), fatGraphicControl, longGraphicControl, fatLoop, gifFrame())
  );
  assert.ok(out.buf.equals(gifOf(gifHead(), gifFrame())));
  assert.equal(out.buf.includes(Buffer.from('SECRET')), false);
});

test('a graphic control block with no picture to control is dropped: before plain text, and all but the last of a row', async () => {
  const plainText = gifExt(0x01, Buffer.alloc(12, 1), Buffer.from('SECRET-PLAIN-TEXT'));
  const other = Buffer.from([0x21, 0xf9, 0x04, 0x00, 0x32, 0x00, 0x00, 0x00]);
  // control, plain text, image: the control block went with the plain text
  const orphan = await processTicketImage(gifOf(gifHead(), graphicControl, plainText, gifFrame()));
  assert.ok(orphan.buf.equals(gifOf(gifHead(), gifFrame())));
  // a control block with nothing after it but the trailer
  assert.ok(
    (await processTicketImage(gifOf(gifHead(), gifFrame(), graphicControl))).buf.equals(
      gifOf(gifHead(), gifFrame())
    )
  );
  // two in a row: the last one is the one the picture gets, and there is never more than one in front of a picture
  const twice = await processTicketImage(gifOf(gifHead(), graphicControl, other, gifFrame()));
  assert.ok(twice.buf.equals(gifOf(gifHead(), other, gifFrame())));
  // a comment between the control block and the picture does not take it away
  const comment = gifExt(0xfe, Buffer.from('c'));
  const kept = await processTicketImage(gifOf(gifHead(), graphicControl, comment, gifFrame()));
  assert.ok(kept.buf.equals(gifOf(gifHead(), graphicControl, gifFrame())));
});

test('a GIF has at most 500 frames and 100 million pixels in all its frames', async () => {
  const frames = (n, w = 1, h = 1) =>
    gifOf(gifHead(Math.max(1, w), Math.max(1, h)), ...Array.from({ length: n }, () => gifFrame(w, h)));
  assert.equal(TICKET_IMAGE.maxGifFrames, 500);
  assert.equal(TICKET_IMAGE.maxGifPixels, 100_000_000);
  assert.equal((await processTicketImage(frames(500))).mime, 'image/gif');
  await refused(frames(501), /too many frames/);
  await refused(frames(100_000), /too many frames/);
  // 6 frames of 4096 x 4096 are 100.6 million pixels, 5 are 83.9 million
  assert.equal((await processTicketImage(frames(5, 4096, 4096))).mime, 'image/gif');
  await refused(frames(6, 4096, 4096), /too many pixels/);
  assert.equal((await processTicketImage(frames(400, 500, 500))).mime, 'image/gif');
  await refused(frames(450, 500, 500), /too many pixels/);
});

test('a GIF with a block that does not belong, or a cut-off block, is still refused', async () => {
  await refused(gifOf(gifHead(), Buffer.from([0x99, 0x01, 0x02]), gifFrame()), /not a valid GIF/);
  const whole = gifOf(gifHead(), netscape, graphicControl, gifFrame());
  await refused(whole.subarray(0, whole.length - 3), /not a valid GIF|incomplete/);
  await refused(
    gifOf(gifHead(), gifExt(0xfe, Buffer.from('x')).subarray(0, 4)),
    /not a valid GIF|incomplete/
  );
  await refused(gifHead(), /not a valid GIF|incomplete/); // no frame at all
});

// --- JPEG and WebP that claim too many pixels ---------------------------------------------------------------------------

/** A JPEG that is only a start-of-frame marker claiming width x height (nothing is decoded). */
function jpegClaiming(width, height) {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08]),
    Buffer.from([height >> 8, height & 0xff, width >> 8, width & 0xff]),
    Buffer.from([0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]),
    Buffer.alloc(20),
  ]);
}
/** A WebP whose VP8X chunk claims width x height. */
function webpClaiming(width, height) {
  const chunk = Buffer.alloc(18);
  chunk.write('VP8X', 0, 'ascii');
  chunk.writeUInt32LE(10, 4);
  chunk.writeUIntLE(width - 1, 12, 3);
  chunk.writeUIntLE(height - 1, 15, 3);
  const body = Buffer.concat([Buffer.from('WEBP'), chunk, Buffer.alloc(16)]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

test('a JPEG or a WebP that claims too many pixels is refused from its header, like a PNG', async () => {
  for (const [w, h] of [
    [30000, 30000],
    [9000, 100],
    [5000, 4000],
    [16_000, 1001],
  ]) {
    await refused(jpegClaiming(w, h), /too large in pixels/, 400);
    await refused(webpClaiming(w, h), /too large in pixels/, 400);
  }
  assert.deepEqual(imageDimensions(jpegClaiming(5000, 4000)), { width: 5000, height: 4000 });
  assert.deepEqual(imageDimensions(webpClaiming(5000, 4000)), { width: 5000, height: 4000 });
});

// --- uploads in flight -----------------------------------------------------------------------------------------------

/** A request whose body is sent when the test says so. */
async function slowRequest(bytes) {
  const probe = new Response(upload(bytes));
  const body = Buffer.from(await probe.arrayBuffer());
  const req = new PassThrough();
  req.headers = { 'content-type': probe.headers.get('content-type'), 'content-length': String(body.length) };
  return { req, send: () => req.end(body) };
}

test('at most 2 uploads run at once and 1 per person; the rest are told at once, before their body is read', async () => {
  assert.deepEqual([UPLOAD_LIMITS.maxConcurrent, UPLOAD_LIMITS.perUser], [2, 1]);
  const picture = await makePicture(16, 16);
  const a = await slowRequest(picture);
  const b = await slowRequest(picture);
  const pendingA = acceptTicketImage(a.req, { owner: 'g', user: 'ada' });
  const pendingB = acceptTicketImage(b.req, { owner: 'g', user: 'bea' });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(_uploadsInFlight(), { running: 2, users: ['ada', 'bea'] });

  // the same person again: 429; somebody else while two run: 503; neither has had a byte of its body read
  const again = await slowRequest(picture);
  await assert.rejects(
    () => acceptTicketImage(again.req, { owner: 'g', user: 'ada' }),
    (err) => err instanceof ImageError && err.status === 429 && /still uploading/.test(err.message)
  );
  const third = await slowRequest(picture);
  await assert.rejects(
    () => acceptTicketImage(third.req, { owner: 'g', user: 'cy' }),
    (err) => err instanceof ImageError && err.status === 503 && /busy/.test(err.message)
  );
  assert.equal(third.req.listenerCount('data'), 0, 'the body of a refused upload is never read');
  assert.deepEqual(_uploadsInFlight(), { running: 2, users: ['ada', 'bea'] });

  a.send();
  assert.equal((await pendingA).mime, 'image/webp');
  assert.deepEqual(_uploadsInFlight(), { running: 1, users: ['bea'] });
  // a place is free: the one that was refused can try again
  const retry = await slowRequest(picture);
  const pendingRetry = acceptTicketImage(retry.req, { owner: 'g', user: 'cy' });
  retry.send();
  assert.equal((await pendingRetry).mime, 'image/webp');
  b.send();
  await pendingB;
  assert.deepEqual(_uploadsInFlight(), { running: 0, users: [] }, 'every place was given back');
});

test('a refused or broken upload gives its place back, and the uploader is required', async () => {
  const html = await slowRequest(HTML);
  const pending = acceptTicketImage(html.req, { owner: 'g', user: 'ada' });
  html.send();
  await assert.rejects(pending, ImageError);
  assert.deepEqual(_uploadsInFlight(), { running: 0, users: [] });
  const noFile = new FormData();
  noFile.append('content', 'hi');
  const text = await slowRequest(Buffer.alloc(0));
  text.req.end();
  await assert.rejects(() => acceptTicketImage(text.req, { owner: 'g', user: 'ada' }), ImageError);
  assert.deepEqual(_uploadsInFlight(), { running: 0, users: [] });
  for (const user of [undefined, '', 5]) {
    await assert.rejects(() => acceptTicketImage(new PassThrough(), { owner: 'g', user }), TypeError);
  }
});

test('an upload whose body never arrives is cut off after a minute and gives its place back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stuck = await slowRequest(await makePicture(8, 8)); // never sent
  const pending = acceptTicketImage(stuck.req, { owner: 'g', user: 'slow' });
  const outcome = assert.rejects(pending, (err) => err instanceof ImageError && err.status === 408);
  await new Promise((r) => setImmediate(r));
  assert.equal(_uploadsInFlight().running, 1);
  t.mock.timers.tick(UPLOAD_LIMITS.timeoutMs); // the rate check (5 s) is the first to cut a body that sends nothing
  await outcome;
  t.mock.timers.tick(UPLOAD_LIMITS.dropAfterMs);
  assert.equal(stuck.req.destroyed, true, 'the connection is dropped');
  assert.deepEqual(_uploadsInFlight(), { running: 0, users: [] });
});

test('a sender that stalls loses its place after 10 seconds, and is answered before the connection is closed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const picture = await makePicture(8, 8);
  const stuck = await slowRequest(picture);
  stuck.req.headers['content-length'] = String(200 * 1024); // a body whose deadline (about 11 s) is later than the idle cut
  const pending = acceptTicketImage(stuck.req, { owner: 'g', user: 'slow' });
  const outcome = assert.rejects(
    pending,
    (err) => err instanceof ImageError && err.status === 408 && /stalled/.test(err.message)
  );
  await new Promise((r) => setImmediate(r));
  stuck.req.write(Buffer.alloc(20 * 1024)); // enough to be on pace, then nothing
  t.mock.timers.tick(UPLOAD_LIMITS.idleMs - 1);
  assert.equal(_uploadsInFlight().running, 1, 'not yet');
  t.mock.timers.tick(1);
  await outcome;
  assert.deepEqual(_uploadsInFlight(), { running: 0, users: [] }, 'the place is free long before a minute');
  assert.equal(stuck.req.destroyed, false, 'the answer has not left yet');
  assert.equal(stuck.req.isPaused(), true, 'and nothing more is read');
  t.mock.timers.tick(UPLOAD_LIMITS.dropAfterMs);
  assert.equal(stuck.req.destroyed, true, 'the connection is closed a moment after the answer');
});

test('data that keeps coming does not reset the idle timer forever: a trickle is cut off at 5 seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const trickle = await slowRequest(await makePicture(8, 8));
  trickle.req.headers['content-length'] = String(8 * 1024 * 1024); // claims a full-size picture
  const pending = acceptTicketImage(trickle.req, { owner: 'g', user: 'trickle' });
  const outcome = assert.rejects(
    pending,
    (err) => err instanceof ImageError && err.status === 408 && /too slow/.test(err.message)
  );
  await new Promise((r) => setImmediate(r));
  for (let second = 1; second < UPLOAD_LIMITS.rateCheckMs / 1000; second += 1) {
    trickle.req.write(Buffer.alloc(100)); // 100 bytes a second never stalls, and never gets there
    t.mock.timers.tick(1000);
    assert.equal(_uploadsInFlight().running, 1);
  }
  t.mock.timers.tick(1000);
  await outcome;
  assert.deepEqual(_uploadsInFlight(), { running: 0, users: [] });
});

test('a small declared length does not buy a minute: the deadline follows the declared size', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const drip = await slowRequest(await makePicture(8, 8));
  drip.req.headers['content-length'] = '1000'; // declares 1 KB, so about 7 seconds in all (5 s + the 64 KB floor at 32 KB/s)
  const pending = acceptTicketImage(drip.req, { owner: 'g', user: 'drip' });
  const outcome = assert.rejects(
    pending,
    (err) => err instanceof ImageError && err.status === 408 && /too slow/.test(err.message)
  );
  await new Promise((r) => setImmediate(r));
  drip.req.write(Buffer.alloc(84)); // enough in the first 5 seconds to pass the pace check (84 x 12 >= 1000)
  t.mock.timers.tick(UPLOAD_LIMITS.rateCheckMs);
  assert.equal(_uploadsInFlight().running, 1, 'it passed the pace check');
  drip.req.write(Buffer.alloc(1)); // and then a byte now and then, which never stalls
  t.mock.timers.tick(1999);
  assert.equal(_uploadsInFlight().running, 1, 'not before the deadline');
  t.mock.timers.tick(1);
  await outcome;
  assert.deepEqual(_uploadsInFlight(), { running: 0, users: [] }, 'free after about 7 seconds, not after 60');
});

test('a sender that is fast enough is not cut off at the rate check, and a small file needs little speed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const picture = await makePicture(16, 16);
  const quick = await slowRequest(picture); // a few hundred bytes, declared as such
  const pending = acceptTicketImage(quick.req, { owner: 'g', user: 'quick' });
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(UPLOAD_LIMITS.rateCheckMs - 1);
  quick.send();
  assert.equal((await pending).mime, 'image/webp');
  assert.deepEqual(_uploadsInFlight(), { running: 0, users: [] });
  // a big one on pace: 8 MB declared, 700 KB in the first 5 seconds is enough (8 MB / 60 s is 140 KB/s)
  const big = await slowRequest(picture);
  big.req.headers['content-length'] = String(8 * 1024 * 1024);
  const pendingBig = acceptTicketImage(big.req, { owner: 'g', user: 'big' });
  const rejected = assert.rejects(pendingBig, (err) => err instanceof ImageError);
  await new Promise((r) => setImmediate(r));
  big.req.write(Buffer.alloc(700 * 1024));
  t.mock.timers.tick(UPLOAD_LIMITS.rateCheckMs);
  assert.equal(_uploadsInFlight().running, 1, 'still running: it is on pace');
  big.req.destroy();
  await rejected;
});

test('beforeRead can refuse an upload once it has a place and before its body is read', async () => {
  const refusedUp = await slowRequest(await makePicture(8, 8));
  await assert.rejects(
    () =>
      acceptTicketImage(refusedUp.req, {
        owner: 'g',
        user: 'ada',
        beforeRead: () => {
          throw new ImageError('no more today', 429);
        },
      }),
    (err) => err instanceof ImageError && err.status === 429 && err.message === 'no more today'
  );
  assert.equal(refusedUp.req.listenerCount('data'), 0, 'no byte of the body was read');
  assert.deepEqual(_uploadsInFlight(), { running: 0, users: [] }, 'and the place was given back');
  // it is called exactly once per upload that has a place, and not for one refused at the gate
  let called = 0;
  const first = await slowRequest(await makePicture(8, 8));
  const second = await slowRequest(await makePicture(8, 8));
  const a = acceptTicketImage(first.req, { owner: 'g', user: 'bea', beforeRead: () => (called += 1) });
  await assert.rejects(
    () => acceptTicketImage(second.req, { owner: 'g', user: 'bea', beforeRead: () => (called += 1) }),
    (err) => err.status === 429
  );
  first.send();
  await a;
  assert.equal(called, 1);
});
