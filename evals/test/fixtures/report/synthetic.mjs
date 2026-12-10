import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const sha = 'a'.repeat(40), pinSha = 'b'.repeat(40), holdoutSha = 'c'.repeat(40);
const hex = 'd'.repeat(64), digest = `sha256:${hex}`;
export const runId = '90071992547409930';
export const marker = 'WM_MARKER_7f3a <private> @nobody [text](https://invalid.example)';
export const tasks = ['smoke', 'roman-duration'];
export const checkNames = ['image_pull', 'image_config', 'image_mismatch_refused', 'network_host', 'network_container',
  'network_ipv6', 'memory', 'markers', 'oracle', 'credential_plumbing', 'disk'];

export function gate({ mode = 'trials', baseline = false, pr = null, trials = 1, selected = tasks, branch = null,
  requestId = null } = {}) {
  return { schema: 'wintermute-eval/gate@2', ok: true, code: 'accepted', inputs: { sha, pr, branch, requestId, mode,
    tasks: selected, trials, baseline }, sha: { onMain: true, pr: null, branch: null },
    pin: { sha: pinSha, onMain: true, pr: null, branch: null },
    keys: mode === 'check' ? ['check'] : selected.flatMap(t => Array.from({ length: trials }, (_, i) => `${t}_${i + 1}`)),
    comment: pr === null ? { kind: 'issue', number: 42 } : { kind: 'pr', number: pr } };
}
export function environment(g = gate()) {
  return { EVAL_GATE: JSON.stringify(g), EVAL_GATE_RESULT: 'success', EVAL_RUN_RESULT: 'success',
    EVAL_RUN_ID: runId, EVAL_RUN_ATTEMPT: '2', EVAL_PIN_SHA: pinSha, EVAL_HOLDOUT_SHA: holdoutSha,
    EVAL_SERVER_URL: 'https://github.com', EVAL_HOLDOUT_REPO: 'alan-purring/wintermute-holdout' };
}
export function record(task = 'smoke', runAttempt = 1, baseline = false) {
  const trial = 1;
  return { schema: 'wintermute-eval/trial@1', runId, runAttempt, key: `${task}_${trial}`, task, trial, inputSha: sha,
    pinSha, holdoutSha, hiddenDigest: digest, image: { digest, config: digest }, baseline, network: 'pass',
    disk: { afterPullBytes: 120, afterTrialBytes: 100 }, evidence: 'uploaded', outcome: 'complete',
    attempts: [{ task, trial, split: 'smoke', status: 'complete', termination: 'done', infraClass: null,
      passed: true, completion: true, violations: 0, wallSeconds: 812.4, costUsd: 3.41, costStatus: 'complete',
      scorer: `${'0'.repeat(16)}:${'1'.repeat(16)}`, hidden: { passed: true, tests: 2, pass: 2, expectedTests: 2 },
      identity: { identityVersion: 3, app: hex, inputs: hex, driver: hex, launch: hex, task: hex, caps: '15/2700',
        container: digest, image: digest, runner: 'arm64/2/8331476800', evalCommit: pinSha,
        credentialType: 'fine-grained-pat', requestedRootModel: 'claude-opus-5.5', requestedRootEffort: 'medium',
        node: 'v22.23.5', switches: 'headless=1,disable_ask=1', costFormula: 'cost-v1', retryPolicy: 'retry-v1' },
      observed: { rootModels: ['claude-opus-5.5'], rootEfforts: ['medium'], runtimeVersions: ['1.0.115'] },
      trace: { complete: true, violations: 0, checks: { example: { status: 'pass' } } },
      attempt: { number: 1, final: true },
      source: { aiToolsRef: sha, pluginVersion: '1.10.0', pluginHash: hex, coreAgentSha256: hex, arm: 'candidate' } }] };
}
export function check() {
  return { schema: 'wintermute-eval/check@1', runId, runAttempt: 1, key: 'check', inputSha: sha, pinSha, holdoutSha,
    hiddenDigest: digest, image: { digest, config: digest }, runner: 'arm64/2/8331476800', secret: 'absent',
    checks: Object.fromEntries(checkNames.map(k => [k, 'pass'])), oracle: { smoke: 'pass', 'roman-duration': 'pass' },
    memory: { oomKilled: true, hostOom: false, maxLagMs: 120 }, disk: { afterPullBytes: 120, afterChecksBytes: 90 },
    evidence: 'uploaded', outcome: 'check_passed' };
}
export const artifactName = r => `eval-records_${r.runId}_${r.runAttempt}_${r.key}`;
export function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-report-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const records = path.join(dir, 'records'), holdout = path.join(dir, 'synthetic'), out = path.join(dir, 'out');
  for (const p of [records, holdout, out]) fs.mkdirSync(p);
  return { records, holdout, out, put(r, name = artifactName(r)) {
    const sub = path.join(records, name);
    fs.mkdirSync(sub, { recursive: true });
    const file = path.join(sub, 'record.json');
    fs.writeFileSync(file, JSON.stringify(r));
    return file;
  } };
}
