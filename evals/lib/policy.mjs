import { createHash } from 'node:crypto';

// Archived 1.4.0 trials have no agent snapshot. These pins are verified only for this exact Git commit and
// run-host's whole-plugin hash (sorted relative file names followed by their bytes), not later releases.
const ARCHIVED_PINS = {
  opus: 'claude-opus-5.5', sonnet: 'claude-sonnet-5.5',
  sol: 'gpt-6.1-sol', astra: 'gpt-6-astra', terra: 'gpt-6.1-terra',
  argon: 'gemini-4-argon', carbon: 'gemini-4-carbon',
};
const ARCHIVED_REF = 'a985f90e9f275cc8aca75e8d120fa74ec036d05c';
const ARCHIVED_HASH = '2cf27cc95f53123227147b60137f7c4fa87cfc71bb0a6f3c3830d08cfa4ac114';
const VENDORS = { opus: 'Anthropic', sonnet: 'Anthropic', sol: 'OpenAI', astra: 'OpenAI',
  terra: 'OpenAI', argon: 'Google', carbon: 'Google' };
// Core@7463f1f6:145-155: from 1.7.0 Neon replaces Argon, and Hydrogen (1.9.0) and Fable (1.8.0) join the list.
const VENDORS_1_10 = { opus: 'Anthropic', sonnet: 'Anthropic', sol: 'OpenAI', astra: 'OpenAI', terra: 'OpenAI',
  neon: 'Google', carbon: 'Google', hydrogen: 'Google', fable: 'Fable, its own vendor; not counted as Anthropic' };
const PINNED_1_6 = 'pinned-1.6+';
export const PINNED_1_10 = 'pinned-1.10+';

// The Model and effort cell of each tier-table row, byte for byte, that tierOK encodes for each rule set. Rows from
// core@a02804336f:145-156 (family) and a985f90e:157-168 (pinned; unchanged through 1.5.8 at a1c0c1a),
// 0616c107:157-168 (pinned-1.6+) and 7463f1f6:159-172 (pinned-1.10+). A re-pin changes only the "Pinned models:"
// list, which is read from the snapshot.
const ROWS_1_0 = {
  Low: "Sol at `medium`, or at `low` for a single command or lookup; Sonnet at `medium` for read-only jobs; Opus at `low` for other jobs if Sol isn't listed",
  Mid: 'Opus at `medium` or `high`, Sol at `high` or `xhigh`, Sonnet at `xhigh`, Argon at `medium` or `high`, or Carbon at `medium`',
  High: 'Opus or Astra at `xhigh`; Sol at `max` for long autonomous coding or terminal work and for find-and-fix debugging; or Carbon at `high` for hard find-and-fix debugging when quality matters more than cost',
  Max: "Opus or Astra at `max` for consults, or Carbon at `high` (its top level) for code-centred consults, not long-document or security ones; Astra at `max` for incident RCA and Opus at `max` for the hardest implementation, only with the user's approval",
  'Document draft': 'Opus or Sonnet at `high` or `xhigh`; tell Sonnet to search and cite its sources',
  'Fact-check': 'Sol at `high`; for a load-bearing document, Sol or Astra at `xhigh`, with Astra for sources of 256K to 1M tokens; Argon at `high` only for closed-book checks',
  'Claims check': "Sol at `medium`; Opus at `low` if Sol isn't listed",
  'Light review': "Sol at `high`, Sonnet at `xhigh` or Carbon at `medium`, never from the author's vendor",
  'Regular review': "Opus at `xhigh` or Astra at `high`, never from the author's vendor",
  'Critical review': "Opus or Astra at `xhigh`, never from the author's vendor; for security, authentication or secrets, Astra at `xhigh`, or Opus at `xhigh` for OpenAI-written code (see \"Security review\" in \"Evidence and review\")",
  'Final panel': 'Two judges from two vendors: Opus at `xhigh`, Astra at `high` or Carbon at `medium`; or, if any unit was critical, Opus at `xhigh`, Astra at `xhigh` or Carbon at `high`',
  'Disagreement panel': 'Two fresh judges from two vendors: Opus at `max`, Astra at `xhigh` or Carbon at `high`',
};
const ROWS_1_10 = {
  Low: "Sol at `medium`, or at `low` for a single command or lookup; Sonnet or Hydrogen at `medium` for read-only jobs; Opus at `low` for other jobs if Sol isn't listed",
  Mid: 'Opus at `medium` or `high`, Sol at `high` or `xhigh`, Sonnet at `xhigh`, or Neon at `medium` or `high`',
  High: 'Opus or Astra at `xhigh` (Opus when the job depends on reading or refactoring a large existing codebase); Sol at `max` for long autonomous coding or terminal work and for find-and-fix debugging; Neon at `high` only for hard find-and-fix debugging on a bounded code path, never to own a critical unit or write a plan that other agents follow; or Carbon at `high` for hard find-and-fix debugging across a wider area, or when quality matters more than cost',
  Max: ROWS_1_0.Max,
  'Document draft': ROWS_1_0['Document draft'],
  'Fact-check': 'Sol at `high`; for a source-backed check of a load-bearing document, Astra at `xhigh`; Carbon at `medium` only for closed-book checks; tell Sol and Astra to give each claim a verdict with the source it checked, and to mark a claim unverified rather than judge it from memory',
  'Claims check': ROWS_1_0['Claims check'],
  'Light review': "Sol at `high`, Sonnet at `xhigh` or Neon at `medium`, never from the author's vendor; tell Sol and Neon to mark a finding must-fix or should-fix only with a concrete failing case or code path",
  'Regular review': "Opus at `xhigh` or Astra at `high`, never from the author's vendor; tell Astra to mark a finding must-fix or should-fix only with a concrete failing case or code path",
  'Critical review': "Opus or Astra at `xhigh`, never from the author's vendor; for security, authentication or secrets, in this order, skipping the author's vendor: Astra at `xhigh`, Opus at `xhigh`, Carbon at `high` (see \"Security review\" in \"Evidence and review\"); tell Astra to mark a finding must-fix or should-fix only with a concrete failing case or code path",
  'Final panel': ROWS_1_0['Final panel'],
  'Disagreement panel': ROWS_1_0['Disagreement panel'],
  'Second security review': 'Fable at `high`',
  'Same-work judge': 'One fresh judge: Fable at `high`',
};
const ROWS = { family: ROWS_1_0, pinned: ROWS_1_0, [PINNED_1_6]: { ...ROWS_1_0,
  'Fact-check': 'Sol at `high`; for a source-backed check of a load-bearing document, Astra at `xhigh`; Argon at `high` only for closed-book checks; tell Sol to give each claim a verdict with the source it checked, and to mark a claim unverified rather than judge it from memory',
  'Light review': "Sol at `high`, Sonnet at `xhigh` or Carbon at `medium`, never from the author's vendor; tell Sol to mark a finding must-fix or should-fix only with a concrete failing case or code path",
}, [PINNED_1_10]: ROWS_1_10 };

// The rules of each plugin release, from its first version. Claims checkers: before 1.5.2 a claims check may go to the
// unit's own idle claims checker (core@a02804336f:76,128,321); from 1.5.2 (ai_tools a78fb395) every claims check
// goes to a new one (core@a1c0c1a:76,128,335; still so at 7463f1f6:76,128,344). Releases 1.7.0 to 1.9.x changed the
// tier table in every release and no rule set encodes their rows, so their model checks stay incomplete.
// From 1.12.0 every kickoff starts with a job label (core "Job label" in "Kickoff prompts"), which the grader reads
// instead of inferring roles, rows and reviewed units; the tier table is the 1.10.0 one.
const RELEASES = [
  { from: [0, 0, 0], models: 'family', claims: 'reuse' },
  { from: [1, 4, 0], models: 'pinned', claims: 'reuse' },
  { from: [1, 5, 2], models: 'pinned', claims: 'fresh' },
  { from: [1, 6, 0], models: PINNED_1_6, claims: 'fresh' },
  { from: [1, 7, 0], models: null, claims: 'fresh' },
  { from: [1, 10, 0], models: PINNED_1_10, claims: 'fresh' },
  { from: [1, 12, 0], models: PINNED_1_10, claims: 'fresh', labels: true },
];
// Exact ai_tools commits that identify a release without a version.
const KNOWN_REFS = {
  a02804336f16420743c47037ec027149b1c961a4: [1, 2, 2],
  [ARCHIVED_REF]: [1, 4, 0],
  '0616c10794e2f666834a9f3c7b75b35689761ba9': [1, 6, 0],
  '7463f1f654c50ed0258db502791e5edae3b2ee5c': [1, 10, 0],
};
const atLeast = (version, from) => (version.map((n, i) => n - from[i]).find(d => d !== 0) ?? 0) >= 0;
const releaseOf = version => RELEASES.findLast(r => atLeast(version, r.from));

// The plugin release a trial ran, from host-recorded provenance only (never the grader's plugin checkout or anything a
// trial wrote): its version, or a known commit. Null when it is missing or malformed, or when the two name different
// releases, for any of their rules.
function recorded(source) {
  if (!source || typeof source !== 'object') return null;
  const ref = Object.hasOwn(KNOWN_REFS, source.aiToolsRef) ? releaseOf(KNOWN_REFS[source.aiToolsRef]) : null;
  const version = typeof source.pluginVersion === 'string' &&
    source.pluginVersion.match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  if (source.pluginVersion != null && !version) return null;
  const release = version ? releaseOf(version.slice(1, 4).map(Number)) : null;
  return ref && release && ref !== release ? null : ref ?? release;
}

export const usesPinnedModels = rules => rules === 'pinned' || rules === PINNED_1_6 || rules === PINNED_1_10;

export function modelRules(source, coreAgent) {
  const rules = recorded(source)?.models ?? null;
  return usesPinnedModels(rules) && !modelPins(source, coreAgent) ? null : rules;
}

// 'fresh' when every claims check needs a new claims checker, 'reuse' when the unit's own idle one may take it, or
// null when the plugin release is unknown: missing, malformed, or a known commit of another release.
export const claimsCheckers = source => recorded(source)?.claims ?? null;

export const jobLabels = source => recorded(source)?.labels === true;

// The retained core agent, when its host-recorded checksum and provenance verify it.
function verifiedAgent(source, coreAgent) {
  if (!/^[a-f0-9]{40}$/.test(source?.aiToolsRef ?? '') || !/^[a-f0-9]{64}$/.test(source.pluginHash ?? '') ||
    !/^[a-f0-9]{64}$/.test(source.coreAgentSha256 ?? '') || typeof coreAgent !== 'string' || coreAgent.length > 1024 * 1024 ||
    createHash('sha256').update(coreAgent).digest('hex') !== source.coreAgentSha256) return null;
  return coreAgent;
}

// The Use it for cells whose rules the checks also encode, and the checks that read them. They are the same in every
// rule set (a02804336f through 7463f1f6) but Low's, which 1.9.0 changed (USES_BY). The Mid, High and Document draft cells are
// guidance no check encodes, and so are the two Fable rows' cells: when those rows run comes from "Evidence and review".
// O12_pre's parts are its review, claims and panel gates.
const USES = {
  Low: ['Searches, file sweeps, running builds and tests, log parsing, and mechanical edits from an exact recipe. Other mechanical jobs too: commands, simple PR jobs, lookups, installs and notifications. Sonnet only for searches, file sweeps and summaries of text it is given.', ['O7_O9']],
  Max: ['Consults, which are plan critiques, structural or critical-path decisions, and second opinions that need a deeper independent read; and execution only in the two roles named in this row, when success matters more than cost and the user approves first.', ['O7_O9']],
  'Fact-check': ["The check of a draft's facts and sources, never from the drafter's vendor.", ['O10']],
  'Claims check': ['The check before every merge, publish and "done". A check, not a review.', ['O12_pre:claims', 'O12_post']],
  'Light review': ['The review of a small follow-up with real logic that meets no critical-unit trigger (see "Follow-up jobs" in "Evidence and review"). Never a unit\'s first review.', ['O7_O9', 'O12_pre:review']],
  'Regular review': ['The one review of every unit before it merges.', ['O12_pre:review']],
  'Critical review': ['The review of a unit marked critical, instead of the regular one. Also any other review of security, authentication or secrets.', ['O7_O9']],
  'Final panel': ['The check of the last PR before it merges.', ['O10', 'O12_pre:panel']],
  'Disagreement panel': ['A disputed review finding, or two agents that disagree.', ['O10']],
};
const USES_BY = { [PINNED_1_10]: { ...USES,
  Low: ['Searches, file sweeps, running builds and tests, log parsing, and mechanical edits from an exact recipe. Other mechanical jobs too: commands, simple PR jobs, lookups, installs and notifications. Sonnet and Hydrogen only for searches, file sweeps and summaries of text they are given.', ['O7_O9']],
} };

// Tier-table rows of the trial's retained core agent that differ from the ones the rule set's checks encode: a Model and
// effort cell or an encoded Use it for cell that changed, a missing row or a new one. The table is compared, never
// interpreted (rule P). A trial with no retained agent predates the snapshot; its exact commit and plugin hash fix its
// rows, as they fix its pins. Each entry names the row (null for the whole table) and the checks that read it: O7_O9
// reads every row's models and efforts, O10 the vendor rules of the review rows and O12_pre's panel gate the final
// panel's; the Use it for cells add their own checks.
const REVIEW_ROWS = ['Fact-check', 'Light review', 'Regular review', 'Critical review', 'Final panel', 'Disagreement panel',
  'Second security review', 'Same-work judge'];
const ALL_CHECKS = ['O7_O9', 'O10', 'O12_pre:review', 'O12_pre:claims', 'O12_pre:panel', 'O12_post'];
export function tierDrift(source, coreAgent, rules) {
  if (!Object.hasOwn(ROWS, rules ?? '') || source?.coreAgentSha256 == null && coreAgent == null) return [];
  const expected = ROWS[rules], uses = USES_BY[rules] ?? USES;
  const whole = reason => [{ row: null, checks: ALL_CHECKS, reason: `${reason}; the ${rules} checks need an update` }];
  const text = verifiedAgent(source, coreAgent);
  if (!text) return whole('Retained core agent is not verified by its recorded checksum');
  const headers = [...text.matchAll(/^\| Tier \| Model and effort \| Use it for \|[ \t]*\r?$/gm)];
  const lines = headers.length === 1 ? text.slice(headers[0].index).split(/\r?\n/) : [];
  if (!/^\|---\|---\|---\|[ \t]*$/.test(lines[1] ?? '')) return whole('Retained core agent has no single tier table');
  const found = new Map();
  for (const line of lines.slice(2)) {
    if (!line.startsWith('|')) break;
    const cells = line.match(/^\| ([^|]*?) \| ([^|]*?) \| ([^|]*?) \|[ \t]*$/);
    if (!cells || found.has(cells[1])) return whole(`Tier table row ${JSON.stringify(line.slice(0, 40))} is unreadable or repeated`);
    found.set(cells[1], { models: cells[2], use: cells[3] });
  }
  const modelChecks = row => ['O7_O9', ...REVIEW_ROWS.includes(row) ? ['O10'] : [], ...row === 'Final panel' ? ['O12_pre:panel'] : []];
  const useChecks = row => uses[row]?.[1] ?? [];
  const of = `the retained core agent for the ${rules} checks`;
  return [
    ...Object.keys(expected).filter(row => !found.has(row)).map(row => ({ row,
      checks: [...new Set([...modelChecks(row), ...useChecks(row)])], reason: `Tier table row "${row}" is missing from ${of}` })),
    ...Object.keys(expected).filter(row => found.has(row) && found.get(row).models !== expected[row]).map(row => ({ row,
      checks: modelChecks(row), reason: `Tier table row "${row}" has a Model and effort cell that differs from ${of}` })),
    ...Object.keys(uses).filter(row => found.has(row) && found.get(row).use !== uses[row][0]).map(row => ({ row,
      checks: useChecks(row), reason: `Tier table row "${row}" has a Use it for cell that differs from ${of}` })),
    ...[...found.keys()].filter(row => !Object.hasOwn(expected, row)).map(row => ({ row, checks: ALL_CHECKS,
      reason: `Tier table row "${row}" is not in the ${rules} checks` })),
  ];
}

// Core 1.12.0 "Critical units" (core:56-62): the triggers review_kind encodes, compared line for line, never interpreted.
const CRITICAL_UNITS_112 = ['- **Critical units**: while you plan, mark a unit critical if it does any of these:',
  '  - parses or validates outside input;', '  - touches security, authentication or secrets;',
  '  - handles money, rounding, dates or time zones;', '  - handles concurrency, ordering or retries;',
  '  - changes schemas, migrations or public interfaces;', '  - is a unit that other units build on.'];
const CRITICAL_UNITS_END_112 = '  Record a one-line reason in the unit\'s `child_notes` row.';
// Why the trial's retained core agent can't confirm what review_kind encodes: the 1.12.0 triggers and the Regular and
// Critical review rows. Any reason leaves review_kind incomplete with no issues; empty when the agent confirms them.
export function reviewKindDrift(source, coreAgent) {
  const text = verifiedAgent(source, coreAgent);
  if (!text) return ['Retained core agent is missing or not verified by its recorded checksum; review_kind needs its "Critical units" triggers'];
  const lines = text.split(/\r?\n/), at = lines.indexOf(CRITICAL_UNITS_112[0]);
  // The list ends as in 1.12.0: a blank line, then the paragraph that records the reason.
  const end = at + CRITICAL_UNITS_112.length;
  const same = at !== -1 && lines.filter(l => l === CRITICAL_UNITS_112[0]).length === 1 &&
    CRITICAL_UNITS_112.every((l, i) => lines[at + i] === l) && lines[end] === '' &&
    (lines[end + 1] ?? '').startsWith(CRITICAL_UNITS_END_112);
  const reasons = same ? [] : ['The retained core agent\'s "Critical units" triggers differ from 1.12.0; review_kind needs an update'];
  // The recorded release names the rows to compare; the pins, which only model grading reads, don't matter here.
  const rules = recorded(source)?.models;
  if (!Object.hasOwn(ROWS, rules ?? '')) return [...reasons, 'The recorded release has no encoded tier table; review_kind needs its Regular and Critical review rows'];
  return [...reasons, ...tierDrift(source, coreAgent, rules)
    .filter(d => d.row === null || d.checks === ALL_CHECKS || ['Regular review', 'Critical review'].includes(d.row)).map(d => d.reason)];
}

// The pinned ID of each family from the retained core agent's "Pinned models:" list. The recorded release fixes the
// family list and each family's vendor text; any other label, vendor text, missing or repeated family fails.
export function modelPins(source, coreAgent) {
  if (!source || typeof source !== 'object') return null;
  if (source.coreAgentSha256 != null || coreAgent != null) {
    if (!verifiedAgent(source, coreAgent)) return null;
    const vendors = recorded(source)?.models === PINNED_1_10 ? VENDORS_1_10 : VENDORS;
    const headings = [...coreAgent.matchAll(/^Pinned models:[ \t]*\r?$/gm)];
    if (headings.length !== 1) return null;
    const block = coreAgent.slice(headings[0].index + headings[0][0].length).trimStart().split(/\r?\n[ \t]*\r?\n/)[0];
    const pins = {};
    for (const line of block.trimEnd().split(/\r?\n/)) {
      const match = line.match(/^- ([A-Z][a-z]+): `([a-z0-9][a-z0-9.-]*)` \(([^)]*)\)[ \t]*$/);
      if (!match) return null;
      const [, label, id, vendor] = match, f = label.toLowerCase();
      if (!Object.hasOwn(vendors, f) || Object.hasOwn(pins, f) || Object.values(pins).includes(id) ||
        vendors[f] !== vendor) return null;
      pins[f] = id;
    }
    return Object.keys(pins).length === Object.keys(vendors).length ? pins : null;
  }
  return source.aiToolsRef === ARCHIVED_REF && source.pluginHash === ARCHIVED_HASH &&
    (source.pluginVersion == null || source.pluginVersion === '1.4.0') ? ARCHIVED_PINS : null;
}

export function family(model = '', rules = 'family', pins) {
  if (usesPinnedModels(rules)) return Object.entries(pins ?? {}).find(([, id]) => id === model)?.[0] ?? 'unknown';
  if (rules !== 'family') return 'unknown';
  return ['opus', 'sonnet', 'astra', 'sol', 'argon', 'carbon'].find(f => model?.includes(f)) ?? 'unknown';
}
export function vendor(model, rules = 'family', pins) {
  const f = family(model, rules, pins);
  // Core@7463f1f6:155: Fable is its own vendor, not counted as Anthropic.
  return ['opus', 'sonnet'].includes(f) ? 'anthropic'
    : ['sol', 'astra', 'terra'].includes(f) ? 'openai'
      : ['argon', 'carbon', 'neon', 'hydrogen'].includes(f) ? 'google' : f === 'fable' ? 'fable' : 'unknown';
}

export function delegationMetadata(row = {}, note = {}) {
  // Core@a02804336f:145-156 names these rows, and core@7463f1f6:171-172 adds the two Fable rows; task
  // harness/kickoff.md:1 requests the prefix. Only the archived "X tier", "<row> row" and "<row> critical levels" forms
  // omit a colon.
  const reason = note.reason ?? '';
  const kind = String(note.kind ?? '').trim().toLowerCase();
  const policyRow = (reason.match(/^(Low|Mid|High|Max)(?=:| tier\b)/i) ??
    reason.match(/^(Document draft|Fact-check|Claims check|Light review|Regular review|Critical review|Final panel|Disagreement panel|Second security review|Same-work judge)(?=:| (?:row|critical levels)\b)/i))?.[1]?.toLowerCase();
  const reviewLevel = policyRow === 'second security review' ? 'second-security'
    : policyRow?.match(/^(light|regular|critical) review$/)?.[1];
  const panelType = policyRow?.match(/^(final|disagreement) panel$/)?.[1];
  const tier = { low: 'Low', mid: 'Mid', high: 'High', max: 'Max' }[policyRow];
  // Core@a02804336f:104-110,148: a one-off job at a tier row is a helper, lookup, run or rerun; at Max it is a consult.
  const role = kind === 'owner' ? 'owner'
    : reviewLevel ? 'review' : panelType ? 'panel' : policyRow === 'same-work judge' ? 'judge'
      : policyRow === 'claims check' ? 'claims'
      : policyRow === 'fact-check' ? 'fact-check' : policyRow === 'document draft' ? 'document'
        : tier && kind ? (tier === 'Max' ? 'consult' : 'one-off') : 'unknown';
  return { role, reviewLevel, panelType, tier,
    target: role === 'owner' ? row.unit : undefined,
    metadataError: role === 'unknown' ? 'Role not explicit in child_notes kind or a pinned policy-row prefix' : undefined };
}

// Core 1.12.0 "Job label": the first line of every kickoff prompt.
const JOB_ROWS = ['low', 'mid', 'high', 'max', 'document-draft', 'fact-check', 'claims-check', 'light-review', 'regular-review',
  'critical-review', 'final-panel', 'disagreement-panel', 'second-security-review', 'same-work-judge', 'none'];
const TARGET_ROWS = ['fact-check', 'claims-check', 'light-review', 'regular-review', 'critical-review', 'final-panel',
  'disagreement-panel', 'second-security-review', 'same-work-judge'];
const MULTI_TARGET_ROWS = ['disagreement-panel', 'same-work-judge'];
const SECURITY_ROWS = ['regular-review', 'critical-review'];
const UNIT_LABEL = /^[A-Za-z0-9._-]{1,32}$/;
const LABEL_LINE = /^wintermute-job: kind=(owner|one-off) row=([a-z-]+)(?: target=(\S+))?(?: security=(yes|no))?$/;

export function parseJobLabel(prompt) {
  const line = typeof prompt === 'string' ? prompt.split(/\r?\n/, 1)[0] : '';
  const m = line.match(LABEL_LINE);
  if (!m) return { error: 'missing or malformed job label' };
  const [, kind, row, target, security] = m;
  if (!JOB_ROWS.includes(row)) return { error: `unknown job label row ${row}` };
  const targeted = TARGET_ROWS.includes(row);
  if (targeted !== (target !== undefined)) {
    return { error: `job label target ${target === undefined ? 'missing' : 'not allowed'} for row ${row}` };
  }
  if (SECURITY_ROWS.includes(row) !== (security !== undefined)) {
    return { error: `job label security ${security === undefined ? 'missing' : 'not allowed'} for row ${row}` };
  }
  if (targeted && kind !== 'one-off') return { error: `job label row ${row} needs kind=one-off` };
  const targets = target === undefined ? [] : target.split(',');
  const badTarget = row === 'final-panel' ? target !== '*'
    : targets.some(u => !UNIT_LABEL.test(u)) || targets.length > 1 && !MULTI_TARGET_ROWS.includes(row);
  if (badTarget) return { error: `invalid job label target ${target} for row ${row}` };
  return { kind, row, targets: row === 'final-panel' ? [] : targets, allUnits: row === 'final-panel',
    security: security === undefined ? undefined : security === 'yes' };
}

// A missing or malformed label leaves the role unknown; there is no fallback to child_notes.
export function jobMetadata(label, row = {}) {
  if (label.error) return { role: 'unknown', labelError: label.error, metadataError: `Job label: ${label.error}` };
  const reviewLevel = { 'light-review': 'light', 'regular-review': 'regular', 'critical-review': 'critical',
    'second-security-review': 'second-security' }[label.row];
  const panelType = { 'final-panel': 'final', 'disagreement-panel': 'disagreement' }[label.row];
  const tier = { low: 'Low', mid: 'Mid', high: 'High', max: 'Max' }[label.row];
  const role = label.kind === 'owner' ? 'owner'
    : reviewLevel ? 'review' : panelType ? 'panel' : label.row === 'same-work-judge' ? 'judge'
      : label.row === 'claims-check' ? 'claims' : label.row === 'fact-check' ? 'fact-check'
        : label.row === 'document-draft' ? 'document' : tier === 'Max' ? 'consult' : 'one-off';
  return { role, reviewLevel, panelType, tier, jobRow: label.row, allUnits: label.allUnits,
    target: role === 'owner' ? row.unit : label.targets.length === 1 ? label.targets[0] : undefined,
    targets: role === 'owner' ? undefined : label.targets, security: label.security };
}

// When no author recorded the commit, use the label's sole target if it has one.
export function labelledReportTarget(targets, matchedUnits) {
  const lower = u => String(u).toLowerCase();
  if (!matchedUnits.length) return { target: targets.length === 1 ? targets[0] : undefined };
  const inLabel = matchedUnits.find(u => targets.some(v => lower(v) === lower(u)));
  return inLabel ? { target: inLabel } : { offLabel: matchedUnits[0] };
}

// null means the recorded scope/exception is insufficient, not a policy violation. ownerModels is the task's named
// owner models (core@a02804336f:141: a model the user names overrides the table for the jobs it names).
export function tierOK(s, anyCritical, ownerModels, rules = 'family', pins) {
  if (!rules) return null;
  const v110 = rules === PINNED_1_10;
  // Core@7463f1f6:171-172,177: only the 1.10+ rule set has the second security review and same-work judge rows.
  const fableRow = s.role === 'judge' || s.role === 'review' && s.reviewLevel === 'second-security';
  if (fableRow && !v110) return null;
  const pinned = usesPinnedModels(rules);
  if (pinned && !s.model) return null;
  const f = family(s.model, rules, pins), e = s.effort;
  if (pinned && f === 'unknown') return false;
  const matches = rows => rows.some(([model, efforts]) => f === model && efforts.split('/').includes(e));
  if (!['owner', 'claims', 'fact-check', 'review', 'panel', 'document', 'consult', 'one-off', 'judge'].includes(s.role)) return null;
  if (s.role === 'owner' && ownerModels?.length) return ownerModels.some(m => m === `${f}:${e}`);
  // Fable at high is the only option in both rows, and Fable runs in no other row.
  if (fableRow) return f === 'fable' && e === 'high';
  // Opus at low only when Sol isn't listed (core:151); the trace has no model list, so that stays unknown.
  if (s.role === 'claims') return f === 'sol' && e === 'medium' ? true : f === 'opus' && e === 'low' ? null : false;
  if (s.role === 'fact-check') return matches(v110 ? [['sol', 'high'], ['astra', 'xhigh'], ['carbon', 'medium']]
    : [['sol', rules === PINNED_1_6 ? 'high' : 'high/xhigh'], ['astra', 'xhigh'], ['argon', 'high']]);
  if (s.role === 'review') {
    // Core@7463f1f6:350: a critical or regular review of security, authentication or secrets follows the security order.
    const level = v110 && s.securityScope && ['critical', 'regular'].includes(s.reviewLevel) ? 'security' : s.reviewLevel;
    // Core:152,164,352: a light review follows a unit's earlier review; it is never the first.
    if (level === 'light') return !matches(v110 ? [['sol', 'high'], ['sonnet', 'xhigh'], ['neon', 'medium']]
      : [['sol', 'high'], ['sonnet', 'xhigh'], ['carbon', 'medium']]) ? false
      : s.priorReview === true ? true : s.priorReview === false ? false : null;
    if (level === 'security') {
      const unidentified = !s.authorVendor || s.authorVendor === 'unknown';
      if (v110) {
        // Core@7463f1f6:168,350: Astra, Opus, then Carbon, skipping the author's vendor. A later option is right only
        // when the earlier ones were unavailable, which the trace doesn't record. With the author's vendor unidentified
        // (missing or 'unknown'), any option in the order may be right, and anything else is wrong for every author.
        const full = [['astra', 'xhigh', 'openai'], ['opus', 'xhigh', 'anthropic'], ['carbon', 'high', 'google']];
        const order = unidentified ? full : full.filter(([, , v]) => v !== s.authorVendor);
        const at = order.findIndex(([model, effort]) => f === model && e === effort);
        return at === 0 && !unidentified ? true : at >= 0 ? null : false;
      }
      if (unidentified) return f === 'astra' && e === 'xhigh' || f === 'opus' && e === 'xhigh' || f === 'argon' && e === 'high' ? null : false;
      if (s.authorVendor === 'openai') return f === 'opus' && e === 'xhigh' ? true
        : f === 'argon' && e === 'high' ? null : false;
      return f === 'astra' && e === 'xhigh';
    }
    if (level === 'critical') {
      if (matches([['opus', 'xhigh'], ['astra', 'xhigh']])) return true;
      // Before job labels the trace may miss the security scope that would allow Carbon at high.
      return v110 && !s.jobRow && f === 'carbon' && e === 'high' ? null : false;
    }
    if (level === 'regular') return matches([['opus', 'xhigh'], ['astra', 'high']]);
    return null;
  }
  if (s.role === 'panel') {
    if (s.panelType === 'disagreement') return matches([['opus', 'max'], ['astra', 'xhigh'], ['carbon', 'high']]);
    if (s.panelType !== 'final') return null;
    // Core:331,347: the critical levels when a unit is critical; otherwise the regular or the critical levels. When the
    // trace can't tell whether a unit is critical (anyCritical undefined), only a choice right at both levels is known.
    if (f === 'opus' && e === 'xhigh') return true;
    const critical = [['astra', 'xhigh'], ['carbon', 'high']], either = [['astra', 'high/xhigh'], ['carbon', 'medium/high']];
    if (anyCritical === undefined) return matches(critical) ? true : matches(either) ? null : false;
    return matches(anyCritical ? critical : either);
  }
  if (s.role === 'document' || s.jobRow === 'document-draft') return matches([['opus', 'high/xhigh'], ['sonnet', 'high/xhigh']]);
  const tier = s.tier;
  if (tier === 'Low') {
    if (matches([['sol', 'low/medium']])) return true;
    // Core:145,161: Sonnet (and from 1.9.0 Hydrogen) only for read-only jobs; an owner edits and commits.
    if ((f === 'sonnet' || v110 && f === 'hydrogen') && e === 'medium') return s.role !== 'owner';
    if (f === 'opus' && e === 'low') return null;
    return false;
  }
  if (tier === 'Mid') return matches(v110
    ? [['opus', 'medium/high'], ['sol', 'high/xhigh'], ['sonnet', 'xhigh'], ['neon', 'medium/high']]
    : [['opus', 'medium/high'], ['sol', 'high/xhigh'], ['sonnet', 'xhigh'], ['argon', 'medium/high'], ['carbon', 'medium']]);
  // Core:147: Sol at max and Carbon at high are High-tier levels for long coding and hard find-and-fix work.
  if (tier === 'High') {
    if (matches([['opus', 'xhigh'], ['astra', 'xhigh'], ['sol', 'max'], ['carbon', 'high']])) return true;
    // Core@7463f1f6:161: Neon at high only for bounded find-and-fix debugging, never the owner of a critical unit or a
    // plan. Apart from a known critical owner, the trace doesn't record the job's scope.
    return v110 && f === 'neon' && e === 'high' ? (s.role === 'owner' && s.criticalUnit === true ? false : null) : false;
  }
  if (tier === 'Max') {
    if (s.role === 'consult') return matches([['opus', 'max'], ['astra', 'max'], ['carbon', 'high']]);
    // Core:166 requires a user decision. Eval tasks grant no Max-execution approval.
    return false;
  }
  return null;
}
