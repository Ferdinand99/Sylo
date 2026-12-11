// Import this FIRST in a simulated-Discord test (test/sim.*.test.js). Those files run on whichever database the
// environment names: SQLite in the plain run, Postgres when DATABASE_URL is set (the "postgres" leg of CI runs the whole
// suite with it). It points the SQLite file at a throwaway path as tmpDb.js does, but keeps DATABASE_URL, and the
// shared login helpers (oauthApp.js, webApp.js) import tmpDb.js too, so the flag makes them keep it as well.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SYLO_TEST_KEEP_DATABASE_URL = '1';
process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'sylo-sim-')), 'test.db');
