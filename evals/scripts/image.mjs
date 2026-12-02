import fs from 'node:fs';
import { ROOT } from '../lib/tasks.mjs';
import { readImagePin, verifyPinnedImage, pinImage, pullPinned, mismatchRefused, pinRemote } from '../lib/image.mjs';
import { parseFlags, writeFact } from '../lib/run-facts.mjs';
import { freeBytes, dockerRootDir } from '../lib/run-checks.mjs';

const [command, ref] = process.argv.slice(2);
const printPin = pin => {
  const text = JSON.stringify(pin, null, 2) + '\n';
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    `### New eval image pin (not active)\n\nCommit this as \`image-pin.json\` in a PR, then record a new baseline on it.\n\n\`\`\`json\n${text}\`\`\`\n`);
};
if (command === 'verify') {
  const pin = readImagePin(ROOT);
  const { id, config } = verifyPinnedImage(pin, ref ?? pin.tag);
  console.log(`Pinned eval image ${ref ?? pin.tag}: id ${id}, config ${config}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `id=${id}\n`);
} else if (command === 'pin' && ref) {
  printPin(pinImage(ref, { platform: readImagePin(ROOT).platform }));
} else if (command === 'pin-remote' && ref) {
  // eval-image: the pin for the tag it just pushed, with the registry digest eval-run pulls.
  printPin(pinRemote(ref, { platform: readImagePin(ROOT).platform }));
} else if (command === 'pull') {
  // eval-run: pull the pinned image anonymously by digest and check its config; mode=check also shows that an image
  // with another config is refused. Writes the `image` fact; fails the step when the image can't be used.
  const { facts } = parseFlags(process.argv.slice(3), ['facts']);
  const pin = readImagePin(ROOT);
  const pulled = pullPinned(pin);
  let refused = null;
  if (process.env.EVAL_MODE === 'check' && !pulled.failure) {
    try { refused = mismatchRefused(pin, { image: pulled.id }); }
    catch (error) { refused = false; console.error(`The mismatch probe failed: ${String(error.message).split('\n')[0]}`); }
  }
  const afterPullBytes = freeBytes(dockerRootDir());
  writeFact(facts, 'image', { digest: pulled.digest, config: pulled.config, id: pulled.id, failure: pulled.failure,
    mismatchRefused: refused, afterPullBytes });
  if (pulled.failure) {
    console.error(`${pulled.failure}: ${pulled.reason}`);
    process.exitCode = 1;
  } else {
    console.log(`Pulled ${pin.registry.repository}@${pulled.digest}: config ${pulled.config}, id ${pulled.id}` +
      `${refused === null ? '' : `; another config ${refused ? 'is refused' : 'was NOT refused'}`}; ${afterPullBytes ?? 'unknown'} bytes free`);
  }
} else throw new Error('Usage: image.mjs verify [REF] | pin REF | pin-remote REF | pull --facts DIR');
