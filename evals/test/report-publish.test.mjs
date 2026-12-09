import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { environment, gate, record, runId, scratch } from './fixtures/report/synthetic.mjs';
import { buildReport } from '../lib/report-build.mjs';
import { publishReport, readCandidate } from '../lib/report-publish.mjs';
import { postComment } from '../lib/report-comment.mjs';

function local(t) {
  const f = scratch(t), remote = path.join(f.holdout, '..', 'fake.git');
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  git('init', '-q', '--bare', '--initial-branch=main', remote);
  git('init', '-q', '--initial-branch=main', f.holdout);
  git('-C', f.holdout, 'config', 'user.name', 'test');
  git('-C', f.holdout, 'config', 'user.email', 'test@example.invalid');
  git('-C', f.holdout, 'remote', 'add', 'origin', remote);
  git('-C', f.holdout, 'commit', '-q', '--allow-empty', '-m', 'main');
  git('-C', f.holdout, 'push', '-q', 'origin', 'main');
  const g = gate({ selected: ['smoke'], baseline: true });
  f.put(record('smoke', 2, true)); buildReport({ ...f, env: environment(g) });
  return { ...f, git, remote };
}
const status = (f, name) => JSON.parse(fs.readFileSync(path.join(f.out, `${name}.json`)));

test('publication on an empty results branch adds only the two immutable byte-exact paths', t => {
  const f = local(t), name = `${runId}-2.json`;
  const remote = (...args) => f.git('--git-dir', f.remote, ...args);
  const main = remote('rev-parse', 'main');
  publishReport(f);
  const stored = status(f, 'published');
  assert.equal(stored.status, 'published');
  assert.equal(stored.commit, remote('rev-parse', 'results'));
  assert.equal(remote('ls-tree', '-r', '--name-only', 'results'), `candidates/${name}\nruns/${name}`);
  assert.equal(remote('rev-list', '--parents', '-1', 'results'), stored.commit);
  assert.deepEqual(readCandidate(f.holdout, name), fs.readFileSync(path.join(f.out, 'candidate.json')));
  assert.deepEqual(execFileSync('git', ['--git-dir', f.remote, 'show', `results:runs/${name}`]),
    fs.readFileSync(path.join(f.out, 'run.json')));
  publishReport(f);
  assert.deepEqual(status(f, 'published'), { status: 'results_push_failed', commit: null });
  assert.equal(remote('rev-parse', 'results'), stored.commit);
  assert.equal(remote('rev-parse', 'main'), main);
  assert.equal(f.git('-C', f.holdout, 'status', '--porcelain'), '');
});

test('a concurrent results writer survives the one bounded retry; no push is forced', t => {
  for (const failTwice of [false, true]) {
    const f = local(t);
    let pushes = 0, concurrent;
    const child = (args, opts) => {
      if (args.includes('push')) {
        assert.deepEqual(args.slice(args.indexOf('push') + 1, -1), ['origin']);
        assert.match(args.at(-1), /^[0-9a-f]{40}:refs\/heads\/results$/);
        pushes++;
        if (pushes === 1 || failTwice) {
          const git = (...a) => f.git('-C', f.holdout, ...a);
          const parent = concurrent ? ['-p', concurrent] : [];
          concurrent = git('commit-tree', git('rev-parse', 'HEAD^{tree}'), ...parent, '-m', `other ${pushes}`);
          git('push', '-q', 'origin', `${concurrent}:refs/heads/results`);
        }
      }
      return spawnSync('git', args, opts);
    };
    publishReport({ ...f, execGit: child });
    assert.equal(pushes, 2);
    assert.equal(status(f, 'published').status, failTwice ? 'results_push_failed' : 'published');
    assert.equal(f.git('--git-dir', f.remote, 'rev-parse', failTwice ? 'results' : 'results^'), concurrent);
  }
});

test('publication refuses an existing candidate path even without a run path', t => {
  const f = local(t), name = `${runId}-2.json`;
  const git = (...a) => f.git('-C', f.holdout, ...a);
  fs.mkdirSync(path.join(f.holdout, 'candidates'));
  fs.writeFileSync(path.join(f.holdout, 'candidates', name), 'existing\n');
  git('add', 'candidates'); git('commit', '-qm', 'candidate only'); git('push', '-q', 'origin', 'HEAD:refs/heads/results');
  publishReport(f);
  assert.equal(status(f, 'published').status, 'results_push_failed');
  assert.equal(f.git('--git-dir', f.remote, 'show', `results:candidates/${name}`), 'existing');
});

test('a fetch failure other than a missing results ref cannot create a root or push', t => {
  const f = local(t);
  const child = (args, opts) => {
    assert.ok(!args.includes('ls-remote'), 'fetch is the only remote read');
    assert.ok(!args.includes('push'), 'failed fetch must not be interpreted as a missing ref');
    if (args.includes('fetch')) return { status: 128, stderr: Buffer.from('fatal: remote access denied\n') };
    return spawnSync('git', args, opts);
  };
  publishReport({ ...f, execGit: child });
  assert.deepEqual(status(f, 'published'), { status: 'results_push_failed', commit: null });
});

test('comments use one fixed GitHub endpoint, the token only in env, and do not call gh without target or token', t => {
  for (const [kind, number, secret, want] of [['pr', 17, true, 'posted'], ['issue', 42, true, 'posted'],
    ['none', null, true, 'no_target'], ['issue', 42, false, 'comment_failed']]) {
    const f = scratch(t), g = gate({ pr: kind === 'pr' ? number : null });
    g.comment = { kind, number };
    const env = environment(g);
    buildReport({ ...f, env });
    fs.writeFileSync(path.join(f.out, 'published.json'), '{"status":"results_push_failed","commit":null}');
    const gh = path.join(f.out, 'gh'), log = path.join(f.out, 'call.json');
    fs.writeFileSync(gh, `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(log)}, JSON.stringify({args: process.argv.slice(2), tokenPresent: !!process.env.GH_TOKEN}));`, { mode: 0o700 });
    const token = 'dummy-test-only';
    postComment({ out: f.out, env: { ...env, PATH: f.out, GH_TOKEN: secret ? token : '' } });
    assert.equal(status(f, 'commented').status, want);
    assert.equal(fs.existsSync(log), want === 'posted');
    if (want === 'posted') {
      const { args, tokenPresent } = JSON.parse(fs.readFileSync(log));
      assert.ok(tokenPresent);
      assert.ok(args.includes(`repos/ncksol/wintermute/issues/${number}/comments`));
      assert.ok(args.includes('POST'));
      assert.ok(args.includes(`body=@${path.join(f.out, 'comment.md')}`));
      assert.ok(!JSON.stringify(args).includes(token));
    }
    assert.ok(!fs.readFileSync(path.join(f.out, 'comment.md'), 'utf8').includes(token));
  }
});

test('a publish step that died before its receipt still produces a fixed failure in the comment', t => {
  const f = scratch(t), env = environment();
  buildReport({ ...f, env });
  postComment({ out: f.out, env });
  assert.match(fs.readFileSync(path.join(f.out, 'comment.md'), 'utf8'), /\| Results \| `results_push_failed` \|/);
});
