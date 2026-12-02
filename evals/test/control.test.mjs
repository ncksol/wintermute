import test from 'node:test';
import assert from 'node:assert/strict';
import { parseControlFiles, sessionErrorState, noteSessionError, pendingCompactions, awaitCompactions } from '../lib/control.mjs';

test('App control files take only the first line, excluding process metadata from authentication', () => {
  assert.deepEqual(parseControlFiles('43210\n555\n', 'control-key\n555\n'), { port: 43210, key: 'control-key' });
  assert.deepEqual(parseControlFiles('43210\r\n555\r\n', 'control-key\r\n555\r\n'), { port: 43210, key: 'control-key' });
  assert.throws(() => parseControlFiles('43210oops\n555', 'control-key'), /control files/);
});

test('model-call auth, rate-limit and server errors are infrastructure; other session errors are candidate errors', () => {
  for (const [status, category] of [[401, 'model_auth'], [403, 'model_auth'], [429, 'model_rate_limit'], [503, 'model_server']]) {
    assert.deepEqual(sessionErrorState({ errorType: 'model_call', status }), { termination: 'infra_error', category, status });
  }
  assert.equal(sessionErrorState({ errorType: 'model_call' }).termination, 'infra_error');
  assert.equal(sessionErrorState({ errorType: 'model_call', statusCode: '429' }).category, 'model_rate_limit');
  for (const errorType of ['session', 'runtime', 'hook', 'tool', undefined]) {
    assert.equal(sessionErrorState({ errorType, status: 500 }).termination, 'agent_error', errorType);
  }
});

test('the latest session error still sets termination; the diagnostics list every error in order', () => {
  const rateLimit = ['child', { errorType: 'model_call', status: 429 }], tool = ['root', { errorType: 'tool' }];
  for (const [order, termination] of [[[rateLimit, tool], 'agent_error'], [[tool, rateLimit], 'infra_error']]) {
    const result = {};
    for (const [session, data] of order) noteSessionError(result, session, data);
    assert.equal(result.sessionError.termination, termination);
    assert.deepEqual(result.sessionError, sessionErrorState(order.at(-1)[1]));
    assert.deepEqual(result.sessionErrors.map(e => [e.session, e.errorType, e.termination]),
      order.map(([session, data]) => [session, data.errorType, sessionErrorState(data).termination]));
  }
});

test('teardown waits a bounded time for in-flight compactions, paired by attempt id', async () => {
  const start = id => ({ type: 'session.compaction_start', data: { compactionAttemptId: id } });
  const done = id => ({ type: 'session.compaction_complete', data: { compactionAttemptId: id } });
  assert.equal(pendingCompactions([[start('a'), start('b'), done('a')], [start('c'), done('c')]]), 1);
  let clock = 0;
  const sleep = async ms => { clock += ms; };
  const left = [2, 1, 0];
  assert.deepEqual(await awaitCompactions(() => left.shift() ?? 0, { sleep, now: () => clock }),
    { pendingAtStart: 2, pendingAtEnd: 0, waitedSeconds: 2, timedOut: false });
  clock = 0;
  assert.deepEqual(await awaitCompactions(() => 1, { sleep, now: () => clock }),
    { pendingAtStart: 1, pendingAtEnd: 1, waitedSeconds: 60, timedOut: true });
  clock = 0;
  assert.deepEqual(await awaitCompactions(() => 0, { sleep, now: () => clock }),
    { pendingAtStart: 0, pendingAtEnd: 0, waitedSeconds: 0, timedOut: false });
});
