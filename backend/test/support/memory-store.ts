import type {
  AppendCommand,
  AuditStore,
} from '../../src/domain/ports/driven/audit-store.port.js';
import type {
  Fields,
  RecordedEvent,
} from '../../src/domain/entities/audit-event.entity.js';

/** Event store double with the Postgres adapter's idempotency and version rules. */
export class MemoryStore implements AuditStore {
  streams = new Map<string, RecordedEvent[]>();
  receipts = new Map<string, Fields>();
  appends = 0;
  async append(c: AppendCommand) {
    const receipt = this.receipts.get(`${c.stream}|${c.key}`);
    if (receipt) return receipt;
    const list = this.streams.get(c.stream) ?? [];
    if (list.length !== c.expectedVersion)
      throw new Error('Stream version conflict');
    this.appends++;
    for (const e of c.events)
      list.push({ ...e, version: list.length + 1, recordedAt: new Date() });
    this.streams.set(c.stream, JSON.parse(JSON.stringify(list)));
    this.receipts.set(`${c.stream}|${c.key}`, c.result);
    return c.result;
  }
  async read(stream: string) {
    return this.streams.get(stream) ?? [];
  }
}
