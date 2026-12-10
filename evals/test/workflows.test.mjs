import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CALLER_RUN_NAME, formatTitle, parseTitle } from '../lib/relay.mjs';

const read = relative => fs.readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
const EVAL_RUN = read('../../.github/workflows/eval-run.yml'), CALLER = read('../holdout-caller.yml');
const RELAY = read('../relay.yml');

// The block of `- name: <name>`, up to the next line at the same or a lower indent.
function step(text, name) {
  const lines = text.split('\n');
  const start = lines.findIndex(l => l.trim() === `- name: ${name}`);
  assert.ok(start >= 0, `no step "${name}"`);
  const indent = lines[start].indexOf('-');
  let end = start + 1;
  while (end < lines.length && !(lines[end].trim() && lines[end].search(/\S/) <= indent)) end++;
  return lines.slice(start, end).join('\n');
}

test('eval-run takes branch and request_id and gives them to the gate and to the run job\'s recheck', () => {
  for (const input of ['branch', 'request_id'])
    assert.match(EVAL_RUN, new RegExp(`\\n      ${input}:\\n        description: .+\\n        type: string\\n        required: false\\n        default: ''\\n`), input);
  for (const name of ['Validate inputs and prove the commits', "Check the gate's decision again"]) {
    const block = step(EVAL_RUN, name);
    assert.match(block, /EVAL_INPUT_BRANCH: \$\{\{ inputs\.branch \}\}/, name);
    assert.match(block, /EVAL_INPUT_REQUEST_ID: \$\{\{ inputs\.request_id \}\}/, name);
  }
});

test('the run job checks out only the plugin from the commit under test and stages tasks from the pin', () => {
  const checkout = step(EVAL_RUN, 'Check out the commit under test');
  assert.match(checkout, /^\s+sparse-checkout-cone-mode: false$/m);
  const lines = checkout.split('\n');
  const at = lines.findIndex(l => l.trim() === 'sparse-checkout: |'), indent = lines[at]?.search(/\S/);
  const paths = [];
  for (let i = at + 1; at >= 0 && i < lines.length && lines[i].search(/\S/) > indent; i++) paths.push(lines[i].trim());
  assert.deepEqual(paths, ['/plugin/']);
  const stage = step(EVAL_RUN, 'Stage the tasks and remove the holdout checkout');
  assert.match(stage, /^\s+run: node "\$KIT\/scripts\/stage\.mjs" --kit "\$KIT" --holdout holdout --facts "\$FACTS"$/m);
});

test('the run matrix jobs have the names the relay uses to identify eval trials', () => {
  assert.match(EVAL_RUN, /^  run:\n    name: run \(\$\{\{ matrix\.key \}\}\)$/m);
});

test('the report job compares the kit after the pin recheck and before it reads the holdout', () => {
  const name = "Compare the tested commit's kit with the pin";
  const kit = step(EVAL_RUN, name);
  assert.match(kit, /id: kit/);
  assert.match(kit, /if: \$\{\{ steps\.recheck\.outcome == 'success' \}\}/);
  assert.match(kit, /EVAL_KIT_DIR: kit/);
  assert.match(kit, /run: node kit\/evals\/scripts\/kit-compare\.mjs/);
  assert.match(step(EVAL_RUN, 'Build the report'), /EVAL_KIT: \$\{\{ steps\.kit\.outputs\.kit \}\}/);
  const at = text => {
    const index = EVAL_RUN.indexOf(`- name: ${text}`);
    assert.ok(index >= 0, `no step "${text}"`);
    return index;
  };
  assert.ok(at('Check the pin again') < at(name) && at(name) < at("Check out the holdout's baselines") &&
    at(name) < at('Build the report'));
});

test('the caller template takes branch and request_id and passes them on', () => {
  for (const input of ['branch', 'request_id']) {
    assert.match(CALLER, new RegExp(`\\n      ${input}:\\n        description: .+\\n        type: string\\n        required: false\\n        default: ''\\n`), input);
    assert.match(CALLER, new RegExp(`\\n      ${input}: \\$\\{\\{ inputs\\.${input} \\}\\}\\n`), input);
  }
});

// Every line of every `run:` value, inline or block.
function runLines(text) {
  const lines = text.split('\n'), out = [];
  lines.forEach((line, i) => {
    const m = /^(\s*)(?:- )?run: ?(.*)$/.exec(line);
    if (!m) return;
    out.push(m[2]);
    if (!/^[|>][-+]?$/.test(m[2])) return;
    for (let j = i + 1; j < lines.length && (!lines[j].trim() || lines[j].search(/\S/) > m[1].length); j++) out.push(lines[j]);
  });
  return out;
}

test('the caller\'s run-name is the title the relay parses', () => {
  assert.ok(CALLER.includes(`\nrun-name: "${CALLER_RUN_NAME}"\n`), 'holdout-caller.yml sets run-name to CALLER_RUN_NAME');
  const rendered = CALLER_RUN_NAME
    .replace("${{ inputs.request_id || '-' }}", 'req-0001-abc')
    .replace('${{ inputs.mode }}', 'trials')
    .replace('${{ inputs.trials }}', '2')
    .replace("${{ inputs.branch || (inputs.pr && format('pr:{0}', inputs.pr)) || '-' }}", 'feature/x')
    .replace('${{ inputs.tasks }}', 'smoke,roman-duration');
  assert.equal(rendered, formatTitle({ requestId: 'req-0001-abc', mode: 'trials', trials: 2, branch: 'feature/x',
    tasks: ['smoke', 'roman-duration'] }));
  assert.equal(parseTitle(rendered).requestId, 'req-0001-abc');
});

test('the relay template passes inputs through env only, holds one secret and checks RELAY_PIN first', () => {
  const runs = runLines(RELAY);
  assert.ok(runs.length >= 3);
  for (const line of runs) assert.doesNotMatch(line, /\$\{\{/, line);
  assert.equal(RELAY.match(/secrets\./g).length, 1);
  const relayStep = step(RELAY, 'Relay');
  assert.match(relayStep, /HOLDOUT_DISPATCH_PAT: \$\{\{ secrets\.HOLDOUT_DISPATCH_PAT \}\}/);
  for (const name of ['ACTION', 'REQUEST_ID', 'BRANCH', 'MODE', 'TASKS', 'TRIALS'])
    assert.match(relayStep, new RegExp(`RELAY_${name}: \\$\\{\\{ inputs\\.${name.toLowerCase()} \\}\\}`), name);
  assert.match(relayStep, /run: node kit\/evals\/scripts\/relay\.mjs$/m);
  assert.match(RELAY, /\npermissions: \{\}\n/);
  assert.match(RELAY, /\n    permissions: \{\}\n/);
  assert.match(RELAY, /\n  cancel-in-progress: false\n  queue: max\n/);
  assert.match(RELAY, /\n      RELAY_PIN_SHA: PIN_SHA\n/);
  assert.equal(RELAY.indexOf('      - name: '), RELAY.indexOf('      - name: Check the pin is the current one'));
  assert.match(step(RELAY, 'Check the pin is the current one'), /CURRENT: \$\{\{ vars\.RELAY_PIN \}\}/);
  const setupNode = text => text.match(/uses: actions\/setup-node@([0-9a-f]{40})/)?.[1];
  assert.ok(setupNode(RELAY));
  assert.equal(setupNode(RELAY), setupNode(EVAL_RUN), 'the same pinned setup-node as eval-run');
  assert.doesNotMatch(RELAY, /uses: (?!actions\/)/, 'GitHub-authored actions only');
});
