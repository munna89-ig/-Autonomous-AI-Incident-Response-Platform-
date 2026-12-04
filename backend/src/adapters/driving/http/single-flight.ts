import { createHash } from 'node:crypto';

/**
 * Coalesces identical in-flight requests inside one API process.
 *
 * A client that retries (or fires the same Idempotency-Key several times at
 * once) would otherwise make every duplicate redo the full, expensive work
 * (reading the fixture stream, attribution) before the store's advisory lock
 * finally deduplicates them. Duplicates now wait for the first request and
 * share its outcome. Requests on other replicas are still deduplicated by the
 * store (advisory lock + receipt), so correctness never depends on this.
 */
const inFlight = new Map<string, Promise<unknown>>();

export function flightKey(parts: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/** Runs `fn` once per key at a time; `joined` is true for callers that reused a running call. */
export async function singleFlight<T>(
  key: string | null,
  fn: () => Promise<T>,
): Promise<{ value: T; joined: boolean }> {
  if (!key) return { value: await fn(), joined: false };
  const running = inFlight.get(key) as Promise<T> | undefined;
  if (running) return { value: await running, joined: true };
  const p = fn();
  inFlight.set(key, p);
  try {
    return { value: await p, joined: false };
  } finally {
    inFlight.delete(key);
  }
}
