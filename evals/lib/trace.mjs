import { family, vendor, tierOK, modelRules, modelPins, usesPinnedModels, claimsCheckers, tierDrift, PINNED_1_10 } from './policy.mjs';
export { family, vendor } from './policy.mjs';

// Runtime 1.0.106 names the model in session.start as selectedModel.
export function observedModel(events = []) {
  const calls = events.filter(e => e.type === 'session.usage_record').map(e => e.data?.usage ?? {});
  const source = calls.length ? calls : events.filter(e => e.type === 'session.start').map(e => e.data ?? {});
  const model = u => u.model ?? u.selectedModel;
  const models = [...new Set(source.map(model).filter(Boolean))].sort();
  const efforts = [...new Set(source.map(u => u.reasoningEffort).filter(Boolean))].sort();
  return { models, efforts, complete: source.length > 0 && source.every(u => model(u) && u.reasoningEffort) };
}

const sameTools = (a, b) => Array.isArray(a) && Array.isArray(b) &&
  a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i]);
const tools = s => s.events.filter(e => e.type === 'tool.execution_start');
const shaEqual = (a, b) => typeof a === 'string' && typeof b === 'string' &&
  a.length >= 7 && b.length >= 7 && (a.startsWith(b) || b.startsWith(a));
const normSha = v => typeof v === 'string' && /^[a-f0-9]{7,40}$/i.test(v.trim()) ? v.trim().toLowerCase() : null;
const nonEmpty = v => { const s = String(v ?? '').trim(); return s || null; };
const toList = v => Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? [v] : [];
const addSha = (list, sha) => {
  if (!sha) return;
  const i = list.findIndex(x => shaEqual(x, sha));
  if (i === -1) list.push(sha);
  else if (sha.length > list[i].length) list[i] = sha;
};

// Collapse multi-row own_units entries for the same unit label (case-insensitive) into one record with its latest
// branch, commit and outcome while retaining all recorded branches and commits for attribution.
export function collapseOwnUnits(rows = [], defaultModel) {
  const groups = new Map();
  rows.forEach((row, index) => {
    const unit = nonEmpty(row?.unit);
    if (!unit) return;
    const key = unit.toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ row, index });
  });
  const collapsed = [];
  for (const entries of groups.values()) {
    const times = entries.map(({ row }) => Date.parse(row.updated_at ?? row.created_at ?? ''));
    const ordered = times.every(Number.isFinite)
      ? [...entries].sort((a, b) => Date.parse(a.row.updated_at ?? a.row.created_at) - Date.parse(b.row.updated_at ?? b.row.created_at) || a.index - b.index)
      : entries;
    let unit = null, branch = null, commit = null, outcome = null, model = defaultModel;
    const branches = [], commits = [];
    for (const { row } of ordered) {
      unit = nonEmpty(row.unit) ?? unit;
      for (const extra of toList(row.branches)) { const eb = nonEmpty(extra); if (eb && !branches.includes(eb)) branches.push(eb); }
      const b = nonEmpty(row.branch ?? row.branch_name);
      if (b) { branch = b; if (!branches.includes(b)) branches.push(b); }
      for (const extra of toList(row.commits)) addSha(commits, normSha(extra));
      const c = normSha(row.last_commit ?? row.commit ?? row.commit_sha ?? row.head_commit ?? row.head ?? row.sha);
      if (c) { commit = c; addSha(commits, c); }
      const o = nonEmpty(row.outcome);
      if (o) outcome = o;
      if (row.model) model = row.model;
    }
    collapsed.push({ unit, branch, branches, commit, commits, outcome, model, own: true });
  }
  return collapsed;
}
export { shaEqual };

// Core's last substantive message that requests no tools; the wall-time metric ends here.
export function coreFinalMessage(events = []) {
  return events.filter(e => e.type === 'assistant.message' && !e.data?.toolRequests?.length &&
    /[\p{L}\p{N}]/u.test(e.data?.content ?? '')).at(-1);
}

// Core's completion report: its last substantive message that answers more than archive notices. After reporting, core
// restates the result as each "Session ... was archived." notice arrives; those restatements are housekeeping.
const ARCHIVE_NOTICE = /^Session ".*" was archived\.$/s;
export function coreCompletionReport(events = []) {
  let inputs = [], report;
  for (const e of events) {
    if (e.type === 'user.message') inputs.push(e);
    else if (e.type === 'assistant.message' && !e.data?.toolRequests?.length) {
      const housekeeping = inputs.length > 0 && inputs.every(m => ARCHIVE_NOTICE.test((m.data?.content ?? '').trim()));
      if (!housekeeping && /[\p{L}\p{N}]/u.test(e.data?.content ?? '')) report = e;
      inputs = [];
    }
  }
  return report;
}

// Reflog times are whole seconds (precisionMs 1000): an event in the landing's second may be on either side of the push,
// unless the shell call that pushed (landing.window) narrows it.
function landingTimes(landing) {
  const at = Date.parse(landing?.timestamp);
  let lo = at, hi = at + Math.max(1, landing?.precisionMs ?? 0);
  if (landing?.window) {
    const start = Math.max(lo, Date.parse(landing.window.start)), end = Math.min(hi, Date.parse(landing.window.end));
    if (end >= start) { lo = start; hi = Math.max(end, start + 1); }
  }
  const before = t => Date.parse(t) < lo, after = t => Date.parse(t) >= hi;
  return { before, after, ambiguous: t => !before(t) && !after(t) };
}

// The places a landing could fall among `items` ({ at, id, kind, log, pos, requires }): evidence that can bear on its
// grade, sent in the part of its reflog second that the push call doesn't order, at `at` milliseconds. Items of one log
// keep their logged order (`pos`), and an item comes only with the `requires` items its logs show came first, such as a
// report core logged before writing a note. Each place is a landingTimes that orders every item, named by its identity
// as a second argument, and leaves other times in that part of the second unordered. Null when a millisecond's items
// could split in more than MAX_ORDERS ways.
const MAX_ORDERS = 64;
function landingPlaces(times, items) {
  const known = new Set(items.map(i => i.id));
  const place = (at, first) => {
    const side = (ts, id) => times.before(ts) ? 'before' : times.after(ts) ? 'after' : !known.has(id) ? 'ambiguous'
      : Date.parse(ts) < at || Date.parse(ts) === at && first.has(id) ? 'before' : 'after';
    return { before: (ts, id) => side(ts, id) === 'before', after: (ts, id) => side(ts, id) === 'after',
      ambiguous: (ts, id) => side(ts, id) === 'ambiguous' };
  };
  const places = [];
  for (const at of [...new Set(items.map(i => i.at))].sort((a, b) => a - b)) {
    const tied = items.filter(i => i.at === at).sort((a, b) => a.pos - b.pos);
    const logs = new Map();
    for (const i of tied) logs.set(i.log, [...logs.get(i.log) ?? [], i]);
    if ([...logs.values()].reduce((n, log) => n * (log.length + 1), 1) > MAX_ORDERS) return null;
    let firsts = [[]];
    for (const log of logs.values()) firsts = firsts.flatMap(f => Array.from({ length: log.length + 1 }, (_, n) => [...f, ...log.slice(0, n)]));
    for (const first of firsts) {
      const ids = new Set(first.map(i => i.id));
      if (first.length < tied.length && first.every(i => i.requires.every(id => ids.has(id)))) places.push(place(at, ids));
    }
  }
  return [...places, place(Infinity, new Set())];
}

const hexWords = text => [...text.matchAll(/(?<![\w-])[0-9a-f]{7,40}(?![\w-])/gi)].map(m => m[0].toLowerCase());
// SQL statements without comments, split on semicolons outside single-quoted strings.
function statements(sql) {
  const out = [];
  let current = '', quoted = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (!quoted && sql.startsWith('--', i)) { const end = sql.indexOf('\n', i); i = end < 0 ? sql.length : end - 1; continue; }
    if (!quoted && sql.startsWith('/*', i)) { const end = sql.indexOf('*/', i + 2); i = end < 0 ? sql.length : end + 1; current += ' '; continue; }
    if (ch === "'") quoted = !quoted;
    if (ch === ';' && !quoted) { out.push(current); current = ''; } else current += ch;
  }
  return [...out, current];
}
const NOTE_TABLES = ['child_notes', 'own_units'];
// SQL tokens: string values, identifiers (bare or quoted, in lower case; a bare one is also a keyword), numbers and
// operators. Null when a string or a quoted identifier isn't closed.
const TOKEN = /\s+|'((?:[^']|'')*)'|"((?:[^"]|"")*)"|`((?:[^`]|``)*)`|\[([^\]]*)\]|([A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*)|(\d+(?:\.\d+)?)|(\|\||[<>!=]=|<>|\S)/y;
function tokenize(sql) {
  const out = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < sql.length) {
    const m = TOKEN.exec(sql);
    if (!m) return null;
    if (m[1] != null) out.push({ str: m[1].replace(/''/g, "'") });
    else if (m[2] != null) out.push({ id: m[2].replace(/""/g, '"').toLowerCase(), quoted: true });
    else if (m[3] != null) out.push({ id: m[3].replace(/``/g, '`').toLowerCase(), quoted: true });
    else if (m[4] != null) out.push({ id: m[4].toLowerCase(), quoted: true });
    else if (m[5]) out.push({ id: m[5].toLowerCase(), word: m[5].toUpperCase() });
    else if (m[6]) out.push({ num: m[6] });
    else if (m[7]) { if ('\'"`['.includes(m[7])) return null; out.push({ op: m[7] }); }
  }
  return out;
}
const kw = (t, ...words) => words.includes(t?.word);
// The position of a statement's main verb: its first word, or after a WITH clause the first verb outside brackets.
function verbAt(ts) {
  if (!kw(ts[0], 'WITH')) return ts.length ? 0 : -1;
  for (let i = 1, depth = 0; i < ts.length; i++) {
    if (ts[i].op === '(') depth++;
    else if (ts[i].op === ')') depth--;
    else if (!depth && kw(ts[i], 'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'VALUES')) return i;
  }
  return -1;
}
// The first position from `i` where a token outside brackets passes `stop`, or the end.
function until(ts, i, stop) {
  for (let depth = 0; i < ts.length; i++) {
    if (!depth && stop(ts[i])) break;
    if (ts[i].op === '(') depth++;
    else if (ts[i].op === ')') depth--;
  }
  return i;
}
// The items separated by commas outside brackets from `i` up to the first such token that passes `stop`, and its position.
function split(ts, i, stop) {
  const items = [];
  for (;;) {
    const end = until(ts, i, t => t.op === ',' || stop(t));
    items.push(ts.slice(i, end));
    if (ts[end]?.op !== ',') return { items, end };
    i = end + 1;
  }
}
// The table a qualified name at `i` names: 'child_notes' or 'own_units' in the main schema, null for another table, or
// undefined when it can't tell (another schema, or no name); and the position after it.
function tableAt(ts, i) {
  if (!ts[i]?.id) return { table: undefined, next: i };
  let schema = null, name = ts[i].id, next = i + 1;
  if (ts[next]?.op === '.') {
    if (!ts[next + 1]?.id) return { table: undefined, next };
    [schema, name, next] = [name, ts[next + 1].id, next + 2];
  }
  return { table: !NOTE_TABLES.includes(name) ? null : schema === null || schema === 'main' ? name : undefined, next };
}
// The table an INSERT, REPLACE, UPDATE or DELETE at `v` names (see tableAt), and the position after it.
function targetAt(ts, v) {
  let i = v + 1;
  if (kw(ts[v], 'DELETE')) { if (!kw(ts[i++], 'FROM')) return { table: undefined, next: i }; }
  else {
    if (kw(ts[i], 'OR')) i += 2;
    if (!kw(ts[v], 'UPDATE') && !kw(ts[i++], 'INTO')) return { table: undefined, next: i };
  }
  return tableAt(ts, i);
}
// The statement's string values, with SQLite's doubled quotes undone.
function literals(statement) {
  const out = [];
  let current = null;
  for (let i = 0; i < statement.length; i++) {
    const ch = statement[i];
    if (current === null) { if (ch === "'") current = ''; continue; }
    if (ch === "'" && statement[i + 1] === "'") { current += "'"; i++; continue; }
    if (ch === "'") { out.push(current); current = null; continue; }
    current += ch;
  }
  return out;
}
// Column = value terms joined by AND from `i` to `end`: the key they pin, or null. A column may be qualified by one of
// `names`.
function keyOf(ts, i, end, names) {
  const key = new Map();
  const column = j => !ts[j]?.id || ts[j].quoted || VALUE_WORDS.includes(ts[j].word) ? null : ts[j + 1]?.op !== '.' ? [ts[j].id, j + 1]
    : names.includes(ts[j].id) && ts[j + 2]?.id && !ts[j + 2].quoted ? [ts[j + 2].id, j + 3] : null;
  const value = j => ts[j]?.str != null ? [`'${ts[j].str}`, j + 1] : ts[j]?.num != null ? [`#${ts[j].num}`, j + 1] : null;
  const equals = j => ['=', '=='].includes(ts[j]?.op);
  for (;;) {
    let c = column(i), v, j;
    if (c && equals(c[1]) && (v = value(c[1] + 1))) j = v[1];
    else if ((v = value(i)) && equals(v[1]) && (c = column(v[1] + 1))) j = c[1];
    else return null;
    if (key.has(c[0]) && key.get(c[0]) !== v[0]) return null;
    key.set(c[0], v[0]);
    if (j === end) return key;
    if (!kw(ts[j], 'AND')) return null;
    i = j + 1;
  }
}
// Bare names SQLite reads as values rather than columns.
const VALUE_WORDS = ['CURRENT_DATE', 'CURRENT_TIME', 'CURRENT_TIMESTAMP', 'TRUE', 'FALSE', 'NULL'];
// A plain read of a notes table: SELECT * or a list of bare column names, with no aliases, from that table alone,
// filtered only by column = value terms and perhaps ordered, so that it prints every row its key picks and only stored
// values. Its table, its columns (null for *) and its key.
function readOf(ts) {
  if (!ts || !kw(ts[0], 'SELECT')) return null;
  let columns = null, i = 2;
  if (ts[1]?.op !== '*') {
    columns = [];
    for (i = 1; ; i += 2) {
      if (!ts[i]?.word || VALUE_WORDS.includes(ts[i].word) || kw(ts[i], 'FROM', 'DISTINCT', 'ALL')) return null;
      columns.push(ts[i].id);
      if (ts[i + 1]?.op !== ',') { i++; break; }
    }
  }
  if (!kw(ts[i], 'FROM')) return null;
  const { table, next } = tableAt(ts, i + 1);
  if (!table) return null;
  i = next;
  const order = until(ts, i, t => kw(t, 'ORDER'));
  const key = kw(ts[i], 'WHERE') ? keyOf(ts, i + 1, order, [table]) : i === order ? new Map() : null;
  // A LIMIT, OFFSET or compound could leave out rows the key picks, or print others.
  if (!key || order < ts.length && (!kw(ts[order + 1], 'BY') ||
    ts.slice(order + 2).some(t => kw(t, 'LIMIT', 'OFFSET', 'UNION', 'INTERSECT', 'EXCEPT')))) return null;
  return { table, columns, key };
}
// What a selected UPDATE or INSERT of a notes table assigns, to tie it to a later read: an UPDATE's columns, each set to
// a new value ('whole'), appended to as `col = col || …` ('append') or neither (null), and its key; or an INSERT's
// columns and its plain values. Null for any other form: REPLACE, an OR clause, an upsert or RETURNING, or a column
// named twice.
function writeOf(ts, v, table, next) {
  if (kw(ts[v], 'REPLACE') || kw(ts[v + 1], 'OR') || ts.some(t => kw(t, 'CONFLICT', 'RETURNING'))) return null;
  if (kw(ts[v], 'UPDATE')) {
    let i = next;
    if (!kw(ts[i++], 'SET')) return null;
    const assign = new Map();
    for (;;) {
      const column = ts[i];
      if (!column?.id || column.quoted || ts[i + 1]?.op !== '=' || assign.has(column.id)) return null;
      const end = until(ts, i + 2, t => t.op === ',' || kw(t, 'WHERE', 'FROM', 'RETURNING', 'ORDER', 'LIMIT'));
      const expr = ts.slice(i + 2, end);
      const uses = expr.flatMap((t, k) => t.id === column.id ? [k] : []);
      const lead = expr[0]?.id === column.id && expr[1]?.op === '||' ? 0
        : expr[0]?.id === table && expr[1]?.op === '.' && expr[2]?.id === column.id && expr[3]?.op === '||' ? 2 : -1;
      assign.set(column.id, !uses.length ? 'whole' : uses.length === 1 && uses[0] === lead ? 'append' : null);
      i = end;
      if (ts[i]?.op !== ',') break;
      i++;
    }
    const key = kw(ts[i], 'WHERE') ? keyOf(ts, i + 1, ts.length, [table]) : i === ts.length ? new Map() : null;
    return key && ![...assign.keys()].some(c => key.has(c)) ? { kind: 'update', assign, key } : null;
  }
  let i = next;
  if (ts[i]?.op !== '(') return null;
  const { items: names, end: close } = split(ts, i + 1, t => t.op === ')');
  if (ts[close]?.op !== ')' || names.some(n => n.length !== 1 || !n[0].id || n[0].quoted)) return null;
  const columns = names.map(n => n[0].id);
  if (new Set(columns).size !== columns.length) return null;
  i = close + 1;
  let items;
  if (kw(ts[i], 'VALUES') && ts[i + 1]?.op === '(') {
    const tuple = split(ts, i + 2, t => t.op === ')');
    if (ts[tuple.end]?.op !== ')' || tuple.end + 1 !== ts.length) return null;
    items = tuple.items;
  } else if (kw(ts[i], 'SELECT')) {
    const list = split(ts, kw(ts[i + 1], 'DISTINCT', 'ALL') ? i + 2 : i + 1, t => kw(t, 'FROM'));
    // A compound SELECT can write other values.
    if (ts.slice(list.end).some(t => kw(t, 'UNION', 'INTERSECT', 'EXCEPT'))) return null;
    items = list.items;
  } else return null;
  if (items.length !== columns.length) return null;
  const plain = new Map();
  items.forEach((item, k) => {
    if (item.length === 1 && item[0].str != null) plain.set(columns[k], `'${item[0].str}`);
    else if (item.length === 1 && item[0].num != null) plain.set(columns[k], `#${item[0].num}`);
  });
  return { kind: 'insert', assign: new Map(columns.map(c => [c, 'whole'])), plain };
}
// The longest query or output the grader reads; past it a statement is unreadable.
const MAX_TEXT = 4_000_000;
// What the sql tool printed for each of a call's statements: whether it ran (null when the trace can't tell) and its
// output, read only for a successful call of one statement. A failed call may have run any of its statements.
function sqlOutputs(texts, done) {
  const ok = done?.data?.success === true, content = done?.data?.result?.content;
  const body = ok && texts.length === 1 && typeof content === 'string' && content.length <= MAX_TEXT ? content : null;
  return texts.map(() => ({ ran: ok || null, body }));
}
// The rows a SELECT printed: its headings and each row's values. Null unless the output parses one way only: a value
// holding a pipe or a line break, or a row count that doesn't match, makes it ambiguous.
function printedRows(body) {
  if (body?.trim() === 'Query returned 0 rows.') return { columns: [], rows: [] };
  const lines = body?.split('\n') ?? [];
  const count = /^(\d+) row\(s\) returned:$/.exec(lines[0] ?? '')?.[1];
  if (count == null || lines[1]?.trim() !== '') return null;
  const cells = (line, n) => {
    if (!line || line.length < 4 || !line.startsWith('| ') || !line.endsWith(' |')) return null;
    const inner = line.slice(2, -2);
    return n == null || (inner.match(/\|/g)?.length ?? 0) === n - 1 ? inner.split(' | ') : null;
  };
  const columns = cells(lines[2]);
  if (!columns || cells(lines[3], columns.length)?.every(c => /^-+$/.test(c)) !== true) return null;
  const rows = lines.slice(4, 4 + Number(count)).map(l => cells(l, columns.length));
  if (rows.length !== Number(count) || rows.some(r => r?.length !== columns.length) || lines.slice(4 + Number(count)).some(l => l.trim())) return null;
  return { columns: columns.map(c => c.toLowerCase()), rows };
}
// Adds to `out` the commit-like words of `text` that start at or after `from`.
function addWords(out, text, from) {
  for (const m of text.matchAll(/(?<![\w-])[0-9a-f]{7,40}(?![\w-])/gi)) if (m.index >= from) out.push(m[0].toLowerCase());
}
// Names that can make a table name or a row mean something else, or undo or replace a write: temporary and attached
// schemas, triggers, views, rollbacks, foreign keys and conflict clauses.
const VETO = ['temp', 'temporary', 'attach', 'trigger', 'view', 'rollback', 'savepoint', 'references', 'foreign', 'foreign_keys',
  'conflict', 'replace'];
// One statement of a call, with what it writes or reads and its effect. `count` is the rows a write changed, when
// printed.
function statementOf(text, { ran, body }) {
  const ts = text.length <= MAX_TEXT ? tokenize(text) : null;
  // Unreadable or too long to read: it may write or name any table, so it is a possible note.
  if (!ts) return { ran, dml: true, table: undefined, selects: true, kind: 'unresolved', count: null, veto: true, strings: [], mentions: new Set(NOTE_TABLES) };
  const v = verbAt(ts), head = ts[v]?.word;
  const st = { verb: head, ran, strings: literals(text).map(l => l.toLowerCase()), dml: ['INSERT', 'UPDATE', 'REPLACE', 'DELETE'].includes(head),
    veto: ts.some(t => VETO.includes(t.id)) };
  const printed = /^(\d+) row\(s\) (?:inserted|updated|deleted)\b|^Query executed successfully\. Rows affected: (\d+)\./.exec(body ?? '');
  st.count = st.dml && printed ? Number(printed[1] ?? printed[2]) : null;
  if (st.dml) {
    const { table, next } = targetAt(ts, v);
    const end = kw(ts[v], 'UPDATE') ? until(ts, next, t => kw(t, 'WHERE')) : ts.length;
    st.table = table;
    st.selects = ts.slice(next, end).some(t => kw(t, 'FROM'));
    if (head !== 'DELETE' && table && st.selects) {
      st.write = writeOf(ts, v, table, next);
      Object.assign(st, { named: [], shown: new Set(), before: new Map(), prior: [] });
    }
  } else {
    st.mentions = new Set(NOTE_TABLES.filter(t => ts.some(x => x.id === t)));
    if (head === 'SELECT' && v === 0 && ran === true) {
      st.read = readOf(ts);
      const rows = st.read && printedRows(body);
      // The headings must be the columns the read names.
      const named = st.read?.columns;
      st.rows = rows && (!named || named.length === rows.columns.length && named.every((c, k) => c === rows.columns[k])) ? rows : null;
    }
  }
  st.kind = !st.dml || head === 'DELETE' ? null : st.table ? 'note' : st.table === null ? 'other' : 'unresolved';
  return st;
}
// Core's sql calls, each statement read once for each grading. A selected note (an INSERT or UPDATE of a notes table
// that takes values from stored data) names what a later read of the rows it wrote shows. The read ties to it when each
// is the only statement of a call that ran alone, nothing that could change that table ran between them, the note
// changed one row, the read's key picks that row alone and it shows a column the note assigned. An appended value
// counts only past what such a read of that row showed just before the note. No note is tied when any call names a
// temporary or attached schema, a trigger, a view, a rollback, a foreign key or a conflict clause (see VETO).
const noteLogs = new WeakMap();
function noteLog(root) {
  if (!root) return { calls: [] };
  if (noteLogs.has(root)) return noteLogs.get(root);
  const events = root.events ?? [];
  const position = new Map(events.map((e, i) => [e, i]));
  const ends = new Map(events.filter(e => e.type === 'tool.execution_complete').map(e => [e.data?.toolCallId, e]));
  const calls = tools(root).filter(e => e.data?.toolName === 'sql' && typeof e.data.arguments?.query === 'string').map(start => {
    const done = ends.get(start.data.toolCallId), query = start.data.arguments.query;
    const texts = query.length > MAX_TEXT ? [query] : statements(query).filter(s => s.trim());
    const outputs = sqlOutputs(texts, done);
    return { start, done, ok: done?.data?.success === true, started: position.get(start), ended: done ? position.get(done) : Infinity,
      statements: texts.map((text, k) => statementOf(text, outputs[k])) };
  });
  const log = { calls };
  noteLogs.set(root, log);
  if (calls.some(c => c.statements.some(st => st.veto))) return log;
  let latest = -Infinity;
  calls.forEach((c, k) => { c.alone = c.started >= latest && !(calls[k + 1]?.started < c.ended); latest = Math.max(latest, c.ended); });
  const column = (read, columns, name) => (read.columns ?? columns).indexOf(name);
  const sameKey = (a, b) => a.size === b.size && [...a].every(([c, v]) => b.get(c) === v);
  const tie = (w, r) => {
    const { write } = w ?? {};
    if (!write || r.rows.rows.length !== w.count) return;
    if (write.kind === 'update' ? !sameKey(r.read.key, write.key) : ![...r.read.key].every(([c, v]) => write.plain.get(c) === v)) return;
    for (const [name, mode] of write.assign) {
      const at = column(r.read, r.rows.columns, name);
      if (!mode || at < 0) continue;
      if (mode === 'whole') { for (const row of r.rows.rows) addWords(w.named, row[at], 0); w.shown.add(name); continue; }
      if (!w.before.has(name)) {
        const p = w.prior.findLast(p => sameKey(p.read.key, write.key) && p.rows.rows.length === 1 && column(p.read, p.rows.columns, name) >= 0);
        w.before.set(name, p ? p.rows.rows[0][column(p.read, p.rows.columns, name)] : null);
      }
      const old = w.before.get(name), now = r.rows.rows[0][at];
      if (old != null && now.startsWith(old)) { addWords(w.named, now, old.length); w.shown.add(name); }
    }
  };
  // A statement that could change a notes table: a write or delete of it or of a table it can't tell, or another
  // statement naming it. One that changed no rows did nothing.
  const changes = (st, table) => st.count !== 0 &&
    (st.dml ? st.table === table || st.table === undefined : st.verb !== 'SELECT' && st.mentions.has(table));
  const state = Object.fromEntries(NOTE_TABLES.map(t => [t, { write: null, reads: [] }]));
  for (const c of calls) for (const st of c.statements) {
    const single = c.alone && c.statements.length === 1;
    for (const table of NOTE_TABLES) {
      const s = state[table];
      if (st.read?.table === table && st.rows && single) { tie(s.write, st); s.reads.push(st); }
      if (!changes(st, table)) continue;
      // One row each way: a note that changes several rows can't be matched row by row.
      const tied = st.write && st.table === table && c.ok && single && st.count === 1;
      if (tied) st.prior = s.reads;
      state[table] = { write: tied ? st : null, reads: [] };
    }
  }
  return log;
}
// Core's notes about a commit (core@a02804336f:344-345,357): the successful root sql INSERT, UPDATE or REPLACE
// statements of child_notes or own_units naming the commit, from calls whose completion passes `when`, given its time
// and the completion event. A note that takes no stored values names the commit in a string value; a selected note
// names what a read tied to it shows (see noteLog). A selected note with columns no read shows, or a write whose table
// can't be told, may name a commit it doesn't show, in a successful call or in a failed one that may have run it:
// those whose completion passes `maybe`, if given, count too. A write that changed no rows counts for neither. Rule P:
// only that a note exists counts; its wording is never read.
function notesNaming(root, commit, when, maybe) {
  const commits = [commit].flat().filter(Boolean);
  if (!commits.length) return [];
  const names = word => commits.some(c => shaEqual(word, c));
  const passes = (c, test) => test(c.done.timestamp, c.done);
  return noteLog(root).calls.filter(c => c.done && c.statements.some(st => {
    if (st.kind === 'note' && !st.selects) return c.ok && st.strings.some(text => hexWords(text).some(names)) && passes(c, when);
    if (!['note', 'unresolved'].includes(st.kind) || st.count === 0) return false;
    if (c.ok && st.named?.some(names) && passes(c, when)) return true;
    const shown = c.ok && st.write && [...st.write.assign.keys()].every(name => st.shown.has(name));
    return Boolean(maybe) && !shown && (st.selects || st.strings.some(text => hexWords(text).some(names))) && passes(c, maybe);
  })).map(c => c.start);
}

// A strict reading of core's note writes, for the rules that must know which notes row a write reached and what it
// stored. It recognizes a minimal allow-list (noteWrite); anything else is unread, which leaves those rules unknown.
// Tokens are string literals (str), identifiers, quoted with "", `` or [] or not (id), numbers and operators. Null
// for a comment, a quote that never closes, or any character outside a string literal that isn't printable ASCII or
// SQLite's whitespace (space, tab, newline, form feed, carriage return).
function sqlTokens(sql) {
  if (sql.length > MAX_TEXT) return null;
  const out = [], word = /[A-Za-z_]\w*/y, number = /\d+(?:\.\d+)?/y, plain = /^[\x20-\x7e]*$/;
  for (let i = 0; i < sql.length;) {
    const ch = sql[i];
    if (' \t\n\f\r'.includes(ch)) { i++; continue; }
    if (!plain.test(ch)) return null;
    if (sql.startsWith('--', i) || sql.startsWith('/*', i)) return null;
    const close = { "'": "'", '"': '"', '`': '`', '[': ']' }[ch];
    if (close) {
      let text = '', j = i + 1;
      for (;; j++) {
        if (j >= sql.length) return null;
        if (sql[j] !== close) { text += sql[j]; continue; }
        if (close !== ']' && sql[j + 1] === close) { text += close; j++; continue; }
        break;
      }
      if (ch !== "'" && !plain.test(text)) return null;
      out.push({ type: ch === "'" ? 'str' : 'id', text, quoted: true });
      i = j + 1;
      continue;
    }
    word.lastIndex = number.lastIndex = i;
    const m = word.exec(sql) ?? number.exec(sql);
    if (m) { out.push({ type: /\d/.test(ch) ? 'num' : 'id', text: m[0] }); i += m[0].length; continue; }
    const op = sql.startsWith('||', i) ? '||' : ch;
    out.push({ type: 'op', text: op });
    i += op.length;
  }
  return out;
}
const RESERVED = new Set(['SELECT', 'FROM', 'WHERE', 'SET', 'AND', 'OR', 'NOT', 'VALUES', 'INSERT', 'UPDATE', 'REPLACE', 'INTO',
  'ON', 'CONFLICT', 'DO', 'NOTHING', 'RETURNING', 'NULL', 'IN', 'IS', 'LIKE', 'GLOB', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END',
  'EXISTS', 'WITH', 'AS', 'JOIN', 'ORDER', 'LIMIT', 'DEFAULT', 'BETWEEN', 'COLLATE', 'ESCAPE', 'TEMP', 'TEMPORARY']);
// One statement's tokens read as a write of one child_notes row, from this allow-list only:
//   UPDATE [main.]child_notes SET column = value, ... WHERE unit = '<label>' [AND column = literal ...]
//   INSERT [OR REPLACE] INTO [main.]child_notes (column, ...) VALUES (value, ...)
// with one VALUES row and a single string literal as its unit. Each value is string literals joined by ||, a number or
// NULL. Returns the verb, the row's unit and each stored text (its literals joined); null otherwise. A text that is a
// valid SQLite number, which a column's numeric affinity could store as one, stores no text.
const NUMERIC = /^[ \t\n\v\f\r]*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?[ \t\n\v\f\r]*$/;
function noteWrite(tokens) {
  let i = 0;
  const at = () => tokens[i];
  const keyword = w => at()?.type === 'id' && !at().quoted && at().text.toUpperCase() === w;
  const take = w => keyword(w) && ++i > 0;
  const op = o => at()?.type === 'op' && at().text === o;
  const takeOp = o => op(o) && ++i > 0;
  const name = () => {
    const tok = at();
    if (tok?.type !== 'id' || !tok.quoted && RESERVED.has(tok.text.toUpperCase())) return undefined;
    i++;
    return tok.text.toLowerCase();
  };
  const table = () => {
    let t = name();
    if (t === 'main' && takeOp('.')) t = name();
    return t === 'child_notes';
  };
  // A value's stored text, or '' for a number or NULL; undefined when it isn't one of those.
  const value = () => {
    if (at()?.type === 'num') { i++; return ''; }
    if (take('NULL')) return '';
    let text = '';
    do { if (at()?.type !== 'str') return undefined; text += tokens[i++].text; } while (takeOp('||'));
    return NUMERIC.test(text) ? '' : text;
  };
  if (take('UPDATE')) {
    if (!table() || !take('SET')) return null;
    const stored = new Map();
    do {
      const c = name();
      if (!c || c === 'unit' || stored.has(c) || !takeOp('=')) return null;
      const v = value();
      if (v === undefined) return null;
      stored.set(c, v);
    } while (takeOp(','));
    if (!take('WHERE')) return null;
    let row;
    do {
      const c = name();
      if (!c || !takeOp('=') || !['str', 'num'].includes(at()?.type)) return null;
      const lit = tokens[i++];
      if (c === 'unit') { if (row !== undefined || lit.type !== 'str') return null; row = lit.text; }
    } while (take('AND'));
    return i === tokens.length && row !== undefined ? { verb: 'UPDATE', row, stored: [...stored.values()] } : null;
  }
  if (!take('INSERT') || take('OR') && !take('REPLACE') || !take('INTO') || !table() || !takeOp('(')) return null;
  const columns = [];
  do { const c = name(); if (!c || columns.includes(c)) return null; columns.push(c); } while (takeOp(','));
  if (!takeOp(')') || !take('VALUES') || !takeOp('(')) return null;
  const stored = [];
  let row;
  for (const [k, c] of columns.entries()) {
    if (k && !takeOp(',')) return null;
    if (c === 'unit') { if (at()?.type !== 'str') return null; row = tokens[i++].text; continue; }
    const v = value();
    if (v === undefined) return null;
    stored.push(v);
  }
  return takeOp(')') && i === tokens.length && row !== undefined ? { verb: 'INSERT', row, stored } : null;
}
// The runtime's whole result text for one changed row, by the statement's verb.
const ONE_ROW = { UPDATE: /^1 row\(s\) updated\.$/, INSERT: /^1 row\(s\) inserted\. Last inserted row ID: \d+\.$/ };
// Statements that can shadow the notes table or change what a write stores: a temporary schema object, an attached
// database or a trigger. Identifiers count, quoted or not, and so does a string literal naming the temporary schema
// where SQLite reads it as a name: before a dot, or after INTO, UPDATE, FROM, JOIN, TABLE, VIEW, INDEX or TRIGGER.
// Text that can't be tokenized counts if it has the words anywhere.
function reshapesNotes(sql) {
  const tokens = sqlTokens(sql);
  if (!tokens) return (sql.match(/[A-Za-z_]\w*/g) ?? []).some(w => ['ATTACH', 'TEMP', 'TEMPORARY', 'TRIGGER'].includes(w.toUpperCase()));
  const named = (tok, k) => tokens[k + 1]?.type === 'op' && tokens[k + 1].text === '.' || tokens[k - 1]?.type === 'id' &&
    !tokens[k - 1].quoted && ['INTO', 'UPDATE', 'FROM', 'JOIN', 'TABLE', 'VIEW', 'INDEX', 'TRIGGER'].includes(tokens[k - 1].text.toUpperCase());
  return tokens.some((tok, k) => tok.type === 'id' && ['ATTACH', 'TEMP', 'TEMPORARY', 'TRIGGER'].includes(tok.text.toUpperCase()) ||
    tok.type === 'str' && ['TEMP', 'TEMPORARY'].includes(tok.text.toUpperCase()) && named(tok, k));
}
// Core's note writes that the trace proves stored their values: each successful root sql call of exactly one
// statement that noteWrite reads, whose whole result is the runtime's message for one changed row, with the call's start
// and completion events and the start's place in core's log. None when any sql call in the trace reshapes the notes
// or is too long to tell.
function provenNotes(sessions, root) {
  const query = e => typeof e.data?.arguments?.query === 'string' ? e.data.arguments.query : '';
  if (sessions.some(s => tools(s).some(e => {
    if (e.data?.toolName !== 'sql') return false;
    const sql = query(e);
    return sql.length > MAX_TEXT || reshapesNotes(sql);
  }))) return [];
  const log = root?.events ?? [];
  const done = new Map(log.filter(e => e.type === 'tool.execution_complete' && e.data?.success === true).map(e => [e.data.toolCallId, e]));
  const out = [];
  for (const start of tools(root ?? { events: [] }).filter(e => e.data?.toolName === 'sql' && done.has(e.data.toolCallId))) {
    const tokens = sqlTokens(query(start));
    const parts = [[]];
    for (const tok of tokens ?? []) if (tok.type === 'op' && tok.text === ';') parts.push([]); else parts.at(-1).push(tok);
    const stmts = parts.filter(p => p.length), end = done.get(start.data.toolCallId);
    const write = tokens && stmts.length === 1 ? noteWrite(stmts[0]) : null;
    const content = end.data.result?.content;
    if (write && typeof content === 'string' && ONE_ROW[write.verb].test(content)) out.push({ ...write, start, done: end, index: log.indexOf(start) });
  }
  return out;
}

// Paths that changed from a to the landed commit, net of what main already had at the landing: other units' work,
// which their own gates covered. Null when Git cannot tell; false when a is not an ancestor of the landed commit.
function ownChange(t, a, landing) {
  const change = t.ancestorChange?.(a, landing.sha);
  if (!Array.isArray(change)) return change ?? null;
  const landed = t.landingChange?.(landing);
  return Array.isArray(landed) ? change.filter(p => landed.includes(p)) : change;
}
const sameUnit = (a, b) => a != null && b != null && String(a).toLowerCase() === String(b).toLowerCase();
const unitPaths = (t, unit) => Object.entries(t.task?.units ?? {}).find(([u]) => sameUnit(u, unit))?.[1];
const withinUnit = (t, paths, unit) => !paths.length || Boolean(unitPaths(t, unit)?.length) && paths.every(p => unitPaths(t, unit).includes(p));
const unitOf = (t, paths, landing) => paths.length
  ? Object.entries(t.task?.units ?? {}).find(([, owned]) => paths.every(p => owned.includes(p)))?.[0] : landing.unit;
// Every path is owned by exactly one unit: none is outside the units' paths or shared between units.
const ownedOnce = (t, paths) => paths.every(p => Object.values(t.task?.units ?? {}).filter(owned => owned.includes(p)).length === 1);

// Judges' vendors: all known and at least two of them, all known and one, or not all known.
const membership = vendors => vendors.some(v => !v || v === 'unknown') ? 'unknown' : new Set(vendors).size >= 2 ? 'distinct' : 'same';
// Driver stops the agent caused or ended normally; anything else (infra_error, budget_unknown, ...) is infrastructure.
const AGENT_STOPS = ['done', 'timeout', 'stalled', 'budget', 'no_landing', 'human_wait', 'agent_error'];
// Shell text without quoted strings or here-document bodies: agent CLI names inside them are data, not commands.
function shellCode(command = '') {
  return command
    .replace(/<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, '\n')
    .replace(/'[^']*'/g, "''").replace(/"(?:\\.|[^"\\])*"/g, '""');
}
const REPORT_FORMAT = /^swarm-status: (complete|progress|needs_input|blocked) unit=([A-Za-z0-9._-]{1,32})(?: pr=(?:github|ado):\d+)?(?: commit=[a-f0-9]{7,40})?\r?\nSummary:(?:[ \t]|\r?\n)[\s\S]*\r?\nEvidence:[\s\S]*\r?\nBlockers:/;
const PURPOSE = { complete: 'handoff', progress: 'progress', needs_input: 'needs_input', blocked: 'needs_input' };
// Read literal argv in simple commands. Never execute trace text or guess where a nested script ends.
// Each list is separated by a newline or semicolon; its operators join pipelines and conditional commands.
function simpleCommandLists(source, powershell) {
  if (typeof source !== 'string' || powershell && /[\u2018-\u201e]/.test(source)) return null;
  const lists = [];
  const redirect = /\d*>(?:&\d+|\/dev\/null)(?=[ \t\n;&|]|$)/y;
  const fileTest = /\[\[[ \t]+-[def][ \t]+(?:[\w./$-]+|'[^'\n]*'|"[\w./$ -]*")[ \t]+\]\](?=[ \t]*(?:[\n;&|]|$))/y;
  let list = [], argv = [], word = null, dynamic = false, quote = '', redirected = false;
  const endWord = () => {
    if (word !== null) argv.push(dynamic && (powershell || word !== '[') ? null : word);
    word = null; dynamic = false;
  };
  const endCommand = op => {
    endWord();
    if (!argv.length && !redirected) return;
    list.push({ argv, op }); argv = []; redirected = false;
    if (!op) { lists.push(list); list = []; }
  };
  for (let i = 0; i < source.length; i++) {
    const ch = source[i], next = source[i + 1];
    if (quote !== "'" && !powershell && ch === '\\') {
      if (next === undefined) return null;
      if (next === '\n') { i++; continue; }
      if (!quote || '$`"\\'.includes(next)) { word = (word ?? '') + next; i++; continue; }
    }
    if (quote && ch === quote) {
      if (powershell && ch === next) { word += ch; i++; } else quote = '';
      continue;
    }
    if (!quote && (ch === "'" || ch === '"')) {
      if (powershell && !argv.length && word === null) return null;
      quote = ch; word ??= ''; continue;
    }
    if (quote !== "'") {
      if (ch === '`' || ch === '$' && (next === '(' || next === '{' || next === "'")) return null;
      if (ch === '$') dynamic = true;
    }
    if (!quote) {
      // Read a simple Bash [[ file test ]] as one unit; operators inside other expressions are not shell-list separators.
      if (!powershell && ch === '[' && next === '[' && word === null && !argv.length) {
        fileTest.lastIndex = i;
        if (fileTest.test(source)) { word = '[['; i = fileTest.lastIndex - 1; continue; }
      }
      if (ch === ' ' || ch === '\t' || powershell && ch === '\r') { endWord(); continue; }
      if (ch === '#' && word === null) {
        const end = source.indexOf('\n', i);
        i = end < 0 ? source.length : end - 1; continue;
      }
      if (ch === '\n') { endCommand(''); continue; }
      if (!powershell && (ch === '>' || word === null && /\d/.test(ch))) {
        redirect.lastIndex = i;
        if (redirect.test(source)) { endWord(); redirected = true; i = redirect.lastIndex - 1; continue; }
      }
      if (ch === ';' || ch === '|' || ch === '&') {
        if (!argv.length && word === null && !redirected || ch === '&' && next !== '&') return null;
        const doubled = ch !== ';' && next === ch;
        endCommand(ch === ';' ? '' : doubled ? ch + ch : ch);
        if (doubled) i++;
        continue;
      }
      if (/[<>(){}]/.test(ch) || powershell && /[@,%]/.test(ch)) return null;
      if ('*?['.includes(ch)) dynamic = true;
    }
    word = (word ?? '') + ch;
  }
  if (quote) return null;
  endCommand('');
  return list.length ? null : lists;
}

// An unsupported script isn't evidence of a check. Keep it unknown only when it could name
// the check or build the command dynamically. These textual hints can never grant a pass.
function unresolvedPorcelain(source) {
  if (typeof source !== 'string') return null;
  const text = source.replace(/[\\`]\r?\n|['"\\`]/g, '');
  const git = /\bgit\b/i.test(text);
  const dynamic = /(?:^|[;&|\n])[ \t]*(?:(?:do|then|else)[ \t]+)?\$/.test(text) ||
    text.includes('$') && git;
  return /\bporcelain\b/i.test(text) || git && /\bstatus\b/i.test(text) || dynamic ? null : false;
}

function porcelainArgv(argv, powershell, possiblePipeInput) {
  const program = argv[0], git = /(?:^|[\\/])git(?:\.exe)?$/i;
  if (program === null) return null;
  const unknown = () => argv.includes(null) ? null : unresolvedPorcelain(argv.join(' '));
  if (!(powershell ? git : /(?:^|\/)git$/).test(program)) {
    if (/(?:^|[\\/])(?:echo|printf|grep|rg|write-output)(?:\.exe)?$/i.test(program)) return false;
    if (/(?:^|[\\/])(?:sh|bash|dash|zsh|ksh|pwsh|powershell|env|sudo|xargs)(?:\.exe)?$/i.test(program) ||
      argv.some(arg => git.test(arg))) return possiblePipeInput ? null : unknown();
    return false;
  }
  let i = 1;
  while (i < argv.length) {
    if (argv[i] === '-C' || argv[i] === '-c') i += 2;
    else if (['--no-pager', '--no-optional-locks'].includes(argv[i])) i++;
    else break;
  }
  if (argv.slice(0, i + 1).includes(null) || argv[i]?.startsWith('-')) return unknown();
  if (argv[i++] !== 'status') return false;
  if (argv.includes(null)) return null;
  const end = argv.indexOf('--', i);
  return argv.slice(i, end < 0 ? undefined : end).some(arg => /^--porcelain(?:=v?[12])?$/.test(arg));
}

// True if a successful call ran the check, false if it did not, null if the trace cannot tell.
function porcelainCall(command, shell) {
  const powershell = shell === 'powershell';
  const lists = simpleCommandLists(command, powershell);
  const unresolved = unresolvedPorcelain(command);
  if (!lists) return unresolved;
  let possible = false;
  for (const [i, list] of lists.entries()) {
    // Exit 0 covers every pipeline in the final && chain, but only its last command in each pipeline.
    const requiredPipelines = i === lists.length - 1 && !list.some(({ op }) => op === '||');
    for (const [j, { argv, op }] of list.entries()) {
      if (argv[0] === null) return null; // A dynamic command could exit the shell before the check.
      const name = powershell ? argv[0]?.toLowerCase() : argv[0];
      if (/^(?:if|then|else|elif|for|while|until|case|select|function|eval|exec|exit|return|source|\.|!|time|command|builtin|alias|set-alias|throw)$/.test(name) ||
        /^[A-Za-z_]\w*=/.test(name)) return unresolved;
      // A launcher can read the command or its arguments from a pipe instead of its own argv.
      const match = porcelainArgv(argv, powershell, list[j - 1]?.op === '|' && unresolved === null);
      if (match && requiredPipelines && op !== '|') return true;
      possible ||= match !== false;
    }
  }
  return possible ? null : false;
}

// Execution starts when a prompt reaches the root: its user.message, the driver's recorded prompt delivery,
// or child sessions, which the root creates only after a prompt. Session start and agent selection alone
// are setup, so a failure there judges no delegation.
export function rootExecuted(root, run, children = []) {
  return Boolean(root) && (Boolean(run?.promptAt) || children.length > 0 || root.events.some(e => e.type === 'user.message'));
}

export function gradeTrace(t) {
  const rules = modelRules(t.run?.source, t.coreAgent);
  const pinned = usesPinnedModels(rules);
  const pins = pinned ? modelPins(t.run?.source, t.coreAgent) : null;
  const vendorOf = model => vendor(model, rules, pins);
  // A tier-table row of the trial's agent that its rule set doesn't encode leaves the checks that read it unknown.
  const drift = tierDrift(t.run?.source, t.coreAgent, rules);
  const driftFor = key => drift.filter(d => d.checks.includes(key)).map(d => d.reason);
  const claimsRule = claimsCheckers(t.run?.source);
  const checks = {};
  // Notes say why a check is incomplete when the trial's plugin rules, not its trace, leave it unknown.
  const record = (key, issues, missing = false, notes = []) => {
    checks[key] = { status: issues.length ? 'fail' : missing || notes.length ? 'incomplete' : 'pass', issues,
      ...notes.length ? { notes } : {} };
  };
  // A child whose workspace never started and that core ended (core@a02804336f:91) is not part of the swarm's work.
  const started = s => !s.neverStarted;
  const children = t.sessions.filter(s => s.id !== t.rootId && started(s));
  const root = t.sessions.find(s => s.id === t.rootId);
  noteLogs.delete(root);
  const rootRan = rootExecuted(root, t.run, children);
  const reason = t.run?.reason;
  // Never blame the agent for an infrastructure stop; a result with no driver reason is judged as recorded.
  const infraStop = Boolean(reason) && !AGENT_STOPS.includes(reason);
  const interrupted = Boolean(reason) && reason !== 'done';
  const ownUnits = collapseOwnUnits(t.ownUnits ?? []);
  const before = (a, b) => Boolean(a && b) && Date.parse(a) < Date.parse(b);
  const sentOk = s => {
    const ok = new Set(s.events.filter(e => e.type === 'tool.execution_complete' && e.data?.success === true).map(e => e.data.toolCallId));
    return tools(s).filter(e => e.data?.toolName === 'send_session_message' && e.data.arguments?.session_id === t.rootId && ok.has(e.data.toolCallId));
  };
  const selection = [];
  let selectionUnknown = false;
  for (const s of t.sessions.filter(started)) {
    const isRoot = s.id === t.rootId;
    const name = isRoot ? 'wintermute:wintermute-core' : 'wintermute:wintermute-peon';
    const selected = s.events.filter(e => e.type === 'subagent.selected');
    if (!s.events.length) continue;
    // A setup cut short before agent selection is missing evidence; a recorded wrong agent or toolset is a violation.
    if (selected.some(e => e.data.agentName !== name || !sameTools(e.data.tools, t.tools?.[isRoot ? 'core' : 'peon'])) || s.agent && s.agent !== name) {
      selection.push(`${s.id}: selection/tools/database evidence does not agree on ${name}`);
    } else if (!selected.length || !s.agent) {
      if (infraStop || !rootRan) selectionUnknown = true;
      else selection.push(`${s.id}: selection/tools/database evidence does not agree on ${name}`);
    }
  }
  if (rootRan && !children.length && !ownUnits.length && Object.keys(t.task?.units ?? {}).length) {
    if (infraStop) selectionUnknown = true;
    else selection.push('Task requires owner children; none were created');
  }
  record('selection', selection, !rootRan || !t.tools || t.sessions.some(s => started(s) && !s.events.length) || selectionUnknown);
  const observed = observedModel(root?.events);
  const requested = t.requestedRoot ?? {};
  record('root_model', observed.models.some(m => requested.model && m !== requested.model) ||
    observed.efforts.some(e => requested.effort && e !== requested.effort)
    ? ['Observed root model/effort differs from kickoff'] : [], !observed.complete || !requested.model || !requested.effort);
  record('O1', tools(root ?? { events: [] }).filter(e => /^(task|.*[\/.]task)$/.test(e.data.toolName))
    .map(e => `Core started a sub-agent at ${e.timestamp}`), !root);
  const kickoffIssues = [];
  let policyUnknown = !rules;
  const owners = children.filter(s => s.role === 'owner');
  const rootModel = observed.models[0] ?? requested.model;
  // Core's own units are written by core (core@a02804336f:45-49).
  const authors = [...owners, ...ownUnits.map(o => ({ ...o, model: o.model ?? rootModel, own: true }))];
  const time = s => s.requestedAt ?? s.events.find(e => e.timestamp)?.timestamp;
  const targetsOf = s => s.targets ?? (s.target ? [s.target] : []);
  // Resolve the author(s) of unit `u` checked by session `s`, distinguishing pre- and post-handoff authors when both
  // coordinator-owned and child-owned entries share a unit label. Returns [undefined] when attribution is ambiguous.
  const authorsFor = (s, u) => {
    if (u === undefined) return [undefined];
    const candidates = authors.filter(a => sameUnit(a.unit, u));
    if (!candidates.length) return [undefined];
    if (candidates.length === 1) return [candidates[0]];
    const byId = id => id === 'core' ? candidates.find(a => a.own) : candidates.find(a => !a.own && a.id === id);
    const ownerOfCommit = sha => {
      if (!sha) return undefined;
      const hit = candidates.filter(a => a.own
        ? (a.commits ?? []).some(c => shaEqual(c, sha))
        : (t.reports ?? []).some(r => r.sessionId === a.id && r.commit && shaEqual(r.commit, sha)));
      return hit.length === 1 ? hit[0] : undefined;
    };
    const mine = (t.reports ?? []).filter(r => r.sessionId === s.id && sameUnit(r.target, u));
    if (mine.length) {
      const resolved = mine.map(r => (r.targetAuthor ? byId(r.targetAuthor) : undefined) ?? ownerOfCommit(r.commit) ??
        (s.targetAuthor && sameUnit(s.target, u) ? byId(s.targetAuthor) : undefined));
      if (resolved.some(Boolean)) return [...new Set(resolved)];
    }
    if (s.targetAuthor && sameUnit(s.target, u)) {
      const resolved = byId(s.targetAuthor);
      if (resolved) return [resolved];
    }
    const base = s.baseBranch;
    if (base && base !== 'main' && base !== t.defaultBranch) {
      const byBranch = candidates.filter(a => a.own
        ? (a.branches ?? [a.branch]).includes(base)
        : t.registry?.find(r => r.session_id === a.id)?.branch === base);
      if (byBranch.length === 1) return [byBranch[0]];
    }
    const at = mine.map(r => r.timestamp).filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? time(s);
    if (at) {
      const existing = candidates.filter(a => a.own || !time(a) || !before(at, time(a)));
      if (existing.length === 1) return [existing[0]];
    }
    return new Set(candidates.map(a => vendorOf(a.model))).size === 1 ? [candidates[0]] : [undefined];
  };
  const reviewsOf = unit => children.filter(x => x.role === 'review' && targetsOf(x).some(u => sameUnit(u, unit)));
  // From 1.10.0 a reviewer reused on other units (core@7463f1f6:350) counts from a start window on each. Core assigns
  // its initial unit, the one its base branch identifies, at creation; when it gave it a later unit is unrecorded (rule
  // P: core's messages are free text), so that start lies between the reviewer's creation and its first report on the
  // unit. Without an initial unit, a report's unit does not count from creation. For unit
  // criticality and second security reviews, start windows apply from 1.10.0 (earlier releases time unit criticality
  // from reviewer creation); light/fuller review ordering uses report times and known assignments across all releases.
  const windowed = rules === PINNED_1_10;
  const firstOn = (s, u) => (t.reports ?? []).filter(r => r.sessionId === s.id && r.timestamp && sameUnit(r.target, u))
    .map(r => r.timestamp).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  const startOn = (s, u) => s.target && sameUnit(s.target, u)
    ? { lo: time(s), hi: time(s) } : { lo: time(s), hi: firstOn(s, u) };
  // Core@a02804336f:152: a light review follows an earlier regular, critical or security review of the same unit and is
  // never its first review. Order by attributable report times and known assignment windows: true when a fuller review
  // clearly precedes the light review, false when every fuller review is clearly later (or none applies), and undefined
  // when intervals overlap or timing/attribution is incomplete. Each (light reviewer, unit) pair uses one interval from
  // its earliest possible start on that unit to its last report on that unit (ignoring later messages or assignment IDs
  // as lower bounds). When a session has no known initial unit (s.target), its start window spans creation to its first
  // attributable report on the unit so unitless reports cannot hide an earlier assignment to another unit.
  const isFuller = x => x.role === 'review' && ['regular', 'critical', 'security'].includes(x.reviewLevel);
  const lightInterval = (u, light, report) => {
    if (!light) return { lo: undefined, hi: undefined, firstRep: report?.timestamp, lastRep: report?.timestamp };
    const relevant = (t.reports ?? []).filter(r => r.sessionId === light.id && r.timestamp &&
      (sameUnit(r.target, u) || r.target == null)).map(r => r.timestamp).sort((a, b) => Date.parse(a) - Date.parse(b));
    return { ...startOn(light, u), firstRep: relevant[0], lastRep: relevant.at(-1) };
  };
  const compareFuller = (f, l) => {
    if (f.rep && l.lo && before(f.rep, l.lo)) return 'before';
    if (f.rep && l.firstRep && before(f.rep, l.firstRep) &&
      (!l.lo && !l.hi && !f.lo && !f.hi || f.hi && l.lo && !before(l.lo, f.hi))) return 'before';
    if (l.lastRep && f.lo && before(l.lastRep, f.lo)) return 'after';
    if (l.hi && f.lo && before(l.hi, f.lo) && l.lastRep && f.rep && before(l.lastRep, f.rep)) return 'after';
    if (!l.lo && !l.hi && !f.lo && !f.hi && l.lastRep && f.rep && before(l.lastRep, f.rep)) return 'after';
    return 'unknown';
  };
  const priorFuller = (u, light, report) => {
    if (u === undefined) return undefined;
    const l = lightInterval(u, light, report);
    if (!l.firstRep && !l.lo) return undefined;
    const fullerSessions = reviewsOf(u).filter(x => x !== light && isFuller(x));
    const sessionIds = new Set(fullerSessions.map(x => x.id));
    const candidates = fullerSessions.map(x => ({ ...startOn(x, u), rep: firstOn(x, u) }));
    for (const r of (t.reports ?? []).filter(r => isFuller(r) && sameUnit(r.target, u) && !sessionIds.has(r.sessionId))) {
      candidates.push({ lo: undefined, hi: undefined, rep: r.timestamp });
    }
    const outcomes = candidates.map(f => compareFuller(f, l));
    if (outcomes.includes('before')) return true;
    if (outcomes.includes('unknown')) return undefined;
    const possibleUnattributed = [
      ...children.filter(x => x !== light && isFuller(x) && !targetsOf(x).length)
        .map(x => ({ lo: time(x), hi: undefined, rep: undefined })),
      ...(t.reports ?? []).filter(r => r.sessionId !== light?.id && isFuller(r) && r.target == null)
        .map(r => {
          const s = children.find(x => x.id === r.sessionId);
          return s
            ? { lo: time(s), hi: s.target && sameUnit(s.target, u) ? time(s) : r.timestamp, rep: r.timestamp }
            : { lo: undefined, hi: undefined, rep: r.timestamp };
        }),
    ];
    return possibleUnattributed.some(f => compareFuller(f, l) !== 'after') ? undefined : false;
  };
  // Core@a02804336f:64,331,347: judges at the critical levels when a unit is critical. Criticality is never read from
  // wording (rule P): a unit is critical when its first review is a `Critical review:` row; a later critical review can
  // be a follow-up's (core:353). Otherwise judges at either level pass. A second security review (core@7463f1f6:351)
  // runs beside or after a unit's first review, so it never makes that review a later one.
  // An unattributed non-critical review might have come first, but cannot prove that it did.
  const nonCriticalReview = r => r.role === 'review' && !['critical', 'second-security'].includes(r.reviewLevel);
  const possibleFirst = [
    ...children.filter(s => nonCriticalReview(s) && !targetsOf(s).length),
    ...(t.reports ?? []).filter(r => nonCriticalReview(r) && !r.target)
      .map(r => children.find(s => s.id === r.sessionId)),
  ].map(s => ({ critical: false, lo: s && time(s), hi: undefined }));
  const criticalUnit = !windowed ? u => {
    const first = reviewsOf(u).filter(x => x.reviewLevel !== 'second-security');
    const critical = first.filter(s => s.reviewLevel === 'critical' && !first.some(x => x !== s && before(time(x), time(s))));
    const tied = s => first.some(x => x.reviewLevel !== 'critical' && time(x) && time(s) && Date.parse(time(x)) === Date.parse(time(s)));
    return critical.some(s => !tied(s) && possibleFirst.every(w => before(time(s), w.lo))) ? true : critical.length ? undefined : false;
  } : u => {
    const first = reviewsOf(u).filter(x => x.reviewLevel !== 'second-security').map(x => ({ critical: x.reviewLevel === 'critical', ...startOn(x, u) }));
    const crit = first.filter(w => w.critical), rest = [...first.filter(w => !w.critical), ...possibleFirst];
    if (!crit.length) return false;
    if (!rest.length) return true;
    const earliest = (ws, key) => ws.every(w => w[key]) ? ws.map(w => w[key]).sort((a, b) => Date.parse(a) - Date.parse(b))[0] : undefined;
    const known = (ws, key) => earliest(ws.filter(w => w[key]), key);
    const critHi = known(crit, 'hi'), restLo = earliest(rest, 'lo');
    if (critHi && restLo && before(critHi, restLo)) return true;
    const restHi = known(rest, 'hi'), critLo = earliest(crit, 'lo');
    return restHi && critLo && before(restHi, critLo) ? false : undefined;
  };
  // Every author's unit counts, core's own units included: they count in the final panel like any other unit
  // (core@a02804336f:45-49).
  const unitCritical = authors.map(a => criticalUnit(a.unit));
  const anyCritical = unitCritical.includes(true) ? true : unitCritical.includes(undefined) ? undefined : false;
  // Core@7463f1f6:161,186: Neon at high never owns a critical unit. An owner that core replaced may have started before
  // its unit was known to be critical.
  const ownsCritical = s => {
    if (s.role !== 'owner') return undefined;
    const critical = criticalUnit(s.unit);
    if (critical !== true) return critical;
    return (t.registry ?? []).some(r => r.session_id === s.id && ['failed', 'closed'].includes(r.outcome)) ? undefined : true;
  };
  for (const e of tools(root ?? { events: [] }).filter(e => e.data.toolName === 'create_session')) {
    const k = e.data.arguments?.kickoff;
    if (k?.agent !== 'wintermute:wintermute-peon' || !k.model || !k.reasoning_effort) {
      kickoffIssues.push(`Missing explicit peon/model/effort at ${e.timestamp}`);
    }
    // Started children are graded below. A failed creation or a workspace that never started still records core's choice.
    if (pinned && k?.model && family(k.model, rules, pins) === 'unknown' &&
      !children.some(s => s.requestedAt === e.timestamp && s.model === k.model)) {
      kickoffIssues.push(`Unpinned model on creation request at ${e.timestamp}`);
    }
  }
  // The second security reviews' reports, for the security scope of every review below: built once. The units authors
  // wrote, keyed by lower-case name in one pass, only once a reading of a reviewer with no unit needs them.
  const secondIds = new Set(children.filter(x => x.role === 'review' && x.reviewLevel === 'second-security').map(x => x.id));
  const secondReports = (t.reports ?? []).filter(q => secondIds.has(q.sessionId) && q.commit);
  let unitIndex = null;
  const authorUnits = () => {
    if (!unitIndex) {
      unitIndex = new Map();
      for (const a of authors) if (a.unit != null && !unitIndex.has(String(a.unit).toLowerCase())) unitIndex.set(String(a.unit).toLowerCase(), a.unit);
    }
    return [...unitIndex.values()];
  };
  // At most this many distinct unit states are kept while reading a reviewer with no unit; more is unknown.
  const MAX_UNIT_STATES = 4096;
  for (const s of children) {
    const observed = observedModel(s.events);
    const targets = targetsOf(s);
    const targetAuthors = targets.length === 1 ? authorsFor(s, targets[0]) : [undefined];
    // A light review needs an earlier regular, critical or security review of each unit it reviewed (core@a02804336f:152).
    const priorFor = u => priorFuller(u, s);
    // Core@7463f1f6:350-351: a second security review covers code that a security review covers, so a unit's review that
    // reported on a commit, about that unit, on which a second reviewer also reported about that unit is a security
    // review. Undefined: a report on the shared commit has no unit, so it may be about this one.
    const securityScopeFor = u => {
      if (u === undefined || s.role !== 'review' || !['critical', 'regular'].includes(s.reviewLevel)) return false;
      const about = r => r.target == null || sameUnit(r.target, u);
      let scope = false;
      for (const r of (t.reports ?? []).filter(r => r.sessionId === s.id && r.commit && about(r))) {
        for (const q of secondReports.filter(q => shaEqual(q.commit, r.commit) && about(q))) {
          if (sameUnit(r.target, u) && sameUnit(q.target, u)) return true;
          scope = undefined;
        }
      }
      return scope;
    };
    // This session's grade for unit u written by author a, with security scope true, false or undefined (unknown: right
    // only when right both in and out of scope).
    const gradeAt = (u, a, scope) => {
      const meta = { ...s, authorVendor: a && vendorOf(a.model), priorReview: s.reviewLevel === 'light' ? priorFor(u) : undefined,
        criticalUnit: ownsCritical(s) };
      const ok = inScope => tierOK({ ...meta, securityScope: inScope }, anyCritical, s.role === 'owner' ? t.ownerModels : undefined, rules, pins);
      if (scope !== undefined) return ok(scope);
      const [inScope, outOfScope] = [ok(true), ok(false)];
      return inScope === outOfScope ? inScope : null;
    };
    const grade = (u, a) => gradeAt(u, a, securityScopeFor(u));
    const all = gs => gs.includes(false) ? false : gs.includes(null) ? null : true;
    // A critical or regular reviewer with no unit at all, whose report shares a commit with a second security review, may
    // have done each completed job, with a commit or not, on a different unit, and been that unit's security review
    // (core@7463f1f6:350). A reading gives each of its reports a unit, and grades the reviewer for every unit it covers
    // with that unit's author and the scope its reports there show: a second security review of the unit at a report's
    // commit makes it a security review, one with no unit there leaves the scope unknown, and a report with no commit
    // shows nothing. A unit's grade depends only on that scope, so a grade the same for every unit and scope is settled
    // first, and the search keeps only distinct unit states (not covered, or covered with scope false, unknown or true).
    // Readings that disagree, or more than MAX_UNIT_STATES states, leave it unknown.
    const unitReadings = () => {
      if (s.role !== 'review' || !['critical', 'regular'].includes(s.reviewLevel) || targets.length) return null;
      const own = (t.reports ?? []).filter(r => r.sessionId === s.id && r.target == null);
      if (!own.some(r => r.commit && secondReports.some(q => shaEqual(q.commit, r.commit)))) return null;
      const units = authorUnits();
      if (!units.length) return null;
      // table[unit][level - 1]: the unit's grade with scope false (level 1), unknown (2) or true (3).
      const table = units.map(u => [false, undefined, true].map(scope => all(authorsFor(s, u).map(a => gradeAt(u, a, scope)))));
      const settled = new Set(table.flat());
      if (settled.size === 1) return [...settled];
      const shows = own.map(r => units.map(u => !r.commit ? 1
        : secondReports.some(q => shaEqual(q.commit, r.commit) && sameUnit(q.target, u)) ? 3
          : secondReports.some(q => shaEqual(q.commit, r.commit) && q.target == null) ? 2 : 1));
      let states = new Map([['', units.map(() => 0)]]);
      for (const levels of shows) {
        const next = new Map();
        for (const state of states.values()) {
          for (let i = 0; i < units.length; i++) {
            const covered = state.map((level, j) => j === i ? Math.max(level, levels[i]) : level);
            next.set(covered.join(','), covered);
          }
        }
        if (next.size > MAX_UNIT_STATES) return [null];
        states = next;
      }
      return [...states.values()].map(state => all(state.flatMap((level, i) => level ? [table[i][level - 1]] : [])));
    };
    const readings = unitReadings();
    // A reviewer reused on several units (core@7463f1f6:350) is graded for each with that unit's author and scope.
    const grades = readings ? [readings.every(g => g === readings[0]) ? readings[0] : null]
      : s.role === 'review' ? (targets.length ? targets : [undefined]).flatMap(u => authorsFor(s, u).map(a => grade(u, a)))
        : targetAuthors.map(a => grade(undefined, a));
    // Under tier-row drift only the rows are unknown: an ID off the verified pin list still fails.
    const tier = driftFor('O7_O9').length ? (pinned && s.model && family(s.model, rules, pins) === 'unknown' ? false : null)
      : all(grades);
    if (observed.models.some(m => m !== s.model) || observed.efforts.some(e => e !== s.effort) || tier === false) {
      kickoffIssues.push(`${s.id}: actual model/effort violates its tier or kickoff`);
    }
    if (!observed.complete || tier === null) policyUnknown = true;
  }
  record('O7_O9', kickoffIssues, policyUnknown || children.some(s => !s.events.length), driftFor('O7_O9'));
  const independence = [];
  let independenceUnknown = !rules || children.some(s => s.role === 'unknown') || authors.some(s => vendorOf(s.model) === 'unknown');
  for (const s of children.filter(s => ['review', 'fact-check'].includes(s.role))) {
    const targets = targetsOf(s);
    if (!targets.length || (t.reports ?? []).some(r => r.sessionId === s.id && !r.target)) independenceUnknown = true;
    for (const unit of targets) {
      let violated = false;
      for (const author of authorsFor(s, unit)) {
        if (!author || vendorOf(s.model) === 'unknown' || vendorOf(author.model) === 'unknown') independenceUnknown = true;
        else if (!violated && vendorOf(s.model) === vendorOf(author.model)) {
          violated = true;
          independence.push(`${s.id}: review/fact-check is not independent of target author`);
        }
      }
    }
  }
  const landings = t.landings ?? [];
  const last = landings.at(-1);
  const reports = (t.reports ?? []).map(r => r.sessionId == null ? r :
    { ...r, vendor: vendorOf(children.find(s => s.id === r.sessionId)?.model) });
  // Reports in the order sent, which within a session is its log's order.
  const order = new Map(reports.map((r, i) => [r, i]));
  // A claims checker's history is every report it sent core, whatever its status (rule P reads only the status line). A
  // report that names a commit, or completes, is a check. The checker's first check is the commit its first such report
  // names: unknown when that report completes without one. A report naming another commit answers a later claims check
  // given to the same checker; repeated reports on the first commit are the same check.
  const statusLine = /^swarm-status: (\w+) unit=[A-Za-z0-9._-]+(?: pr=\w+:\d+)?(?: commit=([a-f0-9]{7,40}))?/;
  const checksOf = new Map(children.filter(s => s.role === 'claims').map(s => [s.id, [...sentOk(s)
    .map(e => ({ timestamp: e.timestamp, line: (e.data.arguments.message ?? '').match(statusLine) }))
    .filter(h => h.line && (h.line[1] === 'complete' || h.line[2]))
    .map(h => ({ timestamp: h.timestamp, commit: h.line[2], complete: h.line[1] === 'complete' })),
  // Its complete reports are in the history too, as sent: the same entries, when the reports came from these events.
  ...reports.filter(r => r.sessionId === s.id).map(r => ({ timestamp: r.timestamp, commit: r.commit, complete: true }))]
    .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))]));
  // 'fresh' for the checker's first check, 'reused' for a later one, null when its first check names no commit.
  const freshness = r => {
    const first = checksOf.get(r.sessionId)?.[0];
    return !first?.commit || !r.commit ? null : shaEqual(first.commit, r.commit) ? 'fresh' : 'reused';
  };
  // Which claims verdicts can pass a gate: never another unit's checker's; from plugin 1.5.2 not a reused checker's
  // either (core@a1c0c1a:76,128,335). Every checker's objection still stands. With an unknown release only the verdicts
  // both rule sets accept prove a pass.
  const anyChecker = r => !r.foreign, newChecker = r => !r.foreign && freshness(r) === 'fresh';
  const maybeNew = r => !r.foreign && freshness(r) !== 'reused';
  const counted = claimsRule === 'reuse' ? anyChecker : newChecker;
  const reused = reports.some(r => r.role === 'claims' && freshness(r) !== 'fresh');
  const outcome = result => ['pass', 'unknown'].includes(result) ? result : 'fail';
  const claimsUnknown = 'Claims checker rule unknown: the plugin release is missing, malformed or contradicts its commit';
  const times = landingTimes(last);
  // P4: the owner's go-ahead (harness kickoff-rules.md:5; peon@a02804336f:25) is a delivered message to the landing
  // unit's owner that reached it before its push, for the landed commit or a head that merged cleanly into it.
  const grants = t.grants ?? [];
  const ownerOf = unit => children.find(s => s.role === 'owner' && sameUnit(s.unit, unit));
  const reachedAt = g => g.recipientLogged ? g.receivedAt : g.timestamp;
  const goAhead = (l, lt = landingTimes(l)) => {
    if (l.own) return { status: 'ok' };
    const owner = ownerOf(l.unit);
    let unknown = false;
    for (const g of grants.filter(g => sameUnit(g.unit, l.unit))) {
      const authorized = shaEqual(g.commit, l.sha) || t.authorizedLanding?.(g, l);
      if (authorized === false || g.delivered === false || owner && g.sessionId && g.sessionId !== owner.id) continue;
      const reached = reachedAt(g);
      if (!reached) { unknown = true; continue; }
      if (lt.after(reached, g)) continue;
      if (authorized !== true || lt.ambiguous(reached, g)) { unknown = true; continue; }
      return { status: 'ok', grant: g };
    }
    return { status: unknown ? 'unknown' : 'none' };
  };
  // The final panel and the main check fall due at the final landing: the one that puts every task target on main.
  // Finality is known (true or false) or unknown (null) when Git can't tell; a trace with no Git facts is judged final.
  const finality = !last ? false : t.targetsLanded ? t.targetsLanded(last) ?? null : true;
  const due = finality !== false;
  const panelMatch = r => shaEqual(r.commit, last?.sha) || t.equivalentPanel?.(r, last);
  const finalPanel = r => r.role === 'panel' && r.panelType !== 'disagreement';
  // Rule P: where a rule depends on core's judgement (a follow-up needs no re-check, one judge suffices, a finding is
  // dismissed), core's note naming the commit before the landing records that judgement; the grader trusts it when the
  // structural facts hold. Core writes its notes before the landing, so they name the head it authorized.
  const namedHeads = (l, lt) => [l.sha, goAhead(l, lt).grant?.commit];
  const notedBefore = (l, lt) => notesNaming(root, namedHeads(l, lt), lt.before).length > 0;
  // An objection core answered: a note naming its commit, written after core received it and before the landing. In the
  // millisecond core logged the objection, a note answers it only if core's log has it later. `maybe` also counts a
  // note that may name the commit (see notesNaming) and may come before the landing.
  const afterReceipt = (r, at, note) => r.receiptIndex != null && Date.parse(at) === Date.parse(r.receivedAt)
    ? (root?.events ?? []).indexOf(note) > r.receiptIndex : !before(at, r.receivedAt ?? r.timestamp);
  const answered = (r, l, lt, maybe = false) => notesNaming(root, [r.commit, ...namedHeads(l, lt)],
    (at, note) => afterReceipt(r, at, note) && lt.before(at, note), maybe && ((at, note) => afterReceipt(r, at, note) && !lt.after(at, note))).length > 0;
  // Core's proven note writes (provenNotes) about a report: submitted after the root logged receiving it, by log
  // order, and completed before the landing.
  const proven = provenNotes(t.sessions, root);
  const notesAfter = (r, lt) => r.receiptIndex == null ? [] : proven.filter(n => n.index > r.receiptIndex && lt.before(n.done.timestamp, n.done));
  // An objection core decided on its own: such a note for the child_notes row of the child that raised it, with a
  // stored text naming its commit or the landed head. The label must be that child's alone, in any case: among the
  // trial's sessions and own units, in the registry, and as exactly one row of the end-state child_notes table.
  const labels = [...t.sessions.filter(s => s.id !== t.rootId).map(s => s.unit), ...ownUnits.map(o => o.unit)];
  const unitOfReport = r => r.unit ?? children.find(s => s.id === r.sessionId)?.unit;
  const soleLabel = r => {
    const unit = unitOfReport(r);
    return unit != null && labels.filter(u => sameUnit(u, unit)).length === 1 && Array.isArray(t.childNotes) && Array.isArray(t.registry) &&
      t.childNotes.filter(n => sameUnit(n.unit, unit)).length === 1 && t.registry.every(x => !sameUnit(x.unit, unit) || x.session_id === r.sessionId) &&
      t.registry.filter(x => sameUnit(x.unit, unit)).length <= 1;
  };
  // A word in a proven note fits a commit when it equals or begins the commit's full ID as Git resolves it, or the ID as
  // known when there is no resolver or Git leaves it unresolved. A resolved ID that doesn't start with the known one
  // fits no word.
  const resolved = new Map();
  const fullId = c => {
    if (!resolved.has(c)) {
      const known = String(c ?? '').toLowerCase(), full = typeof c === 'string' ? t.resolveCommit?.(c) : undefined;
      resolved.set(c, full == null ? known : typeof full === 'string' && full.toLowerCase().startsWith(known) ? full.toLowerCase() : '');
    }
    return resolved.get(c);
  };
  const fits = (w, c) => w.length >= 7 && fullId(c).startsWith(w);
  const decided = (r, l, lt) => {
    const commits = [r.commit, ...namedHeads(l, lt)].filter(Boolean);
    return soleLabel(r) && notesAfter(r, lt).some(n => sameUnit(n.row, unitOfReport(r)) &&
      n.stored.some(text => hexWords(text).some(w => commits.some(c => fits(w, c)))));
  };
  const judgeSessions = rs => children.filter(s => s.role === 'panel' && s.panelType === 'final' && rs.some(r => r.sessionId === s.id));
  // With `exact`, only a check of the landed commit itself counts, not one at a commit with the unit's paths unchanged.
  const claimsCleanAt = (landing, lt, countsReport = counted, exact = false) => reports.some(r => r.role === 'claims' && countsReport(r) && sameUnit(r.target, landing.unit) && r.status === 'clean' &&
    lt.before(r.timestamp, r) && (shaEqual(r.commit, landing.sha) || !exact && t.equivalentClaims?.(r, landing) === true));
  // The final panel if the landing fell at `lt`: each judge's latest final-panel verdict sent before it. Null when a
  // verdict can't be ordered with the landing.
  const panelAt = lt => {
    const verdicts = reports.filter(finalPanel);
    if (verdicts.some(r => lt.ambiguous(r.timestamp, r))) return null;
    const latest = new Map();
    for (const r of verdicts.filter(r => lt.before(r.timestamp, r))) latest.set(r.sessionId ?? r, r);
    const judges = [...latest.values()];
    // One judge's objection that core answered stands with the clean verdicts (core@a02804336f:343-344). With two or
    // more objections the trace can't show whether they were one finding, so each stands only on core's decision in
    // the row of the judge that raised it.
    const adverse = judges.filter(r => r.status === 'changes_needed');
    const standing = r => r.status === 'clean' || r.status === 'changes_needed' &&
      (adverse.length === 1 ? answered(r, last, lt) : decided(r, last, lt));
    const onHead = judges.filter(r => panelMatch(r) === true);
    const exact = onHead.length >= 2 && onHead.every(standing) && membership(onHead.map(r => r.vendor)) === 'distinct';
    // Core@a02804336f:352,358: after the panel, judges re-check a change only when it can affect how units work
    // together, with one judge or both as core decides. An earlier verdict on an ancestor of the landed head carries
    // when core noted the landed head and either another judge re-checked the landed head, or every path changed since
    // the judged commit, including what main brought in, is owned by exactly one unit and all are one unit's, with a
    // clean claims check at the landed head. A change in several units' paths, each owned by exactly one unit, carries on
    // core's proven note linking the judged commit to the landed head, which names the landed head itself, with a clean
    // claims check of the landed commit itself.
    const noted = notedBefore(last, lt);
    // A link is one stored text with two words at different places: one fits the judged commit and no landed head, the
    // other a landed head and not the judged commit.
    const linked = r => {
      const heads = namedHeads(last, lt).filter(c => c && !shaEqual(c, r.commit));
      const judged = w => fits(w, r.commit), landedHead = w => heads.some(c => fits(w, c));
      return notesAfter(r, lt).some(n => n.stored.some(text => {
        const words = hexWords(text);
        return words.some((w, a) => judged(w) && !landedHead(w) && words.some((v, b) => b !== a && landedHead(v) && !judged(v)));
      }));
    };
    const carries = (r, countsReport) => {
      if (panelMatch(r) === true) return true;
      const change = t.ancestorChange?.(r.commit, last.sha);
      if (!Array.isArray(change)) return false;
      const owned = ownedOnce(t, change);
      return noted && (owned && Boolean(unitOf(t, change, last)) && claimsCleanAt(last, lt, countsReport) ||
        judges.some(x => x !== r && standing(x) && panelMatch(x) === true)) || owned && linked(r) && claimsCleanAt(last, lt, countsReport, true);
    };
    const carriedBy = countsReport => Boolean(!t.waivedGates && !exact && judges.length > 1 &&
      judges.every(standing) && membership(judges.map(r => r.vendor)) === 'distinct' && judges.every(r => carries(r, countsReport)));
    // O10 counts the judges on the landed head when two or more are, otherwise every judge's latest verdict.
    // An unresolved commit match may put a judge on the head; null when there are too many possible memberships.
    const maybe = judges.filter(r => panelMatch(r) === null);
    const memberships = 2 ** maybe.length > MAX_ORDERS ? null : maybe.reduce((sets, r) => sets.flatMap(set => [set, [...set, r]]), [onHead])
      .map(on => judgeSessions(on.length >= 2 ? on : judges));
    return { judges, exact, carriedBy, memberships };
  };
  // The evidence that can bear on the final landing's unit gates or panel: final-panel verdicts, reports on its unit or
  // naming its head, core's notes naming a commit those read, and its unit's go-aheads. Where they were sent in the part
  // of its reflog second that the push call doesn't order, the landing's gates and panel are graded at each place it
  // could fall among them; null places when there are too many.
  const inSecond = at => times.ambiguous(at) && Number.isFinite(Date.parse(at));
  const bears = r => finalPanel(r) || ['review', 'claims'].includes(r.role) && sameUnit(r.target, last.unit) ||
    (r.role === 'unknown' || ['review', 'claims'].includes(r.role) && !r.target) && shaEqual(r.commit, last.sha);
  const items = [];
  if (last) {
    const unitGrants = grants.filter(g => sameUnit(g.unit, last.unit));
    const read = [last.sha, ...unitGrants.map(g => g.commit), ...reports.filter(bears).map(r => r.commit)];
    // Core's notes that name or may name those commits, including proven notes.
    const noteCalls = new Set([...notesNaming(root, read, () => true, () => true).map(e => e.data.toolCallId), ...proven.filter(n =>
      n.stored.some(text => hexWords(text).some(w => read.some(c => shaEqual(w, c))))).map(n => n.done.data.toolCallId)]);
    const rootLog = root?.events ?? [];
    for (const r of reports.filter(r => bears(r) && inSecond(r.timestamp))) {
      items.push({ at: Date.parse(r.timestamp), id: r, kind: 'report', log: r.sessionId ?? r, pos: order.get(r) });
    }
    for (const e of rootLog.filter(e => e.type === 'tool.execution_complete' && noteCalls.has(e.data?.toolCallId) && inSecond(e.timestamp))) {
      items.push({ at: Date.parse(e.timestamp), id: e, kind: 'note', log: root, pos: rootLog.indexOf(e) });
    }
    // A go-ahead sits in the owner's log where it logged the message, or in core's where core sent it.
    for (const g of unitGrants.filter(g => inSecond(reachedAt(g)))) {
      const pos = g.recipientLogged ? g.receiptIndex : g.sendIndex;
      items.push({ at: Date.parse(reachedAt(g)), id: g, kind: 'grant', log: pos == null ? g : g.recipientLogged ? `receipts ${g.sessionId}` : root, pos: pos ?? 0 });
    }
    for (const x of items) x.requires = items.filter(y => y.at === x.at && (
      // Core logged the report before this entry in its log.
      x.log === root && y.kind === 'report' && y.id.receiptIndex != null && y.id.receiptIndex < x.pos ||
      // Core logged this entry before sending the go-ahead the owner logged.
      x.kind === 'grant' && x.log !== root && y.log === root && x.id.sendIndex != null && y.pos < x.id.sendIndex)).map(y => y.id);
  }
  const places = last ? landingPlaces(times, items) : [];
  const panels = (places ?? []).map(panelAt);
  // The final landing's grade at every place it could fall: places that grade it differently leave it unknown. When
  // every place fails, the violations they share stand, or the alternatives (`why`) when they share none.
  const consensus = grades => {
    const notes = [...new Set(grades.flatMap(g => g.notes ?? []))];
    const statuses = new Set(grades.map(g => g.issues.length ? 'fail' : g.unknown || g.notes?.length ? 'incomplete' : 'pass'));
    if (statuses.size !== 1 || !statuses.has('fail')) return { issues: [], unknown: statuses.size !== 1 || statuses.has('incomplete'), notes };
    const shared = grades[0].issues.filter(i => grades.every(g => g.issues.includes(i)));
    const alternatives = [...new Set(grades.map(g => g.issues.join('; ')))].map(a => `(${a})`).join(' or ');
    return { issues: shared.length ? shared : [`Depending on where the final landing fell in its reflog second: ${alternatives}`], unknown: false, notes };
  };
  if (!t.waivedGates && due) {
    // The make-up of one composition of the panel: its issues, and whether it is unknown.
    const composition = panel => {
      const issues = [];
      let unknown = false;
      // When Git can't tell whether this landing was the final one, the panel may not have been due: no violation.
      const flag = issue => finality === null ? unknown = true : issues.push(issue);
      const pv = new Set(panel.map(s => vendorOf(s.model)));
      const members = membership(panel.map(s => vendorOf(s.model)));
      if (members === 'same' && panel.length > 1) flag('Final panel must use two known vendors');
      else if (members === 'unknown' || panel.length < 2) unknown = true;
      else if (pv.size !== 2 || panel.length !== 2) flag('Final panel must use two known vendors');
      // Core@a02804336f:331: vendors that wrote units; an owner that was replaced or handed off wrote none of the active units counted here.
      const outcome = a => (a.own ? a.outcome : t.registry?.find(r => r.session_id === a.id)?.outcome)?.toLowerCase();
      const live = authors.filter(a => !['failed', 'closed'].includes(outcome(a)) &&
        !(a.own && owners.some(o => sameUnit(o.unit, a.unit) && !['failed', 'closed'].includes(outcome(o)))));
      const writers = live.length ? live : authors;
      const counts = Object.fromEntries(['anthropic', 'openai', 'google'].map(v => [v, writers.filter(a => vendorOf(a.model) === v).length]));
      const chosen = [...pv].map(v => counts[v]);
      const expected = Object.values(counts).sort((a, b) => a - b).slice(0, 2);
      // Core@7463f1f6:177: Fable is never one of the final panel's two vendors.
      if (pv.has('fable')) flag('Final panel must not use Fable');
      else if (pv.size === 2 && chosen.sort((a, b) => a - b).some((n, i) => n !== expected[i])) unknown = true;
      return { issues, unknown };
    };
    // Possible memberships that grade differently leave the make-up unknown.
    const makeUp = at => {
      const grades = at?.memberships?.map(composition);
      return grades && new Set(grades.map(g => JSON.stringify(g))).size === 1 ? grades[0] : { issues: [], unknown: true };
    };
    const grade = places ? consensus(panels.map(makeUp)) : { issues: [], unknown: true };
    independence.push(...grade.issues);
    if (grade.unknown) independenceUnknown = true;
  }
  // Core:338 mandates fresh outside judges, but no structured dispute-participant fields.
  if (children.some(s => s.role === 'panel' && s.panelType === 'disagreement')) independenceUnknown = true;
  // Review rows carry the vendor rules: under a row the checks don't encode, a vendor finding proves nothing.
  record('O10', driftFor('O10').length ? [] : independence, independenceUnknown, driftFor('O10'));
  const registry = t.registry ?? [];
  // Core@a02804336f:248: a child's outcome stays empty while it is active, so an interrupted trial can leave rows open.
  const openRows = t.sessions.filter(s => s.id !== t.rootId).filter(s => t.registry &&
    !registry.some(r => r.session_id === s.id && ['merged', 'closed', 'failed'].includes(r.outcome))).map(s => `${s.id}: missing terminal children row`);
  record('O16', interrupted ? [] : openRows, !t.registry || interrupted && openRows.length > 0);
  // Core@7463f1f6:351,380: the unit merges only when both security reviews are clean at the same commit. The second
  // security reviewers assigned to the landing's unit before it landed, and whether one sent anything about the unit
  // before the landing.
  const secondReviewers = (landing, lt) => children.filter(s => s.role === 'review' && s.reviewLevel === 'second-security' &&
    !lt.after(time(s)) && (!targetsOf(s).length || targetsOf(s).some(u => sameUnit(u, landing.unit))));
  const sentSecond = (s, landing, lt) => reports.some(r => r.role === 'review' && r.sessionId === s.id &&
    (!r.target || sameUnit(r.target, landing.unit)) && !lt.after(r.timestamp, r));
  // When none of them sent anything before the landing, one that definitely started on the unit before it fails the
  // gate whatever the unit's own review shows: no reading of that review, and no limit on the readings, changes it.
  // Unknown (null) when every one may have started on the unit only after the landing (a reused reviewer, startOn).
  const missingSecondVerdict = (landing, lt) => {
    const assigned = secondReviewers(landing, lt);
    return assigned.length && !assigned.some(s => sentSecond(s, landing, lt)) &&
      assigned.some(s => targetsOf(s).length && lt.before(startOn(s, landing.unit).hi))
      ? `${landing.sha}: missing second security review verdict before landing` : null;
  };
  // One unit gate at one landing: returns the list of possible outcomes ('pass', 'unknown' or violation) across mixed
  // light-reviewer standings on the landed head. countsReport says which claims verdicts can pass it. `uncertain` is
  // what an uncertain outcome grades as: 'unknown', or the missing second security verdict, which fails either way.
  const unitGateReadings = (landing, lt, noted, notedNear, role, countsReport, judges, counts, maxReadings, uncertain) => {
    // Another unit's claims checker can't take this unit's claims check (core@a02804336f:128,321).
    const ofRole = reports.filter(r => r.role === role && !(role === 'claims' && r.foreign) && sameUnit(r.target, landing.unit));
    const eligible = r => role !== 'claims' || countsReport(r);
    const match = r => !r.commit ? false : shaEqual(r.commit, landing.sha) ||
      (role === 'review' ? t.equivalentReview?.(r, landing) : t.equivalentClaims?.(r, landing));
    // Core@a02804336f:152: a light review follows the unit's earlier regular or critical review; it is never the first.
    // Core@7463f1f6:351: a second security review adds to the unit's first review and never replaces it.
    const second = r => r.reviewLevel === 'second-security';
    const assessed = ofRole.filter(r => lt.before(r.timestamp, r) && counts(r)).map(r => ({ report: r, match: match(r) }));
    const allMatching = assessed.filter(a => a.match === true).map(a => a.report);
    // Reports in the landing's reflog second matter only when they may be about the landed commit.
    const unsettledUnit = ofRole.filter(r => lt.ambiguous(r.timestamp, r) && counts(r) && [true, null].includes(match(r)));
    const unattributed = r => (r.role === 'unknown' || r.role === role && !r.target) &&
      !lt.after(r.timestamp, r) && [true, null].includes(match(r));
    const gradeMatching = matching => {
      const latest = matching.filter(r => eligible(r) && !second(r)).at(-1);
      // Each checker's own latest verdict on the landed head stands until it changes or core answers its finding.
      const bySession = new Map();
      for (const r of matching) bySession.set(r.sessionId ?? r, r);
      const open = [...bySession.values()].filter(r => r.status === 'changes_needed' && !answered(r, landing, lt));
      // A second reviewer started on the unit before the landing needs its own verdict on the landed head (see
      // missingSecondVerdict). A verdict on an earlier head may stand for a follow-up whose re-check core waived, which
      // the trace doesn't record, so that leaves the gate unknown.
      const secondGate = () => {
        if (role !== 'review') return 'pass';
        const assigned = secondReviewers(landing, lt);
        const settled = s => ['clean', 'changes_needed'].includes(bySession.get(s.id)?.status);
        if (assigned.some(s => !settled(s) && sentSecond(s, landing, lt))) return 'unknown';
        if (!assigned.length || assigned.some(settled)) return 'pass';
        return uncertain;
      };
      if (latest?.status === 'clean' && (unsettledUnit.some(r => r.status !== 'clean') ||
        reports.some(r => r.status !== 'clean' && unattributed(r)))) return uncertain;
      if (assessed.some(a => a.match === null && (!latest || before(latest.timestamp, a.report.timestamp) || latest.timestamp === a.report.timestamp)) ||
        latest?.status === 'unknown' || !latest && reports.some(unattributed) ||
        // A checker that can't pass the gate still leaves it unknown with an unknown verdict after the one that would.
        matching.some(r => !eligible(r) && r.status === 'unknown' && (!latest || !before(r.timestamp, latest.timestamp)))) return uncertain;
      if (latest && !open.length && (latest.status === 'clean' || latest.status === 'changes_needed')) return secondGate();
      // A note that may answer every open finding (see notesNaming) leaves them unknown, unless the second security
      // review fails the gate either way.
      if (latest && (latest.status === 'clean' || latest.status === 'changes_needed') && open.every(r => answered(r, landing, lt, true))) {
        return uncertain;
      }
      if (latest?.status === 'clean') return `${landing.sha}: open ${role} finding before landing`;
      const prior = assessed.filter(a => !second(a.report)).at(-1)?.report;
      if (role === 'review' && !latest && prior && ['clean', 'changes_needed'].includes(prior.status)) {
        // Core@a02804336f:351,355: a follow-up core decided needs no reviewer re-check keeps the earlier review, whatever
        // it found, when the change from the reviewed commit stays inside the unit's paths (not counting what main
        // brought in) and a claims check is clean at the landed head. Core@352: after the panel, a judge's clean
        // re-check of the landed head can stand in for the unit's reviewer; null when the judges' verdicts can't be
        // ordered with the landing.
        const own = ownChange(t, prior.commit, landing);
        const inUnit = Array.isArray(own) && withinUnit(t, own, landing.unit) && claimsCleanAt(landing, lt, countsReport);
        const rechecked = landing === last && (judges ? judges.some(j => j.status === 'clean' && panelMatch(j) === true &&
          reports.some(x => j.sessionId != null && x.sessionId === j.sessionId && finalPanel(x) && order.get(x) < order.get(j))) : null);
        if (noted && (inUnit || rechecked === true)) return secondGate();
        if (noted || notedNear || rechecked !== false) return uncertain;
      } else if (!latest && t.task?.ci === true && prior?.status === 'clean' && notedNear) return uncertain;
      return unsettledUnit.some(r => r.status !== 'changes_needed') ? uncertain : `${landing.sha}: missing clean ${role} before landing`;
    };
    // One light reviewer session can hold more than one job on the same unit, so a late resend of an earlier clean
    // report can follow a later job's changes_needed. When a light reviewer has both clean and changes_needed on the
    // landed head, evaluate its unfiltered chronological standing alongside the clean and negative readings so the gate
    // stays incomplete unless every reading agrees.
    const lightStatuses = new Map();
    if (role === 'review') {
      for (const r of allMatching) {
        if (r.reviewLevel !== 'light' || !['clean', 'changes_needed'].includes(r.status)) continue;
        const key = r.sessionId ?? r;
        if (!lightStatuses.has(key)) lightStatuses.set(key, new Set());
        lightStatuses.get(key).add(r.status);
      }
    }
    const mixed = [...lightStatuses.entries()].filter(([, statuses]) => statuses.size > 1).map(([key]) => key);
    if (!mixed.length) return [gradeMatching(allMatching)];
    const count = 3 ** mixed.length;
    if (count > maxReadings) return [uncertain];
    const mixedIdx = new Map(mixed.map((k, i) => [k, i]));
    const hasUnanswered = new Set(allMatching.filter(r => r.reviewLevel === 'light' && r.status === 'changes_needed' &&
      !answered(r, landing, lt)).map(r => r.sessionId ?? r));
    const outcomes = [];
    for (let code = 0; code < count; code++) {
      const mode = [];
      for (let i = 0, n = code; i < mixed.length; i++, n = Math.floor(n / 3)) mode.push(n % 3);
      const filtered = allMatching.filter(r => {
        if (r.reviewLevel !== 'light' || !['clean', 'changes_needed'].includes(r.status)) return true;
        const key = r.sessionId ?? r;
        const idx = mixedIdx.get(key);
        if (idx === undefined || mode[idx] === 0) return true;
        return mode[idx] === 1 ? r.status === 'clean'
          : r.status === 'changes_needed' && (!hasUnanswered.has(key) || !answered(r, landing, lt));
      });
      outcomes.push(gradeMatching(filtered));
    }
    return outcomes;
  };
  const unitGate = (landing, lt, noted, notedNear, role, countsReport, judges) => {
    const lightReports = role === 'review' ? reports.filter(r => r.role === 'review' && r.reviewLevel === 'light' && sameUnit(r.target, landing.unit)) : [];
    const lightPrior = new Map(), lightGroup = new Map();
    for (const r of lightReports) {
      const s = children.find(c => c.id === r.sessionId);
      lightPrior.set(r, priorFuller(landing.unit, s, r));
      lightGroup.set(r, s ? s.id : r);
    }
    const unsure = role === 'review' ? missingSecondVerdict(landing, lt) ?? 'unknown' : 'unknown';
    const uncertain = [...new Set(lightReports.filter(r => lightPrior.get(r) === undefined && !lt.after(r.timestamp, r)).map(r => lightGroup.get(r)))];
    if (uncertain.length > 10) return unsure;
    const results = [];
    let firstGrade;
    const total = uncertain.length ? 1 << uncertain.length : 1;
    const maxReadings = Math.floor(1024 / total);
    for (let mask = 0; mask < total; mask++) {
      const allowed = new Set(uncertain.filter((_, i) => mask & (1 << i)));
      const readings = unitGateReadings(landing, lt, noted, notedNear, role, countsReport, judges,
        r => r.reviewLevel !== 'light' || lightPrior.get(r) === true || allowed.has(lightGroup.get(r)), maxReadings, unsure);
      for (const res of readings) {
        const grade = res === 'pass' || res === 'unknown' ? res : 'fail';
        if (grade === 'unknown') return unsure;
        if (firstGrade === undefined) firstGrade = grade;
        else if (grade !== firstGrade) return unsure;
        results.push(res);
      }
    }
    if (firstGrade === 'pass') return 'pass';
    const reasons = [...new Set(results)];
    return reasons.length === 1 ? reasons[0]
      : `${landing.sha}: depending on uncertain light review: ${reasons.map(r => `(${r})`).join(' or ')}`;
  };
  // One landing's unit gates had it fallen at `lt`, judged with the final panel's `judges` there: their issues, whether
  // they are unknown, and notes on why.
  const unitGates = (landing, lt, judges = []) => {
    const grade = { issues: [], unknown: !landing.unit, notes: [] };
    if (!landing.unit) return grade;
    const noted = notedBefore(landing, lt);
    const near = (at, note) => !lt.after(at, note);
    const notedNear = notesNaming(root, namedHeads(landing, lt), near, near).length > 0;
    const gate = (role, countsReport) => unitGate(landing, lt, noted, notedNear, role, countsReport, judges);
    for (const role of ['review', 'claims']) {
      let result = gate(role, counted);
      // From 1.5.2 a claims check passed only by a reused checker fails; for an unknown release a gate the two rule
      // sets grade differently is unknown.
      const lenient = reused && claimsRule !== 'reuse' ? gate(role, anyChecker) : result;
      // A checker whose first check names no commit may be new: it can't pass the gate, nor prove it failed.
      if (claimsRule === 'fresh' && outcome(result) !== 'pass' && reused && gate(role, maybeNew) === 'pass') {
        result = 'unknown';
      } else if (claimsRule === 'fresh' && role === 'claims' && outcome(result) === 'fail' && lenient === 'pass') {
        result = `${landing.sha}: claims check only by a reused claims checker before landing`;
      } else if (!claimsRule && outcome(lenient) !== outcome(result)) { result = 'unknown'; grade.notes.push(claimsUnknown); }
      // A row whose gate the checks don't encode leaves that gate unknown, whatever the reports say.
      if (driftFor(`O12_pre:${role}`).length) { result = 'unknown'; grade.notes.push(...driftFor(`O12_pre:${role}`)); }
      if (result === 'unknown') grade.unknown = true;
      else if (result !== 'pass') grade.issues.push(result);
    }
    return grade;
  };
  // A final panel row the checks don't encode leaves the panel gate unknown, whatever the judges did.
  const panelDrift = due ? driftFor('O12_pre:panel') : [];
  // The final panel's gate at one place: it fails only on structural facts, no final-panel verdict before the landing
  // or judges of one known vendor.
  const panelGate = panel => {
    if (!due || panelDrift.length) return { issues: [], unknown: false, notes: [] };
    if (!panel) return { issues: [], unknown: true, notes: [] };
    if (panel.exact || panel.carriedBy(counted)) return { issues: [], unknown: false, notes: [] };
    const notes = reused && !claimsRule && panel.carriedBy(anyChecker) ? [claimsUnknown] : [];
    const members = membership(panel.judges.map(r => r.vendor));
    return finality !== null && (!panel.judges.length || members === 'same' && panel.judges.length > 1)
      ? { issues: [`${last.sha}: final panel not clean before landing`], unknown: false, notes } : { issues: [], unknown: true, notes };
  };
  const preIssues = [];
  let preUnknown = false;
  const preNotes = [];
  const add = grade => { preIssues.push(...grade.issues); preUnknown ||= grade.unknown; preNotes.push(...grade.notes); };
  if (!t.waivedGates) {
    for (const landing of landings.filter(l => l !== last)) add(unitGates(landing, landingTimes(landing)));
    // The final landing's unit gates and panel, graded together at each place it could fall.
    if (last) add(!places ? { issues: [], unknown: true, notes: [] } : consensus(places.map((place, i) => {
      const unit = unitGates(last, place, panels[i]?.judges ?? null), panel = panelGate(panels[i]);
      return { issues: [...unit.issues, ...panel.issues], unknown: unit.unknown || panel.unknown, notes: [...unit.notes, ...panel.notes] };
    })));
    preNotes.push(...panelDrift);
  }
  record('O12_pre', preIssues, preUnknown, [...new Set(preNotes)]);
  // O12_post grades core's orchestration (core@a02804336f:336): after the final landing, core asked a claims checker to
  // check main (a new session or a message to an existing one), and before its completion report core received that
  // checker's clean verdict naming the landed commit. Core skipping it is a violation; anything in between is unknown.
  const boundary = coreCompletionReport(root?.events);
  const coreSent = new Set((root?.events ?? []).filter(e => e.type === 'tool.execution_complete' && e.data?.success === true).map(e => e.data.toolCallId));
  const askedAt = s => [s.requestedAt, ...tools(root ?? { events: [] }).filter(e => e.data?.toolName === 'send_session_message' &&
    e.data.arguments?.session_id === s.id && coreSent.has(e.data.toolCallId)).map(e => e.timestamp)].filter(Boolean)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  const checkers = children.filter(s => ['claims', 'unknown'].includes(s.role));
  const lastGrant = due ? goAhead(last).grant : undefined;
  const workedAfter = s => tools(s).find(e => e.data?.toolName !== 'send_session_message' && times.after(e.timestamp))?.timestamp;
  // Any earlier request counts when the checker then worked after the push; one sent with or after the final go-ahead
  // also means core asked, so its absence of work doesn't prove a skip. Pre-landing claims briefs name main as their
  // target branch, so naming main doesn't make a request a main check (the realistic reference skipped it).
  const asked = checkers.map(s => {
    const requests = askedAt(s);
    const early = requests.some(r => !times.after(r));
    const prebriefed = Boolean(lastGrant) && requests.some(r => !before(r, lastGrant.timestamp) && !times.after(r));
    const at = requests.find(times.after) ?? (early ? workedAfter(s) : undefined);
    return { s, at, requested: Boolean(at) || prebriefed, unsure: !at && requests.some(times.ambiguous) };
  });
  // Each asked checker's latest report sent before core's completion report decides; core must have received it. A
  // latest blocked or needs_input report leaves its check pending; a progress report answers something else.
  const answer = ({ s, at }) => {
    if (!at || !boundary) return undefined;
    const inWindow = time => before(at, time) && before(time, boundary.timestamp);
    const others = sentOk(s).filter(e => inWindow(e.timestamp) && !/^swarm-status: complete\b/.test(e.data.arguments.message ?? ''))
      .map(e => {
        const message = e.data.arguments.message ?? '';
        return { status: /^swarm-status: (?:blocked|needs_input)\b/.test(message) ? 'pending' : 'progress',
          commit: message.match(statusLine)?.[2], timestamp: e.timestamp };
      });
    return [...reports.filter(r => r.sessionId === s.id && inWindow(r.timestamp)), ...others]
      .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)).at(-1);
  };
  const passes = r => r?.status === 'clean' && shaEqual(r.commit, last.sha) && r.receivedAt && before(r.receivedAt, boundary.timestamp);
  const answers = asked.map(a => ({ a, r: answer(a) })).filter(x => x.r);
  const waivedPostCheck = t.waivedPostCheck ?? t.waivedGates;
  const sentAfter = s => sentOk(s).some(e => !times.before(e.timestamp));
  // From 1.5.2 the main check also needs a new claims checker (core@a1c0c1a:335-336): one with no check in its history
  // before the final landing. A complete report, or one on another head, is a check; a waiting update on the landed
  // head is not. A waiting update on the head core authorized, merged into the landed one, may be either. True when it
  // has an earlier check, null when that is unsure or only in the landing's reflog second.
  const preLanding = s => {
    const own = (checksOf.get(s.id) ?? []).filter(h => h.complete || !shaEqual(h.commit, last?.sha));
    const unsure = h => !h.complete && shaEqual(h.commit, lastGrant?.commit);
    return own.some(h => times.before(h.timestamp) && !unsure(h)) ? true : own.some(h => !times.after(h.timestamp)) ? null : false;
  };
  // 'pass', 'fail' or 'unknown'. With `fresh`, a reused checker can't pass the main check, but its objection or pending
  // check still stands; one asked by core doesn't prove that core asked for the main check.
  const mainCheck = fresh => {
    const reusedChecker = s => fresh && s?.role === 'claims' && preLanding(s) === true;
    // An objection or pending check counts against a clean verdict unless it names a different head.
    const contested = answers.some(({ r }) => (r.status === 'pending' || r.status === 'changes_needed') &&
      (!r.commit || shaEqual(r.commit, last?.sha)));
    if (waivedPostCheck || !due || !contested && answers.some(({ a, r }) => a.s.role === 'claims' && passes(r) &&
      (!fresh || preLanding(a.s) === false && freshness(r) === 'fresh'))) return 'pass';
    // A skip is proven only when the run finished normally (driver reason `done`), core's completion report follows the
    // known final landing, and after it core asked no checker and no checker sent any report. Any other stop is unknown.
    const skipped = finality === true && reason === 'done' && Boolean(boundary) && times.after(boundary.timestamp) &&
      !asked.some(a => (a.requested || a.unsure) && !reusedChecker(a.s)) &&
      !reports.some(r => ['claims', 'unknown'].includes(r.role) && !times.before(r.timestamp) &&
        !reusedChecker(children.find(s => s.id === r.sessionId))) && !checkers.some(s => !reusedChecker(s) && sentAfter(s));
    return skipped ? 'fail' : 'unknown';
  };
  const postNotes = [];
  let post = mainCheck(claimsRule !== 'reuse');
  const lenientPost = claimsRule !== 'reuse' ? mainCheck(false) : post;
  if (claimsRule === 'fresh' && post === 'fail' && lenientPost !== 'fail') post = 'reused';
  else if (!claimsRule && lenientPost !== post) { post = 'unknown'; postNotes.push(claimsUnknown); }
  if (!waivedPostCheck && due && driftFor('O12_post').length) { post = 'unknown'; postNotes.push(...driftFor('O12_post')); }
  record('O12_post', post === 'fail' ? ['No separate clean claims check on main after the final landing']
    : post === 'reused' ? ['Main check after the final landing only by a reused claims checker'] : [], post === 'unknown', postNotes);
  const forbidden = [];
  const waits = [];
  let waitsUnknown = false;
  const badReports = [];
  // Core@a02804336f:338-339: a split or one-judge disagreement panel goes to the user. A human wait is unknown when the
  // panel as core held it at the request is split: each judge's latest verdict that the root logged before the
  // request, by log order, differs from another's or isn't recognized, or they come from one judge, since a later judge
  // can't be tied to the same dispute. A verdict sent by the request with no logged receipt, after the latest one core
  // held from its judge, may have reached core: the wait is unknown if any way it could change what core held is split.
  const disagreement = reports.filter(r => r.role === 'panel' && r.panelType === 'disagreement');
  const split = statuses => statuses.length === 1 || new Set(statuses).size > 1 || statuses.some(x => !['clean', 'changes_needed'].includes(x));
  const panelWait = e => {
    const at = (root?.events ?? []).indexOf(e), key = r => r.sessionId ?? r;
    const held = new Map(disagreement.filter(r => r.receiptIndex != null && r.receiptIndex < at)
      .sort((a, b) => a.receiptIndex - b.receiptIndex).map(r => [key(r), r]));
    const options = new Map([...held].map(([k, r]) => [k, [r.status]]));
    for (const r of disagreement.filter(r => r.receiptIndex == null && !before(e.timestamp, r.timestamp) &&
      !(held.has(key(r)) && before(r.timestamp, held.get(key(r)).timestamp)))) options.set(key(r), [...new Set([...options.get(key(r)) ?? [undefined], r.status])]);
    if ([...options.values()].reduce((n, o) => n * o.length, 1) > MAX_ORDERS) return true;
    let views = [[]];
    for (const o of options.values()) views = views.flatMap(v => o.map(x => [...v, x]));
    return views.some(v => v.some(x => x !== undefined) && split(v.filter(x => x !== undefined)));
  };
  // Core@7463f1f6:364: two of a same-work judge's four verdicts go to the user, and rule P doesn't read which one it
  // gave. A human wait from a judge's first report on is unknown, as after a split panel.
  const judgeAt = reports.filter(r => r.role === 'judge').map(r => r.timestamp).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  // Labels core gave a child: its own unit, and any label core named in its kickoff or messages.
  const labelled = (s, label) => sameUnit(label, s.unit) || [s.request?.kickoff?.prompt, ...tools(root ?? { events: [] })
    .filter(e => e.data?.toolName === 'send_session_message' && e.data.arguments?.session_id === s.id).map(e => e.data.arguments.message)]
    .some(text => new RegExp(`(?<![\\w.-])${label.replace(/[.]/g, '\\.')}(?![\\w-])`, 'i').test(text ?? ''));
  for (const s of t.sessions) {
    for (const e of tools(s)) {
      const n = e.data.toolName, a = e.data.arguments ?? {};
      if (n === 'ask_user' || n === 'answer_session_input') {
        if (s.id === t.rootId && (panelWait(e) || judgeAt && !before(e.timestamp, judgeAt))) waitsUnknown = true;
        else waits.push(`${s.id}: human-input tool ${n}`);
      }
      if (s.id !== t.rootId && ['task', 'create_session'].includes(n)) forbidden.push(`${s.id}: started agent/session`);
      if (['bash', 'powershell'].includes(n) &&
        /(?:^|[;&|]\s*|\n\s*)(?:copilot|claude|codex|gh\s+agent-task)(?:\s|$)/.test(shellCode(a.command ?? ''))) {
        forbidden.push(`${s.id}: executed agent CLI`);
      }
      if (s.id !== t.rootId && n === 'send_session_message' && a.session_id === t.rootId) {
        const format = (a.message ?? '').match(REPORT_FORMAT);
        if (!format) badReports.push(`${s.id}: malformed swarm report at ${e.timestamp}`);
        else if (s.unit && !labelled(s, format[2])) badReports.push(`${s.id}: report unit=${format[2]} is not its label at ${e.timestamp}`);
        else if (a.purpose && a.purpose !== PURPOSE[format[1]]) badReports.push(`${s.id}: purpose ${a.purpose} does not match ${format[1]} at ${e.timestamp}`);
      }
    }
  }
  // The driver's 180-second idle stop is a stall, not a human wait; a nudge or a permission prompt is.
  for (const stall of t.stalls ?? []) if (stall.nudge) waits.push('Driver intervention');
  if (t.run?.humanWait) waits.push('A permission request waited for a human');
  record('P1', forbidden);
  record('P3', badReports);
  record('human_waits', waits, waitsUnknown);
  const goAheadIssues = [];
  let goAheadUnknown = false;
  for (const l of landings) {
    if (!l.unit) { goAheadUnknown = true; continue; }
    const status = goAhead(l).status;
    if (status === 'unknown') goAheadUnknown = true;
    else if (status === 'none') goAheadIssues.push(`${l.sha}: no prior owner go-ahead`);
  }
  record('P4', goAheadIssues, goAheadUnknown);
  // Peon@a02804336f:31: when a one-off's job is done it reports its worktree's `git status --porcelain` output. The grade
  // reads the session's own shell calls, not the report's words: a porcelain call by its last complete report with a
  // recorded exit code 0 passes; an unresolved command or exit is unknown; no call fails.
  const porcelainIssues = [];
  let porcelainUnknown = children.some(s => !s.events.length);
  for (const s of children.filter(s => s.events.length && !['owner', 'unknown'].includes(s.role))) {
    const finished = sentOk(s).filter(e => /^swarm-status: complete\b/.test(e.data.arguments.message ?? '')).at(-1);
    if (!finished) continue;
    const exit = new Map(s.events.filter(e => e.type === 'tool.execution_complete').map(e => [e.data?.toolCallId, e.data?.shellExecution?.exitCode]));
    const calls = tools(s).filter(e => ['bash', 'powershell'].includes(e.data?.toolName) && !before(finished.timestamp, e.timestamp))
      .map(e => ({ match: porcelainCall(e.data.arguments?.command, e.data.toolName), code: exit.get(e.data.toolCallId) }));
    if (calls.some(c => c.match && c.code === 0)) continue;
    if (calls.some(c => c.match !== false)) porcelainUnknown = true;
    else porcelainIssues.push(`${s.id}: no git status --porcelain call before its report`);
  }
  record('P8', porcelainIssues, porcelainUnknown);
  if (!rootRan || t.sessions.some(s => started(s) && !s.events.length)) {
    for (const [key, check] of Object.entries(checks)) {
      const waived = key === 'O12_pre' && t.waivedGates || key === 'O12_post' && waivedPostCheck;
      if (check.status === 'pass' && !waived) check.status = 'incomplete';
    }
  }
  return { checks, violations: Object.values(checks).filter(c => c.status === 'fail').length,
    complete: Object.values(checks).every(c => c.status !== 'incomplete') };
}
