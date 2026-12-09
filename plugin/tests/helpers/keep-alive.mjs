/**
 * The test body `fn`, run with one ref'd timer, so that the event loop stays alive while the test waits only on
 * unref'd timers, such as the hub's watchdog. A running dashboard server keeps its process alive itself. Node.js 18 to
 * 22 cancel a test whose event loop empties, and every test after it in the same file. The timer stops when the body
 * ends, or when the test's signal aborts, for example on its timeout, so that a body that never settles can't keep the
 * test process running.
 */
export function keepingAlive(fn) {
  return async (t, ...args) => {
    const timer = setInterval(() => {}, 1000);
    const stop = () => clearInterval(timer);
    t?.signal?.addEventListener('abort', stop, { once: true });
    try {
      return await fn(t, ...args);
    } finally {
      t?.signal?.removeEventListener('abort', stop);
      stop();
    }
  };
}
