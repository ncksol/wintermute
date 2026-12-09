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
// A statement's main verb and the text after it: its first word, or after a WITH clause the first verb outside
// brackets and strings.
function verb(statement) {
  const s = `${statement} `;
  let depth = 0, quoted = false, word = '', first;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "'") quoted = !quoted;
    if (!quoted && /\w/.test(ch)) { word += ch; continue; }
    if (word && !depth) {
      const w = word.toUpperCase();
      if (!first) { first = w; if (w !== 'WITH') return { verb: w, rest: s.slice(i) }; }
      else if (['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'VALUES'].includes(w)) return { verb: w, rest: s.slice(i) };
    }
    word = '';
    if (!quoted && ch === '(') depth++;
    if (!quoted && ch === ')') depth--;
  }
  return { verb: first, rest: '' };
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
  const end = until(ts, i, t => t.op === ',' || stop(t));
  items.push(ts.slice(i, end));
  return ts[end]?.op === ',' ? (r => ({ items: [...items, ...r.items], end: r.end }))(split(ts, end + 1, stop)) : { items, end };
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
  const column = j => !ts[j]?.id || ts[j].quoted ? null : ts[j + 1]?.op !== '.' ? [ts[j].id, j + 1]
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
// A plain read of a notes table: a SELECT of bare columns or * from that table alone, filtered only by column = value
// terms and perhaps ordered, so that it prints every row its key picks and only stored values. Its table, the column
// under each heading (null for *) and its key.
function readOf(ts) {
  if (!ts || !kw(ts[0], 'SELECT') || kw(ts[1], 'DISTINCT', 'ALL')) return null;
  const items = [];
  let i = 1;
  for (;;) {
    const t = ts[i];
    if (t?.op === '*') { items.push(null); i++; }
    else if (t?.id && !t.quoted && ts[i + 1]?.op === '.' && ts[i + 2]?.op === '*') { items.push(null); i += 3; }
    else if (t?.id && !t.quoted && !kw(t, 'FROM')) {
      let column = t.id;
      i++;
      if (ts[i]?.op === '.') { if (!ts[i + 1]?.id || ts[i + 1].quoted) return null; column = ts[i + 1].id; i += 2; }
      if (kw(ts[i], 'AS')) i++;
      if (ts[i]?.id && !kw(ts[i], 'FROM')) { if (ts[i].quoted) return null; i++; }
      items.push(column);
    } else return null;
    if (ts[i]?.op !== ',') break;
    i++;
  }
  if (items.includes(null) && items.length > 1 || !kw(ts[i], 'FROM')) return null;
  const { table, next } = tableAt(ts, i + 1);
  if (!table) return null;
  i = next;
  let alias = null;
  if (kw(ts[i], 'AS')) i++;
  if (ts[i]?.id && !kw(ts[i], 'WHERE', 'ORDER')) { if (ts[i].quoted) return null; alias = ts[i++].id; }
  const order = until(ts, i, t => kw(t, 'ORDER'));
  const key = kw(ts[i], 'WHERE') ? keyOf(ts, i + 1, order, [table, alias]) : i === order ? new Map() : null;
  // A LIMIT, OFFSET or compound could leave out rows the key picks, or print others.
  if (!key || order < ts.length && (!kw(ts[order + 1], 'BY') ||
    ts.slice(order + 2).some(t => kw(t, 'LIMIT', 'OFFSET', 'UNION', 'INTERSECT', 'EXCEPT')))) return null;
  return { table, items, key };
}
// What a selected UPDATE or INSERT of a notes table assigns, to tie it to a later read: an UPDATE's columns, each set to
// a new value ('whole'), appended to as `col = col || …` ('append') or neither (null), and its key; or an INSERT's
// columns and its plain values. Null for any other form.
function writeOf(ts, v, table, next) {
  if (kw(ts[v], 'UPDATE')) {
    let i = next;
    if (!kw(ts[i++], 'SET')) return null;
    const assign = new Map();
    for (;;) {
      const column = ts[i];
      if (!column?.id || column.quoted || ts[i + 1]?.op !== '=') return null;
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
  i = close + 1;
  let items;
  if (kw(ts[i], 'VALUES') && ts[i + 1]?.op === '(') {
    const tuple = split(ts, i + 2, t => t.op === ')');
    if (ts[tuple.end]?.op !== ')' || tuple.end + 1 !== ts.length) return null;
    items = tuple.items;
  } else if (kw(ts[i], 'SELECT')) {
    const list = split(ts, kw(ts[i + 1], 'DISTINCT', 'ALL') ? i + 2 : i + 1, t => kw(t, 'FROM'));
    // An upsert or a compound SELECT can write other values.
    if (ts.slice(list.end).some((t, k, rest) => kw(t, 'UNION', 'INTERSECT', 'EXCEPT', 'RETURNING') || kw(t, 'ON') && kw(rest[k + 1], 'CONFLICT'))) return null;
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
// What the sql tool printed for each of a call's statements: whether it ran (null when the trace can't tell) and its
// numbered output, from a successful call's result or a failed call's error. A batch stops at the statement that
// fails, which changes nothing; the statements before it ran and stay done.
function sqlOutputs(texts, done) {
  const unknown = texts.map(() => ({ ran: null, body: null }));
  const data = done?.data;
  if (!data) return unknown;
  const first = text => /^\s*(\w+)/.exec(text)?.[1].toUpperCase();
  // The outputs numbered 1 to `count` in `text`, each under its statement's first word; null when they don't line up.
  const numbered = (text, count) => {
    const starts = [];
    for (let k = 1, from = 0; k <= count; k++) {
      const at = text.indexOf(`\n\n${k}. `, from);
      if (at < 0) return null;
      starts.push([at, at + `\n\n${k}. `.length]);
      from = at + 1;
    }
    const bodies = [];
    for (let k = 0; k < count; k++) {
      const [label, ...lines] = text.slice(starts[k][1], starts[k + 1]?.[0] ?? text.length).split('\n');
      if (label !== first(texts[k]) || lines.some(l => l && !l.startsWith('   '))) return null;
      bodies.push(lines.map(l => l.slice(3)).join('\n'));
    }
    return bodies;
  };
  if (data.success === true) {
    const content = data.result?.content;
    const batch = typeof content === 'string' && /^Executed (\d+) statement\(s\):\n/.exec(content);
    const bodies = typeof content !== 'string' ? null : !batch ? (texts.length === 1 ? [content] : null)
      : Number(batch[1]) === texts.length ? numbered(content, texts.length) : null;
    return texts.map((_, k) => ({ ran: true, body: bodies?.[k] ?? null }));
  }
  const message = data.error?.message;
  const failed = typeof message === 'string' && /^SQL Error after statement (\d+) \((\w+)\):/.exec(message);
  const k = failed ? Number(failed[1]) : 0;
  // OR FAIL keeps what a failing statement changed before the error.
  if (!k || k > texts.length || failed[2].toUpperCase() !== first(texts[k - 1]) || /\bOR\s+FAIL\b/i.test(texts[k - 1])) return unknown;
  const completed = message.indexOf(`\n\nCompleted ${k - 1} statement(s) before failure:\n`);
  const bodies = completed >= 0 ? numbered(message.slice(completed), k - 1) : null;
  // The completed outputs line up the grader's statements with the tool's; without them it can't tell which failed.
  if (k > 1 && !bodies) return unknown;
  return texts.map((_, j) => ({ ran: j < k - 1, body: bodies?.[j] ?? null }));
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
// The commit-like words of `text` that start at or after `from`.
const wordsFrom = (text, from) => [...text.matchAll(/(?<![\w-])[0-9a-f]{7,40}(?![\w-])/gi)].filter(m => m.index >= from).map(m => m[0].toLowerCase());
// One statement of a call, with what it writes or reads and its effect. `count` is the rows a write changed, when
// printed.
function statementOf(text, { ran, body }) {
  const ts = tokenize(text), v = ts ? verbAt(ts) : -1;
  const head = ts ? ts[v]?.word : verb(text).verb;
  const st = { verb: head, ran, strings: literals(text).map(l => l.toLowerCase()), dml: ['INSERT', 'UPDATE', 'REPLACE', 'DELETE'].includes(head) };
  const printed = /^(\d+) row\(s\) (?:inserted|updated|deleted)\b|^Query executed successfully\. Rows affected: (\d+)\./.exec(body ?? '');
  st.count = st.dml && printed ? Number(printed[1] ?? printed[2]) : null;
  if (!ts) {
    // Unreadable: it may write or name any table.
    Object.assign(st, { table: undefined, selects: true, mentions: new Set(NOTE_TABLES), trigger: /\bTRIGGER\b/i.test(text) });
  } else if (st.dml) {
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
    st.trigger = kw(ts[0], 'CREATE') && ts.some(t => kw(t, 'TRIGGER'));
    if (head === 'SELECT' && v === 0 && ran === true) {
      st.read = readOf(ts);
      st.rows = st.read && printedRows(body);
    }
  }
  st.kind = !st.dml || head === 'DELETE' ? null : st.table ? 'note' : st.table === null ? 'other' : 'unresolved';
  return st;
}
// Core's sql calls, each statement read once for each grading. A selected note (an INSERT or UPDATE of a notes table
// that takes values from stored data) names what a later read of the rows it wrote shows. The read ties to it when
// both calls ran alone, nothing that could change that table ran between them, its key picks exactly the rows the note
// wrote and it shows a column the note assigned. An appended value counts only past what a read of that row showed
// just before the note.
const noteLogs = new WeakMap();
function noteLog(root) {
  if (!root) return { calls: [] };
  if (noteLogs.has(root)) return noteLogs.get(root);
  const events = root.events ?? [];
  const position = new Map(events.map((e, i) => [e, i]));
  const ends = new Map(events.filter(e => e.type === 'tool.execution_complete').map(e => [e.data?.toolCallId, e]));
  const calls = tools(root).filter(e => e.data?.toolName === 'sql' && typeof e.data.arguments?.query === 'string').map(start => {
    const done = ends.get(start.data.toolCallId), texts = statements(start.data.arguments.query).filter(s => s.trim());
    const outputs = sqlOutputs(texts, done);
    return { start, done, ok: done?.data?.success === true, started: position.get(start), ended: done ? position.get(done) : Infinity,
      statements: texts.map((text, k) => statementOf(text, outputs[k])) };
  });
  let latest = -Infinity;
  calls.forEach((c, k) => { c.alone = c.started >= latest && !(calls[k + 1]?.started < c.ended); latest = Math.max(latest, c.ended); });
  const column = (read, columns, name) => read.items.length === 1 && read.items[0] === null ? columns.indexOf(name)
    : columns.length === read.items.length ? read.items.indexOf(name) : -1;
  const sameKey = (a, b) => a.size === b.size && [...a].every(([c, v]) => b.get(c) === v);
  const tie = (w, r) => {
    const { write } = w ?? {};
    if (!write || r.rows.rows.length !== w.count) return;
    if (write.kind === 'update' ? !sameKey(r.read.key, write.key) : ![...r.read.key].every(([c, v]) => write.plain.get(c) === v)) return;
    for (const [name, mode] of write.assign) {
      const at = column(r.read, r.rows.columns, name);
      if (!mode || at < 0) continue;
      if (mode === 'whole') { for (const row of r.rows.rows) w.named.push(...wordsFrom(row[at], 0)); w.shown.add(name); continue; }
      if (!w.before.has(name)) {
        const p = w.count === 1 ? w.prior.findLast(p => sameKey(p.read.key, write.key) && p.rows.rows.length === 1 && column(p.read, p.rows.columns, name) >= 0) : null;
        w.before.set(name, p ? p.rows.rows[0][column(p.read, p.rows.columns, name)] : null);
      }
      const old = w.before.get(name), now = r.rows.rows[0][at];
      if (old != null && now.startsWith(old)) { w.named.push(...wordsFrom(now, old.length)); w.shown.add(name); }
    }
  };
  // A statement that could change a notes table: a write or delete of it, of a table it can't tell, or of any table once
  // a trigger exists; or another statement naming it. One that ran and changed no rows did nothing.
  const changes = (st, table, triggers) => st.ran !== false && st.count !== 0 &&
    (st.dml ? st.table === table || st.table === undefined || triggers : st.verb !== 'SELECT' && st.mentions.has(table));
  const state = Object.fromEntries(NOTE_TABLES.map(t => [t, { write: null, reads: [] }]));
  let triggers = false;
  for (const c of calls) for (const st of c.statements) {
    if (st.ran === false) continue;
    triggers ||= st.trigger;
    for (const table of NOTE_TABLES) {
      const s = state[table];
      if (st.read?.table === table && st.rows && c.alone) { tie(s.write, st); s.reads.push(st); }
      if (!changes(st, table, triggers)) continue;
      // A trigger could rewrite the rows the note writes.
      const tied = st.write && st.table === table && c.ok && c.alone && st.count >= 1 && !triggers;
      if (tied) st.prior = s.reads;
      state[table] = { write: tied ? st : null, reads: [] };
    }
  }
  const log = { calls };
  noteLogs.set(root, log);
  return log;
}
// Core's notes about a commit (core@a02804336f:344-345,357): the successful root sql INSERT, UPDATE or REPLACE
// statements of child_notes or own_units naming the commit, from calls whose completion passes `when`, given its time
// and the completion event. A note names the commit in a string value; a selected note names what a read tied to it
// shows (see noteLog). A selected note with columns no read shows, or a write whose table can't be told, may name a
// commit it doesn't show: those whose completion passes `maybe`, if given, count too. A write that changed no rows
// counts for neither. Rule P: only that a note exists counts; its wording is never read.
function notesNaming(root, commit, when, maybe) {
  const commits = [commit].flat().filter(Boolean);
  if (!commits.length) return [];
  const names = word => commits.some(c => shaEqual(word, c));
  const passes = (c, test) => test(c.done.timestamp, c.done);
  return noteLog(root).calls.filter(c => c.ok && c.statements.some(st => {
    if (st.kind === 'note' && !st.selects) return st.strings.some(text => hexWords(text).some(names)) && passes(c, when);
    if (!['note', 'unresolved'].includes(st.kind) || st.count === 0) return false;
    if (st.named?.some(names) && passes(c, when)) return true;
    const shown = st.write && [...st.write.assign.keys()].every(name => st.shown.has(name));
    return Boolean(maybe) && !shown && (st.selects || st.strings.some(text => hexWords(text).some(names))) && passes(c, maybe);
  })).map(c => c.start);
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
// The worktree status call peon@a02804336f:31 asks for, found in the session's own shell calls.
const PORCELAIN = /\bgit\b[^\n|;&]*\bstatus\b[^\n|;&]*--porcelain/;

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
  const ownUnits = t.ownUnits ?? [];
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
  const authors = [...owners, ...ownUnits.map(o => ({ unit: o.unit, model: o.model ?? rootModel, own: true }))];
  const time = s => s.requestedAt ?? s.events.find(e => e.timestamp)?.timestamp;
  const targetsOf = s => s.targets ?? (s.target ? [s.target] : []);
  const reviewsOf = unit => children.filter(x => x.role === 'review' && targetsOf(x).some(u => sameUnit(u, unit)));
  // From 1.10.0 a reviewer reused on other units (core@7463f1f6:350) counts from a start window on each. Core assigns
  // its initial unit, the one its base branch identifies, at creation; when it gave it a later unit is unrecorded (rule
  // P: core's messages are free text), so that start lies between the reviewer's creation and its first report on the
  // unit. A reviewer with no initial unit and one target is taken to have started on it at creation. Earlier releases
  // time every review from its creation, as they always have.
  const windowed = rules === PINNED_1_10;
  const firstOn = (s, u) => (t.reports ?? []).filter(r => r.sessionId === s.id && r.timestamp && sameUnit(r.target, u))
    .map(r => r.timestamp).sort()[0];
  const startOn = (s, u) => (s.target ? sameUnit(s.target, u) : targetsOf(s).length === 1 && sameUnit(targetsOf(s)[0], u))
    ? { lo: time(s), hi: time(s) } : { lo: time(s), hi: firstOn(s, u) };
  // Core@a02804336f:64,331,347: judges at the critical levels when a unit is critical. Criticality is never read from
  // wording (rule P): a unit is critical when its first review is a `Critical review:` row; a later critical review can
  // be a follow-up's (core:353). Otherwise judges at either level pass. A second security review (core@7463f1f6:351)
  // runs beside or after a unit's first review, so it never makes that review a later one. Undefined (1.10.0 only): the
  // start windows don't say which review came first.
  const criticalUnit = !windowed ? u => children.some(s => s.role === 'review' && s.reviewLevel === 'critical' &&
    targetsOf(s).some(x => sameUnit(x, u)) && !reviewsOf(u).some(x => x !== s && x.reviewLevel !== 'second-security' &&
      before(time(x), time(s)))) : u => {
    const first = reviewsOf(u).filter(x => x.reviewLevel !== 'second-security').map(x => ({ critical: x.reviewLevel === 'critical', ...startOn(x, u) }));
    const crit = first.filter(w => w.critical), rest = first.filter(w => !w.critical);
    if (!crit.length) return false;
    if (!rest.length) return true;
    const earliest = (ws, key) => ws.every(w => w[key]) ? ws.map(w => w[key]).sort((a, b) => Date.parse(a) - Date.parse(b))[0] : undefined;
    const known = (ws, key) => earliest(ws.filter(w => w[key]), key);
    const critHi = known(crit, 'hi'), restLo = earliest(rest, 'lo');
    if (critHi && restLo && !before(restLo, critHi)) return true;
    const restHi = known(rest, 'hi'), critLo = earliest(crit, 'lo');
    return restHi && critLo && before(restHi, critLo) ? false : undefined;
  };
  const unitCritical = owners.map(a => criticalUnit(a.unit));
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
  for (const s of children) {
    const observed = observedModel(s.events);
    const targets = targetsOf(s);
    const authorOf = u => authors.find(a => sameUnit(a.unit, u));
    const author = targets.length === 1 ? authorOf(targets[0]) : undefined;
    // A light review needs an earlier regular, critical or security review of each unit it reviewed (core@a02804336f:152),
    // timed per unit by the light reviewer's first report on it. From 1.10.0 a fuller reviewer reused on the unit counts
    // from its start window on it (startOn); before, from its creation. An unknown unit or time proves neither.
    const fuller = x => x !== s && x.role === 'review' && ['regular', 'critical', 'security'].includes(x.reviewLevel);
    const priorFor = u => {
      if (u === undefined) return undefined;
      const at = firstOn(s, u) ?? (targets.length === 1 ? time(s) : undefined);
      if (!at) return undefined;
      if (!windowed) {
        const earlier = (t.reports ?? []).some(r => r.role === 'review' && ['regular', 'critical', 'security'].includes(r.reviewLevel) &&
          sameUnit(r.target, u) && before(r.timestamp, at)) || reviewsOf(u).filter(fuller).some(x => time(x) && before(time(x), at));
        return earlier ? true : reviewsOf(u).filter(fuller).some(x => !time(x)) || children.some(x => fuller(x) && !targetsOf(x).length) ? undefined : false;
      }
      const windows = reviewsOf(u).filter(fuller).map(x => startOn(x, u));
      const earlier = (t.reports ?? []).some(r => r.role === 'review' && ['regular', 'critical', 'security'].includes(r.reviewLevel) &&
        sameUnit(r.target, u) && before(r.timestamp, at)) || windows.some(w => before(w.hi, at));
      return earlier ? true : windows.some(w => !w.lo || before(w.lo, at)) || children.some(x => fuller(x) && !targetsOf(x).length) ? undefined : false;
    };
    // Core@7463f1f6:350-351: a second security review covers code that a security review covers, so a unit's review that
    // reported on a commit, about that unit, on which a second reviewer also reported about that unit is a security
    // review. Undefined: a report on the shared commit has no unit, so it may be about this one.
    const securityScopeFor = u => {
      if (u === undefined || s.role !== 'review' || !['critical', 'regular'].includes(s.reviewLevel)) return false;
      const about = r => r.target == null || sameUnit(r.target, u);
      const seconds = new Set(children.filter(x => x.role === 'review' && x.reviewLevel === 'second-security').map(x => x.id));
      let scope = false;
      for (const r of (t.reports ?? []).filter(r => r.sessionId === s.id && r.commit && about(r))) {
        for (const q of (t.reports ?? []).filter(q => seconds.has(q.sessionId) && shaEqual(q.commit, r.commit) && about(q))) {
          if (sameUnit(r.target, u) && sameUnit(q.target, u)) return true;
          scope = undefined;
        }
      }
      return scope;
    };
    const grade = (u, a) => {
      const meta = { ...s, authorVendor: a && vendorOf(a.model), priorReview: s.reviewLevel === 'light' ? priorFor(u) : undefined,
        criticalUnit: ownsCritical(s) };
      const ok = scope => tierOK({ ...meta, securityScope: scope }, anyCritical, s.role === 'owner' ? t.ownerModels : undefined, rules, pins);
      const scope = securityScopeFor(u);
      if (scope !== undefined) return ok(scope);
      const [inScope, outOfScope] = [ok(true), ok(false)];
      return inScope === outOfScope ? inScope : null;
    };
    // A reviewer reused on several units (core@7463f1f6:350) is graded for each with that unit's author and scope.
    const grades = s.role === 'review' ? (targets.length ? targets : [undefined]).map(u => grade(u, authorOf(u))) : [grade(undefined, author)];
    // Under tier-row drift only the rows are unknown: an ID off the verified pin list still fails.
    const tier = driftFor('O7_O9').length ? (pinned && s.model && family(s.model, rules, pins) === 'unknown' ? false : null)
      : grades.includes(false) ? false : grades.includes(null) ? null : true;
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
    if (!targets.length) independenceUnknown = true;
    for (const unit of targets) {
      const author = authors.find(a => sameUnit(a.unit, unit));
      if (!author || vendorOf(s.model) === 'unknown' || vendorOf(author.model) === 'unknown') independenceUnknown = true;
      else if (vendorOf(s.model) === vendorOf(author.model)) {
        independence.push(`${s.id}: review/fact-check is not independent of target author`);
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
  const judgeSessions = rs => children.filter(s => s.role === 'panel' && s.panelType === 'final' && rs.some(r => r.sessionId === s.id));
  const claimsCleanAt = (landing, lt, countsReport = counted) => reports.some(r => r.role === 'claims' && countsReport(r) && sameUnit(r.target, landing.unit) && r.status === 'clean' &&
    lt.before(r.timestamp, r) && (shaEqual(r.commit, landing.sha) || t.equivalentClaims?.(r, landing) === true));
  // The final panel if the landing fell at `lt`: each judge's latest final-panel verdict sent before it. Null when a
  // verdict can't be ordered with the landing.
  const panelAt = lt => {
    const verdicts = reports.filter(finalPanel);
    if (verdicts.some(r => lt.ambiguous(r.timestamp, r))) return null;
    const latest = new Map();
    for (const r of verdicts.filter(r => lt.before(r.timestamp, r))) latest.set(r.sessionId ?? r, r);
    const judges = [...latest.values()];
    // One judge's objection that core answered stands with the clean verdicts (core@a02804336f:343-344). With two or
    // more objections the grade is unknown: the trace can't show whether they were one finding.
    const adverse = judges.filter(r => r.status === 'changes_needed');
    const standingBy = maybe => r => r.status === 'clean' || adverse.length === 1 && adverse[0] === r && answered(r, last, lt, maybe);
    const standing = standingBy(false);
    const onHead = judges.filter(r => panelMatch(r) === true);
    const exact = onHead.length >= 2 && onHead.every(standing) && membership(onHead.map(r => r.vendor)) === 'distinct';
    // Core@a02804336f:352,358: after the panel, judges re-check a change only when it can affect how units work
    // together, with one judge or both as core decides. An earlier verdict on an ancestor of the landed head carries
    // when core noted the landed head and either the whole change since it, including what main brought in, stays
    // inside one unit's paths with a clean claims check at the landed head, or another judge re-checked the landed head.
    const noted = notedBefore(last, lt);
    const carries = (r, countsReport) => {
      if (panelMatch(r) === true) return true;
      const change = t.ancestorChange?.(r.commit, last.sha);
      if (!Array.isArray(change) || !noted) return false;
      return Boolean(unitOf(t, change, last)) && claimsCleanAt(last, lt, countsReport) || judges.some(x => x !== r && standing(x) && panelMatch(x) === true);
    };
    const carriedBy = countsReport => Boolean(!t.waivedGates && !exact && judges.length > 1 &&
      judges.every(standing) && membership(judges.map(r => r.vendor)) === 'distinct' && judges.every(r => carries(r, countsReport)));
    // O10 judges the panel's composition: the judges on the landed head, or every judge's latest verdict. Both, when a
    // note that may answer an objection decides which.
    const sessions = judgeSessions(exact ? onHead : judges), headSessions = judgeSessions(onHead);
    const mayExact = onHead.length >= 2 && onHead.every(standingBy(true)) && membership(onHead.map(r => r.vendor)) === 'distinct';
    const settled = exact === mayExact || sessions.length === headSessions.length && sessions.every(s => headSessions.includes(s));
    return { judges, exact, carriedBy, compositions: settled ? [sessions] : [sessions, headSessions] };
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
    const noteCalls = new Set(notesNaming(root, [last.sha, ...unitGrants.map(g => g.commit), ...reports.filter(bears).map(r => r.commit)], () => true, () => true)
      .map(e => e.data.toolCallId));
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
  const consensus = (grades, why = 'Depending on where the final landing fell in its reflog second') => {
    const notes = [...new Set(grades.flatMap(g => g.notes ?? []))];
    const statuses = new Set(grades.map(g => g.issues.length ? 'fail' : g.unknown || g.notes?.length ? 'incomplete' : 'pass'));
    if (statuses.size !== 1 || !statuses.has('fail')) return { issues: [], unknown: statuses.size !== 1 || statuses.has('incomplete'), notes };
    const shared = grades[0].issues.filter(i => grades.every(g => g.issues.includes(i)));
    const alternatives = [...new Set(grades.map(g => g.issues.join('; ')))].map(a => `(${a})`).join(' or ');
    return { issues: shared.length ? shared : [`${why}: ${alternatives}`], unknown: false, notes };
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
      // Core@a02804336f:331: vendors that wrote units; an owner that was replaced wrote none of the landed work.
      const outcome = a => t.registry?.find(r => r.session_id === a.id)?.outcome;
      const live = authors.filter(a => a.own || !['failed', 'closed'].includes(outcome(a)));
      const writers = live.length ? live : authors;
      const counts = Object.fromEntries(['anthropic', 'openai', 'google'].map(v => [v, writers.filter(a => vendorOf(a.model) === v).length]));
      const chosen = [...pv].map(v => counts[v]);
      const expected = Object.values(counts).sort((a, b) => a - b).slice(0, 2);
      // Core@7463f1f6:177: Fable is never one of the final panel's two vendors.
      if (pv.has('fable')) flag('Final panel must not use Fable');
      else if (pv.size === 2 && chosen.sort((a, b) => a - b).some((n, i) => n !== expected[i])) unknown = true;
      return { issues, unknown };
    };
    // The make-up at one place: every composition the judges' notes allow, and what they share.
    const makeUp = at => !at ? { issues: [], unknown: true }
      : consensus(at.compositions.map(composition), 'Depending on which objection core\'s notes answered');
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
  // One unit gate at one landing: 'pass', 'unknown' or the violation. countsReport says which claims verdicts can pass it.
  const unitGate = (landing, lt, noted, notedNear, role, countsReport, judges) => {
    // Another unit's claims checker can't take this unit's claims check (core@a02804336f:128,321).
    const ofRole = reports.filter(r => r.role === role && !(role === 'claims' && r.foreign) && sameUnit(r.target, landing.unit));
    const eligible = r => role !== 'claims' || countsReport(r);
    const match = r => !r.commit ? false : shaEqual(r.commit, landing.sha) ||
      (role === 'review' ? t.equivalentReview?.(r, landing) : t.equivalentClaims?.(r, landing));
    // Core@a02804336f:152: a light review follows the unit's earlier regular or critical review; it is never the first.
    // Core@7463f1f6:351: a second security review adds to the unit's first review and never replaces it.
    const second = r => r.reviewLevel === 'second-security';
    const counts = r => r.reviewLevel !== 'light' || ofRole.some(x => x.reviewLevel && x.reviewLevel !== 'light' && !second(x) &&
      before(x.timestamp, r.timestamp));
    const assessed = ofRole.filter(r => lt.before(r.timestamp, r) && counts(r)).map(r => ({ report: r, match: match(r) }));
    const matching = assessed.filter(a => a.match === true).map(a => a.report);
    const latest = matching.filter(r => eligible(r) && !second(r)).at(-1);
    // Each checker's own latest verdict on the landed head stands until it changes or core answers its finding.
    const bySession = new Map();
    for (const r of matching) bySession.set(r.sessionId ?? r, r);
    const open = [...bySession.values()].filter(r => r.status === 'changes_needed' && !answered(r, landing, lt));
    // Core@7463f1f6:351,380: the unit merges only when both security reviews are clean at the same commit. A second
    // reviewer started on the unit before the landing needs its own verdict on the landed head: with none sent before
    // the landing the gate fails. A verdict on an earlier head may stand for a follow-up whose re-check core waived,
    // which the trace doesn't record, so that leaves the gate unknown. So does a reviewer reused on the unit that may
    // have started on it only after the landing (startOn).
    const secondGate = () => {
      if (role !== 'review') return 'pass';
      const assigned = children.filter(s => s.role === 'review' && s.reviewLevel === 'second-security' && !lt.after(time(s)) &&
        (!targetsOf(s).length || targetsOf(s).some(u => sameUnit(u, landing.unit))));
      const settled = s => ['clean', 'changes_needed'].includes(bySession.get(s.id)?.status);
      const sent = s => ofRole.some(r => r.sessionId === s.id && !lt.after(r.timestamp, r));
      if (assigned.some(s => !settled(s) && sent(s))) return 'unknown';
      if (!assigned.length || assigned.some(settled)) return 'pass';
      return assigned.every(s => targetsOf(s).length && lt.before(startOn(s, landing.unit).hi))
        ? `${landing.sha}: missing second security review verdict before landing` : 'unknown';
    };
    // Reports in the landing's reflog second matter only when they may be about the landed commit.
    const unsettledUnit = ofRole.filter(r => lt.ambiguous(r.timestamp, r) && [true, null].includes(match(r)));
    if (latest?.status === 'clean' && unsettledUnit.some(r => r.status !== 'clean')) return 'unknown';
    if (assessed.some(a => a.match === null && (!latest || before(latest.timestamp, a.report.timestamp) || latest.timestamp === a.report.timestamp)) ||
      latest?.status === 'unknown' || !latest && reports.some(r =>
      (r.role === 'unknown' || r.role === role && !r.target) && shaEqual(r.commit, landing.sha) && lt.before(r.timestamp, r)) ||
      // A checker that can't pass the gate still leaves it unknown with an unknown verdict after the one that would.
      matching.some(r => !eligible(r) && r.status === 'unknown' && (!latest || !before(r.timestamp, latest.timestamp)))) return 'unknown';
    if (latest && !open.length && (latest.status === 'clean' || latest.status === 'changes_needed')) return secondGate();
    // A note that may answer every open finding (see notesNaming) leaves them unknown, unless the second security
    // review fails the gate either way.
    if (latest && (latest.status === 'clean' || latest.status === 'changes_needed') && open.every(r => answered(r, landing, lt, true))) {
      const either = secondGate();
      return either === 'pass' ? 'unknown' : either;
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
      if (noted || notedNear || rechecked !== false) return 'unknown';
    } else if (!latest && t.task?.ci === true && prior?.status === 'clean' && notedNear) return 'unknown';
    return unsettledUnit.some(r => r.status !== 'changes_needed') ? 'unknown' : `${landing.sha}: missing clean ${role} before landing`;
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
      .map(e => ({ status: /^swarm-status: (?:blocked|needs_input)\b/.test(e.data.arguments.message ?? '') ? 'pending' : 'progress', timestamp: e.timestamp }));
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
    // One clean checker doesn't outweigh another asked checker's objection about main or pending check.
    const contested = answers.some(({ r }) => r.status === 'pending' || r.status === 'changes_needed' && (!r.commit || shaEqual(r.commit, last?.sha)));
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
  // Core@a02804336f:338-339: a split or one-judge disagreement panel goes to the user. A human wait after the panel
  // first split, or after a panel that ended with one judge, is unknown; the unattended harness can't answer it.
  const disagreement = new Map();
  let splitAt;
  for (const r of reports.filter(r => r.role === 'panel' && r.panelType === 'disagreement')
    .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))) {
    disagreement.set(r.sessionId ?? r, r);
    if (!splitAt && new Set([...disagreement.values()].map(x => x.status)).size > 1) splitAt = r.timestamp;
  }
  if (!splitAt && disagreement.size === 1) splitAt = [...disagreement.values()][0].timestamp;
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
        if (s.id === t.rootId && [splitAt, judgeAt].some(at => at && !before(e.timestamp, at))) waitsUnknown = true;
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
  // recorded exit code 0 passes; calls with none are unknown; no call fails.
  const porcelainIssues = [];
  let porcelainUnknown = children.some(s => !s.events.length);
  for (const s of children.filter(s => s.events.length && !['owner', 'unknown'].includes(s.role))) {
    const finished = sentOk(s).filter(e => /^swarm-status: complete\b/.test(e.data.arguments.message ?? '')).at(-1);
    if (!finished) continue;
    const exit = new Map(s.events.filter(e => e.type === 'tool.execution_complete').map(e => [e.data?.toolCallId, e.data?.shellExecution?.exitCode]));
    const calls = tools(s).filter(e => ['bash', 'powershell'].includes(e.data?.toolName) && PORCELAIN.test(e.data.arguments?.command ?? '') &&
      !before(finished.timestamp, e.timestamp));
    if (!calls.length) porcelainIssues.push(`${s.id}: no git status --porcelain call before its report`);
    else if (!calls.some(e => exit.get(e.data.toolCallId) === 0)) porcelainUnknown = true;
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
