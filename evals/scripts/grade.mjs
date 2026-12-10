import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { agentTools, loadEvidence, gradeEvidence, gradeInterruptedTrial, cloneOriginBundle } from '../lib/evidence.mjs';
import { ROOT, taskConfig, verifyOrigin } from '../lib/tasks.mjs';
import { rescoreIdentity, recordedFacts } from '../lib/identity.mjs';
import { scanTrialArtifacts } from '../lib/trial-output.mjs';
import { RETIRED_PACK, restoreRetiredHeads } from '../lib/retired-heads.mjs';
import { readImagePin, verifyPinnedImage } from '../lib/image.mjs';
import { gradeSummary, errorLine } from '../lib/summary.mjs';

const [dir, task, plugin, output, explicitImage] = process.argv.slice(2);
function main() {
  if (!dir || !task || !plugin || !output) throw new Error('Usage: grade ARCHIVE TASK PLUGIN OUTPUT [IMAGE]');
  scanTrialArtifacts(dir);
  const { driverFailure, identity: hostIdentity, trial: hostTrial, ...facts } = recordedFacts(dir);
  const bundle = path.join(dir, 'origin.bundle');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-grade-'));
  try {
    let hidden = null;
    const staging = path.join(tmp, 'evidence');
    fs.cpSync(dir, staging, { recursive: true });
    // A Git directory in the archive is trial output: graph evidence comes only from a clone of the verified bundle.
    if (fs.existsSync(path.join(staging, 'origin-check.git'))) {
      fs.rmSync(path.join(staging, 'origin-check.git'), { recursive: true, force: true });
      console.warn('Ignoring origin-check.git in the archive; graph evidence uses only the primary Git bundle.');
    }
    let gitDir = null;
    const archived = fs.lstatSync(bundle, { throwIfNoEntry: false });
    if (archived) {
      // The import reads a copy at a path the host names, never the archive's own path.
      try {
        if (!archived.isFile()) throw new Error('Primary Git bundle is not a regular file');
        const copy = path.join(tmp, 'origin.bundle');
        fs.copyFileSync(bundle, copy, fs.constants.COPYFILE_EXCL);
        gitDir = cloneOriginBundle(copy, path.join(tmp, 'origin.git'));
      }
      catch { console.warn('Ignoring the primary Git bundle because it could not be verified.'); }
    }
    if (gitDir && !driverFailure) {
      // The hidden tests run in the pinned image, by its id, unless an image is named explicitly.
      const image = explicitImage ?? verifyPinnedImage(readImagePin(ROOT)).id;
      hidden = verifyOrigin(gitDir, task, { image });
    }
    const retiredGitDir = restoreRetiredHeads(path.join(staging, RETIRED_PACK), gitDir, path.join(tmp, 'review-objects.git'));
    const score = evidence => {
      const run = evidence?.run;
      // For old archives, v3 uses the recorded eval commit and the first attempt's recorded caps.
      const { identity, note } = rescoreIdentity(hostIdentity ?? run?.identity ?? {}, ROOT, task,
        { caps: (run?.attempt ?? 1) === 1 ? run?.caps : undefined });
      const trial = hostTrial ?? run?.trial ?? 1;
      const grade = evidence && gradeEvidence(evidence, hidden, identity, trial);
      const result = driverFailure ? gradeInterruptedTrial(taskConfig(task), identity, trial, driverFailure, grade) : grade;
      return { ...result, ...facts, evidenceNotes: [...result.evidenceNotes, ...(note ? [note] : [])] };
    };
    let result;
    try {
      const evidence = !driverFailure || fs.existsSync(path.join(staging, 'run-result.json'))
        ? loadEvidence(staging, task, agentTools(plugin), { retiredGitDir, originGitDir: gitDir }) : null;
      result = score(evidence);
    } catch (error) {
      if (!driverFailure) throw error;
      console.warn('Interrupted trial has no usable trace evidence.');
      result = score(null);
    }
    fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify(result, null, 2));
    const summary = gradeSummary(result, { task, hidden, driverFailure });
    fs.writeFileSync(path.join(output, 'summary.md'), summary);
    scanTrialArtifacts(output);
    console.log(summary);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
try { main(); }
catch (error) {
  // An error can carry trial text (a JSON parse error quotes its input): print one safe line, never the raw error.
  console.error(`Grading failed: ${errorLine(error)}`);
  process.exitCode = 1;
}
