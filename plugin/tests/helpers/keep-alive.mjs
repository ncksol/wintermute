/**
 * The test body `fn`, run with one ref'd timer, so that the event loop stays alive while the test waits only on
 * unref'd timers, such as the hub's watchdog. A running dashboard server keeps its process alive itself. Node.js 18 to
 * 22 cancel a test whose event loop empties, and every test after it in the same file.
 */
export function keepingAlive(fn) {
  return async (...args) => {
    const timer = setInterval(() => {}, 1000);
    try {
      return await fn(...args);
    } finally {
      clearInterval(timer);
    }
  };
}
