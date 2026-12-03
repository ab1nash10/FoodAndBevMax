/**
 * Runs check one at a time. A call made while one runs is not a second check at once (two rang
 * "ready" twice) nor dropped (the list stayed stale after a tap): it runs once more afterwards,
 * however many asked, and every caller waits for that.
 */
export function oneAtATime(check: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let again = false;

  return () => {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await check();
        } while (again);
      } finally {
        running = null;
      }
    })();
    return running;
  };
}
