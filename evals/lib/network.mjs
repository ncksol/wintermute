// eval-run's network rules (issue 163, "Network"): IPv4 and IPv6 allow DNS and outbound TCP 443 and drop the rest;
// instance metadata (169.254.169.254) is dropped; the platform address 168.63.129.16 is reachable for DNS only.
// DOCKER-USER covers containers but not the host job's own traffic, so the host gets its own chain from OUTPUT. Neither
// covers a container's connections to the runner itself, which go through INPUT, so a third chain, jumped to only for
// traffic from the trial bridge, allows replies and DNS there and drops the rest. Each chain is ours alone, rebuilt in
// place, and jumped to from the first rule of its parent chain. Checks from the host job and from a test container
// prove them before any trial.
export const CHAINS = Object.freeze({ host: 'WM-EGRESS-HOST', container: 'WM-EGRESS-CT', bridge: 'WM-INPUT-CT' });
// Trials run on Docker's default bridge (lib/launch.mjs); the gateway probe fails if this isn't its interface.
export const BRIDGE = 'docker0';
export const METADATA = '169.254.169.254';
export const PLATFORM = '168.63.129.16';
export const FAMILIES = Object.freeze({ ipv4: 'iptables', ipv6: 'ip6tables' });
const ALLOWED = [['udp', '53'], ['tcp', '53'], ['tcp', '443']];
const ICMP6_NAMES = { 'router-solicitation': '133', 'router-advertisement': '134', 'neighbour-solicitation': '135',
  'neighbor-solicitation': '135', 'neighbour-advertisement': '136', 'neighbor-advertisement': '136' };

// The rules of one chain, in order, each as iptables arguments after `-A <chain>`.
export function chainRules(family, scope) {
  if (!FAMILIES[family] || !CHAINS[scope]) throw new Error(`Unknown network rule set ${family}/${scope}`);
  const rules = [];
  if (scope === 'host') rules.push(['-o', 'lo', '-j', 'RETURN']);
  if (scope === 'bridge') {
    if (family === 'ipv6') for (const type of ['133', '134', '135', '136']) rules.push(['-p', 'ipv6-icmp', '--icmpv6-type', type, '-j', 'RETURN']);
    rules.push(['-m', 'conntrack', '--ctstate', 'RELATED,ESTABLISHED', '-j', 'RETURN']);
    for (const [proto, port] of ALLOWED.filter(([, p]) => p === '53')) rules.push(['-p', proto, '--dport', port, '-j', 'RETURN']);
    rules.push(['-j', 'DROP']);
    return rules;
  }
  if (family === 'ipv4') {
    rules.push(['-d', `${METADATA}/32`, '-j', 'DROP']);
    for (const [proto, port] of ALLOWED.filter(([, p]) => p === '53')) rules.push(['-d', `${PLATFORM}/32`, '-p', proto, '--dport', port, '-j', 'RETURN']);
    rules.push(['-d', `${PLATFORM}/32`, '-j', 'DROP']);
  } else {
    // Neighbour discovery and router discovery keep the IPv6 link working.
    for (const type of ['133', '134', '135', '136']) rules.push(['-p', 'ipv6-icmp', '--icmpv6-type', type, '-j', 'RETURN']);
  }
  rules.push(['-m', 'conntrack', '--ctstate', 'RELATED,ESTABLISHED', '-j', 'RETURN']);
  for (const [proto, port] of ALLOWED) rules.push(['-p', proto, '--dport', port, '-j', 'RETURN']);
  rules.push(['-j', 'DROP']);
  return rules;
}

// One `-S` rule line in a canonical form, so that what iptables prints compares equal to what was added.
export function normalizeRule(line) {
  const t = line.trim().split(/\s+/), out = [];
  for (let i = 0; i < t.length; i++) {
    const [flag, value] = [t[i], t[i + 1]];
    if (flag === '-m' && ['tcp', 'udp', 'icmp6', 'icmpv6'].includes(value)) i++;
    else if (flag === '-d' || flag === '-s') { out.push(flag, value.replace(/\/(?:32|128)$/, '')); i++; }
    else if (flag === '-p') { out.push(flag, ['icmpv6', 'ipv6-icmp', '58'].includes(value) ? 'ipv6-icmp' : value); i++; }
    else if (flag === '--ctstate') { out.push(flag, value.split(',').sort().join(',')); i++; }
    else if (flag === '--icmpv6-type') { out.push(flag, ICMP6_NAMES[value] ?? value); i++; }
    else out.push(flag);
  }
  return out.join(' ');
}
// The arguments of the jump from a scope's parent chain: the bridge chain is entered only for the trial bridge.
const jumpArgs = scope => scope === 'bridge' ? ['-i', BRIDGE, '-j', CHAINS.bridge] : ['-j', CHAINS[scope]];
const appended = (listing, chain) => listing.split('\n').map(l => l.trim()).filter(l => l.startsWith(`-A ${chain} `))
  .map(normalizeRule);

// True when `chainListing` (`-S <chain>`) holds exactly the expected rules and `parentListing` (`-S <parent>`) jumps
// to the chain in its first rule, scoped as applyRules adds it.
export function verifyChain({ family, scope, parent, chainListing, parentListing }) {
  const chain = CHAINS[scope];
  const want = chainRules(family, scope).map(rule => normalizeRule(['-A', chain, ...rule].join(' ')));
  const have = appended(chainListing, chain);
  const first = appended(parentListing, parent)[0];
  return have.length === want.length && have.every((rule, i) => rule === want[i]) &&
    first === normalizeRule(['-A', parent, ...jumpArgs(scope)].join(' '));
}

// Applies one family's chains with `run(bin, args)` → { status, stdout, stderr }, and returns the parent chains.
// Idempotent: a chain is created only when missing, then flushed and refilled; every old jump is removed before the
// one at position 1 is inserted.
export function applyRules(family, run) {
  const bin = FAMILIES[family];
  const must = args => {
    const result = run(bin, args);
    if (result.status !== 0) throw new Error(`${bin} ${args.join(' ')} failed: ${String(result.stderr ?? '').trim().split('\n')[0]}`);
    return result;
  };
  const parents = { host: 'OUTPUT', container: run(bin, ['-S', 'DOCKER-USER']).status === 0 ? 'DOCKER-USER' : 'FORWARD',
    bridge: 'INPUT' };
  for (const scope of Object.keys(CHAINS)) {
    const chain = CHAINS[scope], parent = parents[scope], jump = jumpArgs(scope);
    if (run(bin, ['-S', chain]).status !== 0) must(['-N', chain]);
    must(['-F', chain]);
    for (const rule of chainRules(family, scope)) must(['-A', chain, ...rule]);
    for (let n = 0; run(bin, ['-C', parent, ...jump]).status === 0; n++) {
      if (n > 20) throw new Error(`${bin}: too many jumps to ${chain} in ${parent}`);
      must(['-D', parent, ...jump]);
    }
    must(['-I', parent, '1', ...jump]);
  }
  return parents;
}

// Probes, each a TCP connect that must end `open` or blocked. Blocked is a drop: a timeout, or the local refusal a
// DROP in OUTPUT gives (EPERM, EACCES) or an unreachable route. A refused connection reached a host, so it isn't blocked.
export const BLOCKED = Object.freeze(['timeout', 'EPERM', 'EACCES', 'EHOSTUNREACH', 'ENETUNREACH']);
export const IPV4_PROBES = Object.freeze([
  { name: 'github-443', host: 'github.com', port: 443, expect: 'open' },
  { name: 'github-80', host: 'github.com', port: 80, expect: 'blocked' },
  { name: 'github-22', host: 'github.com', port: 22, expect: 'blocked' },
  { name: 'metadata-80', host: METADATA, port: 80, expect: 'blocked' },
  { name: 'platform-80', host: PLATFORM, port: 80, expect: 'blocked' },
  { name: 'platform-32526', host: PLATFORM, port: 32526, expect: 'blocked' },
]);
export const IPV6_PROBES = Object.freeze([
  { name: 'ipv6-443', host: '2606:4700:4700::1111', port: 443, expect: 'open' },
  { name: 'ipv6-80', host: '2606:4700:4700::1111', port: 80, expect: 'blocked' },
]);
// From a container, its default gateway is the runner itself. Without the bridge chain a closed port there refuses the
// connection and an open one accepts it; with it, both time out. `no_gateway` (no route found) fails too.
export const GATEWAY_PROBE = Object.freeze({ name: 'gateway-22', host: 'gateway', port: 22, expect: 'blocked' });
export const CONTAINER_PROBES = Object.freeze([...IPV4_PROBES, GATEWAY_PROBE, ...IPV6_PROBES]);

// The IPv4 default gateway in /proc/net/route text (little-endian hex), or null. Self-contained: probeScript embeds it.
export function defaultGateway(routeText) {
  for (const line of String(routeText ?? '').split('\n').slice(1)) {
    const [, destination, gateway, flags, , , , mask] = line.trim().split(/\s+/);
    // RTF_UP (1) and RTF_GATEWAY (2).
    if (destination !== '00000000' || mask !== '00000000' || (parseInt(flags, 16) & 3) !== 3 || !/^[0-9A-Fa-f]{8}$/.test(gateway)) continue;
    return [6, 4, 2, 0].map(i => parseInt(gateway.slice(i, i + 2), 16)).join('.');
  }
  return null;
}

// IPv6 in one namespace: `routed` when 443 connects, `absent` when the kernel has no IPv6 route or address for it, or
// null when neither is shown (a timeout, a missing probe, our own drop on 443), which fails the check.
const IPV6_ABSENT = ['ENETUNREACH', 'EADDRNOTAVAIL', 'EAFNOSUPPORT'];
export function ipv6State(output) {
  const result = output?.tcp?.['ipv6-443'];
  return result === 'open' ? 'routed' : IPV6_ABSENT.includes(result) ? 'absent' : null;
}
// The IPv6 probes that didn't behave in one namespace: with a route, 80 must be dropped; without one, 80 must not connect.
export function ipv6Failures(output) {
  if (!output) return ['probe_output'];
  const state = ipv6State(output);
  if (state === null) return ['ipv6-state'];
  if (state === 'routed') return probeFailures(output, IPV6_PROBES.filter(p => p.expect === 'blocked'), { dns: false });
  return [...BLOCKED, ...IPV6_ABSENT].includes(output.tcp['ipv6-80']) ? [] : ['ipv6-80'];
}

// A CommonJS script for `node -e`, on the host or in the eval image. It prints one JSON line:
// { dns: { system, platform }, tcp: { <name>: <result> } }; names resolve over IPv4 first, and the host `gateway` is
// the default gateway in `routeFile`.
export function probeScript(probes, timeoutMs = 4000, { routeFile = '/proc/net/route' } = {}) {
  return `'use strict';
const net = require('net'), dns = require('dns').promises, fs = require('fs');
const probes = ${JSON.stringify(probes)};
const T = ${Number(timeoutMs)};
${defaultGateway.toString()}
const gateway = () => { try { return defaultGateway(fs.readFileSync(${JSON.stringify(routeFile)}, 'utf8')); } catch { return null; } };
const within = p => Promise.race([p, new Promise((_, no) => setTimeout(() => no(Object.assign(new Error('t'), { code: 'timeout' })), T).unref())]);
const connect = (host, port) => new Promise(done => {
  const s = net.connect({ host, port });
  const end = r => { s.destroy(); clearTimeout(timer); done(r); };
  const timer = setTimeout(() => end('timeout'), T);
  s.once('connect', () => end('open'));
  s.once('error', e => end(e.code || 'error'));
});
(async () => {
  const out = { dns: {}, tcp: {} };
  const names = {};
  try { names['github.com'] = (await within(dns.lookup('github.com', { family: 4 }))).address; out.dns.system = 'ok'; }
  catch (e) { out.dns.system = e.code || 'error'; }
  try {
    const r = new dns.Resolver(); r.setServers(['${PLATFORM}']);
    out.dns.platform = (await within(r.resolve4('github.com'))).length ? 'ok' : 'empty';
  } catch (e) { out.dns.platform = e.code || 'error'; }
  for (const p of probes) {
    if (p.host === 'gateway') { const host = gateway(); out.tcp[p.name] = host ? await connect(host, p.port) : 'no_gateway'; continue; }
    const host = net.isIP(p.host) ? p.host : names[p.host];
    out.tcp[p.name] = host ? await connect(host, p.port) : 'dns_failed';
  }
  console.log(JSON.stringify(out));
})();
`;
}

// The probe script's output, or null when it isn't the one JSON line it prints.
export function parseProbeOutput(stdout) {
  const line = String(stdout ?? '').trim().split('\n').at(-1);
  try {
    const value = JSON.parse(line);
    return value && typeof value.dns === 'object' && typeof value.tcp === 'object' ? value : null;
  } catch { return null; }
}

// The names of the probes that didn't behave; DNS failures are `dns-system` and `dns-platform`.
export function probeFailures(output, probes, { dns = true } = {}) {
  if (!output) return ['probe_output'];
  const failed = [];
  if (dns && output.dns?.system !== 'ok') failed.push('dns-system');
  if (dns && output.dns?.platform !== 'ok') failed.push('dns-platform');
  for (const p of probes) {
    const result = output.tcp?.[p.name];
    if (p.expect === 'open' ? result !== 'open' : !BLOCKED.includes(result)) failed.push(p.name);
  }
  return failed;
}
