// lib/ticketFiles.js: the image store on disk, in a temporary folder.
import './helpers/tmpDb.js';
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  rmSync,
  existsSync,
  readdirSync,
  writeFileSync,
  mkdirSync,
  utimesSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  putFile,
  readFile,
  deleteFiles,
  deleteGuildFiles,
  sweepOrphans,
  fileRoot,
  _setRootForTests,
} from '../src/lib/ticketFiles.js';

const G = '800000000000000001';
const F = 'fluxer:800000000000000002';
const id = (c) => c.repeat(32);
let root;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sylo-ticket-files-'));
  _setRootForTests(root);
});
afterEach(() => {
  _setRootForTests(null);
  rmSync(root, { recursive: true, force: true });
});

test('the default folder sits beside the database file, in ticket-files', () => {
  _setRootForTests(null);
  assert.match(fileRoot().replace(/\\/g, '/'), /\/ticket-files$/);
  assert.equal(
    fileRoot()
      .replace(/\\/g, '/')
      .replace(/\/ticket-files$/, ''),
    process.env.DATABASE_PATH.replace(/\\/g, '/').replace(/\/[^/]+$/, '')
  );
});

test('putFile writes under <root>/<guild slug>/<id>.<ext> and readFile gives the same bytes', async () => {
  const buf = Buffer.from([1, 2, 3, 4, 5]);
  await putFile(G, id('a'), buf, 'webp');
  assert.ok(existsSync(join(root, G, `${id('a')}.webp`)));
  assert.deepEqual(await readFile(G, id('a')), buf);
  // A Fluxer server key has a colon, which is not a safe path character: the folder uses a dash.
  await putFile(F, id('b'), buf, 'gif');
  assert.ok(existsSync(join(root, 'fluxer-800000000000000002', `${id('b')}.gif`)));
  assert.deepEqual(await readFile(F, id('b')), buf);
  assert.equal(await readFile(G, id('b')), null, 'another server cannot read it');
});

test('putFile is atomic: no temporary file is left behind, and an existing file is replaced whole', async () => {
  await putFile(G, id('a'), Buffer.from('one'), 'webp');
  await putFile(G, id('a'), Buffer.from('two!'), 'webp');
  assert.deepEqual(readdirSync(join(root, G)), [`${id('a')}.webp`]);
  assert.equal((await readFile(G, id('a'))).toString(), 'two!');
});

test('readFile is null for a missing file or a bad id, never an error', async () => {
  assert.equal(await readFile(G, id('c')), null);
  for (const bad of [
    '',
    'abc',
    '../../etc/passwd',
    'A'.repeat(32),
    `${'a'.repeat(31)}/`,
    5,
    null,
    undefined,
  ]) {
    assert.equal(await readFile(G, bad), null, String(bad));
  }
  for (const bad of ['', '..', '../x', 'a/b', '123abc', undefined, null, 'fluxer:../x']) {
    assert.equal(await readFile(bad, id('a')), null, String(bad));
  }
});

test('putFile refuses anything that could leave the folder or is not an image type', async () => {
  const buf = Buffer.from('x');
  await assert.rejects(() => putFile(G, '../evil', buf, 'webp'), /file id/);
  await assert.rejects(() => putFile(G, id('a') + '/', buf, 'webp'), /file id/);
  await assert.rejects(() => putFile(G, 'A'.repeat(32), buf, 'webp'), /file id/);
  await assert.rejects(() => putFile(G, id('a'), buf, 'html'), /extension/);
  await assert.rejects(() => putFile(G, id('a'), buf, '../x'), /extension/);
  await assert.rejects(() => putFile('..', id('a'), buf, 'webp'), /server key/);
  await assert.rejects(() => putFile('a/b', id('a'), buf, 'webp'), /server key/);
  await assert.rejects(() => putFile(G, id('a'), 'not a buffer', 'webp'), /buffer/i);
  assert.deepEqual(readdirSync(root), [], 'nothing was written');
});

test('deleteFiles removes the files of those ids (either type) and counts them', async () => {
  const buf = Buffer.from('x');
  await putFile(G, id('a'), buf, 'webp');
  await putFile(G, id('b'), buf, 'gif');
  await putFile(G, id('c'), buf, 'webp');
  assert.equal(await deleteFiles(G, [id('a'), id('b'), id('d'), 'bad/../id']), 2);
  assert.equal(await readFile(G, id('a')), null);
  assert.equal(await readFile(G, id('b')), null);
  assert.ok(await readFile(G, id('c')), 'the others stay');
  assert.equal(await deleteFiles(G, []), 0);
  assert.equal(await deleteFiles('not-a-key', [id('c')]), 0);
  assert.equal(await deleteFiles(F, [id('c')]), 0, 'another server cannot delete it');
  assert.ok(await readFile(G, id('c')));
});

test('deleteGuildFiles removes that server\u2019s folder and no other', async () => {
  const buf = Buffer.from('x');
  await putFile(G, id('a'), buf, 'webp');
  await putFile(G, id('b'), buf, 'webp');
  await putFile(F, id('c'), buf, 'webp');
  assert.equal(await deleteGuildFiles(G), 2);
  assert.equal(existsSync(join(root, G)), false);
  assert.ok(await readFile(F, id('c')));
  assert.equal(await deleteGuildFiles(G), 0, 'nothing left is not an error');
  assert.equal(await deleteGuildFiles('..'), 0);
  assert.equal(await deleteGuildFiles(''), 0);
  assert.ok(existsSync(root), 'the root itself is never removed');
});

test('sweepOrphans removes files nobody knows, but not young ones and not those on the list', async () => {
  const buf = Buffer.from('x');
  await putFile(G, id('a'), buf, 'webp'); // known
  await putFile(G, id('b'), buf, 'webp'); // unknown, old
  await putFile(F, id('c'), buf, 'gif'); // unknown, old
  await putFile(G, id('d'), buf, 'webp'); // unknown, but just written (an upload whose row is not there yet)
  const old = new Date(Date.now() - 2 * 3_600_000);
  for (const [g, name] of [
    [G, `${id('a')}.webp`],
    [G, `${id('b')}.webp`],
    ['fluxer-800000000000000002', `${id('c')}.gif`],
  ]) {
    utimesSync(join(root, g, name), old, old);
  }
  // Things that are not ours are left alone, whatever they are called.
  writeFileSync(join(root, G, 'notes.txt'), 'keep');
  mkdirSync(join(root, 'not-a-slug!'));
  writeFileSync(join(root, 'not-a-slug!', `${id('e')}.webp`), 'keep');

  const r = await sweepOrphans(new Set([id('a')]));
  assert.equal(r.removed, 2);
  assert.ok(await readFile(G, id('a')));
  assert.equal(await readFile(G, id('b')), null);
  assert.equal(await readFile(F, id('c')), null);
  assert.ok(await readFile(G, id('d')), 'young file kept');
  assert.ok(existsSync(join(root, G, 'notes.txt')));
  assert.ok(existsSync(join(root, 'not-a-slug!', `${id('e')}.webp`)));

  // An array works too, and minAgeMs 0 takes the young one as well.
  const r2 = await sweepOrphans([id('a')], { minAgeMs: 0 });
  assert.equal(r2.removed, 1);
  assert.equal(await readFile(G, id('d')), null);
});

test('sweepOrphans also clears stale temporary files from an interrupted upload', async () => {
  mkdirSync(join(root, G));
  const tmp = join(root, G, `.${id('a')}.webp.tmp-123`);
  writeFileSync(tmp, 'half');
  const old = new Date(Date.now() - 2 * 3_600_000);
  utimesSync(tmp, old, old);
  const r = await sweepOrphans([]);
  assert.equal(r.removed, 1);
  assert.equal(existsSync(tmp), false);
});

test('sweepOrphans on a folder that does not exist yet is fine', async () => {
  rmSync(root, { recursive: true, force: true });
  assert.deepEqual(await sweepOrphans([]), { removed: 0 });
});

test('sweepOrphans never follows a symbolic link, to a folder or to a file', async (t) => {
  const outside = mkdtempSync(join(tmpdir(), 'sylo-ticket-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const old = new Date(Date.now() - 3 * 3_600_000);
  // A file outside the store with a name the sweep would remove, reached through a linked server folder.
  const victim = join(outside, `${id('a')}.webp`);
  writeFileSync(victim, 'keep');
  utimesSync(victim, old, old);
  // And a linked file inside a real server folder.
  mkdirSync(join(root, F.replace(':', '-')));
  const victim2 = join(outside, 'target.webp');
  writeFileSync(victim2, 'keep too');
  utimesSync(victim2, old, old);
  try {
    symlinkSync(outside, join(root, G), 'dir');
    symlinkSync(victim2, join(root, F.replace(':', '-'), `${id('b')}.webp`), 'file');
  } catch (err) {
    t.skip(`cannot make symbolic links here: ${err.code}`);
    return;
  }
  const r = await sweepOrphans([], { minAgeMs: 0 });
  assert.equal(r.removed, 0);
  assert.ok(existsSync(victim), 'the file behind the linked folder is untouched');
  assert.ok(existsSync(victim2), 'the file behind the linked file is untouched');
});
