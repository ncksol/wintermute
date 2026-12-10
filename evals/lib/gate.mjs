import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PATTERNS, REJECTION_CODES, SCHEMAS } from './eval-run-codes.mjs';

// eval-run's gate validates the dispatch inputs and proves that the commit under test and the pinned eval-run commit are
// each on main, the head of an open ncksol/wintermute PR, or the current head of a ncksol/wintermute branch, before the
// run job gets a secret or the hidden files. It runs pinned code only and never runs or checks out the commit under test.
// `recheck` repeats the proof at the start of each run job, and the pin's proof in the report job, so that a queued
// job or a rerun never acts on a decision that has gone stale.

export const REPO = 'ncksol/wintermute';
export const REPO_URL = `https://github.com/${REPO}`;
const PR_NUMBER = /^[1-9][0-9]{0,8}$/;
const MAX_TASKS = 10, MAX_PR_PAGES = 50;

export function parseTasks(text) {
  const list = String(text ?? '').split(',').map(t => t.trim());
  return list.length >= 1 && list.length <= MAX_TASKS && list.every(t => PATTERNS.task.test(t)) &&
    new Set(list).size === list.length ? list : null;
}

// Each input is validated alone; an invalid one is null in the gate record and is never echoed.
export function parseInputs(env) {
  const raw = name => env[`EVAL_INPUT_${name}`] ?? '';
  const optional = (name, pattern) => {
    const text = raw(name).trim();
    return text === '' ? null : pattern.test(text) ? text : undefined;
  };
  const sha = PATTERNS.sha.test(raw('SHA')) ? raw('SHA') : null;
  const prText = raw('PR').trim();
  const pr = prText === '' ? null : PR_NUMBER.test(prText) ? Number(prText) : undefined;
  // The request id is the key the relay, the run title and the comment marker share, so it is taken verbatim: only the
  // empty string means no request.
  const requestText = raw('REQUEST_ID');
  const requestId = requestText === '' ? null : PATTERNS.requestId.test(requestText) ? requestText : undefined;
  const branch = optional('BRANCH', PATTERNS.branch);
  const mode = ['check', 'trials'].includes(raw('MODE')) ? raw('MODE') : null;
  const tasks = parseTasks(raw('TASKS'));
  const trials = /^[1-5]$/.test(raw('TRIALS').trim()) ? Number(raw('TRIALS').trim()) : null;
  const baseline = raw('BASELINE') === 'true' ? true : raw('BASELINE') === 'false' ? false : null;
  const inputs = { sha, pr: pr ?? null, branch: branch ?? null, requestId: requestId ?? null, mode, tasks, trials, baseline };
  const both = Number.isInteger(pr) && typeof branch === 'string';
  const valid = sha !== null && pr !== undefined && branch !== undefined && requestId !== undefined && !both &&
    mode !== null && tasks !== null && trials !== null && baseline !== null;
  return { inputs, valid, prValid: pr !== undefined };
}

export function matrixFor(inputs, ok) {
  if (!ok) return { include: [] };
  if (inputs.mode === 'check') return { include: [{ key: 'check', task: '', trial: 0 }] };
  return { include: inputs.tasks.flatMap(task => Array.from({ length: inputs.trials },
    (_, i) => ({ key: `${task}_${i + 1}`, task, trial: i + 1 }))) };
}

// GitHub REST reads of public data. Returns { status, body } for 200, and a null body for 404 and 422 (a commit
// GitHub doesn't know); anything else throws, so the gate reports gate_error. The gate job's token has no permissions;
// if the API refuses it (401, 403), it is dropped and the reads go on anonymously.
export function createApi({ token, fetchImpl = fetch, base = 'https://api.github.com' } = {}) {
  let auth = token || null;
  const get = route => fetchImpl(`${base}${route}`, { headers: { Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
  signal: AbortSignal.timeout(30000) });
  return async route => {
    let response = await get(route);
    if (auth && (response.status === 401 || response.status === 403)) { auth = null; response = await get(route); }
    if (response.status === 404 || response.status === 422) return { status: response.status, body: null };
    if (response.status !== 200) throw new Error(`GitHub API ${route} returned ${response.status}`);
    return { status: 200, body: await response.json() };
  };
}

// Git proofs against the repository itself: main's full history in a fresh bare repository (no partial clone, so a
// fork commit can never be fetched lazily by its SHA), and branch heads from ls-remote.
export function createGit({ url = REPO_URL, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-gate-')) } = {}) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (args, { check = true } = {}) => {
    const run = spawnSync('git', args, { env, encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024 });
    if (run.error) throw run.error;
    if (check && run.status !== 0) throw new Error(`git ${args[0] === '--git-dir' ? args[2] : args[0]} failed`);
    return run;
  };
  let fetched = false;
  const fetchMain = () => {
    if (fetched) return;
    git(['init', '-q', '--bare', dir]);
    git(['--git-dir', dir, 'fetch', '-q', '--no-tags', '--no-write-fetch-head', url, '+refs/heads/main:refs/remotes/origin/main']);
    fetched = true;
  };
  return {
    onMain(sha) {
      if (!PATTERNS.sha.test(sha)) return false;
      fetchMain();
      if (git(['--git-dir', dir, 'cat-file', '-e', `${sha}^{commit}`], { check: false }).status !== 0) return false;
      const ancestor = git(['--git-dir', dir, 'merge-base', '--is-ancestor', sha, 'refs/remotes/origin/main'], { check: false });
      if (ancestor.status === 0) return true;
      if (ancestor.status === 1) return false;
      throw new Error('git merge-base failed');
    },
    headOf(branch) {
      const ref = `refs/heads/${branch}`;
      if (typeof branch !== 'string' || !branch || git(['check-ref-format', ref], { check: false }).status !== 0) return null;
      const lines = git(['ls-remote', url, ref]).stdout.split('\n').filter(Boolean).map(l => l.split('\t'));
      const match = lines.filter(([, name]) => name === ref);
      return match.length === 1 && PATTERNS.sha.test(match[0][0]) ? match[0][0] : null;
    },
    // The alphabetically first branch whose current head is `sha`, or null. Names that aren't valid branch inputs are
    // skipped, so the result is always safe to record.
    branchWithHead(sha) {
      if (!PATTERNS.sha.test(sha)) return null;
      const names = git(['ls-remote', '--heads', url]).stdout.split('\n').filter(Boolean).map(l => l.split('\t'))
        .filter(([head, ref]) => head === sha && ref.startsWith('refs/heads/'))
        .map(([, ref]) => ref.slice('refs/heads/'.length)).filter(name => PATTERNS.branch.test(name)).sort();
      return names[0] ?? null;
    },
    cleanup() { fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

const sameRepoHead = pull => pull?.head?.repo?.full_name === REPO;

// The open same-repository PR whose head is `sha`, confirmed by the branch's current head, or null. It reads the PRs
// associated with the commit itself; for a commit off main that is its open and merged PRs, so no cap on the number of
// open PRs in the repository applies.
async function openPrWithHead(api, git, sha) {
  for (let page = 1; page <= MAX_PR_PAGES; page++) {
    const { status, body } = await api(`/repos/${REPO}/commits/${sha}/pulls?per_page=100&page=${page}`);
    if (status === 404 || status === 422) return null;
    if (status !== 200 || !Array.isArray(body)) throw new Error('Unexpected PR list');
    for (const pull of body) {
      if (pull?.state === 'open' && pull?.head?.sha === sha && sameRepoHead(pull) && Number.isInteger(pull.number) &&
          git.headOf(pull.head.ref) === sha) return pull.number;
    }
    if (body.length < 100) return null;
  }
  throw new Error('Too many PRs to search');
}

// The pin's proof: the workflow runs from ncksol/wintermute at a commit on main, at the current head of one of its
// branches, or at the confirmed head of an open PR of the repository. Branch heads come first: they need only an
// anonymous ls-remote, so an API refusal can't void a pin that Git alone proves, and `pr` stays null when a branch proves
// the pin. The PR lookup is left for a head branch whose name isn't a valid branch input. Returns { pin, proven }.
async function provePin({ env, api, git }) {
  const sha = env.EVAL_PIN_SHA ?? '';
  const pin = { sha: PATTERNS.sha.test(sha) ? sha : null, onMain: null, pr: null, branch: null };
  if (env.EVAL_WORKFLOW_REPOSITORY !== REPO || pin.sha === null) return { pin, proven: false };
  pin.onMain = git.onMain(pin.sha);
  if (!pin.onMain) pin.branch = git.branchWithHead(pin.sha);
  if (!pin.onMain && pin.branch === null) pin.pr = await openPrWithHead(api, git, pin.sha);
  return { pin, proven: pinProven({ pin }) };
}

export const pinProven = gate => gate.pin.onMain === true || Number.isInteger(gate.pin.pr) ||
  typeof gate.pin.branch === 'string';

// Whether the reject job posts this decision: a rejection code from a proven pin. Everything else that isn't accepted
// (pin_not_allowed, gate_error) is silent and fails the gate job.
export const postsRejection = gate => !gate.ok && REJECTION_CODES.includes(gate.code) && pinProven(gate);

export function commentTarget(pull, trackingIssue) {
  if (pull && Number.isInteger(pull.number)) return { kind: 'pr', number: pull.number };
  if (Number.isInteger(trackingIssue) && trackingIssue > 0) return { kind: 'issue', number: trackingIssue };
  return { kind: 'none', number: null };
}

export function readTrackingIssue(kitRoot) {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(kitRoot, 'eval-run.json'), 'utf8')).trackingIssue;
    return Number.isInteger(value) && value > 0 ? value : null;
  } catch { return null; }
}

// Checks run in a fixed order (pin, inputs, sha, baseline); the first failure is the code. The pin comes first: only a
// proven pin's decision is posted (REJECTION_CODES), and a rejected pin's run gets no secret, write token or holdout
// access at all. Errors from the API or Git propagate: the caller turns them into gate_error.
export async function decide({ env, api, git, trackingIssue = null }) {
  const { inputs, valid, prValid } = parseInputs(env);
  const pinSha = env.EVAL_PIN_SHA ?? '';
  const gate = { schema: SCHEMAS.gate, ok: false, code: 'invalid_input', inputs,
    sha: { onMain: null, pr: null, branch: null },
    pin: { sha: PATTERNS.sha.test(pinSha) ? pinSha : null, onMain: null, pr: null, branch: null },
    keys: [], comment: commentTarget(null, trackingIssue) };
  const finish = code => {
    gate.code = code;
    gate.ok = code === 'accepted';
    gate.keys = matrixFor(inputs, gate.ok).include.map(entry => entry.key);
    return { gate, matrix: matrixFor(inputs, gate.ok) };
  };
  const { pin, proven } = await provePin({ env, api, git });
  gate.pin = pin;
  if (!proven) return finish('pin_not_allowed');

  // The comment goes to the PR named in `pr` whenever it exists in ncksol/wintermute, even when the run is refused.
  const pull = prValid && inputs.pr !== null ? (await api(`/repos/${REPO}/pulls/${inputs.pr}`)).body : null;
  if (pull && pull.number !== inputs.pr) throw new Error('Unexpected PR response');
  gate.comment = commentTarget(pull, trackingIssue);

  if (!valid) return finish('invalid_input');

  // With `pr`, the PR rules apply even to a commit on main, so a result is never posted on a PR whose head it isn't.
  // Without it, a branch other than main needs `sha` to be that branch's current head; otherwise `sha` must be on main.
  gate.sha.onMain = git.onMain(inputs.sha);
  const onBranch = inputs.branch !== null && inputs.branch !== 'main';
  if (inputs.pr !== null) {
    if (!pull || pull.state !== 'open' || !sameRepoHead(pull)) return finish('sha_not_allowed');
    if (pull.head.sha !== inputs.sha || git.headOf(pull.head.ref) !== inputs.sha) return finish('head_mismatch');
    gate.sha.pr = inputs.pr;
  } else if (onBranch) {
    const head = git.headOf(inputs.branch);
    if (head === null) return finish('sha_not_allowed');
    if (head !== inputs.sha) return finish('head_mismatch');
    gate.sha.branch = inputs.branch;
  } else if (!gate.sha.onMain) return finish('sha_not_allowed');

  if (inputs.baseline && (inputs.mode !== 'trials' || inputs.pr !== null || onBranch || !gate.sha.onMain || !gate.pin.onMain)) {
    return finish('baseline_not_allowed');
  }
  return finish('accepted');
}

// Repeats the decision for one protected job. A run job goes on only if the same inputs are still accepted and its
// matrix key is still one of the decision's keys. The report job (`pinOnly`) needs only the pin's proof: it never runs
// `sha`, and its comment names the commit it measured, so a PR that moved on since doesn't void the results.
export async function recheck({ env, api, git, key = null, pinOnly = false }) {
  if (pinOnly) {
    const { proven } = await provePin({ env, api, git });
    return { ok: proven, code: proven ? 'accepted' : 'pin_not_allowed' };
  }
  const { gate } = await decide({ env, api, git });
  return { ok: gate.ok && gate.keys.includes(key), code: gate.code };
}

// The gate job's outputs, as GITHUB_OUTPUT lines. `tasks` is the canonical task list (comma-joined, trimmed) that the
// run job uses; it is empty unless the run is accepted.
export function gateOutputs({ gate, matrix }) {
  return [`ok=${gate.ok}`, `code=${gate.code}`, `reject=${postsRejection(gate)}`,
    `tasks=${gate.ok ? gate.inputs.tasks.join(',') : ''}`, `matrix=${JSON.stringify(matrix)}`, `gate=${JSON.stringify(gate)}`];
}
