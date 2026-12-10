import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = relative => fs.readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
const EVAL_RUN = read('../../.github/workflows/eval-run.yml'), CALLER = read('../holdout-caller.yml');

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
