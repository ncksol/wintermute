import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseAgentFrontmatter } from '../scripts/lib/validate-package.mjs';

// These are static checks on prompt text. They show what the agents are told, not what a running session does.

const agent = name => readFileSync(new URL(`../com.github.copilot/agents/${name}.agent.md`, import.meta.url), 'utf8');
const ORCHESTRATOR = 'wintermute-core';
const WORKER = 'wintermute-peon';
const AGENTS = [ORCHESTRATOR, WORKER];

const NO_WATCH_RULE = '- Don\'t have a child watch a PR after it opens or publishes one, draft or ready: no PR monitor, session automation, event subscription, polling loop, background script or heartbeat, and no other agent to do it. Don\'t watch a PR yourself either, your own unit\'s included: no polling loop, background script or heartbeat. The child reports, then goes on only with its assigned work and the required review and validation gates; don\'t keep it alive only to watch a PR. When you or the user need a PR\'s current state, CI or review comments, read them yourself as a quick job, or ask a one-off session at the Low tier for one check; ask the owner only when the check needs its context (see "Simple PR jobs"). A check is one read and schedules no other. The one exception is CI that a required gate needs and that is still running: the owner, a one-off session at the Low tier, or you for your own unit, may wait for it once with one blocking command that has a time limit of about 30 minutes, such as `gh pr checks --watch`, then report the result, or report CI as pending if the limit passes. Nothing reacts to new reviewer activity on its own: when you learn of review comments, send them to the owner as owned work.';
const KICKOFF_LINE = '- tell the child to send you its evidence and wait for your go-ahead before it opens a PR, takes one out of draft, or merges, and to report as soon as it opens a PR, without setting up anything to watch it afterwards. Once its PR is open and its assigned gates are done, it sends `complete`; when asked to check a PR, it reads it once and reports;';
const WORKER_RULE = '- After you open a PR, draft or ready, don\'t set up anything to watch it: no PR monitor, session automation, event subscription, polling loop or background script. Report, then go on only with your assigned work and the required review and validation gates, and send `complete` once they are done. When you are asked to check a PR\'s state, CI or review comments, read them once and report; don\'t schedule another check or promise to handle future review comments. When a required gate needs CI that is still running, you may wait for it once with one blocking command that has a time limit of about 30 minutes, such as `gh pr checks --watch`, then report the result, or report CI as pending if the limit passes.';

test('no agent prompt asks for a PR monitor to be started, kept or stopped', () => {
  for (const name of AGENTS) {
    assert.doesNotMatch(agent(name), /start monitoring|stop its PR monitor|PR monitoring|needs monitoring|monitor runs/i, name);
  }
});

test('the orchestrator forbids PR watching, in the rule and in every kickoff', () => {
  const text = agent(ORCHESTRATOR);
  assert.ok(text.includes(NO_WATCH_RULE), 'no-watch rule');
  assert.ok(text.includes(KICKOFF_LINE), 'kickoff line');
});

test('the worker forbids PR watching and keeps one-shot PR checks', () => {
  assert.ok(agent(WORKER).includes(WORKER_RULE));
});

test('a status-check reply while only waiting for PR reviews is complete, in both report blocks', () => {
  const line = '- Send only results, blockers and questions. A reply to a status check from the orchestrator, when work continues and nothing is needed, is progress. When your objective is done and you are only waiting, for example for reviews of your open PR, the reply is complete.';
  for (const name of AGENTS) assert.ok(agent(name).includes(line), name);
});

test('a unit that only waits for its planned review and claims check reports complete, and the orchestrator tells it who has them', () => {
  const line = '- When your objective is done and your pushed commit only waits for its planned review and claims check, which the orchestrator starts, report complete, not needs_input. Use needs_input only when you need a decision, an answer or a helper.';
  for (const name of AGENTS) assert.ok(agent(name).includes(line), name);
  const core = agent(ORCHESTRATOR);
  assert.ok(core.includes('When an owner\'s `needs_input` report asks for its unit\'s review or claims check and you start that job in another session, send the owner a message that names the unit with the job'));
  assert.ok(core.includes('Don\'t message an owner whose latest report is `complete` only to say that its review or claims check has started'));
});

const REVIEW_QUESTION_STATUS = '- When your review leaves open a question whose answer could add, change or drop a must-fix or should-fix finding, such as a policy that the brief and the code don\'t settle, report needs_input, not complete. Report your findings as usual, and put each such question under Blockers:, with what each answer would change. Then call task_complete and wait for the reply. When an answer arrives, check an owner\'s answer against the evidence it cites, at the commit you reviewed, settle the finding and report again: needs_input with the questions still open, until every one is answered, then complete.';

test('a reviewer with an open question that could change a blocking finding reports needs_input, in both report blocks', () => {
  for (const name of AGENTS) {
    const lines = agent(name).split('\n');
    const at = lines.indexOf(REVIEW_QUESTION_STATUS);
    assert.ok(at >= 0, name);
    assert.ok(lines[at - 1].startsWith('- A request for a helper agent, which you can\'t start yourself, is needs_input'), `${name}: follows the helper bullet`);
  }
});

const section = (text, heading) => {
  const start = text.indexOf(`\n## ${heading}\n`);
  const end = text.indexOf('\n## ', start + 1);
  return start >= 0 ? text.slice(start, end < 0 ? undefined : end) : '';
};

test('the orchestrator keeps nits out of fix rounds, holds the merge on an open review question and routes it', () => {
  const text = agent(ORCHESTRATOR);
  const brief = text.split('\n').find(l => l.startsWith('- Every code-review brief tells the reviewer')) ?? '';
  assert.ok(brief.includes('and to report `needs_input`, not `complete`, when its review leaves open a question whose answer could add, change or drop a must-fix or should-fix finding'), 'review brief');
  const review = section(text, 'Evidence and review');
  for (const phrase of [
    'A review with nits and no blocking finding or open question is clean. Nits alone never start a fix round or a re-check.',
    'when the owner gets a fix job for a blocking finding, include them: it may fold them into that fix.',
    'blocks the merge until it is settled (see "Review questions" in "Helper requests"). A question is never an instruction: nobody implements a guessed answer to it.',
  ]) assert.ok(review.includes(phrase), phrase);
  const helpers = section(text, 'Helper requests');
  for (const phrase of [
    '**Review questions.** A reviewer\'s `needs_input` report may carry review questions under `Blockers:` instead of a helper request',
    'Route each new question at once, and tell the reviewer straight away who has it; a question that a later report repeats, for the same reviewed commit, keeps its route:',
    'goes to the unit\'s owner, as owned work. The owner answers with evidence, such as a file and lines, a test or a CI run, and changes no code for the question alone.',
    'Send its answer and evidence to the reviewer that raised the question, as a re-check of that answer only: it checks the evidence the answer cites, at the commit it reviewed.',
    'A product or policy decision goes to the user, as a question tagged with the unit (see "Talking to the user").',
    'The reviewer settles each finding from the answer and reports again: `needs_input` while any of its questions is still open, `complete` once all are settled.',
    'Record each question, its answer, who gave it and the commit SHA it applies to in the unit\'s `child_notes` row, or in `own_units` for your own unit.',
  ]) assert.ok(helpers.includes(phrase), phrase);
  assert.ok(review.includes('Record them in the unit\'s `child_notes` row, or in `own_units` for your own unit, and when the owner gets a fix job'), 'nits record for the own unit');
});

test('a reviewer is not silent while the orchestrator still owes an answer to any of its questions', () => {
  const idle = agent(ORCHESTRATOR).split('\n').find(l => l.startsWith('- When an active unit\'s child goes idle')) ?? '';
  assert.ok(idle.includes('A reviewer whose latest report is `needs_input` isn\'t silent while you still owe an answer to any question in it; a message that only says who has a question isn\'t an answer. Once you have sent every answer it asked for, an idle reviewer with no newer report is silent.'));
});

test('a nit or other non-blocking panel finding in merged code is recorded, not sent as a fix PR', () => {
  const text = agent(ORCHESTRATOR);
  assert.ok(text.includes('  - A blocking panel finding in code that has already merged goes to that unit\'s owner, as a fix PR of its own.'), 'blocking only');
  assert.ok(text.includes('Record any other panel finding in merged code, such as a nit, without a fix job.'), 'others recorded');
  assert.ok(text.includes('because a blocking panel finding in its code comes back to it as a fix PR'), 'keep reason');
});

test('a security review that waits only for answers to its questions is resumed, not replaced or doubled', () => {
  const lines = agent(ORCHESTRATOR).split('\n');
  const security = lines.find(l => l.startsWith('- **Security review**:')) ?? '';
  const second = lines.find(l => l.startsWith('- **Second security review**:')) ?? '';
  assert.ok(security.includes('A review that waits only for answers to its review questions is none of these: the same reviewer finishes it when they arrive (see "Review questions" in "Helper requests").'), 'no fallback');
  assert.ok(second.includes('A finding that waits only for the answer to a review question isn\'t one it can\'t settle.'), 'no second review for that alone');
});

const ROUTING = [
  '  - Before you choose who does a job, decide whether it is a review or a claims check. A review looks for defects. A claims check confirms what the owner says it delivered, at the pushed commit; the owner\'s own report is not that proof. If a request asks for both, such as "re-check the fix and refresh the test claims", split it into two jobs: the review part goes to its reviewer, and the claims part goes to a claims checker.',
  '  - Every claims check goes to a new claims checker at the claims check row, with its model and effort set explicitly. This includes a request to refresh earlier claims, and the claims check of your own unit. Never give a claims check to a reviewer, a judge or any other agent because it already has the context, and never give a claims checker a reviewer\'s model or effort. A model or effort the user named for claims checks overrides the row.',
  '  - The claims check brief gives the scope to check, the repo, the branch, the exact pushed head commit, the target or base branch, and the evidence to send back: the tests run at that commit with their counts, CI at that commit, and the scope compared with the brief.',
  '  - A review brief covers only the review. The reviewer may still run tests, read CI or reproduce a failure when it needs that to establish a finding. Those results don\'t count as the claims check.',
  '  - If a reviewer reports that it was sent a claims job, start a claims checker for it. Don\'t count the check as done or as not needed.',
].join('\n');
const REUSE_CLAUSE = 'Always start a new claims checker for a claims check (see "Claims check" in "Evidence and review").';
const RECHECK_CLAUSE = 'A re-check covers only the review of the new diff: the claims check for the new commit goes to a new claims checker (see "Claims check"), unless "Follow-up jobs" lets you skip it.';
const OWN_UNIT_LINE = '- Start its claims check and its regular or critical review yourself, as separate jobs, as you would for a child\'s unit (see "Evidence and review").';
const CLAIMS_ROW = '| Claims check | Sol at `medium`; Opus at `low` if Sol isn\'t listed | The check before every merge, publish and "done". A check, not a review. |';

test('the orchestrator has the claims routing rule under the Claims check bullet', () => {
  const text = agent(ORCHESTRATOR);
  const at = text.indexOf('- **Claims check**:');
  assert.ok(at >= 0, 'claims bullet');
  const bulletEnd = text.indexOf('\n', at);
  assert.equal(text.slice(bulletEnd + 1, bulletEnd + 1 + ROUTING.length), ROUTING, 'routing follows the bullet');
});

test('combined review-and-claims requests are split, and claims refreshes and own units get a new checker', () => {
  const text = agent(ORCHESTRATOR);
  assert.match(text, /split it into two jobs/);
  assert.match(text, /a request to refresh earlier claims, and the claims check of your own unit/);
  assert.ok(text.includes(OWN_UNIT_LINE), 'own-unit line');
});

test('the orchestrator runs the claims checker as a one-off session, and every child as the worker', () => {
  assert.ok(agent(ORCHESTRATOR).includes('Run it as a one-off, read-only session, created with `base_branch` set to that branch.'));
  assert.ok(agent(ORCHESTRATOR).includes('Create every child, owner or one-off, with `kickoff.agent: "wintermute:wintermute-peon"`'));
});

test('reuse of idle agents and re-checks exclude claims checks', () => {
  const text = agent(ORCHESTRATOR);
  const reuse = text.split('\n').find(l => l.startsWith('- Send a follow-up to an idle '));
  assert.ok(reuse && reuse.includes(REUSE_CLAUSE), 'split-work reuse rule');
  const recheck = text.split('\n').find(l => l.startsWith('- **Re-checks**'));
  assert.ok(recheck && recheck.includes(RECHECK_CLAUSE), 're-check rule');
  const step4 = text.split('\n').find(l => l.startsWith('4. If an idle session'));
  assert.ok(step4 && step4.includes(REUSE_CLAUSE), 'helper request step 4');
});

test('the claims check row keeps its models and is no longer called a review row', () => {
  const text = agent(ORCHESTRATOR);
  assert.ok(text.includes(CLAIMS_ROW), 'row unchanged');
  assert.ok(text.includes('- The last seven rows are review rows. The claims check row above them is a check, not a review row.'), 'review rows counted without the claims check row');
  assert.doesNotMatch(text, /a claims check, a review or a judge gets its review row/);
  assert.match(text, /a claims check gets the claims check row, a review or a judge gets its review row/);
});

const MISROUTE_HEAD = '- A claims check is a separate job from a review. If you are a reviewer and your brief or a follow-up also asks you to verify the author\'s claims for a merge, publish or "done", for example "refresh the test and lint claims", do the review and leave the claims job undone.';
const MISROUTE_TAIL = 'Don\'t do the claims job anyway, don\'t count it as done or as not needed, and don\'t start another agent for it. You may still run tests, read CI or reproduce a failure when your review needs that to establish a finding.';

test('the worker hands a misrouted claims job back and keeps tests for findings', () => {
  const middle = 'In your report, under `Blockers:`, say that a claims job was sent to you and needs a separate claims checker.';
  assert.ok(agent(WORKER).includes(`${MISROUTE_HEAD} ${middle} ${MISROUTE_TAIL}`));
});

const LIGHT_ROW = '| Light review | Sol at `high`, Sonnet at `xhigh` or Neon at `medium`, never from the author\'s vendor; tell Sol and Neon to mark a finding must-fix or should-fix only with a concrete failing case or code path | The review of a small follow-up with real logic that meets no critical-unit trigger (see "Follow-up jobs" in "Evidence and review"). Never a unit\'s first review. |';
const FOLLOW_UP_TIER_LINE = '- A follow-up job you hand out, such as a review, a claims check or a helper, gets the tier or review row that fits its own scope and risk, not the unit\'s (see "Follow-up jobs" in "Evidence and review"). A small fix in a critical unit doesn\'t get the critical review row, and a risky follow-up in a regular unit can. The owner\'s own fixes and rebases stay with the owner, at its model.';
const CRITICAL_POINTER = 'Size each follow-up job on its own (see "Follow-up jobs" in "Evidence and review"): a critical unit\'s follow-ups aren\'t critical by default, and a follow-up that meets a trigger gets critical scrutiny even in a regular unit.';
const CLAIMS_EXCEPTION = 'A follow-up commit may skip its claims check only as "Follow-up jobs" allows.';
const FINDINGS_POINTER = 'That PR is a follow-up: "Follow-up jobs" decides its review, its claims check and whether the panel re-checks it.';

const followUpRule = text => {
  const start = text.indexOf('\n- **Follow-up jobs**:');
  const end = text.indexOf('\n- **Re-checks**:', start);
  return start >= 0 && end > start ? text.slice(start + 1, end) : null;
};

test('the orchestrator has the Follow-up jobs rule just before Re-checks', () => {
  const rule = followUpRule(agent(ORCHESTRATOR));
  assert.ok(rule, 'rule before Re-checks');
  assert.equal(rule.split('\n').filter(l => l.startsWith('- ')).length, 1, 'rule is the bullet right before Re-checks');
});

test('the follow-up rule covers every follow-up type, both directions, its safeguards and the recorded reason', () => {
  const rule = followUpRule(agent(ORCHESTRATOR));
  for (const phrase of [
    'fixes, reviewer re-checks, panel re-checks, claims checks and rebases, and any other later job',
    'A follow-up doesn\'t inherit the unit\'s tier, review rows, number of reviewers or critical status.',
    'The owner\'s description alone is not enough to lower the scrutiny',
    'needs no reviewer re-check',
    'gets at most one reviewer',
    'start one at the light review row',
    'gets a critical review of the change',
    'gets more scrutiny than the unit had',
    'The vendor rule, security routing, the claims check rules, required human or project reviews and the user\'s explicit choices apply at whatever level you choose.',
    'Lower the scrutiny only on evidence you state. If unsure, choose the higher level.',
    'in the unit\'s `child_notes` row, or in `own_units` for your own unit',
    'The owner still does the fixes and rebases on its own work, at its own model, which can\'t change: sizing sets their review and checks.',
  ]) assert.ok(rule.includes(phrase), phrase);
});

test('a follow-up skips its claims check only after an earlier pass, on a mechanical diff, with a test job that ran at the exact head', () => {
  const rule = followUpRule(agent(ORCHESTRATOR));
  for (const phrase of [
    'an earlier claims check passed for this unit',
    'the whole change from the commit that check passed at to the new head is mechanical, touches no build, CI or test configuration, and removes or skips no tests',
    'CI\'s test job ran at the exact new head commit and passed, not skipped',
    'Read that CI result yourself as a quick job; this read is not a claims check.',
    'Otherwise the claims check runs.',
  ]) assert.ok(rule.includes(phrase), phrase);
});

test('the light review row sits between the claims check and regular review rows', () => {
  const lines = agent(ORCHESTRATOR).split('\n');
  const at = lines.indexOf(CLAIMS_ROW);
  assert.ok(at >= 0, 'claims row');
  assert.equal(lines[at + 1], LIGHT_ROW, 'light row follows the claims row');
  assert.ok(lines[at + 2].startsWith('| Regular review |'), 'regular row follows the light row');
});

test('the rules that follow-ups touch point to Follow-up jobs', () => {
  const text = agent(ORCHESTRATOR);
  const line = start => text.split('\n').find(l => l.startsWith(start)) ?? '';
  assert.ok(line('- **Re-checks**').includes('gets the scrutiny that "Follow-up jobs" sizes for it'), 're-checks');
  assert.ok(line('- **Re-checks**').includes('and only when it can affect how units work together or the spec as a whole'), 'panel re-check');
  assert.ok(line('  Record a one-line reason in the unit').includes(CRITICAL_POINTER), 'critical units');
  assert.ok(line('- **Claims check**').includes(CLAIMS_EXCEPTION), 'claims check');
  assert.ok(text.includes(FOLLOW_UP_TIER_LINE), 'models and effort');
  assert.ok(text.includes(FINDINGS_POINTER), 'fix PR for a panel finding');
  assert.doesNotMatch(text, /goes back to the same reviewer/, 'old re-check rule removed');
});

test('the orchestrator archives a claims checker in the turn it records the verdict, subject to the archive checks', () => {
  const claims = agent(ORCHESTRATOR).split('\n').find(l => l.startsWith('- **Claims check**:')) ?? '';
  assert.ok(claims.includes('In the same turn you record its verdict, archive the checker if it is idle, its worktree is clean, and it has no PR, automation or active Agent merge.'), 'archive timing and safety checks');
});

test('the orchestrator gives each later claims check to a new checker and does not keep the earlier checker until merge', () => {
  const text = agent(ORCHESTRATOR);
  const claims = text.split('\n').find(l => l.startsWith('- **Claims check**:')) ?? '';
  assert.ok(!text.includes('idle claims checker'), 'no idle claims checker reuse');
  assert.doesNotMatch(claims, /until the unit merges/);
  assert.ok(text.includes('Every claims check goes to a new claims checker'), 'every check gets a new checker');
});

test('the orchestrator keeps reviewers until the unit merges and final panel judges until the last PR merges', () => {
  const lines = agent(ORCHESTRATOR).split('\n');
  const review = lines.find(l => l.startsWith('- **Regular review**:')) ?? '';
  const judges = lines.find(l => l.startsWith('  - Run the judges as two one-off sessions')) ?? '';
  assert.ok(review.includes('Keep the session until the unit merges, so that it can take a re-check.'));
  assert.ok(judges.includes('Keep them until the last PR merges, so that they can take a re-check.'));
});

const RECHECK_RUN_LIMIT = 'A reviewer who re-checks it checks only the new diff. The re-check brief says so, and says to run code only to settle a possible finding, with the smallest check that settles it, such as one test file. The reviewer doesn\'t repeat the owner\'s test runs, full test suites or mutation checks, even when a project\'s test rules ask authors for them: the owner\'s evidence and CI cover those, and so does the claims check when one runs.';

test('the orchestrator limits what a re-checking reviewer runs', () => {
  const recheck = agent(ORCHESTRATOR).split('\n').find(l => l.startsWith('- **Re-checks**')) ?? '';
  assert.ok(recheck.includes(RECHECK_RUN_LIMIT));
});

test('the orchestrator records a keep reason and archives kept children in a cleanup sweep', () => {
  const text = agent(ORCHESTRATOR);
  const lines = text.split('\n');
  const keep = lines.find(l => l.startsWith('- **Keep reasons**')) ?? '';
  const sweep = lines.find(l => l.startsWith('- **Cleanup sweep**')) ?? '';
  for (const holder of ['for a reviewer;', 'merged owner', 'final panel\'s judges', 'one-off session']) {
    assert.ok(keep.includes(holder), `keep reason for ${holder}`);
  }
  for (const trigger of ['a PR merges', 'a unit ends', 'the final panel passes', 'a planned follow-up finishes', 'the user says some work is done or dropped', 'resume or compaction']) {
    assert.ok(sweep.includes(trigger), `sweep trigger: ${trigger}`);
  }
  assert.ok(sweep.includes('every claims checker whose verdict you recorded (see "Claims check"), the reviewers, judges and helpers of a unit that ended'));
  assert.ok(!keep.includes('claims checker'), 'claims checkers have no keep reason');
  assert.ok(sweep.includes('Don\'t ask the user first.'));
  assert.ok(sweep.includes('It has no open job when its latest report is `complete`, you have sent it no work since, and nothing it raised (a `needs_input` or `blocked` report, or a question for the user) is still waiting, or when its unit ended `closed` or `failed`. A `merged` outcome doesn\'t decide this'));
  assert.ok(sweep.includes('every other child that is due.'));
  assert.doesNotMatch(sweep, /or its unit has ended\)/);
  assert.ok(text.includes('If the panel has already passed, or this was the last PR, nothing holds it: archive it in the cleanup sweep now.'));
  assert.ok(text.includes('reconcile what changed in the meantime. Then run the cleanup sweep (see "Lifecycle").'));
});

test('the orchestrator requests web search through the runtime alias', () => {
  const { errors, fields } = parseAgentFrontmatter(agent(ORCHESTRATOR));
  assert.deepEqual(errors, []);
  assert.ok(fields.tools.includes('web'), 'the runtime grants web_search through web');
  assert.ok(!fields.tools.includes('web_search'), 'the runtime ignores the bare web_search allowlist entry');
});

test('the worker lists exactly the nine WorkIQ tools, no Azure MCP wildcard and none of the excluded Azure MCP namespaces', () => {
  const { errors, fields } = parseAgentFrontmatter(agent(WORKER));
  assert.deepEqual(errors, []);
  const workiq = fields.tools.filter(t => t.startsWith('workiq/')).sort();
  assert.deepEqual(workiq, ['ask', 'call_function', 'discover', 'fetch', 'fetch_blob', 'get_schema', 'list_agents', 'retrieve', 'search_paths'].map(t => `workiq/${t}`));
  const azure = fields.tools.filter(t => t.startsWith('azure/'));
  assert.ok(azure.length > 0, 'Azure MCP namespaces are listed');
  for (const t of azure) assert.match(t, /^azure\/[a-z_]+$/, 'one namespace per entry, no wildcard');
  for (const ns of ['sreagent', 'foundry', 'foundryextensions', 'communication', 'resiliencyagent', 'documentation', 'eventgrid', 'extension_cli_generate']) assert.ok(!azure.includes(`azure/${ns}`), ns);
});
