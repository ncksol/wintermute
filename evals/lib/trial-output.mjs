import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { assertCleanBytes } from './security.mjs';
import { IMPORT_LIMITS } from './host-artifacts.mjs';

// Host-only reads of a trial's output, which the trial wrote and the host doesn't trust. This module is never mounted
// into the trial container and is not part of the trial identity (lib/identity.mjs), so hardening it leaves the
// container's own lib/security.mjs and lib/account.mjs, and with them the identity's driver digest, unchanged.

// A trial SQLite file's schema is trial code: a view, trigger or generated column runs SQL when the file is read, and
// trusted_schema off still lets a generated column call the innocuous built-ins (zeroblob, printf and the like). Its
// tables can also shadow the table-valued PRAGMA functions in a SELECT (a table named pragma_table_list), so metadata
// comes only from PRAGMA statements on names the host chooses. Read a file read-only, from plain tables (PRAGMA
// main.table_list: no views, virtual or shadow tables) whose columns are all ordinary (PRAGMA main.table_xinfo: no
// generated or hidden column), and only the named columns. Before any row is read, the reader counts at most one row
// past the row cap, then checks the number of values (rows times columns, which NULLs don't shrink) and the stored
// size of the columns read.
export const TRIAL_DB_ROW_LIMIT = 100000;
export const TRIAL_DB_CELL_LIMIT = 500000;
export const TRIAL_DB_BYTE_LIMIT = 64 * 1024 * 1024;
const quote = name => `"${String(name).replaceAll('"', '""')}"`;

function withTrialDb(file, read) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema = OFF');
    return read(db);
  } finally { db.close(); }
}
const plainTable = (db, name) => db.prepare(`PRAGMA main.table_list(${quote(name)})`).all().some(t => t.name === name && t.type === 'table');

// Which of these table names are plain tables in a trial database.
export function trialTables(file, names) {
  return withTrialDb(file, db => names.filter(name => plainTable(db, name)));
}

// The rows of one plain table: the named columns, or all of them. With `optional`, a named column the table lacks is
// left out of the rows instead of being an error. A table that is missing, not a plain table, has a generated or hidden
// column, or is over a cap is an error, never a partial read.
export function trialRows(file, table, { columns = null, optional = false, limit = TRIAL_DB_ROW_LIMIT, cells = TRIAL_DB_CELL_LIMIT,
  bytes = TRIAL_DB_BYTE_LIMIT } = {}) {
  return withTrialDb(file, db => {
    const what = `Trial database ${path.basename(file)}: ${table}`;
    if (!plainTable(db, table)) throw new Error(`${what} is not a plain table`);
    const info = db.prepare(`PRAGMA main.table_xinfo(${quote(table)})`).all();
    if (info.some(c => c.hidden !== 0)) throw new Error(`${what} has a generated or hidden column`);
    const names = info.map(c => c.name);
    const missing = (columns ?? []).filter(c => !names.includes(c));
    if (missing.length && !optional) throw new Error(`${what} has no column ${missing[0]}`);
    const selected = columns ? columns.filter(c => names.includes(c)) : names;
    if (!selected.length) throw new Error(`${what} has none of the columns read`);
    const from = quote(table);
    const { n } = db.prepare(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM ${from} LIMIT ${limit + 1})`).get();
    if (n > limit) throw new Error(`${what} has more than ${limit} rows`);
    if (n * selected.length > cells) throw new Error(`${what} has more than ${cells} values in the columns read`);
    // The table has at most `limit` rows now, so summing over it visits no more.
    const sizes = selected.map((c, i) => `COALESCE(SUM(octet_length(${quote(c)})), 0) AS b${i}`).join(', ');
    const measured = db.prepare(`SELECT ${sizes} FROM ${from}`).get();
    const stored = selected.reduce((sum, _, i) => sum + Number(measured[`b${i}`]), 0);
    if (stored > bytes) throw new Error(`${what} holds more than ${bytes} bytes in the columns read`);
    return db.prepare(`SELECT ${selected.map(quote).join(', ')} FROM ${from} LIMIT ${limit}`).all();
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
