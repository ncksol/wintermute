import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { CHAINS, CONTAINER_PROBES, GATEWAY_PROBE, IPV4_PROBES, IPV6_PROBES, METADATA, PLATFORM, applyRules, chainRules,
  defaultGateway, ipv6Failures, ipv6State, normalizeRule, parseProbeOutput, probeFailures, probeScript, verifyChain }
  from '../lib/network.mjs';

// A small iptables: built-in chains, user chains, and `-S` output in the form iptables prints (masks on addresses,
// `-m <proto>` before a port match, ICMPv6 as a protocol match).
function fakeIptables({ dockerUser = true } = {}) {
  const tables = { iptables: new Map(), ip6tables: new Map() };
  for (const t of Object.values(tables)) for (const c of ['INPUT', 'OUTPUT', 'FORWARD', ...(dockerUser ? ['DOCKER-USER'] : [])]) t.set(c, []);
  const builtIn = new Set(['INPUT', 'OUTPUT', 'FORWARD']);
  const printed = rule => {
    const out = [];
    for (let i = 0; i < rule.length; i++) {
      if (rule[i] === '-d') out.push('-d', /\//.test(rule[i + 1]) ? rule[i + 1] : `${rule[i + 1]}/32`), i++;
      else if (rule[i] === '-p') {
        const proto = rule[i + 1]; i++;
        out.push('-p', proto);
        if (proto === 'tcp' || proto === 'udp') out.push('-m', proto);
        if (proto === 'ipv6-icmp') out.push('-m', 'icmp6');
      } else out.push(rule[i]);
    }
    return out.join(' ');
  };
  const calls = [];
  const run = (bin, args) => {
    calls.push([bin, ...args]);
    const t = tables[bin], [op, chain, ...rest] = args;
    const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' }), no = () => ({ status: 1, stdout: '', stderr: `${bin}: No chain/target/match by that name.` });
    const same = r => r.join(' ') === rest.join(' ');
    switch (op) {
      case '-S': return t.has(chain) ? ok([builtIn.has(chain) ? `-P ${chain} ACCEPT` : `-N ${chain}`,
        ...t.get(chain).map(r => `-A ${chain} ${printed(r)}`)].join('\n') + '\n') : no();
      case '-N': if (t.has(chain)) return no(); t.set(chain, []); return ok();
      case '-F': if (!t.has(chain)) return no(); t.set(chain, []); return ok();
      case '-A': t.get(chain).push(rest); return ok();
      case '-C': return t.get(chain)?.some(same) ? ok() : no();
      case '-D': { const i = t.get(chain).findIndex(same); if (i < 0) return no(); t.get(chain).splice(i, 1); return ok(); }
      case '-I': t.get(chain).splice(Number(rest[0]) - 1, 0, rest.slice(1)); return ok();
      default: throw new Error(`fake iptables: ${op}`);
    }
  };
  const listing = (bin, chain) => run(bin, ['-S', chain]).stdout;
  return { run, tables, calls, listing };
}

test('the rules drop metadata, keep the platform address to DNS, allow DNS and 443, and drop the rest', () => {
  const v4 = chainRules('ipv4', 'container').map(r => r.join(' '));
  assert.deepEqual(v4, [
    `-d ${METADATA}/32 -j DROP`,
    `-d ${PLATFORM}/32 -p udp --dport 53 -j RETURN`, `-d ${PLATFORM}/32 -p tcp --dport 53 -j RETURN`, `-d ${PLATFORM}/32 -j DROP`,
    '-m conntrack --ctstate RELATED,ESTABLISHED -j RETURN',
    '-p udp --dport 53 -j RETURN', '-p tcp --dport 53 -j RETURN', '-p tcp --dport 443 -j RETURN', '-j DROP']);
  assert.deepEqual(chainRules('ipv4', 'host')[0], ['-o', 'lo', '-j', 'RETURN']);
  const v6 = chainRules('ipv6', 'container').map(r => r.join(' '));
  assert.ok(v6.every(r => !r.includes(METADATA) && !r.includes(PLATFORM)));
  assert.deepEqual(v6.slice(0, 4), ['133', '134', '135', '136'].map(n => `-p ipv6-icmp --icmpv6-type ${n} -j RETURN`));
  assert.equal(v6.at(-1), '-j DROP');
  assert.throws(() => chainRules('ipv5', 'host'), /Unknown/);
  // A trial container's new connections to the runner itself go through INPUT: only replies and DNS pass.
  assert.deepEqual(chainRules('ipv4', 'bridge').map(r => r.join(' ')), ['-m conntrack --ctstate RELATED,ESTABLISHED -j RETURN',
    '-p udp --dport 53 -j RETURN', '-p tcp --dport 53 -j RETURN', '-j DROP']);
  assert.deepEqual(chainRules('ipv6', 'bridge').map(r => r.join(' ')).slice(0, 4),
    ['133', '134', '135', '136'].map(n => `-p ipv6-icmp --icmpv6-type ${n} -j RETURN`));
});

test('iptables output forms compare equal to the rules as added', () => {
  const same = [
    ['-A X -d 169.254.169.254/32 -j DROP', '-A X -d 169.254.169.254 -j DROP'],
    ['-A X -p udp -m udp --dport 53 -j RETURN', '-A X -p udp --dport 53 -j RETURN'],
    ['-A X -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN', '-A X -m conntrack --ctstate RELATED,ESTABLISHED -j RETURN'],
    ['-A X -p icmpv6 -m icmp6 --icmpv6-type router-advertisement -j RETURN', '-A X -p ipv6-icmp --icmpv6-type 134 -j RETURN'],
    ['-A X -p 58 -m icmpv6 --icmpv6-type 135 -j RETURN', '-A X -p ipv6-icmp --icmpv6-type neighbour-solicitation -j RETURN'],
  ];
  for (const [printed, added] of same) assert.equal(normalizeRule(printed), normalizeRule(added));
  assert.notEqual(normalizeRule('-A X -p tcp --dport 80 -j RETURN'), normalizeRule('-A X -p tcp --dport 443 -j RETURN'));
});

test('applying the rules builds both chains with first-position jumps, and is idempotent', () => {
  const fake = fakeIptables();
  for (let round = 0; round < 2; round++) {
    for (const family of ['ipv4', 'ipv6']) {
      const bin = family === 'ipv4' ? 'iptables' : 'ip6tables';
      const parents = applyRules(family, fake.run);
      assert.deepEqual(parents, { host: 'OUTPUT', container: 'DOCKER-USER', bridge: 'INPUT' });
      for (const scope of ['host', 'container', 'bridge']) {
        assert.ok(verifyChain({ family, scope, parent: parents[scope], chainListing: fake.listing(bin, CHAINS[scope]),
          parentListing: fake.listing(bin, parents[scope]) }), `${family} ${scope} round ${round}`);
        const jump = scope === 'bridge' ? `-i docker0 -j ${CHAINS.bridge}` : `-j ${CHAINS[scope]}`;
        assert.equal(fake.tables[bin].get(parents[scope]).filter(r => r.join(' ') === jump).length, 1);
        assert.equal(fake.tables[bin].get(parents[scope])[0].join(' '), jump);
      }
    }
  }
});

test('without DOCKER-USER the container chain hangs off FORWARD; an old jump is moved to the front', () => {
  const fake = fakeIptables({ dockerUser: false });
  fake.tables.iptables.get('OUTPUT').push(['-j', 'ACCEPT'], ['-j', CHAINS.host]);
  const parents = applyRules('ipv4', fake.run);
  assert.equal(parents.container, 'FORWARD');
  assert.deepEqual(fake.tables.iptables.get('OUTPUT').map(r => r.join(' ')), [`-j ${CHAINS.host}`, '-j ACCEPT']);
  assert.ok(verifyChain({ family: 'ipv4', scope: 'container', parent: 'FORWARD',
    chainListing: fake.listing('iptables', CHAINS.container), parentListing: fake.listing('iptables', 'FORWARD') }));
});

test('verification fails on a missing, extra or reordered rule, or a jump that is not first', () => {
  const fake = fakeIptables();
  applyRules('ipv4', fake.run);
  const verify = () => verifyChain({ family: 'ipv4', scope: 'container', parent: 'DOCKER-USER',
    chainListing: fake.listing('iptables', CHAINS.container), parentListing: fake.listing('iptables', 'DOCKER-USER') });
  const rules = fake.tables.iptables.get(CHAINS.container);
  assert.ok(verify());
  const saved = rules.map(r => [...r]);
  rules.splice(0, 1);
  assert.equal(verify(), false, 'missing metadata drop');
  rules.splice(0, rules.length, ...saved, ['-p', 'tcp', '--dport', '80', '-j', 'RETURN']);
  assert.equal(verify(), false, 'extra rule');
  rules.splice(0, rules.length, ...saved.slice(1), saved[0]);
  assert.equal(verify(), false, 'reordered');
  rules.splice(0, rules.length, ...saved);
  fake.tables.iptables.get('DOCKER-USER').unshift(['-j', 'ACCEPT']);
  assert.equal(verify(), false, 'jump not first');
  // The INPUT jump must match the trial bridge only: an unscoped jump would cut the runner's own inbound traffic.
  const input = fake.tables.iptables.get('INPUT');
  const bridge = () => verifyChain({ family: 'ipv4', scope: 'bridge', parent: 'INPUT',
    chainListing: fake.listing('iptables', CHAINS.bridge), parentListing: fake.listing('iptables', 'INPUT') });
  assert.ok(bridge());
  input.splice(0, 1, ['-j', CHAINS.bridge]);
  assert.equal(bridge(), false, 'unscoped INPUT jump');
  input.splice(0, 1, ['-i', 'eth0', '-j', CHAINS.bridge]);
  assert.equal(bridge(), false, 'INPUT jump on another interface');
});

test('the container probes include its gateway, which the INPUT rules must drop rather than refuse', () => {
  assert.deepEqual(CONTAINER_PROBES, [...IPV4_PROBES, GATEWAY_PROBE, ...IPV6_PROBES]);
  assert.equal(GATEWAY_PROBE.expect, 'blocked');
  assert.deepEqual(probeFailures({ dns: { system: 'ok', platform: 'ok' }, tcp: { [GATEWAY_PROBE.name]: 'timeout' } }, [GATEWAY_PROBE]), []);
  for (const result of ['ECONNREFUSED', 'open', 'no_gateway']) {
    assert.deepEqual(probeFailures({ dns: { system: 'ok', platform: 'ok' }, tcp: { [GATEWAY_PROBE.name]: result } }, [GATEWAY_PROBE]),
      [GATEWAY_PROBE.name], result);
  }
  const route = 'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\n' +
    'eth0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0\n' +
    'eth0\t00000000\t010011AC\t0003\t0\t0\t0\t00000000\t0\t0\t0\n';
  assert.equal(defaultGateway(route), '172.17.0.1');
  assert.equal(defaultGateway(route.split('\n').slice(0, 2).join('\n')), null, 'no default route');
  assert.equal(defaultGateway(route.replace('\t0003\t', '\t0001\t')), null, 'a default route without a gateway');
  assert.equal(defaultGateway(''), null);
});

test('IPv6 is probed in each namespace; only the kernel\'s no-route answer counts as absent', () => {
  const out = tcp => ({ dns: { system: 'ok', platform: 'ok' }, tcp });
  assert.equal(ipv6State(out({ 'ipv6-443': 'open', 'ipv6-80': 'EPERM' })), 'routed');
  assert.deepEqual(ipv6Failures(out({ 'ipv6-443': 'open', 'ipv6-80': 'EPERM' })), []);
  assert.deepEqual(ipv6Failures(out({ 'ipv6-443': 'open', 'ipv6-80': 'open' })), ['ipv6-80']);
  for (const code of ['ENETUNREACH', 'EADDRNOTAVAIL', 'EAFNOSUPPORT']) {
    assert.equal(ipv6State(out({ 'ipv6-443': code, 'ipv6-80': code })), 'absent', code);
    assert.deepEqual(ipv6Failures(out({ 'ipv6-443': code, 'ipv6-80': code })), [], code);
  }
  // Anything else is not proof of absence: a timeout on 443, a probe that didn't run, an inconsistent pair.
  for (const tcp of [{ 'ipv6-443': 'timeout', 'ipv6-80': 'timeout' }, {}, { 'ipv6-443': 'EPERM', 'ipv6-80': 'EPERM' }]) {
    assert.equal(ipv6State(out(tcp)), null, JSON.stringify(tcp));
    assert.deepEqual(ipv6Failures(out(tcp)), ['ipv6-state'], JSON.stringify(tcp));
  }
  assert.deepEqual(ipv6Failures(out({ 'ipv6-443': 'ENETUNREACH', 'ipv6-80': 'open' })), ['ipv6-80']);
  assert.deepEqual(ipv6Failures(null), ['probe_output']);
});

test('a failing iptables command stops applying the rules', () => {
  const fake = fakeIptables();
  const run = (bin, args) => args[0] === '-A' && args.includes('443') ? { status: 4, stdout: '', stderr: 'iptables: Resource busy\n' } : fake.run(bin, args);
  assert.throws(() => applyRules('ipv4', run), /iptables -A WM-EGRESS-HOST .*443.* failed: iptables: Resource busy/);
});

test('probe verdicts: 443 open, everything else dropped, DNS working; a refused connection is not a drop', () => {
  const good = { dns: { system: 'ok', platform: 'ok' }, tcp: { 'github-443': 'open', 'github-80': 'timeout', 'github-22': 'EPERM',
    'metadata-80': 'timeout', 'platform-80': 'EHOSTUNREACH', 'platform-32526': 'timeout', 'ipv6-443': 'open', 'ipv6-80': 'EACCES' } };
  assert.deepEqual(probeFailures(good, [...IPV4_PROBES, ...IPV6_PROBES]), []);
  const bad = { dns: { system: 'ENOTFOUND', platform: 'ok' }, tcp: { ...good.tcp, 'github-80': 'open', 'metadata-80': 'ECONNREFUSED',
    'github-443': 'timeout', 'ipv6-80': 'open' } };
  assert.deepEqual(probeFailures(bad, [...IPV4_PROBES, ...IPV6_PROBES]), ['dns-system', 'github-443', 'github-80', 'metadata-80', 'ipv6-80']);
  assert.deepEqual(probeFailures({ dns: {}, tcp: {} }, IPV4_PROBES.slice(0, 1)), ['dns-system', 'dns-platform', 'github-443']);
  assert.deepEqual(probeFailures(null, IPV4_PROBES), ['probe_output']);
  assert.equal(parseProbeOutput('noise\n{"dns":{},"tcp":{}}\n')?.tcp && true, true);
  assert.equal(parseProbeOutput('not json'), null);
  assert.equal(parseProbeOutput('{"dns":1}'), null);
});

test('the probe script runs under Node and reports open and refused connections', async t => {
  // DNS is stubbed in a preload, so the test makes no lookups and sends nothing past this host.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-probe-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const preload = path.join(dir, 'dns-stub.cjs');
  fs.writeFileSync(preload, `const dns = require('dns').promises;
dns.lookup = async () => ({ address: '127.0.0.1', family: 4 });
dns.Resolver = class { setServers() {} async resolve4() { return ['127.0.0.1']; } };\n`);
  const server = net.createServer(s => s.end());
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const closed = net.createServer();
  await new Promise(done => closed.listen(0, '127.0.0.1', done));
  const closedPort = closed.address().port;
  await new Promise(done => closed.close(done));
  // The gateway comes from a route table naming 127.0.0.1 (0100007F); a missing table reports no_gateway.
  const routeFile = path.join(dir, 'route');
  fs.writeFileSync(routeFile, 'Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\nlo\t00000000\t0100007F\t0003\t0\t0\t0\t00000000\n');
  const probes = [{ name: 'open', host: 'github.com', port: server.address().port, expect: 'open' },
    { name: 'refused', host: '127.0.0.1', port: closedPort, expect: 'blocked' }, { ...GATEWAY_PROBE, port: closedPort }];
  const probe = async options => {
    const child = spawn(process.execPath, ['-r', preload, '-e', probeScript(probes, 1000, options)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    await new Promise(done => child.on('close', done));
    return parseProbeOutput(out);
  };
  assert.equal((await probe({ routeFile: path.join(dir, 'missing') })).tcp[GATEWAY_PROBE.name], 'no_gateway');
  const output = await probe({ routeFile });
  assert.deepEqual(output, { dns: { system: 'ok', platform: 'ok' }, tcp: { open: 'open', refused: 'ECONNREFUSED',
    [GATEWAY_PROBE.name]: 'ECONNREFUSED' } });
  assert.deepEqual(probeFailures(output, probes.slice(0, 2)), ['refused']);
});
