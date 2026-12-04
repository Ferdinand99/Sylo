// The images of web tickets, on disk.
//
//   <data folder>/ticket-files/<server slug>/<file id>.webp | .gif
//
// The data folder is the folder of DATABASE_PATH (in production the encrypted volume), whether the database
// itself is SQLite or Postgres. The metadata of a file (ticket, message, who, type, size) is a row in
// `ticket_files` (db/ticketWeb.js); this file only moves bytes. Nothing in here knows about tickets.
//
// Paths are never built from anything a person typed. The server slug comes from a platform server key (digits,
// optionally "fluxer:" in front, written with a dash) and the file name from a 32-character lowercase hex id
// that Sylo made itself; both are checked against those exact shapes before they get near a path, and a value of
// any other shape is refused (writes) or treated as "no such file" (reads and deletes).
//
// The image bytes are NOT part of the database backup. After a restore a row can point at a file that is gone;
// reading it then gives null and the page says "Image no longer available". The housekeeping below therefore
// removes files that have no row, but never a row because its file is missing: a volume that is not mounted for a
// moment must not wipe the metadata.
import { randomBytes } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { mkdir, readFile as fsRead, rename, rm, writeFile, readdir, lstat, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { config } from '../config.js';

const ID_RE = /^[0-9a-f]{32}$/;
const KEY_RE = /^(?:(fluxer):)?(\d{1,25})$/;
const SLUG_RE = /^(?:fluxer-)?\d{1,25}$/;
const EXTS = ['webp', 'gif'];
const FILE_RE = /^([0-9a-f]{32})\.(?:webp|gif)$/;
const TMP_RE = /^\.[0-9a-f]{32}\.(?:webp|gif)\.tmp-[0-9a-f]+$/;
/** A file younger than this is never swept as an orphan: its row may be one statement away. */
const DEFAULT_MIN_AGE_MS = 3_600_000;

let rootOverride = null;

/** Point the store at another folder (tests). `null` restores the default. */
export function _setRootForTests(dir) {
  rootOverride = dir ? resolve(dir) : null;
}

/** The folder all ticket images live under. */
export function fileRoot() {
  return rootOverride ?? join(dirname(resolve(process.cwd(), config.databasePath)), 'ticket-files');
}

/** "fluxer:123" is "fluxer-123", "123" stays; null for a key of any other shape. */
function slugOf(guildKey) {
  const m = typeof guildKey === 'string' ? KEY_RE.exec(guildKey) : null;
  return m ? (m[1] ? `fluxer-${m[2]}` : m[2]) : null;
}

const dirFor = (slug) => join(fileRoot(), slug);
const validId = (id) => typeof id === 'string' && ID_RE.test(id);

/**
 * Write an image atomically: to a temporary name in the same folder, then renamed over the final name, so a reader
 * never sees half a file and a crash leaves at most a dot-file the sweep removes.
 * @param {string} guildKey
 * @param {string} id  32 lowercase hex characters
 * @param {Buffer} buf
 * @param {'webp'|'gif'} ext
 */
export async function putFile(guildKey, id, buf, ext) {
  const slug = slugOf(guildKey);
  if (!slug) throw new TypeError('putFile: not a server key');
  if (!validId(id)) throw new TypeError('putFile: not a file id');
  if (!EXTS.includes(ext)) throw new TypeError('putFile: extension must be webp or gif');
  if (!Buffer.isBuffer(buf)) throw new TypeError('putFile: the bytes must be a buffer');
  const dir = dirFor(slug);
  await mkdir(dir, { recursive: true });
  const finalPath = join(dir, `${id}.${ext}`);
  const tmpPath = join(dir, `.${id}.${ext}.tmp-${randomBytes(6).toString('hex')}`);
  try {
    await writeFile(tmpPath, buf, { flag: 'wx' });
    await rename(tmpPath, finalPath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * The bytes of a file, or null when there is none (never written, deleted, lost in a restore) or the arguments are
 * not of the right shape.
 * @returns {Promise<Buffer|null>}
 */
export async function readFile(guildKey, id) {
  const slug = slugOf(guildKey);
  if (!slug || !validId(id)) return null;
  for (const ext of EXTS) {
    try {
      return await fsRead(join(dirFor(slug), `${id}.${ext}`));
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
    }
  }
  return null;
}

/**
 * Delete the files of some ids in one server.
 * @param {string} guildKey
 * @param {string[]} ids
 * @returns {Promise<number>} how many files were removed (ids with no file count for nothing)
 */
export async function deleteFiles(guildKey, ids) {
  const slug = slugOf(guildKey);
  if (!slug) return 0;
  let removed = 0;
  for (const id of ids ?? []) {
    if (!validId(id)) continue;
    for (const ext of EXTS) {
      try {
        await unlink(join(dirFor(slug), `${id}.${ext}`));
        removed += 1;
      } catch (err) {
        if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
      }
    }
  }
  return removed;
}

/**
 * Delete every file of one server (the server's data is purged). Only that server's own folder goes.
 * @returns {Promise<number>} how many files were in it
 */
export async function deleteGuildFiles(guildKey) {
  const slug = slugOf(guildKey);
  if (!slug) return 0;
  const dir = dirFor(slug);
  let names;
  try {
    names = await readdir(dir);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return 0;
    throw err;
  }
  await rm(dir, { recursive: true, force: true });
  return names.filter((n) => FILE_RE.test(n)).length;
}

/**
 * Remove the files no row knows about: the leftovers of a ticket that was deleted while the disk was away, a
 * database restored from before the upload, an upload that failed after its file was written. Also the temporary
 * files of an interrupted write.
 *
 * Only things that look like ours are touched (a slug folder, an `<id>.webp|gif` file, a `.<id>...tmp-` file), and
 * only when older than `minAgeMs`, so an upload in the middle of being stored is safe. Symbolic links, to a folder
 * or to a file, are skipped, never followed.
 * @param {Iterable<string>} knownIds  every file id that has a row
 * @param {{ minAgeMs?: number }} [opts]
 * @returns {Promise<{ removed: number }>}
 */
export async function sweepOrphans(knownIds, { minAgeMs = DEFAULT_MIN_AGE_MS } = {}) {
  const known = knownIds instanceof Set ? knownIds : new Set(knownIds);
  const cutoff = Date.now() - minAgeMs;
  let removed = 0;
  let slugs;
  try {
    slugs = await readdir(fileRoot());
  } catch (err) {
    if (err.code === 'ENOENT') return { removed };
    throw err;
  }
  for (const slug of slugs) {
    if (!SLUG_RE.test(slug)) continue;
    const dir = dirFor(slug);
    let names;
    try {
      // lstat, not stat: a symbolic link in here is never followed (it would lead the sweep out of the folder).
      if (!(await lstat(dir)).isDirectory()) continue;
      names = await readdir(dir);
    } catch {
      continue; // not a folder
    }
    for (const name of names) {
      const file = FILE_RE.exec(name);
      const orphan = file ? !known.has(file[1]) : TMP_RE.test(name);
      if (!orphan) continue;
      try {
        const info = await lstat(join(dir, name));
        if (!info.isFile() || info.mtimeMs > cutoff) continue;
        await unlink(join(dir, name));
        removed += 1;
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
    }
  }
  return { removed };
}

/**
 * Is the folder the images go in a place that survives replacing the container? Inside a container, a data folder on
 * the same device as its parent is part of the container's own disk, not a mounted volume: the images (which are not
 * in the database backup either) would be gone with the container. Outside a container nothing is said, since a
 * plain folder is how such an install works. Only a hint for the settings page; nothing depends on it.
 * @param {{ dataDir?: string, inContainer?: boolean, stat?: (p: string) => { dev: number } }} [opts]
 * @returns {string | null} a sentence for the person who runs Sylo, or null
 */
export function dataVolumeProblem({
  dataDir = dirname(fileRoot()),
  inContainer = existsSync('/.dockerenv') || existsSync('/run/.containerenv'),
  stat = statSync,
} = {}) {
  if (!inContainer) return null;
  const advice =
    'Mount the data folder as a volume (see the self-hosting guide), or the images are lost when the container is replaced.';
  try {
    if (stat(dataDir).dev === stat(dirname(dataDir)).dev) {
      return `Ticket images are stored in the data folder, which is not a mounted volume here. ${advice}`;
    }
  } catch {
    return `Ticket images are stored in the data folder, which Sylo cannot read right now. ${advice}`;
  }
  return null;
}
