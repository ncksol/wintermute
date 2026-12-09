// The trusted test-runner parent owns the reporter; imported candidate code does not.
if (process.env.WINTERMUTE_VERIFIER_ISOLATED === '1' && process.env.NODE_TEST_CONTEXT) {
  if (process.env.NODE_TEST_CONTEXT !== 'child-v8') throw new Error('Unsupported Node test-worker context');
  process.setgroups([]);
  process.setgid(65534);
  process.setuid(65534);
}
