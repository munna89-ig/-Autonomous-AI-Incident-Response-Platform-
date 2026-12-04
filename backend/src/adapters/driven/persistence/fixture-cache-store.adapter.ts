import type {
  AppendCommand,
  AuditStore,
  Fields,
  Json,
  RecordedEvent,
} from '../../../domain/events.js';

/**
 * Returns `value` exactly as Postgres jsonb would hand it back: object keys
 * ordered shorter-first then bytewise, undefined dropped. Events cached from
 * memory then match events read from the database byte for byte, including in
 * code that stringifies payload values.
 */
export function asJsonb(value: unknown): Json {
  if (Array.isArray(value))
    return value.map((v) => (v === undefined ? null : asJsonb(v)));
  if (value && typeof value === 'object') {
    if (value instanceof Date) return value.toISOString();
    const entries = Object.entries(value as Record<string, unknown>).filter(
      ([, v]) => v !== undefined,
    );
    entries.sort(([a], [b]) => {
      const la = Buffer.byteLength(a);
      const lb = Buffer.byteLength(b);
      return la !== lb
        ? la - lb
        : Buffer.compare(Buffer.from(a), Buffer.from(b));
    });
    return Object.fromEntries(entries.map(([k, v]) => [k, asJsonb(v)]));
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  return value as Json;
}

/**
 * Read-through cache for immutable fixture streams.
 *
 * A fixture stream (`fixture/<source>/<sha256 digest>`) is written once, in one
 * transaction, and its name is the digest of its content, so its events never
 * change. They are large (megabytes of telemetry), and opening, attributing or
 * evaluating an incident reads them again and again. Against a remote database
 * that dominated request time and caused timeouts under load. Every other
 * stream is read straight from the store.
 *
 * When this process writes (or re-imports) a fixture, the events it already
 * holds are cached directly, so even the first read after a restart does not
 * download the stream.
 */
export class FixtureCachingStore implements AuditStore {
  private readonly cache = new Map<string, RecordedEvent[]>();
  private readonly loading = new Map<string, Promise<RecordedEvent[]>>();

  constructor(
    private readonly inner: AuditStore,
    private readonly maxStreams = 24,
  ) {}

  static isImmutable(stream: string): boolean {
    return /^fixture\/.+\/[0-9a-f]{32,}$/i.test(stream);
  }

  async append(command: AppendCommand) {
    const result = await this.inner.append(command);
    this.cache.delete(command.stream);
    if (
      FixtureCachingStore.isImmutable(command.stream) &&
      command.expectedVersion === 0 &&
      command.events[0]?.type === 'fixture.loaded'
    ) {
      // The stream name is the content digest, so these are exactly the stored events.
      const recordedAt = new Date();
      this.remember(
        command.stream,
        command.events.map((e, i) => ({
          stream: command.stream,
          type: e.type,
          payload: asJsonb(e.payload) as Fields,
          version: i + 1,
          recordedAt,
        })),
      );
    }
    return result;
  }

  private remember(stream: string, events: RecordedEvent[]) {
    this.cache.set(stream, events);
    while (this.cache.size > this.maxStreams) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  async read(stream: string): Promise<RecordedEvent[]> {
    if (!FixtureCachingStore.isImmutable(stream))
      return this.inner.read(stream);
    const hit = this.cache.get(stream);
    if (hit) {
      // Refresh recency for LRU eviction.
      this.cache.delete(stream);
      this.cache.set(stream, hit);
      return hit.slice();
    }
    const pending = this.loading.get(stream);
    if (pending) return pending;
    const load = this.inner.read(stream).then((events) => {
      // An empty result may mean "not loaded yet": never cache it.
      if (events.length) this.remember(stream, events);
      return events.slice();
    });
    this.loading.set(stream, load);
    try {
      return await load;
    } finally {
      this.loading.delete(stream);
    }
  }
}
