import type {
  AppendCommand,
  AuditStore,
  RecordedEvent,
} from '../../../domain/events.js';

/**
 * Read-through cache for immutable fixture streams.
 *
 * A fixture stream (`fixture/<source>/<sha256 digest>`) is written once, in one
 * transaction, and its name is the digest of its content, so its events never
 * change. They are large (megabytes of telemetry), and opening, attributing or
 * evaluating an incident reads them again and again. Against a remote database
 * that dominated request time and caused timeouts under load. Every other
 * stream is read straight from the store.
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
    return result;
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
      if (events.length) {
        this.cache.set(stream, events);
        while (this.cache.size > this.maxStreams) {
          const oldest = this.cache.keys().next().value;
          if (oldest === undefined) break;
          this.cache.delete(oldest);
        }
      }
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
