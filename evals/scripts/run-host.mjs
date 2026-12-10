import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync, execFileSync } from 'node:child_process';
import { ROOT, taskConfig, verifyOrigin } from '../lib/tasks.mjs';
import { agentTools, loadEvidence, gradeEvidence, gradeInterruptedTrial, cloneOriginBundle } from '../lib/evidence.mjs';
import { validateCredential, assertCleanBytes } from '../lib/security.mjs';
import { scanTrialArtifacts, trialSessionCount } from '../lib/trial-output.mjs';
import { retainTrial, assertOutsideCheckout } from '../lib/retention.mjs';
import { confirmStopped, importTrialOutput } from '../lib/host-artifacts.mjs';
import { cleanupTrial } from '../lib/cleanup.mjs';
import { accountClientId, accountGate, preflightVerdict, readWsFrames } from '../lib/account.mjs';
import { trialSummary, preflightSummary, errorLine } from '../lib/summary.mjs';
import { RETRY_POLICY, trialCaps, attemptSpend, retryDecision } from '../lib/retry.mjs';
import { trialIdentity, workingTree } from '../lib/identity.mjs';
import { readImagePin, verifyPinnedImage } from '../lib/image.mjs';
import { kickoffText, INPUT_FILES, seedDir, dockerRunArgs, hostTimeoutMs, COLLECTOR_MOUNTS, trialTaskConfig } from '../lib/launch.mjs';
import { CAPTURE_DONE, RETIRED_PACK, restoreRetiredHeads } from '../lib/retired-heads.mjs';

const task = taskConfig(process.env.EVAL_TASK ?? 'smoke');
const trial = Number(process.env.EVAL_TRIAL ?? 1);
const arm = process.env.EVAL_ARM ?? 'candidate';
// Account preflight: boot the pinned App with the seeded credential and stop before any session.
const preflight = process.env.EVAL_PREFLIGHT === '1';
const ref = process.env.EVAL_INPUT_SHA;
if (!/^[a-f0-9]{40}$/.test(ref ?? '') || !/^[a-zA-Z0-9_-]{1,32}$/.test(arm) || !Number.isInteger(trial) || trial < 1 || trial > 5) throw new Error('Invalid eval identity');
const credential = validateCredential(process.env.COPILOT_EVAL_PAT);
delete process.env.COPILOT_EVAL_PAT;
// Only the pinned image runs a trial: anything else is refused before the trial starts. Trials use its id, which a
// later tag move can't change.
const imagePin = readImagePin(ROOT);
const { id: image, config: imageConfig } = verifyPinnedImage(imagePin, process.env.EVAL_IMAGE || imagePin.tag);
// The plugin under test is the one in the checkout that holds this kit; PLUGIN_SOURCE names another checkout instead.
const checkout = execFileSync('git', ['-C', ROOT, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const source = path.resolve(process.env.PLUGIN_SOURCE || checkout);
// Transcripts and hidden-test results stay out of both checkouts; checked before anything is created.
const resultsRoot = assertOutsideCheckout(process.env.EVAL_RESULTS_ROOT ?? path.join(os.homedir(), 'wintermute-eval/results'), checkout, source);
const runId = process.env.GITHUB_RUN_ID
  ? `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT ?? '1'}` : String(Date.now());
if (!/^\d+(?:-\d+)?$/.test(runId)) throw new Error('Invalid result run identity');
const trialBase = preflight ? `${arm}-account-preflight` : `${arm}-${task.id}-${trial}`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wintermute-trial-'));
const hash = dir => {
  const sum = crypto.createHash('sha256');
  for (const f of fs.readdirSync(dir, { recursive: true }).sort()) {
    const p = path.join(dir, f);
    if (fs.lstatSync(p).isSymbolicLink()) throw new Error('Source link refused');
    if (fs.statSync(p).isFile()) sum.update(f).update(fs.readFileSync(p));
  }
  return sum.digest('hex');
};
const names = [];
let current;
// Each attempt has its own output folder, container and retained trial; a retry is kept as <trial>-retry. raw is the
// container's /out and stays the trial's: the host reads it only once the container is confirmed stopped, copying its
// regular files into dir, a host-owned folder that is never mounted. Only dir gets host files and is retained.
function startAttempt(number) {
  const raw = path.join(temp, number === 1 ? 'raw' : `raw-${number}`);
  fs.mkdirSync(raw);
  const trialId = number === 1 ? trialBase : `${trialBase}-retry`;
  const name = `wintermute-eval-${crypto.randomUUID()}`;
  names.push(name);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT,
    `container_name=${name}\n${number === 1 ? `temp_dir=${temp}\n` : ''}`);
  current = { number, raw, dir: null, log: null, trialId, output: path.join(resultsRoot, runId, trialId), name };
  return current;
}
startAttempt(1);
let exitCode = 1;
let identity = {};
let publishing = false;
// A graded attempt not yet published. A later host error publishes this grade, never a generic infra result.
let pending = null;
const exactSecrets = credential ? [credential] : [];
function driverInterruption(dir, run, runResultExists) {
  const stderr = run.stderr?.split(/\r?\n/) ?? [];
  const file = path.join(dir, 'driver-exit.json');
  let exit = null;
  if (fs.existsSync(file)) {
    try {
      const value = JSON.parse(fs.readFileSync(file, 'utf8'));
      const code = value?.exitCode, signal = value?.signal;
      const normalCode = Number.isInteger(code) && code >= 0 && code <= 255;
      const knownSignal = typeof signal === 'string' && Object.hasOwn(os.constants.signals, signal);
      if (value?.schema !== 1 || typeof value.runResultExists !== 'boolean' ||
          !(signal === null && (normalCode || code === null) || code === null && knownSignal)) {
        throw new Error('Invalid driver exit record');
      }
      exit = { exitCode: code, signal, runResultExists: value.runResultExists };
    } catch {
      console.warn('Could not read the trial driver exit record.');
    }
  }
  if (exit?.signal || stderr.includes('Trial driver ended by a signal.')) {
    return { reason: exit?.signal ? `Trial driver ended by ${exit.signal}` : 'Trial driver ended by a signal; no usable signal record', exit };
  }
  // A spawnSync error/signal is from the host's Docker process. Docker reserves 125–127 for startup failures;
  // those same codes can come from the driver once the wrapper has started.
  const startupStatus = [125, 126, 127].includes(run.status);
  const wrapperStarted = stderr.includes('Trial wrapper starting driver.');
  if (run.error || run.signal || startupStatus && !wrapperStarted && !exit) return null;
  const ordinaryExit = exit && stderr.includes('Trial driver exit recorded.') && exit.runResultExists === runResultExists &&
    (exit.exitCode === run.status || exit.exitCode === null && wrapperStarted && [126, 127].includes(run.status));
  if (!ordinaryExit && (!runResultExists || run.status > 128)) {
    return { reason: `Could not verify how the trial driver ended (Docker exit ${run.status ?? 'unknown'})`, exit };
  }
  return null;
}

function publish(result, summary) {
  const { dir, trialId } = current;
  publishing = true;
  // dir never holds the driver's manifest (lib/host-artifacts.mjs); this one covers the host-side grade.
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify(result, null, 2), { flag: 'wx' });
  fs.writeFileSync(path.join(dir, 'summary.md'), summary, { flag: 'wx' });
  const files = scanTrialArtifacts(dir, exactSecrets);
  fs.writeFileSync(path.join(dir, 'MANIFEST.sha256'), files.sort().map(f =>
    `${crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')}  ${path.relative(dir, f)}`).join('\n') + '\n', { flag: 'wx' });
  const retained = retainTrial(resultsRoot, runId, trialId, dir, {
    keepRuns: Number(process.env.EVAL_RESULTS_KEEP_RUNS ?? 20), exactSecrets,
  });
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `results_path=${path.join(retained.path, 'results.json')}\n`);
  console.log(summary);
  if (retained.pruned.length) console.log(`Retention removed old managed result runs: ${retained.pruned.join(', ')}`);
  publishing = false;
  pending = null;
}
try {
  const actualRef = execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (actualRef !== ref) throw new Error('Plugin checkout does not match requested SHA');
  const pin = JSON.parse(fs.readFileSync(path.join(ROOT, 'app-pin.json'), 'utf8'));
  if (preflight && !credential) throw new Error('Account preflight needs COPILOT_EVAL_PAT');
  if (credential) accountClientId(pin);
  let oracleFile = null;
  if (!preflight) {
    oracleFile = path.join(ROOT, 'oracle-results', `${task.id}.json`);
    if (!fs.existsSync(oracleFile)) throw new Error('Missing oracle results; run scripts/oracle.mjs with --image and --output oracle-results');
    const oracle = JSON.parse(fs.readFileSync(oracleFile, 'utf8'));
    if (oracle.task !== task.id || oracle.seed.passed !== false || oracle.reference.passed !== true ||
        oracle.seed.network !== 'none' || oracle.reference.network !== 'none') throw new Error('Task oracles did not pass in network-free containers');
  }
  const plugin = path.join(temp, 'plugin');
  const pluginDest = path.join(plugin, 'plugin');
  fs.cpSync(path.join(source, 'plugin'), pluginDest, { recursive: true, dereference: false });
  const version = JSON.parse(fs.readFileSync(path.join(pluginDest, 'plugin.json'), 'utf8')).version;
  fs.mkdirSync(path.join(plugin, '.github/plugin'), { recursive: true });
  // Keep the trial's install ID independent of the public marketplace.
  fs.writeFileSync(path.join(plugin, '.github/plugin/marketplace.json'), JSON.stringify({ name: 'ai-tools',
    owner: { name: 'ncksol' }, plugins: [{ name: 'wintermute', source: './plugin', version }] }));
  const pluginHash = hash(pluginDest);
  const coreAgent = fs.readFileSync(path.join(pluginDest, 'com.github.copilot/agents/wintermute-core.agent.md'));
  const coreAgentSha256 = crypto.createHash('sha256').update(coreAgent).digest('hex');
  // Version 3 names what changes a trial's behaviour (lib/identity.mjs); the eval commit and image id are provenance.
  identity = {
    ...trialIdentity(workingTree(ROOT), task.id), container: imageConfig, image,
    runner: `${os.arch()}/${os.cpus().length}/${os.totalmem()}`,
    evalCommit: execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    credentialType: credential ? 'fine-grained-pat' : 'absent',
    requestedRootModel: 'claude-opus-5.5', requestedRootEffort: 'medium', node: process.version,
    switches: 'headless=1,disable_ask=1', costFormula: 'dedup-usage-compaction-nano-aiu-v1', retryPolicy: RETRY_POLICY,
  };
  // The container's inputs, as lib/launch.mjs defines them and trial identity fingerprints them.
  const input = path.join(temp, 'input');
  fs.mkdirSync(input);
  fs.cpSync(path.join(ROOT, seedDir(task.id)), path.join(input, 'seed'), { recursive: true });
  for (const [from, to] of INPUT_FILES) fs.copyFileSync(path.join(ROOT, from), path.join(input, to));
  fs.writeFileSync(path.join(input, 'kickoff.md'), kickoffText(p => fs.readFileSync(path.join(ROOT, p)), task.id));

  const collectorHash = crypto.createHash('sha256');
  for (const file of COLLECTOR_MOUNTS) collectorHash.update(file).update('\0').update(fs.readFileSync(path.join(ROOT, file))).update('\0');
  const collectorSha256 = collectorHash.digest('hex');

  function runAttempt(caps) {
    const { raw, name, number } = current;
    fs.writeFileSync(path.join(input, 'config.json'), JSON.stringify({ task: trialTaskConfig(task), trial, identity, attempt: number, caps,
      mode: preflight ? 'preflight' : 'trial',
      modelLogin: 'ncksol', outputUid: process.getuid(), outputGid: process.getgid() }));
    // The attempt's time for the retry decision is the host's own clock around the Docker run, never the trial's.
    const started = performance.now();
    const run = spawnSync('docker', dockerRunArgs({ name, plugin, input, raw, root: ROOT, image }), {
        input: credential ?? '', encoding: 'utf8', timeout: hostTimeoutMs(caps),
        maxBuffer: 8 * 1024 * 1024,
      });
    const hostSeconds = (performance.now() - started) / 1000;
    current.log = `${run.stdout ?? ''}${run.stderr ?? ''}`;
    // The Docker CLI can return while the container still runs and writes raw: until Docker confirms it stopped,
    // nothing is read from raw and nothing (the oracle result above all) is written there.
    confirmStopped(name);
    // The Git exports wait in host-only quarantine until their inflated objects have been scanned.
    const dir = path.join(temp, `evidence-${number}`);
    const bundle = path.join(temp, `origin-${number}.bundle`), capture = path.join(temp, `retired-heads-${number}.pack`);
    const { dropped } = importTrialOutput(raw, dir, { 'origin.bundle': bundle, [RETIRED_PACK]: capture });
    current.dir = dir;
    if (dropped.length) console.warn(`Dropped trial output at host-owned names: ${dropped.join(', ')}`);
    if (oracleFile) fs.copyFileSync(oracleFile, path.join(dir, 'oracle.json'), fs.constants.COPYFILE_EXCL);
    fs.writeFileSync(path.join(dir, 'container.log'), current.log, { flag: 'wx' });
    scanTrialArtifacts(dir, exactSecrets);
    const runFile = path.join(dir, 'run-result.json');
    const hasRunResult = fs.existsSync(runFile);
    const driverFailure = preflight ? null : driverInterruption(dir, run, hasRunResult);
    if (!hasRunResult && !driverFailure) throw new Error('Container did not export its run result');
    let driver = null;
    if (hasRunResult) {
      try { driver = JSON.parse(fs.readFileSync(runFile, 'utf8')); }
      catch (error) {
        if (!driverFailure) throw error;
        console.warn('Interrupted trial has an unreadable driver result.');
      }
    }
    const trialSource = { aiToolsRef: ref, pluginVersion: version, pluginHash, coreAgentSha256, arm };
    fs.writeFileSync(path.join(dir, 'wintermute-core.agent.md'), coreAgent, { flag: 'wx' });
    if (driver) {
      driver.source = trialSource;
      fs.writeFileSync(runFile, JSON.stringify(driver, null, 2));
    }
    return { run, driver, bundle: fs.existsSync(bundle) ? bundle : null, capture, driverFailure, trialSource, hostSeconds };
  }

  // The quarantined bundle is kept, and its host-built clone used, only once every object in it has been scanned, on
  // a normal exit as on an interrupted one. Returns the clone, or null.
  function verifiedOrigin({ bundle, driverFailure }) {
    if (!bundle) return null;
    const origin = path.join(temp, `origin-${current.number}.git`);
    try {
      cloneOriginBundle(bundle, origin, exactSecrets);
      fs.copyFileSync(bundle, path.join(current.dir, 'origin.bundle'), fs.constants.COPYFILE_EXCL);
      return origin;
    } catch {
      fs.rmSync(origin, { recursive: true, force: true });
      console.warn(`Discarding the ${driverFailure ? 'interrupted ' : ''}trial's primary Git bundle because it could not be verified.`);
      return null;
    }
  }

  function retainCapture({ run, capture }, origin) {
    const { dir, number } = current;
    const record = { schema: 1, collectorSha256, status: 'unavailable', reason: 'Capture did not complete; see container.log' };
    let reviewGitDir = null;
    if (!run.error && run.stdout?.trimEnd().split('\n').at(-1) === CAPTURE_DONE) {
      try {
        if (!fs.existsSync(capture)) throw new Error('Missing captured pack');
        reviewGitDir = restoreRetiredHeads(capture, origin, path.join(temp, `review-objects-${number}.git`), exactSecrets);
        assertCleanBytes(fs.readFileSync(capture), exactSecrets);
        fs.copyFileSync(capture, path.join(dir, RETIRED_PACK), fs.constants.COPYFILE_EXCL);
        record.status = reviewGitDir ? 'saved' : origin ? 'empty' : 'no_origin';
        delete record.reason;
      } catch {
        reviewGitDir = null;
        record.reason = 'Captured pack failed validation (Git integrity, size or credential scan)';
        console.warn(`${record.reason}; keeping the trial without supplemental Git evidence.`);
      }
    }
    fs.writeFileSync(path.join(dir, 'retired-heads.json'), JSON.stringify(record, null, 2), { flag: 'wx' });
    return reviewGitDir;
  }
  // Preflight and credential_missing are not graded, but keep their Git evidence on the same terms.
  function retainUngraded(attempt) {
    const origin = verifiedOrigin(attempt);
    try { retainCapture(attempt, origin); } finally { if (origin) fs.rmSync(origin, { recursive: true, force: true }); }
  }

  function gradeTrial(attempt) {
    const { run, driver, driverFailure, trialSource, bundle } = attempt;
    const { dir } = current;
    const origin = verifiedOrigin(attempt);
    try {
      const retiredGitDir = retainCapture(attempt, origin);
      const hidden = origin && !driverFailure ? verifyOrigin(origin, task.id, { image }) : null;
      let grade;
      if (driver) {
        try {
          grade = gradeEvidence(loadEvidence(dir, task.id, agentTools(pluginDest), { retiredGitDir, originGitDir: origin }),
            hidden, identity, trial);
        }
        catch (error) {
          if (!driverFailure) throw error;
          console.warn('Interrupted trial has no usable trace evidence.');
        }
      }
      const discarded = bundle && !origin ? ['Primary Git bundle discarded: Git verification or the credential scan failed'] : [];
      if (driverFailure) {
        const result = { ...gradeInterruptedTrial(task, identity, trial, driverFailure, grade), source: trialSource };
        if (discarded.length) result.infraErrors = [...(result.infraErrors ?? []), ...discarded];
        return { result, exit: 1 };
      }
      const result = { ...grade, source: trialSource };
      if (discarded.length) result.infraErrors = [...(result.infraErrors ?? []), ...discarded];
      const exit = run.status === 0 && result.passed && result.violations === 0 &&
        result.trace.complete && result.status === 'complete' ? 0 : 1;
      return { result, exit };
    } finally {
      if (origin) fs.rmSync(origin, { recursive: true, force: true });
    }
  }
  const summarise = result => trialSummary(result, { taskId: task.id, trial, arm, resultsPath: path.join(current.output, 'results.json') });

  const caps = trialCaps(task);
  const first = runAttempt(caps);
  const { run, driver, driverFailure } = first;
  if (preflight || !driverFailure && driver.reason === 'credential_missing') retainUngraded(first);
  if (preflight) {
    const frames = readWsFrames(current.dir) ?? [];
    const gate = accountGate(frames);
    const sessions = trialSessionCount(current.dir, frames);
    const verdict = preflightVerdict(gate, sessions);
    if (driver.reason !== 'preflight') verdict.reasons.push(`driver: ${driver.error ?? driver.reason}`);
    const passed = verdict.passed && driver.reason === 'preflight';
    const result = { schema: 1, mode: 'preflight', identity, app: driver.app, source: driver.source, credential: driver.credential,
      status: passed ? 'preflight_passed' : gate.status === 'failed' || gate.account ? 'account_gate_failed' : 'infra_error',
      passed, reasons: verdict.reasons, accountGate: gate, sessions };
    exitCode = run.status === 0 && passed ? 0 : 1;
    publish(result, preflightSummary(result, { arm, resultsPath: path.join(current.output, 'results.json') }));
  } else if (!driverFailure && driver.reason === 'credential_missing') {
    const result = { schema: 1, task: task.id, trial, identity, status: 'credential_missing',
      passed: false, credential: 'absent', app: driver.app, source: driver.source,
      boot: 'passed', pluginInstall: 'passed', costUsd: null };
    exitCode = run.status === 0 ? 0 : 1;
    publish(result, summarise(result));
  } else {
    let { result, exit } = gradeTrial(first);
    pending = { result, number: 1 };
    exitCode = exit;
    let spend = null, decision;
    try { decision = retryDecision(result, () => (spend = attemptSpend(current.dir)), caps, first.hostSeconds); }
    catch (error) { decision = { retry: false, reason: `retry accounting failed (${String(error.message ?? error).split('\n')[0].slice(0, 120)})` }; }
    result.attempt = { number: 1, final: !decision.retry, policy: RETRY_POLICY, caps, countedUsd: spend?.usd ?? null,
      retry: decision.retry ? `${trialBase}-retry` : null, retryDecision: decision.reason };
    exitCode = exit;
    publish(result, summarise(result));
    if (decision.retry) {
      const previous = { trial: trialBase, status: result.status, termination: result.termination,
        infraErrors: result.infraErrors, countedUsd: decision.spentUsd, hostSeconds: decision.usedSeconds };
      startAttempt(2);
      const retry = runAttempt(decision.caps);
      ({ result, exit } = gradeTrial(retry));
      result.attempt = { number: 2, final: true, policy: RETRY_POLICY, caps: decision.caps, retryOf: trialBase, previous };
      pending = { result, number: 2 };
      exitCode = exit;
      publish(result, summarise(result));
    }
  }
} catch (error) {
  // Errors can quote trial text (a JSON parse error quotes its input): the log gets only errorLine(), never the error.
  // A failed publication is not retried, so nothing is published twice.
  if (publishing) {
    console.error(`Publishing the trial result failed: ${errorLine(error)}`);
    exitCode = 1;
  } else try {
    // Failed before the trial output was imported: retain the host's own diagnostics, never the unverified output.
    if (!current.dir) {
      current.dir = path.join(temp, `host-${current.number}`);
      fs.mkdirSync(current.dir, { mode: 0o700 });
      if (current.log !== null) fs.writeFileSync(path.join(current.dir, 'container.log'), current.log, { flag: 'wx' });
    }
    fs.writeFileSync(path.join(current.dir, 'host-error.log'), `${error.stack ?? error}\n`, { flag: 'wx' });
    exitCode = 1;
    if (pending) {
      const { result, number } = pending;
      result.attempt = { ...result.attempt, number, final: true, policy: RETRY_POLICY, retry: null,
        retryDecision: `not retried: host error after grading (${String(error.message ?? error).split('\n')[0].slice(0, 120)}); see host-error.log` };
      publish(result, trialSummary(result, { taskId: task.id, trial, arm, resultsPath: path.join(current.output, 'results.json') }));
    } else publish({ schema: 1, task: task.id, trial, identity, status: 'infra_error', passed: false,
      infraErrors: ['Host setup or grading failed; see host-error.log'], costUsd: null, wallSeconds: null,
      violations: null, trace: { complete: false, checks: {} },
      attempt: { number: current.number, final: true, policy: RETRY_POLICY, ...(current.number > 1 ? { retryOf: trialBase } : {}),
        retryDecision: 'host setup or grading failures are not retried' } },
    `### ${preflight ? 'Account preflight' : `${task.id}, trial ${trial}`}, ${arm}${current.number > 1 ? ', attempt 2 (retry)' : ''}\n\n` +
    '**Infrastructure failure:** host setup or grading failed; see `host-error.log`. ' +
    `Task, cost, time and invariants are not fully evaluable. Results: \`${path.join(current.output, 'results.json')}\`\n\n`);
    console.error('Host setup or grading failed; scanned diagnostics were retained.');
  } catch (failure) {
    console.error(`Host setup or grading failed, and so did keeping its diagnostics: ${errorLine(failure)}`);
    exitCode = 1;
  }
} finally {
  for (const name of names) spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
  try { cleanupTrial(temp, image); }
  catch (error) {
    console.error(`Trial cleanup failed at ${temp}: ${errorLine(error)}`);
    exitCode = 1;
  }
}
process.exitCode = exitCode;
