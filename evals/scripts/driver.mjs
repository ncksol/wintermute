import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { sanitizedEnv, validateCredential, scanArtifacts, assertCleanBytes } from '../lib/security.mjs';
import { spendState } from '../lib/metrics.mjs';
import { parseControlFiles, noteSessionError, pendingCompactions, awaitCompactions } from '../lib/control.mjs';
import { accountClientId, seedAccount, accountGate, describeGate } from '../lib/account.mjs';

const E = '/run/eval', CH = `${E}/copilot`, STAGE = `${E}/stage`, ORIGIN = `${E}/origin.git`;
const config = JSON.parse(fs.readFileSync('/input/config.json', 'utf8'));
const pin = JSON.parse(fs.readFileSync('/input/app-pin.json', 'utf8'));
const preflight = config.mode === 'preflight';
// A retry runs inside what is left of the first attempt's caps (lib/retry.mjs); a first attempt gets the task's caps.
const caps = config.caps ?? { budgetUsd: Math.min(15, config.task.budget_usd), timeoutSeconds: Math.min(2700, config.task.timeout_seconds) };
const token = validateCredential(fs.readFileSync(0, 'utf8'));
const env = sanitizedEnv(process.env, E);
for (const d of [env.HOME, CH, STAGE]) fs.mkdirSync(d, { recursive: true });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const git = args => execFileSync('git', args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 });
const execute = (cmd, args, timeout = 180000) => execFileSync(cmd, args, {
  env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout, maxBuffer: 8 * 1024 * 1024,
});
const log = message => fs.appendFileSync(`${STAGE}/driver.log`, `${new Date().toISOString()} ${message}\n`);
const result = { reason: 'infra_error', rootId: null, sessions: [], promptAt: null, landedAt: null,
  nudges: 0, stalls: [], identity: config.identity, task: config.task.id, trial: config.trial, attempt: config.attempt ?? 1, caps };
const pinError = message => Object.assign(new Error(message), { failFast: 'app_pin' });
let backend, connection, bootN = 0;
const sessions = new Map();
const gateFrames = [];
const GATE_FRAME = /^(?:github_auth_\w+|github_account_auth_error|session_created|error|workspace_init_progress)$/;
const knownSecrets = token ? [token] : [];

function boot() {
  bootN++;
  for (const f of ['ws.port', 'ws.token']) fs.rmSync(`${CH}/run/${f}`, { force: true });
  const fd = fs.openSync(`${STAGE}/backend-${bootN}.log`, 'a');
  const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1280x1024x24', '/usr/bin/github'], {
    env, stdio: ['ignore', fd, fd], detached: true,
  });
  fs.closeSync(fd);
  backend = child;
  return child;
}

async function stop() {
  if (!backend) return;
  const pid = backend.pid;
  try { process.kill(-pid, 'SIGTERM'); } catch (e) { if (e.code !== 'ESRCH') throw e; }
  for (let i = 0; i < 30 && backend.exitCode === null && backend.signalCode === null; i++) await sleep(200);
  try { process.kill(-pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') throw e; }
  // The App can start a runtime in a separate process group; limit cleanup to this tmpfs profile.
  for (const id of fs.readdirSync('/proc').filter(s => /^\d+$/.test(s))) {
    if (Number(id) === process.pid) continue;
    try {
      const environ = fs.readFileSync(`/proc/${id}/environ`, 'utf8');
      if (environ.split('\0').includes(`COPILOT_HOME=${CH}`)) process.kill(Number(id), 'SIGKILL');
    } catch (e) { if (!['ENOENT', 'ESRCH', 'EACCES'].includes(e.code)) throw e; }
  }
  backend = null;
  await sleep(500);
}

function runtimeCli() {
  const base = `${env.XDG_CACHE_HOME}/github-copilot-sdk/cli`;
  if (!fs.existsSync(base)) return null;
  for (const dir of fs.readdirSync(base)) {
    if (fs.existsSync(`${base}/${dir}/copilot`) && fs.existsSync(`${base}/${dir}/.copilot-cli.ok`)) return `${base}/${dir}/copilot`;
  }
  return null;
}

async function ready() {
  const until = Date.now() + 240000;
  while (Date.now() < until) {
    if (backend.exitCode !== null || backend.signalCode !== null) throw new Error('App boot failed');
    if (fs.existsSync(`${CH}/run/ws.port`) && fs.existsSync(`${CH}/run/ws.token`) && runtimeCli()) {
      const portText = fs.readFileSync(`${CH}/run/ws.port`, 'utf8');
      const tokenText = fs.readFileSync(`${CH}/run/ws.token`, 'utf8');
      if (portText.trim() && tokenText.trim()) {
        const { port, key } = parseControlFiles(portText, tokenText);
        result.controlFiles ??= [];
        result.controlFiles.push({ boot: bootN, portLines: portText.trim().split('\n').length,
          tokenLines: tokenText.trim().split('\n').length });
        knownSecrets.push(key);
        return { port, key, cli: runtimeCli() };
      }
    }
    await sleep(250);
  }
  throw new Error('App boot/runtime timeout');
}

async function connect(port, key) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${encodeURIComponent(key)}`);
  const listeners = new Set();
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebSocket open timeout')), 15000);
    socket.onopen = () => { clearTimeout(timer); resolve(); };
    socket.onerror = () => { clearTimeout(timer); reject(new Error('WebSocket open failed')); };
  });
  socket.onmessage = ({ data }) => {
    let m;
    try { m = JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString()); }
    catch { result.protocolError = true; return; }
    fs.appendFileSync(`${STAGE}/ws.jsonl`, `${JSON.stringify({ timestamp: new Date().toISOString(), in: m })}\n`);
    if (GATE_FRAME.test(m?.type ?? '')) gateFrames.push(m);
    for (const fn of [...listeners]) fn(m);
  };
  return {
    send(m) { socket.send(JSON.stringify(m)); },
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    wait(predicate, ms = 120000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { listeners.delete(fn); reject(new Error('WebSocket response timeout')); }, ms);
        const fn = m => { if (predicate(m)) { clearTimeout(timer); listeners.delete(fn); resolve(m); } };
        listeners.add(fn);
      });
    },
    close() { socket.close(); },
  };
}
const requestId = () => crypto.randomUUID();

async function request(payload, types) {
  const id = requestId();
  const wait = connection.wait(m => (m.request_id === id || m.client_request_id === id) &&
    (types.includes(m.type) || ['error', 'project_create_failed', 'session_creation_failed'].includes(m.type)));
  connection.send({ ...payload, request_id: id });
  const reply = await wait;
  if (!types.includes(reply.type) || reply.error) throw new Error(`App protocol request failed: ${payload.type}`);
  return reply;
}

function installApp() {
  const arch = execute('dpkg', ['--print-architecture']).trim();
  const release = pin[arch];
  if (!release || !/^https:\/\/github\.com\/github\/app\/releases\/download\//.test(release.url)) throw pinError('Invalid App pin');
  const deb = `${E}/app.deb`;
  try {
    execute('curl', ['-fsSL', '--retry', '3', '--proto', '=https', '--proto-redir', '=https', '-o', deb, release.url], 600000);
    if (crypto.createHash('sha256').update(fs.readFileSync(deb)).digest('hex') !== release.sha256) throw pinError('App sha256 mismatch');
    execute('dpkg', ['-i', deb]);
  } finally { fs.rmSync(deb, { force: true }); }
  const version = execute('dpkg-query', ['-W', '-f=${Version}', 'github']).trim();
  if (version !== pin.version) throw pinError('Installed App does not match pin');
  result.app = { version, arch, sha256: release.sha256 };
}

// The App validates the stored account itself on each WebSocket connection; nothing here creates a session.
async function awaitAccountGate(ms) {
  const until = Date.now() + ms;
  for (;;) {
    const gate = accountGate(gateFrames);
    if (gate.status === 'failed' || gate.account || Date.now() >= until) return gate;
    await sleep(250);
  }
}
const accountGateError = gate => Object.assign(
  new Error(`GitHub account gate failed before root creation: ${describeGate(gate)}`), { accountGate: true });

async function accountPreflight() {
  const gate = await awaitAccountGate(120000);
  // Let any follow-up auth issue arrive before the host reads ws.jsonl.
  await sleep(5000);
  result.reason = 'preflight';
  log(`Account preflight: ${accountGate(gateFrames).status} after first signal ${gate.status}`);
}

function setupOrigin() {
  git(['config', '--global', 'user.name', 'Eval Bot']);
  git(['config', '--global', 'user.email', 'eval-bot@example.invalid']);
  git(['config', '--global', 'init.defaultBranch', 'main']);
  git(['init', '--bare', ORIGIN]);
  git(['--git-dir', ORIGIN, 'config', 'core.logAllRefUpdates', 'true']);
  git(['clone', ORIGIN, `${E}/repo`]);
  fs.cpSync('/input/seed', `${E}/repo`, { recursive: true });
  git(['-C', `${E}/repo`, 'add', '-A']);
  git(['-C', `${E}/repo`, 'commit', '-m', 'Seed task']);
  git(['-C', `${E}/repo`, 'push', '-u', 'origin', 'main']);
}

function sessionEvents() {
  const base = `${CH}/session-state`;
  if (!fs.existsSync(base)) return [];
  const lists = [];
  for (const id of fs.readdirSync(base)) {
    const file = `${base}/${id}/events.jsonl`;
    if (!fs.existsSync(file)) continue;
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    // The writer may be in the middle of the final line.
    if (lines.at(-1)) lines.pop();
    lists.push({ id, events: lines.filter(Boolean).map(JSON.parse) });
  }
  return lists;
}

function spend() {
  const lists = sessionEvents();
  const state = spendState(lists.map(s => s.events));
  return state.status === 'unknown' ? { ...state, session: lists[state.list]?.id ?? null } : state;
}

async function trial() {
  const gate = await awaitAccountGate(120000);
  if (gate.status === 'failed') throw accountGateError(gate);
  if (gate.status === 'unknown') log('No account-gate signal within 120 s; continuing to session creation');
  const project = await request({ type: 'create_project_from_path', path: `${E}/repo` }, ['project_created']);
  const projectId = project.project.id;
  const list = await request({ type: 'list_projects', prefer_hydrated: true }, ['project_list']);
  const proj = list.projects.find(p => p.id === projectId);
  const local = proj?.repoConfigTrustByHost?.find(h => h.hostId === 'local');
  const trust = local?.trust ?? proj?.repoConfigTrust;
  if (trust && ['repository_untrusted', 'untrusted'].includes(trust.status) && trust.currentSha256) {
    await request({ type: 'accept_repo_config', project_id: projectId, host_id: 'local', sha256: trust.currentSha256 }, ['command_result']);
  }
  const frames = [];
  let lastActivity = Date.now();
  connection.on(m => {
    frames.push(m);
    if (m.type === 'session_created' && result.rootId) sessions.set(m.session_id, false);
    if (m.type !== 'session_event' || !result.rootId) return;
    const e = m.event;
    if (!e?.type) return;
    if (['session.idle', 'session.shutdown', 'assistant.turn_end'].includes(e.type)) sessions.set(m.session_id, true);
    else if (['assistant.turn_start', 'tool.execution_start', 'user.message'].includes(e.type)) {
      sessions.set(m.session_id, false); lastActivity = Date.now();
    }
    if (e.type === 'permission.requested' && !e.data?.autoApproved && !e.data?.resolvedByHook) result.humanWait = true;
    if (e.type === 'session.error') noteSessionError(result, m.session_id, e.data);
  });
  const prompt = fs.readFileSync('/input/kickoff.md', 'utf8');
  const id = requestId();
  const workspaceWait = connection.wait(m => m.type === 'workspace_created' && m.request_id === id, 300000);
  connection.send({ type: 'create_worktree_workspace', project_id: projectId, branch_name: 'eval-root', base_branch: 'main',
    kickoff_prompt: prompt, kickoff_mode: 'interactive', kickoff_model: config.identity.requestedRootModel,
    kickoff_reasoning_effort: config.identity.requestedRootEffort, kickoff_permission_mode: 'allow-all', kickoff_remote_mode: 'off',
    kickoff_agent: 'wintermute:wintermute-core', kickoff_agent_scope: 'global', request_id: id });
  const workspace = await workspaceWait;
  const until = Date.now() + 300000;
  while (!result.rootId && Date.now() < until) {
    result.rootId = frames.find(m => m.type === 'session_created' && m.workspace_id === workspace.workspace.id)?.session_id ?? null;
    if (result.rootId) break;
    const gateNow = accountGate(gateFrames);
    if (gateNow.status === 'failed') throw accountGateError(gateNow);
    if (frames.some(m => m.type === 'workspace_init_progress' && m.workspace_id === workspace.workspace.id &&
      m.step === 'session_start_failed')) break;
    await sleep(250);
  }
  if (!result.rootId) throw new Error('Root session creation failed');
  sessions.set(result.rootId, false);
  const sent = connection.wait(m => m.type === 'session_event' && m.session_id === result.rootId && m.event?.type === 'user.message');
  // Recorded before dispatch: if the acknowledgment never arrives, this still bounds when the agent could start.
  result.promptSentAt = new Date().toISOString();
  connection.send({ type: 'send_message', session_id: result.rootId, prompt, mode: 'interactive', request_id: requestId() });
  const delivered = await sent;
  result.promptAt = delivered.event.timestamp ?? new Date().toISOString();
  const start = Date.parse(result.promptAt);
  let main = null;
  for (;;) {
    await sleep(10000);
    const spendNow = spend();
    const head = git(['--git-dir', ORIGIN, 'rev-parse', 'main']).trim();
    let targets = true;
    for (const target of config.task.targets) {
      try { git(['--git-dir', ORIGIN, 'cat-file', '-e', `main:${target}`]); }
      catch { targets = false; }
    }
    if (targets && main !== head) { main = head; result.landedAt = new Date().toISOString(); }
    const idle = sessions.size > 0 && [...sessions.values()].every(Boolean);
    if (result.protocolError) { result.reason = 'infra_error'; break; }
    if (result.sessionError) { result.reason = result.sessionError.termination; break; }
    if (spendNow.status === 'unknown') {
      result.reason = 'budget_unknown';
      result.spendUnknown = { reason: spendNow.reason, session: spendNow.session };
      break;
    }
    if (spendNow.usd >= caps.budgetUsd) { result.reason = 'budget'; break; }
    if (Date.now() - start >= caps.timeoutSeconds * 1000) { result.reason = 'timeout'; break; }
    if (result.humanWait) { result.reason = 'human_wait'; break; }
    if (targets && idle && Date.now() - lastActivity > 90000) { result.reason = 'done'; break; }
    if (idle && Date.now() - lastActivity > 180000) {
      result.stalls.push({ humanWait: true, seconds: (Date.now() - lastActivity) / 1000 });
      result.reason = 'stalled'; break;
    }
  }
  // The trial window ends here: later spend belongs to teardown and is graded, not sampled.
  result.samplingEndedAt = new Date().toISOString();
  result.sessions = [...sessions.keys()];
  if (result.reason !== 'done') for (const session_id of sessions.keys()) {
    connection.send({ type: 'abort_session', session_id, request_id: requestId() });
  }
}

function quote(s) { return `"${s.replaceAll('"', '""')}"`; }
function collect() {
  if (!fs.existsSync(`${CH}/data.db`)) throw new Error('Missing App database');
  const src = new DatabaseSync(`${CH}/data.db`);
  try { src.exec(`VACUUM INTO '${STAGE}/data.db'`); } finally { src.close(); }
  const db = new DatabaseSync(`${STAGE}/data.db`);
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
    for (const table of tables) {
      if (table === 'accounts') { db.exec('DELETE FROM accounts'); continue; }
      for (const col of db.prepare(`PRAGMA table_info(${quote(table)})`).all()) {
        if (!/token|secret|credential|password/i.test(col.name) || !/TEXT/i.test(col.type)) continue;
        db.exec(`UPDATE ${quote(table)} SET ${quote(col.name)} = ${col.notnull ? "''" : 'NULL'}`);
      }
    }
    db.exec('VACUUM');
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('Artifact database integrity failure');
  } finally { db.close(); }
  if (fs.existsSync(`${CH}/session-state`)) fs.cpSync(`${CH}/session-state`, `${STAGE}/session-state`, { recursive: true });
  if (fs.existsSync(`${CH}/logs`)) fs.cpSync(`${CH}/logs`, `${STAGE}/logs`, { recursive: true });
  if (fs.existsSync(ORIGIN)) {
    git(['--git-dir', ORIGIN, 'bundle', 'create', `${STAGE}/origin.bundle`, '--all']);
    const reflog = fs.readFileSync(`${ORIGIN}/logs/refs/heads/main`, 'utf8').trim().split('\n').map(line => {
      const m = line.match(/^([a-f0-9]{40}) ([a-f0-9]{40}) .+ (\d+) [+-]\d{4}\t(.+)$/);
      if (!m) throw new Error('Unsupported origin reflog record');
      return { old: m[1], sha: m[2], timestamp: new Date(Number(m[3]) * 1000).toISOString(), message: m[4] };
    });
    fs.writeFileSync(`${STAGE}/main-reflog.json`, JSON.stringify(reflog, null, 2));
    for (const line of git(['--git-dir', ORIGIN, 'rev-list', '--objects', '--all']).trim().split('\n')) {
      assertCleanBytes(Buffer.from(git(['--git-dir', ORIGIN, 'cat-file', '-p', line.split(' ')[0]])), knownSecrets);
    }
  }
  fs.writeFileSync(`${STAGE}/run-result.json`, JSON.stringify(result, null, 2));
  const files = scanArtifacts(STAGE, knownSecrets);
  fs.writeFileSync(`${STAGE}/MANIFEST.sha256`, files.sort().map(f =>
    `${crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')}  ${path.relative(STAGE, f)}`).join('\n') + '\n');
  scanArtifacts(STAGE, knownSecrets);
  fs.cpSync(STAGE, '/out', { recursive: true });
  const handBack = p => {
    const stat = fs.lstatSync(p);
    if (stat.isSymbolicLink()) throw new Error('Artifact link refused');
    fs.chownSync(p, config.outputUid, config.outputGid);
    if (stat.isDirectory()) for (const n of fs.readdirSync(p)) handBack(path.join(p, n));
  };
  handBack('/out');
}

try {
  if (token) accountClientId(pin);
  installApp();
  fs.copyFileSync('/input/instructions.md', `${CH}/copilot-instructions.md`);
  boot();
  const first = await ready();
  connection = await connect(first.port, first.key);
  connection.close(); connection = null;
  await stop();
  fs.writeFileSync(`${STAGE}/runtime-version.txt`, execute(first.cli, ['--version']));
  if (!preflight) {
    fs.writeFileSync(`${STAGE}/marketplace-install.log`, execute(first.cli, ['plugin', 'marketplace', 'add', '/plugin']));
    fs.writeFileSync(`${STAGE}/plugin-install.log`, execute(first.cli, ['plugin', 'install', 'wintermute@ai-tools']));
    fs.writeFileSync(`${STAGE}/plugin-list.log`, execute(first.cli, ['plugin', 'list']));
  }
  if (!token) {
    if (preflight) throw new Error('Account preflight needs a credential');
    result.reason = 'credential_missing';
    result.credential = 'absent';
  } else {
    result.credential = 'fine-grained-pat';
    seedAccount(`${CH}/data.db`, { token, login: config.modelLogin, clientId: accountClientId(pin) });
    if (!preflight) setupOrigin();
    boot();
    const readyAgain = await ready();
    connection = await connect(readyAgain.port, readyAgain.key);
    if (preflight) await accountPreflight();
    else await trial();
  }
} catch (error) {
  result.reason = 'infra_error';
  result.error = error.accountGate ? 'GitHub account gate failed before root creation'
    : /timeout/i.test(error.message) ? 'timeout during App/protocol setup' : 'App/protocol/setup failure';
  result.errorMessage = String(error.message ?? error).split('\n')[0].slice(0, 200);
  // Pin problems repeat on every attempt, so they are never retried.
  if (error.failFast || /accountPolicy/.test(error.message)) result.failFast = error.failFast ?? 'app_pin';
  fs.writeFileSync(`${STAGE}/error-details.log`, `${error.stack ?? ''}\n${error.stdout ?? ''}\n${error.stderr ?? ''}`);
  log(result.error);
  process.exitCode = 1;
} finally {
  if (result.rootId && backend) {
    result.samplingEndedAt ??= new Date().toISOString();
    // Up to 60 s, outside every wall-clock metric, so a running compaction records its charge before shutdown.
    try { result.teardown = await awaitCompactions(() => pendingCompactions(sessionEvents().map(s => s.events)), { sleep }); }
    catch (error) { result.teardown = { error: String(error.message ?? error).split('\n')[0].slice(0, 200) }; }
  }
  connection?.close();
  await stop();
  try {
    if (result.app && execute('dpkg-query', ['-W', '-f=${Version}', 'github']).trim() !== pin.version) throw new Error('App changed version');
    collect();
    console.log(`Eval: ${result.reason}. Artifacts scanned and exported.`);
  } catch {
    console.error('Artifact collection or credential scan failed; no artifacts are safe to publish.');
    process.exitCode = 1;
  }
}
