import { spawnSync } from 'node:child_process';
import { ROOT } from '../lib/tasks.mjs';
import { readImagePin, verifiedImageId } from '../lib/image.mjs';
import { parseFlags, readFact, writeFact } from '../lib/run-facts.mjs';
import { FAMILIES, CHAINS, CONTAINER_PROBES, GATEWAY_PROBE, IPV4_PROBES, IPV6_PROBES, applyRules, verifyChain, probeScript,
  parseProbeOutput, probeFailures, ipv6Failures, ipv6State } from '../lib/network.mjs';

// eval-run: apply the network rules (lib/network.mjs), verify them in place, and probe from the host job and from a
// container of the verified pinned image. IPv6 is probed in both; only the kernel's no-route answer counts as no IPv6.
// Writes the `network` fact; exits 1 when any part fails, so no trial starts.
const [command, ...rest] = process.argv.slice(2);
if (command !== 'apply-and-check') throw new Error('Usage: network.mjs apply-and-check --facts <dir>');
const { facts } = parseFlags(rest, ['facts']);
const run = (bin, args) => spawnSync('sudo', ['-n', bin, '-w', ...args], { encoding: 'utf8', timeout: 60000 });
const failures = { host: [], container: [], ipv6: [] };

for (const family of Object.keys(FAMILIES)) {
  // The bridge chain guards the trial containers, so its IPv4 failures count against the container check.
  const bucket = scope => family === 'ipv6' ? failures.ipv6 : failures[scope === 'bridge' ? 'container' : scope];
  let parents;
  try { parents = applyRules(family, run); }
  catch (error) {
    console.error(`Applying the ${family} rules failed: ${error.message}`);
    for (const scope of Object.keys(CHAINS)) bucket(scope).push(`${family}-apply`);
    continue;
  }
  for (const scope of Object.keys(CHAINS)) {
    const listing = chain => run(FAMILIES[family], ['-S', chain]).stdout ?? '';
    const ok = verifyChain({ family, scope, parent: parents[scope],
      chainListing: listing(CHAINS[scope]), parentListing: listing(parents[scope]) });
    if (!ok) bucket(scope).push(`${family}-${scope}-rules`);
    console.log(`${family} ${scope} rules in ${CHAINS[scope]} from ${parents[scope]}: ${ok ? 'verified' : 'NOT as expected'}`);
    if (!ok) console.log(listing(CHAINS[scope]) + listing(parents[scope]));
  }
}

const host = spawnSync(process.execPath, ['-e', probeScript([...IPV4_PROBES, ...IPV6_PROBES])], { encoding: 'utf8', timeout: 120000 });
const hostOutput = parseProbeOutput(host.stdout);
failures.host.push(...probeFailures(hostOutput, IPV4_PROBES));
failures.ipv6.push(...ipv6Failures(hostOutput).map(n => `host-${n}`));
console.log(`Host probes: ${JSON.stringify(hostOutput)}`);

// The test container runs like a trial's: the default bridge network, the verified pinned image (by ID), no
// credentials. Without a verified image it doesn't run, and the container and IPv6 checks fail.
let containerOutput = null;
try {
  const image = verifiedImageId(readFact(facts, 'image'), readImagePin(ROOT));
  const container = spawnSync('docker', ['run', '--rm', '--pull', 'never', '--label', 'wintermute-eval=1', image,
    'node', '-e', probeScript(CONTAINER_PROBES)], { encoding: 'utf8', timeout: 180000 });
  containerOutput = parseProbeOutput(container.stdout);
  console.log(`Container probes: ${JSON.stringify(containerOutput)}${containerOutput ? '' : ` (${String(container.stderr ?? container.error ?? '').trim().split('\n')[0]})`}`);
} catch (error) {
  console.error(`The container probes didn't run: ${error.message}`);
}
failures.container.push(...probeFailures(containerOutput, [...IPV4_PROBES, GATEWAY_PROBE]));
failures.ipv6.push(...ipv6Failures(containerOutput).map(n => `container-${n}`));
const ipv6 = { host: ipv6State(hostOutput), container: ipv6State(containerOutput) };
console.log(`IPv6: host ${ipv6.host ?? 'unknown'}, container ${ipv6.container ?? 'unknown'}`);

const verdict = list => list.length ? 'fail' : 'pass';
const fact = { host: verdict(failures.host), container: verdict(failures.container), ipv6: verdict(failures.ipv6),
  ipv6State: ipv6, failures: [...failures.host, ...failures.container, ...failures.ipv6] };
writeFact(facts, 'network', fact);
console.log(`Network check: host ${fact.host}, container ${fact.container}, IPv6 ${fact.ipv6}${fact.failures.length ? ` (${fact.failures.join(', ')})` : ''}`);
if (fact.failures.length) process.exitCode = 1;
