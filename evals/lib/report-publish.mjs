import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PATTERNS } from './eval-run-codes.mjs';
import { matches } from './report-schema.mjs';

const ref = 'refs/heads/results', tracking = 'refs/remotes/origin/results';
const exec = (args, options) => spawnSync('git', args, options);
class GitFailure extends Error {}

function commands(holdout, execGit, index) {
  const env = { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', ...(index ? { GIT_INDEX_FILE: index } : {}) };
  delete env.GH_TOKEN;
  const call = (args, { input, allow = [0], maxBuffer } = {}) => {
    const r = execGit(['-C', holdout, '-c', 'core.hooksPath=/dev/null', ...args], { input, env, maxBuffer });
    if (r.error || !allow.includes(r.status)) throw new GitFailure(`Git ${args[0]} failed`);
    return r;
  };
  const text = (args, opts) => call(args, opts).stdout.toString().trim();
  function fetchTip() {
    const r = call(['fetch', '--no-tags', 'origin', `+${ref}:${tracking}`], { allow: [0, 128] });
    if (r.status !== 0) {
      // Fetch uses 128 for a missing ref as well as transport errors. Only the former permits an orphan commit.
      if (r.stderr.toString().trim() === `fatal: couldn't find remote ref ${ref}`) return null;
      throw new GitFailure('Could not fetch results');
    }
    return objectId(text(['rev-parse', '--verify', `${tracking}^{commit}`]));
  }
  return { call, text, fetchTip };
}
function objectId(sha) {
  if (!matches(PATTERNS.sha, sha)) throw new GitFailure('Invalid Git object ID');
  return sha;
}

export function readCandidate(holdout, name, size) {
  if (!matches(PATTERNS.baselineFile, name)) throw Error('Invalid candidate name');
  const git = commands(holdout, exec), tip = git.fetchTip(), dest = `candidates/${name}`;
  if (!tip || !git.text(['ls-tree', '-z', tip, '--', dest]).startsWith('100644 blob ')) return null;
  const spec = `${tip}:${dest}`;
  const length = Number(git.text(['cat-file', '-s', spec]));
  if (!Number.isSafeInteger(length) || length < 1 || (size !== undefined && size !== length)) return null;
  return git.call(['show', spec], { maxBuffer: length + 1 }).stdout;
}

function append(holdout, files, message, execGit) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-results-index-'));
  try {
    const git = commands(holdout, execGit, path.join(temp, 'index'));
    for (let attempt = 0; attempt < 2; attempt++) {
      const tip = git.fetchTip();
      git.call(['read-tree', tip ?? '--empty']);
      for (const [dest, bytes] of files) {
        if (tip && git.text(['ls-tree', '-z', tip, '--', dest])) return null;
        const blob = objectId(git.text(['hash-object', '-w', '--stdin'], { input: bytes }));
        git.call(['update-index', '--add', '--cacheinfo', '100644', blob, dest]);
      }
      const tree = objectId(git.text(['write-tree']));
      const commit = objectId(git.text(['-c', 'user.name=github-actions[bot]', '-c',
        'user.email=41898282+github-actions[bot]@users.noreply.github.com', 'commit-tree', tree,
        ...(tip ? ['-p', tip] : []), '-m', message]));
      // Exactly one destination, no force: if another writer won, rebuild once on the new parent.
      if (git.call(['-c', 'push.followTags=false', 'push', 'origin', `${commit}:${ref}`], { allow: [0, 1] }).status === 0)
        return commit;
    }
    return null;
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

export function publishReport({ holdout, out, execGit = exec }) {
  const bytes = fs.readFileSync(path.join(out, 'run.json'));
  const { runId, runAttempt, baseline } = JSON.parse(bytes);
  const name = `${runId}-${runAttempt}.json`;
  if (!matches(PATTERNS.baselineFile, name)) throw Error('Invalid report ID');
  const files = [[`runs/${name}`, bytes]];
  if (baseline === 'candidate_written') files.push([`candidates/${name}`, fs.readFileSync(path.join(out, 'candidate.json'))]);
  let commit = null;
  try { commit = append(holdout, files, `Record eval ${runId}-${runAttempt}`, execGit); }
  catch (error) { if (!(error instanceof GitFailure)) throw error; }
  const published = { status: commit ? 'published' : 'results_push_failed', commit };
  fs.writeFileSync(path.join(out, 'published.json'), JSON.stringify(published) + '\n');
  return published;
}
