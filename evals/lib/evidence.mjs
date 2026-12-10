import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { usageCost } from './metrics.mjs';
import { shaEqual, gradeTrace, observedModel, coreFinalMessage, collapseOwnUnits } from './trace.mjs';
import { delegationMetadata, modelRules, modelPins, usesPinnedModels, claimsCheckers } from './policy.mjs';
import { extractReports, reportStatus } from './reports.mjs';
import { taskConfig } from './tasks.mjs';
import { accountGate, describeGate, readWsFrames } from './account.mjs';
import { assertCleanBytes } from './security.mjs';
import { sessionStateDir } from './session-ids.mjs';

const readJSON = p => fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
const readEvents = p => fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
function rows(dbPath, table) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { return db.prepare(`SELECT * FROM "${table}"`).all(); } finally { db.close(); }
}

export function agentTools(plugin) {
  const dir = path.join(plugin, 'com.github.copilot/agents');
  return Object.fromEntries(['core', 'peon'].map(role => {
    const text = fs.readFileSync(path.join(dir, `wintermute-${role}.agent.md`), 'utf8');
    const inline = text.match(/^tools:\s*(\[.+\])$/m);
    if (inline) return [role, JSON.parse(inline[1])];
    // A YAML block list: tools:, then one "- name" per line.
    const block = text.match(/^tools:[ \t]*\r?\n((?:[ \t]+-[ \t]+\S.*\r?\n?)+)/m);
    if (!block) throw new Error('Unsupported agent tools frontmatter');
    return [role, block[1].split(/\r?\n/).filter(l => l.trim()).map(l => l.replace(/^[ \t]+-[ \t]+/, '').trim().replace(/^(["'])(.*)\1$/, '$2'))];
  }));
}

export { reportStatus };
// The grading rules a result was graded under: this code, the hidden-test verifier, and the task configuration and
// hidden tests the grade read. Rows graded under different rules are never compared.
const files = dir => fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String).sort()
  .filter(f => fs.statSync(path.join(dir, f)).isFile()).map(f => [f, fs.readFileSync(path.join(dir, f))]) : [];
const GRADER = [...['evidence.mjs', 'metrics.mjs', 'policy.mjs', 'reports.mjs', 'retired-heads.mjs', 'session-ids.mjs', 'tasks.mjs', 'trace.mjs'].map(f => [`lib/${f}`, fs.readFileSync(new URL(f, import.meta.url))]),
  ...files(fileURLToPath(new URL('../verifier/', import.meta.url))).map(([f, bytes]) => [`verifier/${f}`, bytes])];
const digest = (entries, extra = '') => {
  const hash = createHash('sha256');
  for (const [file, bytes] of entries) hash.update(file).update('\0').update(bytes);
  return hash.update(extra).digest('hex').slice(0, 16);
};
// `<grader code>:<task>`: the code digest is shared by every task; the task digest covers its configuration and hidden tests.
export function scorer(task) {
  const { dir, ...config } = task ?? {};
  return `${digest(GRADER)}:${digest(dir ? files(path.join(dir, 'tests')).map(([f, b]) => [`tests/${f}`, b]) : [], JSON.stringify(config))}`;
}
export function scanOriginObjects(gitDir, exactSecrets = []) {
  const git = (...args) => execFileSync('git', ['--git-dir', gitDir, ...args], {
    stdio: 'pipe', maxBuffer: 32 * 1024 * 1024, timeout: 30000,
    env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_NO_REPLACE_OBJECTS: '1' },
  });
  for (const oid of String(git('cat-file', '--batch-all-objects', '--batch-check=%(objectname)')).trim().split('\n').filter(Boolean)) {
    assertCleanBytes(git('cat-file', '-p', oid), exactSecrets);
  }
}
// The primary Git bundle is trial output. Clone it, only if it is a regular file, into host-only storage with no
// inherited Git config, then scan every object the bundle carried, unreachable ones too, for the credential. Graph
// evidence and hidden tests use only this clone, never a Git directory the trial left behind.
export function cloneOriginBundle(bundle, gitDir, exactSecrets = []) {
  if (!fs.lstatSync(bundle).isFile()) throw new Error('Primary Git bundle is not a regular file');
  try {
    execFileSync('git', ['clone', '--bare', '--quiet', bundle, gitDir], { stdio: 'pipe', timeout: 120000,
      env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_NO_REPLACE_OBJECTS: '1' } });
    scanOriginObjects(gitDir, exactSecrets);
  } catch (error) {
    fs.rmSync(gitDir, { recursive: true, force: true });
    throw error;
  }
  return gitDir;
}
export function isLandingReport(summary) {
  return /\b(?:has|is|have)\s+landed\b|\blanded(?: on)? origin\/main|\borigin\/main (?:is now|=)/i.test(summary);
}
// The pre-change smoke kickoff had this v3 inputs digest.
// Earlier identity formats predate the change; use the original run identity, not a re-score's upgraded identity.
const LEGACY_SMOKE_INPUTS = 'da4e2b33321c246bfed2c0ab93540c581bc54788f0b50696179e0e355633a456';
// options.originGitDir is the repository the host built from a verified bundle, or null when there is none: graph
// evidence is then unavailable. Hosts always pass it, so a Git directory the trial left in dir is never used; the
// dir/origin-check.git default serves only fixtures that build their own repository there.
export function loadEvidence(dir, taskId, tools, options = {}) {
  const { retiredGitDir } = options;
  const originGitDir = Object.hasOwn(options, 'originGitDir') ? options.originGitDir : path.join(dir, 'origin-check.git');
  const task = taskConfig(taskId);
  const run = readJSON(path.join(dir, 'run-result.json'));
  const identity = run?.identity;
  const smokeRequiresPostCheck = task.id === 'smoke' && identity?.identityVersion >= 3 &&
    Boolean(identity.inputs) && identity.inputs !== LEGACY_SMOKE_INPUTS;
  const agentFile = path.join(dir, 'wintermute-core.agent.md');
  const coreAgent = fs.existsSync(agentFile) ? fs.readFileSync(agentFile, 'utf8') : null;
  const rules = modelRules(run?.source, coreAgent);
  const pins = usesPinnedModels(rules) ? modelPins(run?.source, coreAgent) : null;
  const database = fs.existsSync(path.join(dir, 'data.db'))
    ? { sessions: rows(path.join(dir, 'data.db'), 'sessions'), workspaces: rows(path.join(dir, 'data.db'), 'workspaces'),
      projects: rows(path.join(dir, 'data.db'), 'projects') }
    : readJSON(path.join(dir, 'db-extract.json'));
  if (!database?.sessions) throw new Error('Missing session database evidence');
  const rootId = run?.rootId ?? database.sessions.find(s => s.agent === 'wintermute:wintermute-core')?.id;
  const projectId = database.workspaces?.find(w => w.session_id === rootId)?.project_id;
  const defaultBranch = database.projects?.find(p => p.id === projectId)?.default_branch;
  // Session ids are the trial's own data: one that is not a plain folder name fails the grade (lib/session-ids.mjs).
  const state = rootId == null ? null : sessionStateDir(dir, rootId);
  const rootDb = state && path.join(state, 'session.db');
  const tables = rootDb && fs.existsSync(rootDb) ? rows(rootDb, 'sqlite_master').map(r => r.name) : [];
  const registry = tables.includes('children') ? rows(rootDb, 'children') : null;
  const notes = tables.includes('child_notes') ? rows(rootDb, 'child_notes') : [];
  // Core@a02804336f:45: core's own commits are units in own_units, never in children.
  const ownRows = tables.includes('own_units') ? rows(rootDb, 'own_units') : [];
  const lower = v => String(v ?? '').toLowerCase();
  const allSessions = database.sessions.filter(s => s.id === rootId ||
    (registry?.some(r => r.session_id === s.id)) ||
    database.workspaces?.some(w => w.session_id === s.id && w.creator_session_id === rootId));
  const rootEvents = state ? readEvents(path.join(state, 'events.jsonl')) : [];
  const starts = rootEvents.filter(e => e.type === 'tool.execution_start');
  const completions = rootEvents.filter(e => e.type === 'tool.execution_complete' && e.data.success === true);
  const requests = new Map();
  for (const e of starts.filter(e => e.data.toolName === 'create_session')) {
    const response = completions.find(c => c.data.toolCallId === e.data.toolCallId);
    const id = response?.data.result?.content?.match(/\(id: ([a-f0-9-]{36})\)/)?.[1];
    if (id) requests.set(id, { request: e.data.arguments, timestamp: e.timestamp });
  }
  const sessions = allSessions.map(s => {
    const reg = registry?.find(r => r.session_id === s.id);
    const { request, timestamp: requestedAt } = requests.get(s.id) ?? {};
    const metadata = s.id === rootId ? { role: 'core' } : delegationMetadata(reg, notes.find(n => lower(n.unit) === lower(reg?.unit)));
    const role = metadata.role;
    return { ...metadata, id: s.id, agent: s.agent, unit: reg?.unit, role,
      model: request?.kickoff?.model ?? s.model, effort: request?.kickoff?.reasoning_effort ?? s.reasoning_effort,
      baseBranch: request?.base_branch ?? reg?.base_branch ?? defaultBranch,
      databaseModel: s.model, request, requestedAt,
      events: readEvents(path.join(sessionStateDir(dir, s.id), 'events.jsonl')), databaseNano: s.total_nano_aiu };
  });
  // Core@a02804336f:91: a child whose workspace never started has no events, and core ends its row.
  for (const s of sessions) {
    if (s.id !== rootId && !s.events.length && ['failed', 'closed'].includes(registry?.find(r => r.session_id === s.id)?.outcome)) s.neverStarted = true;
  }
  const rootModel = rootEvents.find(e => e.type === 'session.usage_record')?.data?.usage?.model ??
    rootEvents.find(e => e.type === 'session.start')?.data?.selectedModel;
  const ownUnits = collapseOwnUnits(ownRows, rootModel);
  const nonEmpty = v => { const s = String(v ?? '').trim(); return s || null; };
  const isDefaultBranch = b => !b || b === 'main' || (Boolean(defaultBranch) && b === defaultBranch);
  const escapeRe = v => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hexWords = text => (String(text ?? '').match(/(?<![A-Za-z0-9_])[a-f0-9]{7,40}(?![A-Za-z0-9_])/gi) ?? []).map(w => w.toLowerCase());
  const namesBranch = (text, branch) => {
    if (isDefaultBranch(branch)) return false;
    const esc = escapeRe(branch);
    const tail = '(?![A-Za-z0-9_/-]|\\.[A-Za-z0-9_])';
    if (/[/_.-]/.test(branch)) return new RegExp(`(?<![A-Za-z0-9_.-])${esc}${tail}`, 'i').test(text);
    return new RegExp(`(?:\\bbranch(?:\\s*[:=]\\s*|\\s+)(?:\`${esc}\`|["']${esc}["']|${esc}${tail})|\\borigin/${esc}${tail}|(?<!\`)\`${esc}\`(?!\`))`, 'i').test(text);
  };
  const namesUnit = (text, unit) => {
    if (!unit) return false;
    const esc = escapeRe(unit);
    const tail = '(?![A-Za-z0-9_/-]|\\.[A-Za-z0-9_])';
    const labeled = new RegExp(`\\bunit(?:\\s*[:=]\\s*|\\s+)(?:\`${esc}\`|["']${esc}["']|${esc}${tail})`, 'i');
    if (isDefaultBranch(unit)) return labeled.test(text);
    return labeled.test(text) || new RegExp(`(?<!\`)\`${esc}\`(?!\`)`, 'i').test(text);
  };
  const resolveAuthorMatches = (matches, at, { preferLive = false } = {}) => {
    let pool = [...new Map(matches.map(m => [`${m.authorId}:${lower(m.unit)}`, m])).values()];
    if (!pool.length) return null;
    if (pool.length === 1) return { unit: pool[0].unit, authorId: pool[0].authorId };
    let units = [...new Map(pool.map(m => [lower(m.unit), m.unit])).values()];
    if (units.length > 1) {
      if (!preferLive) return null;
      pool = pool.filter(m => !['failed', 'closed'].includes(lower(m.outcome)));
      units = [...new Map(pool.map(m => [lower(m.unit), m.unit])).values()];
      if (units.length !== 1) return null;
      if (pool.length === 1) return { unit: pool[0].unit, authorId: pool[0].authorId };
    }
    if (at) {
      const existing = pool.filter(m => !m.requestedAt || Date.parse(m.requestedAt) <= Date.parse(at));
      if (existing.length) pool = existing;
    }
    if (pool.length === 1) return { unit: pool[0].unit, authorId: pool[0].authorId };
    if (preferLive) {
      const live = pool.filter(m => !['failed', 'closed'].includes(lower(m.outcome)));
      if (live.length === 1) return { unit: live[0].unit, authorId: live[0].authorId };
    }
    return { unit: units[0], authorId: undefined };
  };
  const baseAuthorEntries = [
    ...sessions.filter(a => a.role === 'owner').map(a => {
      const reg = registry?.find(r => r.session_id === a.id);
      const branch = nonEmpty(reg?.branch);
      return { authorId: a.id, unit: a.unit, branches: branch ? [branch] : [], outcome: nonEmpty(reg?.outcome),
        requestedAt: a.requestedAt, commits: [] };
    }),
    ...ownUnits.map(o => ({ authorId: 'core', unit: o.unit, branches: o.branches, outcome: o.outcome,
      requestedAt: null, commits: [...o.commits] })),
  ];
  const checkerRoles = ['review', 'claims'];
  for (const s of sessions.filter(s => checkerRoles.includes(s.role))) {
    // Core:319,325 mandates the target's branch as base_branch; default branches (main/unset) never attribute alone.
    const base = nonEmpty(s.request?.base_branch ?? registry?.find(r => r.session_id === s.id)?.base_branch);
    if (!isDefaultBranch(base)) {
      const resolved = resolveAuthorMatches(baseAuthorEntries.filter(a => a.branches.includes(base)), s.requestedAt, { preferLive: true });
      if (resolved) { s.target = resolved.unit; s.targetAuthor = resolved.authorId; }
    }
  }
  const reports = extractReports(sessions, rootId, rules, pins);
  reports.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  const sessionById = new Map(sessions.map(s => [s.id, s]));
  for (const r of reports) {
    const s = sessionById.get(r.sessionId);
    if (s?.target && r.target && lower(r.target) === lower(s.target)) r.targetAuthor = s.targetAuthor;
  }
  // Attach child owners' reported commits so commit matching covers both child-owned and coordinator-owned units.
  const authorEntries = baseAuthorEntries.map(a => a.authorId === 'core' ? a : {
    ...a,
    commits: [...new Set(reports.filter(r => r.sessionId === a.authorId && r.commit).map(r => r.commit.toLowerCase()))],
  });
  const analyzeText = (text, at) => {
    if (!text) return { units: [], resolved: null };
    const words = hexWords(text);
    const commitMatches = words.length ? authorEntries.filter(a => a.commits.some(c => words.some(w => shaEqual(c, w)))) : [];
    const branchMatches = authorEntries.filter(a => a.branches.some(b => namesBranch(text, b)));
    const unitMatches = authorEntries.filter(a => namesUnit(text, a.unit));
    const units = [...new Map([...commitMatches, ...branchMatches, ...unitMatches].map(m => [lower(m.unit), m.unit])).values()];
    if (units.length !== 1) return { units, resolved: null };
    const resolved = commitMatches.length ? resolveAuthorMatches(commitMatches, at)
      : branchMatches.length ? resolveAuthorMatches(branchMatches, at, { preferLive: true })
      : resolveAuthorMatches(unitMatches, at);
    return { units, resolved };
  };
  const rootMessagesTo = new Map();
  for (const e of starts.filter(e => e.data.toolName === 'send_session_message' && e.data.arguments?.session_id && e.data.arguments?.message)) {
    const id = e.data.arguments.session_id;
    if (!rootMessagesTo.has(id)) rootMessagesTo.set(id, []);
    rootMessagesTo.get(id).push({ timestamp: e.timestamp, message: e.data.arguments.message });
  }
  const targetFromText = new Set();
  const reportFromText = new Set();
  // Creation-time target from kickoff brief (never post-creation messages, which attribute reports per report only so
  // start windows stay [time(s), firstOn(s, u)]).
  for (const s of sessions.filter(s => checkerRoles.includes(s.role) && !s.target)) {
    const sentMsgs = (rootMessagesTo.get(s.id) ?? []).map(m => m.message);
    const firstUser = s.events.find(e => e.type === 'user.message')?.data?.content;
    const isSentMessage = Boolean(firstUser && (/<cross_session_message\b/i.test(firstUser) ||
      sentMsgs.some(msg => firstUser === msg || firstUser.includes(msg))));
    const briefTexts = [...new Set([s.request?.kickoff?.prompt ?? s.request?.prompt,
      firstUser && !isSentMessage ? firstUser : null].filter(Boolean))];
    const briefAnalyses = briefTexts.map(text => analyzeText(text, s.requestedAt));
    if (briefAnalyses.some(a => a.units.length > 1)) continue;
    const briefHits = briefAnalyses.map(a => a.resolved).filter(Boolean);
    const briefUnits = [...new Map(briefHits.map(h => [lower(h.unit), h.unit])).values()];
    if (briefUnits.length === 1) {
      const briefAuthors = [...new Set(briefHits.map(h => h.authorId).filter(Boolean))];
      s.target = briefUnits[0];
      s.targetAuthor = briefAuthors.length === 1 ? briefAuthors[0] : undefined;
      targetFromText.add(s.id);
    }
  }
  // Message text never overrides a base_branch target. For a brief-only target, stamp it only on reports before the
  // first later root message naming a different unit; leave later (or unorderable) reports unattributed unless commit
  // evidence below identifies their unit. When neither base_branch nor brief names a unit, attribute reports from the
  // session's first uniquely named unit in root messages only before any message naming a different unit.
  for (const s of sessions.filter(s => checkerRoles.includes(s.role))) {
    if (s.target && !targetFromText.has(s.id)) continue;
    const initial = s.target ? { unit: s.target, authorId: s.targetAuthor } : null;
    const unitMsgs = (rootMessagesTo.get(s.id) ?? [])
      .map((m, index) => ({ ...m, index, ts: Date.parse(m.timestamp), ...analyzeText(m.message, m.timestamp ?? s.requestedAt) }))
      .filter(m => m.units.length > 0);
    if (unitMsgs.every(m => Number.isFinite(m.ts))) unitMsgs.sort((a, b) => a.ts - b.ts || a.index - b.index);
    const hasUntimed = unitMsgs.some(m => !Number.isFinite(m.ts));
    if (initial) {
      const diffMsgs = unitMsgs.filter(m => m.units.some(u => lower(u) !== lower(initial.unit)));
      for (const r of reports.filter(r => r.sessionId === s.id)) {
        if (!diffMsgs.length) {
          r.target = initial.unit;
          r.targetAuthor = initial.authorId;
          reportFromText.add(r);
          continue;
        }
        const rTs = Date.parse(r.timestamp);
        if (!Number.isFinite(rTs) || hasUntimed || unitMsgs.some(m => m.ts === rTs)) {
          r.target = undefined;
          r.targetAuthor = undefined;
          continue;
        }
        const prior = unitMsgs.filter(m => m.ts < rTs);
        if (!prior.some(m => diffMsgs.includes(m))) {
          r.target = initial.unit;
          r.targetAuthor = initial.authorId;
          reportFromText.add(r);
        } else {
          r.target = undefined;
          r.targetAuthor = undefined;
        }
      }
      continue;
    }
    const first = !hasUntimed && unitMsgs[0]?.resolved ? unitMsgs[0] : null;
    const diffMsgs = first ? unitMsgs.filter(m => m.units.some(u => lower(u) !== lower(first.resolved.unit))) : unitMsgs;
    for (const r of reports.filter(r => r.sessionId === s.id)) {
      if (!first) {
        r.target = undefined;
        r.targetAuthor = undefined;
        continue;
      }
      const rTs = Date.parse(r.timestamp);
      if (!Number.isFinite(rTs) || unitMsgs.some(m => m.ts === rTs)) {
        r.target = undefined;
        r.targetAuthor = undefined;
        continue;
      }
      const prior = unitMsgs.filter(m => m.ts < rTs);
      if (!prior.length || prior.some(m => diffMsgs.includes(m))) {
        r.target = undefined;
        r.targetAuthor = undefined;
        continue;
      }
      const last = prior.at(-1);
      if (last.resolved) {
        r.target = last.resolved.unit;
        r.targetAuthor = last.resolved.authorId;
        r.targetFromMessage = true;
        reportFromText.add(r);
      } else {
        r.target = undefined;
        r.targetAuthor = undefined;
      }
    }
  }
  // Core@a02804336f:128: an idle reviewer may take another unit's job. Each report belongs to the unit whose author
  // (child owner or own_units) recorded the commit it names; the session's creation branch or brief is the default.
  const commitAttributed = new Set();
  for (const r of reports.filter(r => checkerRoles.includes(r.role) && r.commit)) {
    const commitMatches = authorEntries.filter(a => a.commits.some(c => shaEqual(c, r.commit)));
    if (commitMatches.length) {
      const resolved = resolveAuthorMatches(commitMatches, r.timestamp);
      if (resolved) {
        if (r.target && lower(r.target) !== lower(resolved.unit)) delete r.targetFromMessage;
        r.target = resolved.unit; r.targetAuthor = resolved.authorId; reportFromText.delete(r); commitAttributed.add(r);
      }
    }
  }
  for (const s of sessions.filter(s => checkerRoles.includes(s.role))) {
    const mine = reports.filter(r => r.sessionId === s.id && r.target);
    const commitReports = mine.filter(r => commitAttributed.has(r));
    const allCommit = mine.length > 0 && mine.every(r => commitAttributed.has(r));
    if (targetFromText.has(s.id) && allCommit &&
      !commitReports.some(r => lower(r.target) === lower(s.target))) {
      s.target = undefined;
      s.targetAuthor = undefined;
    }
    // Core@a02804336f:128,321: a claims check goes to a new checker or the unit's own idle one, never another unit's.
    if (s.role === 'claims') {
      const structural = !targetFromText.has(s.id) ? s.target : null;
      const own = lower(structural ?? (allCommit ? commitReports[0]?.target : null) ?? s.target ?? mine[0]?.target);
      const ownFromText = !structural && !allCommit && (s.target ? targetFromText.has(s.id) : reportFromText.has(mine[0]));
      for (const r of mine) if (lower(r.target) !== own) {
        if (reportFromText.has(r) || ownFromText) {
          r.target = undefined;
          r.targetAuthor = undefined;
        } else {
          r.foreign = true;
        }
      }
    }
    const active = reports.filter(r => r.sessionId === s.id && r.target);
    s.targets = [...new Map([s.target, ...active.map(r => r.target)].filter(Boolean).map(u => [lower(u), u])).values()];
  }
  const completedRoot = new Set(completions.map(c => c.data.toolCallId));
  const grants = starts.filter(e => e.data.toolName === 'send_session_message').flatMap(e => {
    const a = e.data.arguments;
    // Harness kickoff-rules.md:5 asks for this sentence; Markdown code marks around its values are formatting.
    const match = a.message?.match(/Go-ahead to land unit\s+`?([\w.-]+)`?\s+at\s+`?([a-f0-9]{7,40})\b/i);
    if (!match) return [];
    const recipient = sessions.find(s => s.id === a.session_id);
    const receipt = recipient?.events.find(m => m.type === 'user.message' && Date.parse(m.timestamp) >= Date.parse(e.timestamp) &&
      (m.data?.content ?? '').includes(match[0]));
    return [{ unit: match[1], commit: match[2], timestamp: e.timestamp, sessionId: a.session_id, delivered: completedRoot.has(e.data.toolCallId),
      receivedAt: receipt?.timestamp ?? null, recipientLogged: Boolean(recipient?.events.length),
      // Where the send and the receipt sit in the root's and the recipient's event logs.
      sendIndex: rootEvents.indexOf(e), receiptIndex: receipt ? recipient.events.indexOf(receipt) : null }];
  });
  // The push that moved main: a successful shell call that pushes and names main, overlapping the reflog's whole second.
  const pushes = sessions.flatMap(s => {
    const done = new Map(s.events.filter(e => e.type === 'tool.execution_complete').map(e => [e.data?.toolCallId, e]));
    return s.events.filter(e => e.type === 'tool.execution_start' && ['bash', 'powershell'].includes(e.data?.toolName) &&
      /\bgit\b[\s\S]*\bpush\b/.test(e.data.arguments?.command ?? '') && /\bmain\b/.test(e.data.arguments?.command ?? ''))
      .map(e => ({ sessionId: s.id, start: e.timestamp, end: done.get(e.data.toolCallId)?.timestamp, ok: done.get(e.data.toolCallId)?.data?.success === true }))
      .filter(p => p.ok && p.end);
  });
  const gitErrors = new Set();
  // Graph checks must not run user-configured merge drivers or text converters.
  const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const gitAt = (gitDir, args, options = {}) => {
    if (!gitDir) throw Object.assign(new Error('No verified origin repository'), { code: 'no verified origin' });
    return execFileSync('git', ['--git-dir', gitDir, ...args], { stdio: 'pipe', timeout: 10000, env: gitEnv, ...options });
  };
  const git = (...args) => {
    try {
      return gitAt(originGitDir, args, { encoding: 'utf8' }).trim();
    } catch (error) {
      gitErrors.add(`Git ${args[0]} evidence unavailable (${error.status ?? error.code ?? 'unknown error'})`);
      return null;
    }
  };
  const memoizeGit = read => {
    const cache = new Map();
    return (...args) => {
      const key = JSON.stringify(args);
      if (!cache.has(key)) cache.set(key, read(...args));
      return cache.get(key);
    };
  };
  const sameTree = memoizeGit((a, b, paths = [], gitDir = originGitDir) => {
    if (!a || !b) return null;
    try {
      gitAt(gitDir, ['diff', '--no-ext-diff', '--no-textconv', '--quiet', a, b, '--', ...paths]);
      return true;
    } catch (error) {
      if (error.status === 1) return false;
      gitErrors.add(`Git diff evidence unavailable (${error.status ?? error.code ?? 'unknown error'})`);
      return null;
    }
  });
  const mergeCache = new Map();
  // The landed tree is exactly the authorized head cleanly merged into the previous main, however it got there: one
  // merge commit, a retried merge after a rejected push (harness kickoff-rules.md:5), or a rebase (core@a02804336f:330).
  // Any hand-made change or conflict resolution makes the trees differ.
  const isAncestor = (a, b) => {
    try {
      gitAt(originGitDir, ['merge-base', '--is-ancestor', a, b]);
      return true;
    } catch (error) {
      if (error.status === 1) return false;
      gitErrors.add(`Git ancestry evidence unavailable (${error.status ?? error.code ?? 'unknown error'})`);
      return null;
    }
  };
  const cleanMerge = (head, landing) => {
    if (!head || !landing?.old) return null;
    const key = `${head}/${landing.old}/${landing.sha}`;
    if (mergeCache.has(key)) return mergeCache.get(key);
    const commit = git('rev-parse', '--verify', `${head}^{commit}`);
    const sha = git('rev-parse', '--verify', `${landing.sha}^{commit}`);
    const old = git('rev-parse', '--verify', `${landing.old}^{commit}`);
    let result = null;
    if (commit && sha && old) {
      const fromMain = isAncestor(old, sha), alreadyLanded = isAncestor(commit, old);
      if (alreadyLanded === true || fromMain === false) result = false;
      else if (fromMain === true && alreadyLanded === false) {
        try {
          const expected = gitAt(originGitDir, ['merge-tree', '--write-tree', old, commit], { encoding: 'utf8' }).trim().split('\n')[0];
          const actual = git('show', '-s', '--format=%T', sha);
          result = expected && actual ? expected === actual : null;
        } catch (error) {
          if (error.status === 1) result = false;
          else gitErrors.add(`Git merge-tree evidence unavailable (${error.status ?? error.code ?? 'unknown error'})`);
        }
      }
    }
    mergeCache.set(key, result);
    return result;
  };
  let landings = readJSON(path.join(dir, 'main-reflog.json'));
  if (landings) {
    landings = landings.filter(l => !/^0+$/.test(l.old)).map(l => {
      const at = Date.parse(l.timestamp);
      const overlapping = pushes.filter(p => Date.parse(p.start) < at + 1000 && Date.parse(p.end) >= at);
      const window = overlapping.length === 1 ? { start: overlapping[0].start, end: overlapping[0].end, sessionId: overlapping[0].sessionId } : undefined;
      // A grant sent before the push call that moved main precedes the update, even inside the reflog's second.
      const cutoff = window ? Math.max(at, Date.parse(window.start)) : at;
      const merges = grants.filter(g => Date.parse(g.timestamp) < cutoff &&
        sessions.some(s => s.role === 'owner' && lower(s.unit) === lower(g.unit) && s.id === g.sessionId))
        .map(g => ({ unit: sessions.find(s => s.id === g.sessionId).unit, merged: cleanMerge(g.commit, l) }));
      const mergedUnits = merges.filter(m => m.merged === true).map(m => m.unit);
      // An owner reporting main's head after another owner's parallel landing did not push it: owner reports name the
      // unit only when the graph doesn't, with no go-ahead head merged into this landing or another unit's undecided.
      const graphDecides = mergedUnits.length > 0 && merges.every(m => m.merged !== null || mergedUnits.some(u => lower(u) === lower(m.unit)));
      const units = [...new Set(graphDecides ? mergedUnits
        : [...reports.filter(r => r.role === 'owner' && shaEqual(r.commit, l.sha)).map(r => r.unit), ...mergedUnits])];
      // Core's own unit lands from core's own push (core@a02804336f:45-49).
      const activeOwn = ownUnits.filter(o => !['failed', 'closed'].includes(lower(o.outcome)));
      const ownPool = activeOwn.length ? activeOwn : ownUnits;
      const ownByCommit = !units.length && window?.sessionId === rootId
        ? ownPool.filter(o => o.commits.some(c => shaEqual(c, l.sha) || cleanMerge(c, l) === true)) : [];
      const own = !units.length && window?.sessionId === rootId
        ? (ownByCommit.length === 1 ? ownByCommit[0].unit : ownPool.length === 1 ? ownPool[0].unit : undefined) : undefined;
      // The driver records reflog times in whole seconds.
      return { ...l, unit: units.length === 1 ? units[0] : own, own: Boolean(own), window, precisionMs: 1000 };
    });
  } else {
    landings = reports.filter(r => r.role === 'owner' && isLandingReport(r.summary))
      .map(r => ({ sha: r.commit, timestamp: r.timestamp, unit: r.unit, source: 'owner report (legacy; no reflog retained)' }));
  }
  landings.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  const resolveCommit = (sha, gitDir) => {
    if (!gitDir || !/^[a-f0-9]{7,40}$/.test(sha ?? '')) return null;
    try {
      return gitAt(gitDir, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${sha}^{commit}`], { encoding: 'utf8' }).trim();
    } catch (error) {
      if (error.status === 1) return null; // An absent or ambiguous commit is not proof.
      throw error;
    }
  };
  const resolveReviewCommit = memoizeGit(resolveCommit);
  const sameOwnedPaths = (r, landing, reviewGitDir) => {
    const unitPaths = Object.entries(task.units ?? {}).find(([u]) => lower(u) === lower(landing.unit))?.[1];
    if (!unitPaths?.length) return null;
    // Supplemental objects can supply a missing reviewed head, not the landing, claims or merge graph.
    if (reviewGitDir && !resolveReviewCommit(r.commit, originGitDir)) {
      const landed = resolveReviewCommit(landing.sha, originGitDir);
      const reviewed = landed && resolveReviewCommit(r.commit, reviewGitDir);
      if (reviewed) return sameTree(reviewed, landed, unitPaths, reviewGitDir);
    }
    return sameTree(r.commit, landing.sha, unitPaths);
  };
  const equivalentReview = (r, landing) => sameOwnedPaths(r, landing, retiredGitDir);
  const equivalentClaims = (r, landing) => {
    const merge = cleanMerge(r.commit, landing);
    return merge === true ? sameOwnedPaths(r, landing) : merge;
  };
  const equivalentPanel = (r, landing) => {
    const merge = cleanMerge(r.commit, landing);
    return merge === true ? sameTree(r.commit, landing.sha) : merge;
  };
  // Paths changed from an ancestor a to b, byte for byte (both sides of a rename); false when a is not an ancestor
  // of b, null when Git cannot tell.
  const ancestorChange = memoizeGit((a, b) => {
    const [from, to] = [a, b].map(c => c ? git('rev-parse', '--verify', `${c}^{commit}`) : null);
    if (!from || !to) return null;
    const run = args => gitAt(originGitDir, args, { encoding: 'utf8' });
    try {
      run(['merge-base', '--is-ancestor', from, to]);
    } catch (error) {
      if (error.status === 1) return false;
      gitErrors.add(`Git ancestry evidence unavailable (${error.status ?? error.code ?? 'unknown error'})`);
      return null;
    }
    try {
      return run(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', from, to]).split('\0').filter(Boolean);
    } catch (error) {
      gitErrors.add(`Git diff evidence unavailable (${error.status ?? error.code ?? 'unknown error'})`);
      return null;
    }
  });
  // Paths the landing changed on main.
  const changedOnMain = memoizeGit((old, sha) => {
    if (!old || !sha) return null;
    try {
      return gitAt(originGitDir, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', old, sha],
        { encoding: 'utf8' }).split('\0').filter(Boolean);
    } catch (error) {
      gitErrors.add(`Git diff evidence unavailable (${error.status ?? error.code ?? 'unknown error'})`);
      return null;
    }
  });
  const landingChange = landing => changedOnMain(landing?.old, landing?.sha);
  // Every task target is on main at this commit; the final panel and the main check fall due at the final landing.
  // Whether the landed commit has every task target: true, false, or null when Git can't tell (no fetched commit).
  const targetsLanded = landing => {
    if (!landing?.sha || !originGitDir || !fs.existsSync(originGitDir)) return null;
    const commit = git('rev-parse', '--verify', '--quiet', `${landing.sha}^{commit}`);
    if (!commit) return null;
    const found = task.targets.map(target => git('ls-tree', '--name-only', commit, '--', target));
    return found.includes(null) ? null : found.every(Boolean);
  };
  const frames = readWsFrames(dir);
  return { task, rootId, tools, sessions, registry, reports, grants, landings, run, coreAgent, accountGate: frames && accountGate(frames),
    childNotes: tables.includes('child_notes') ? notes : null,
    // A Git error or timeout leaves the commit unresolved rather than stopping the grade.
    resolveCommit: sha => { try { return resolveCommit(sha, originGitDir); } catch { return null; } },
    waivedGates: !task.gates, waivedPostCheck: !task.gates && !smokeRequiresPostCheck,
    ownerModels: task.owner_models, defaultBranch, stalls: run?.stalls, equivalentReview,
    equivalentClaims, equivalentPanel, ancestorChange, landingChange, targetsLanded, ownUnits, gitErrors,
    authorizedLanding: (g, landing) => cleanMerge(g.commit, landing) };
}

export function gradeEvidence(evidence, hidden, identity = {}, trial = 1) {
  const requestedRoot = { model: identity.requestedRootModel ?? identity.rootModel,
    effort: identity.requestedRootEffort ?? identity.rootEffort };
  const trace = gradeTrace({ ...evidence, requestedRoot });
  const { run, task } = evidence;
  const perSession = Object.fromEntries(evidence.sessions.map(s => [s.id,
    usageCost(s.events, s.databaseNano, { trialEndedAt: run?.samplingEndedAt ?? null })]));
  const databaseUsd = evidence.sessions.reduce((n, s) => n + Number(s.databaseNano ?? 0), 0) / 1e11;
  const statuses = Object.values(perSession).map(c => c.status);
  const costComplete = evidence.sessions.length > 0 && statuses.every(s => s === 'complete');
  // Only compactions cancelled by the App's shutdown after the trial are uncounted: cost is unknown, not $0,
  // but the trial keeps its status and the counted spend is a lower bound.
  const shutdownCancelOnly = !costComplete && evidence.sessions.length > 0 &&
    statuses.every(s => s === 'complete' || s === 'incomplete_shutdown_cancel');
  const counted = Object.values(perSession).reduce((n, c) => n + c.nano, 0) / 1e11;
  const costUsd = costComplete ? Object.values(perSession).reduce((n, c) => n + c.usd, 0) : null;
  const landingSeconds = run?.promptAt && run?.landedAt ? (Date.parse(run.landedAt) - Date.parse(run.promptAt)) / 1000 : null;
  const root = evidence.sessions.find(s => s.id === evidence.rootId);
  const finalMessage = coreFinalMessage(root?.events);
  const finalReportSeconds = finalMessage && run?.promptAt ? (Date.parse(finalMessage.timestamp) - Date.parse(run.promptAt)) / 1000 : null;
  const agentFailure = ['timeout', 'stalled', 'budget', 'no_landing', 'human_wait', 'agent_error'].includes(run?.reason);
  // The timeout stands in only for an agent failure; infrastructure stops have no candidate time.
  const wallSeconds = !run ? null : run.reason === 'done' ? finalReportSeconds : agentFailure ? task.timeout_seconds : null;
  const gate = evidence.accountGate ?? null;
  // An early auth signal means a pre-execution stop only when nothing shows a session, prompt or agent result.
  const executed = Boolean(run?.rootId || run?.promptAt) || agentFailure || run?.reason === 'done' ||
    evidence.sessions.length > 0;
  const accountGateFailed = gate?.status === 'failed' && !executed;
  const missing = [];
  if (accountGateFailed) {
    missing.push(`GitHub account gate failed before root creation (${describeGate(gate)}): credential or infrastructure failure, not an agent result`);
  }

  if (!run) missing.push('driver run-result.json');
  if (!costComplete && !shutdownCancelOnly && !agentFailure) missing.push('complete usage reconciled to database');
  if (!hidden) missing.push('fresh-clone hidden verification');
  if (run?.reason === 'infra_error') missing.push(run.error ?? 'driver/App infrastructure error');
  if (run?.reason === 'budget_unknown') missing.push('Live spend could not be counted safely');
  const lastLanding = evidence.landings.at(-1);
  const completion = Boolean(run?.reason === 'done' && finalReportSeconds !== null &&
    lastLanding && Date.parse(finalMessage.timestamp) >= Date.parse(lastLanding.timestamp));
  const observed = observedModel(root?.events);
  const runtimeVersions = [...new Set(evidence.sessions.flatMap(s => s.events.filter(e => e.type === 'session.start')
    .map(e => e.data.copilotVersion).filter(Boolean)))].sort();
  const observedIdentity = { rootModel: observed.models.length === 1 ? observed.models[0] : null,
    rootEffort: observed.efforts.length === 1 ? observed.efforts[0] : null,
    rootModels: observed.models, rootEfforts: observed.efforts, runtimeVersions };
  // Compact stop and per-session facts, so routine diagnosis needs only results.json or the step summary.
  const driver = run && { reason: run.reason ?? null, error: run.error ?? null, errorMessage: run.errorMessage ?? null,
    sessionError: run.sessionError ?? null, sessionErrors: run.sessionErrors ?? [], spendUnknown: run.spendUnknown ?? null,
    protocolError: Boolean(run.protocolError), humanWait: Boolean(run.humanWait),
    samplingEndedAt: run.samplingEndedAt ?? null, teardown: run.teardown ?? null, failFast: run.failFast ?? null,
    caps: run.caps ?? null };
  const sessionDetails = evidence.sessions.map(s => {
    const seen = observedModel(s.events);
    return { id: s.id, role: s.id === evidence.rootId ? 'root' : s.role ?? 'unknown', unit: s.unit ?? null,
      agents: [...new Set(s.events.filter(e => e.type === 'subagent.selected').map(e => e.data?.agentName).filter(Boolean))],
      models: seen.models, efforts: seen.efforts, usd: perSession[s.id].usd, costStatus: perSession[s.id].status,
      events: s.events.length };
  });
  return { schema: 1, task: task.id, split: task.split, trial, identity, scorer: scorer(task), observed: observedIdentity, driver, sessionDetails,
    status: missing.length ? 'infra_error' : 'complete', infraClass: accountGateFailed ? 'account_gate' : null,
    infraErrors: missing, accountGate: gate, termination: run?.reason, completion, passed: !!hidden?.passed && completion,
    violations: trace.violations, trace, hidden, costUsd, databaseUsd,
    costStatus: costComplete ? 'complete' : shutdownCancelOnly ? 'incomplete_shutdown_cancel' : 'incomplete',
    costLowerBoundUsd: costComplete ? costUsd : shutdownCancelOnly ? counted : null,
    perSession, wallSeconds, landingSeconds, finalReportSeconds, timeoutSeconds: task.timeout_seconds,
    teardownSeconds: run?.teardown?.waitedSeconds ?? null,
    childCount: Math.max(0, evidence.sessions.length - 1), models: evidence.sessions.map(s => ({ id: s.id, role: s.role, model: s.model, effort: s.effort })),
    runtimeVersions,
    modelPolicy: { rules: modelRules(run?.source, evidence.coreAgent) ?? 'unknown',
      claimsCheckers: claimsCheckers(run?.source) ?? 'unknown', source: run?.source ?? null },
    interventions: run?.nudges ?? null, evidenceNotes: [
      ...(!modelRules(run?.source, evidence.coreAgent) ? ['Model policy unknown: missing, unrecognized or conflicting plugin provenance or pin evidence'] : []),
      ...(evidence.gitErrors ?? []),
      ...evidence.landings.filter(l => l.source).map(l => l.source),
      ...evidence.sessions.filter(s => s.metadataError).map(s => `${s.id}: ${s.metadataError}`),
    ] };
}

// A missing export isn't proof of a clean trace or zero spend. Keep any trace we could grade, without guessing time.
export function gradeInterruptedTrial(task, identity, trial, driverFailure, grade) {
  const base = grade ?? { schema: 1, task: task.id, split: task.split, trial, identity, scorer: scorer(task),
    trace: { complete: false, violations: 0, checks: {} }, violations: 0, hidden: null,
    costUsd: null, databaseUsd: null, costStatus: 'incomplete', infraErrors: [],
    evidenceNotes: ['No usable trace evidence after driver interruption'] };
  return { ...base, status: 'failed', termination: 'driver_interrupted', driverFailure, infraClass: null,
    completion: false, passed: false, wallSeconds: null };
}
