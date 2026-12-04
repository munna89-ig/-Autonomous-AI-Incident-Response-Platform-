import { setTimeout as delay } from 'node:timers/promises';

export interface BoundedHttpOptions {
  /** Bulkhead: concurrent requests allowed to this backend. */
  maxConcurrent: number;
  /** Minimum spacing between request starts (bounded query load). */
  minIntervalMs: number;
  timeoutMs: number;
  maxBytes: number;
  breakerFailures: number;
  breakerCooldownMs: number;
  /** Requests waiting for the bulkhead beyond this are rejected immediately. */
  maxQueue: number;
}

export const DEFAULT_HTTP: BoundedHttpOptions = {
  maxConcurrent: 4,
  minIntervalMs: 100,
  timeoutMs: 3000,
  maxBytes: 5 * 1024 * 1024,
  breakerFailures: 3,
  breakerCooldownMs: 15_000,
  maxQueue: 32,
};

/** URL against another base (e.g. the public address an operator's browser can reach). */
export function linkUrl(
  base: string,
  path: string,
  params: Record<string, string> = {},
) {
  const u = new URL(path, base.endsWith('/') ? base : base + '/');
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

export class CircuitOpenError extends Error {}
export class BulkheadFullError extends Error {}

/**
 * Outbound HTTP for one telemetry backend: bulkhead, request pacing, timeout,
 * response-size cap and a circuit breaker. One backend failing never blocks
 * the others because each has its own instance.
 */
export class BoundedHttp {
  private active = 0;
  private queue: (() => void)[] = [];
  private nextStart = 0;
  private failures = 0;
  private openUntil = 0;

  constructor(
    readonly name: string,
    readonly baseUrl: string,
    private readonly o: BoundedHttpOptions = DEFAULT_HTTP,
    private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  get breaker() {
    return this.now() < this.openUntil
      ? 'open'
      : this.failures
        ? 'half-open'
        : 'closed';
  }

  url(path: string, params: Record<string, string> = {}) {
    const u = new URL(
      path,
      this.baseUrl.endsWith('/') ? this.baseUrl : this.baseUrl + '/',
    );
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    return u.toString();
  }

  private async slot() {
    if (this.active >= this.o.maxConcurrent) {
      if (this.queue.length >= this.o.maxQueue)
        throw new BulkheadFullError(`${this.name}: query bulkhead full`);
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active++;
    const wait = this.nextStart - this.now();
    this.nextStart =
      Math.max(this.now(), this.nextStart) + this.o.minIntervalMs;
    if (wait > 0) await delay(wait);
  }

  private release() {
    this.active--;
    this.queue.shift()?.();
  }

  async text(
    path: string,
    params: Record<string, string> = {},
  ): Promise<string> {
    if (this.now() < this.openUntil)
      throw new CircuitOpenError(
        `${this.name}: circuit open after repeated failures`,
      );
    await this.slot();
    try {
      const res = await this.fetcher(this.url(path, params), {
        signal: AbortSignal.timeout(this.o.timeoutMs),
      });
      if (!res.ok) throw new Error(`${this.name}: HTTP ${res.status}`);
      const length = Number(res.headers.get('content-length') ?? 0);
      if (length > this.o.maxBytes)
        throw new Error(
          `${this.name}: response exceeds ${this.o.maxBytes} bytes`,
        );
      const body = await res.text();
      if (body.length > this.o.maxBytes)
        throw new Error(
          `${this.name}: response exceeds ${this.o.maxBytes} bytes`,
        );
      this.failures = 0;
      return body;
    } catch (err) {
      if (++this.failures >= this.o.breakerFailures)
        this.openUntil = this.now() + this.o.breakerCooldownMs;
      if (err instanceof Error && err.name === 'TimeoutError')
        throw new Error(`${this.name}: timed out after ${this.o.timeoutMs} ms`);
      throw err;
    } finally {
      this.release();
    }
  }

  async json<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    return JSON.parse(await this.text(path, params)) as T;
  }
}
