import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { assertCleanBytes } from './security.mjs';
import { IMPORT_LIMITS } from './host-artifacts.mjs';

// Host-only reads of a trial's output, which the trial wrote and the host doesn't trust. This module is never mounted
// into the trial container and is not part of the trial identity (lib/identity.mjs), so hardening it leaves the
// container's own lib/security.mjs and lib/account.mjs, and with them the identity's driver digest, unchanged.

// A trial SQLite file's schema is trial code: a view, trigger or generated column runs SQL when the file is read. Read
// it read-only, with functions in the schema untrusted, from plain tables only (no views or virtual tables), and at
// most this many rows of one table.
export const TRIAL_DB_ROW_LIMIT = 100000;
const quote = name => `"${String(name).replaceAll('"', '""')}"`;

function withTrialDb(file, read) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema = OFF');
    return read(db);
  } finally { db.close(); }
}
const capped = (rows, limit, what) => {
  if (rows.length > limit) throw new Error(`${what} has more than ${limit} rows`);
  return rows;
};
// SQLite stores a virtual table's schema text as `CREATE VIRTUAL TABLE ...`, whatever case or spacing created it.
const plainTables = (db, file) => capped(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND " +
  `sql NOT LIKE 'CREATE VIRTUAL TABLE %' LIMIT ${TRIAL_DB_ROW_LIMIT + 1}`).all(), TRIAL_DB_ROW_LIMIT,
`Trial database ${path.basename(file)}: its schema`).map(r => r.name);

// The names of the plain tables in a trial database.
export function trialTables(file) {
  return withTrialDb(file, db => plainTables(db, file));
}

// The rows of one plain table, all columns or the named ones. A table that is missing, not a plain table or over the
// row cap is an error, never a partial read.
export function trialRows(file, table, { columns = null, limit = TRIAL_DB_ROW_LIMIT } = {}) {
  return withTrialDb(file, db => {
    const what = `Trial database ${path.basename(file)}: ${table}`;
    if (!plainTables(db, file).includes(table)) throw new Error(`${what} is not a plain table`);
    const select = columns ? columns.map(quote).join(', ') : '*';
    return capped(db.prepare(`SELECT ${select} FROM ${quote(table)} LIMIT ${limit + 1}`).all(), limit, what);
  });
}

// How many sessions an account preflight left: the most of the database's rows, the session folders and the App's
// session_created frames. Null without a database.
export function trialSessionCount(dir, frames = []) {
  const file = path.join(dir, 'data.db');
  if (!fs.existsSync(file)) return null;
  const rows = trialRows(file, 'sessions', { columns: ['id'] }).length;
  const state = path.join(dir, 'session-state');
  const dirs = fs.existsSync(state) ? fs.readdirSync(state).length : 0;
  return Math.max(rows, dirs, frames.filter(m => m.type === 'session_created').length);
}

// The credential scan of an artifact tree (lib/security.mjs scanArtifacts), with each gzip file inflated only up to the
// host's import byte limit: a larger expansion is refused rather than allocated.
export function scanTrialArtifacts(dir, exact = [], limits = IMPORT_LIMITS) {
  const files = [];
  function walk(p) {
    const stat = fs.lstatSync(p);
    if (stat.isSymbolicLink()) throw new Error('Artifact link refused.');
    if (stat.isDirectory()) {
      for (const n of fs.readdirSync(p)) walk(path.join(p, n));
      return;
    }
    if (!stat.isFile()) throw new Error('Non-regular artifact refused.');
    const bytes = fs.readFileSync(p);
    assertCleanBytes(bytes, exact);
    if (p.endsWith('.gz')) assertCleanBytes(inflate(bytes, limits.bytes), exact);
    files.push(p);
  }
  walk(dir);
  return files;
}
function inflate(bytes, maxOutputLength) {
  try { return gunzipSync(bytes, { maxOutputLength }); }
  catch (error) {
    if (error.code === 'ERR_BUFFER_TOO_LARGE') throw new Error('Compressed artifact expands past the import limit; publication refused.');
    throw error;
  }
}
