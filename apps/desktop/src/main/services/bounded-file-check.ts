/**
 * A timeout stops the caller waiting, but a filesystem request can keep a
 * worker busy long after that. Release capacity only when the request settles.
 * Queued checks share the same deadline and never start after expiring.
 */
export const boundedFileCheck = (limit: number, waitMs: number) => {
  let active = 0;
  let stalled = 0;
  const queue = new Set<() => void>();
  return <T>(check: () => Promise<T>): Promise<T | null> => {
    if (stalled === limit) return Promise.resolve(null);
    return new Promise((resolve) => {
      let expired = false;
      const start = async () => {
        active++;
        try {
          resolve(await check());
        } catch {
          resolve(null);
        } finally {
          clearTimeout(timer);
          active--;
          if (expired) stalled--;
          const next = queue.values().next().value;
          if (next) {
            queue.delete(next);
            next();
          }
        }
      };
      const timer = setTimeout(() => {
        if (!queue.delete(start)) {
          expired = true;
          stalled++;
        }
        resolve(null);
      }, waitMs);
      if (active < limit) void start();
      else queue.add(start);
    });
  };
};
