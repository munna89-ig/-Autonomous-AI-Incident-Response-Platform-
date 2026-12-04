import { describe, expect, it } from 'vitest';
import {
  FixtureCachingStore,
  asJsonb,
} from '../../src/adapters/driven/persistence/fixture-cache-store.adapter.js';
import {
  singleFlight,
  flightKey,
} from '../../src/adapters/driving/http/single-flight.js';
import type {
  AppendCommand,
  AuditStore,
  RecordedEvent,
} from '../../src/domain/events.js';

const FIXTURE = `fixture/simulated/demo-A.json/${'a'.repeat(64)}`;

class CountingStore implements AuditStore {
  reads = new Map<string, number>();
  data = new Map<string, RecordedEvent[]>();
  async append(c: AppendCommand) {
    this.data.set(c.stream, [
      ...(this.data.get(c.stream) ?? []),
      ...(c.events as RecordedEvent[]),
    ]);
    return {};
  }
  async read(stream: string) {
    this.reads.set(stream, (this.reads.get(stream) ?? 0) + 1);
    await new Promise((r) => setTimeout(r, 5));
    return [...(this.data.get(stream) ?? [])];
  }
}
const ev = (type: string) =>
  ({ type, payload: {} }) as unknown as RecordedEvent;

describe('FixtureCachingStore', () => {
  it('reads an immutable fixture stream from the database once, even when asked concurrently', async () => {
    const inner = new CountingStore();
    inner.data.set(FIXTURE, [ev('fixture.loaded'), ev('requests.observed')]);
    const store = new FixtureCachingStore(inner);
    const results = await Promise.all(
      Array.from({ length: 10 }, () => store.read(FIXTURE)),
    );
    await store.read(FIXTURE);
    expect(inner.reads.get(FIXTURE)).toBe(1);
    expect(results.every((r) => r.length === 2)).toBe(true);
  });

  it('never caches other streams or an empty fixture read', async () => {
    const inner = new CountingStore();
    const store = new FixtureCachingStore(inner);
    await store.read('incident/INC-1');
    await store.read('incident/INC-1');
    expect(inner.reads.get('incident/INC-1')).toBe(2);
    await store.read(FIXTURE);
    inner.data.set(FIXTURE, [ev('fixture.loaded')]);
    expect(await store.read(FIXTURE)).toHaveLength(1);
  });

  it('drops the cached copy when the stream is appended to', async () => {
    const inner = new CountingStore();
    inner.data.set(FIXTURE, [ev('fixture.loaded')]);
    const store = new FixtureCachingStore(inner);
    await store.read(FIXTURE);
    await store.append({
      stream: FIXTURE,
      expectedVersion: 1,
      key: 'k',
      fingerprint: 'f',
      events: [ev('x')],
      messages: [],
      result: {},
    });
    expect(await store.read(FIXTURE)).toHaveLength(2);
  });

  it('returns copies so callers cannot corrupt the cache', async () => {
    const inner = new CountingStore();
    inner.data.set(FIXTURE, [ev('fixture.loaded')]);
    const store = new FixtureCachingStore(inner);
    (await store.read(FIXTURE)).push(ev('junk'));
    expect(await store.read(FIXTURE)).toHaveLength(1);
  });
});

describe('singleFlight', () => {
  it('runs identical concurrent work once and marks the duplicates as joined', async () => {
    let runs = 0;
    const key = flightKey(['open', 'idem-1', 'user', { stream: 's' }]);
    const out = await Promise.all(
      Array.from({ length: 10 }, () =>
        singleFlight(key, async () => {
          runs += 1;
          await new Promise((r) => setTimeout(r, 10));
          return { incidentId: 'INC-1' };
        }),
      ),
    );
    expect(runs).toBe(1);
    expect(out.filter((o) => !o.joined)).toHaveLength(1);
    expect(new Set(out.map((o) => o.value.incidentId)).size).toBe(1);
  });

  it('shares failures with duplicates and allows a retry afterwards', async () => {
    const key = flightKey(['x']);
    const fail = () =>
      singleFlight(key, () => Promise.reject(new Error('boom')));
    await expect(Promise.all([fail(), fail()])).rejects.toThrow('boom');
    await expect(singleFlight(key, async () => 'ok')).resolves.toEqual({
      value: 'ok',
      joined: false,
    });
  });

  it('does not coalesce when there is no key', async () => {
    let runs = 0;
    await Promise.all([
      singleFlight(null, async () => runs++),
      singleFlight(null, async () => runs++),
    ]);
    expect(runs).toBe(2);
  });
});

describe('FixtureCachingStore seeding on import', () => {
  it('caches a freshly imported fixture so the first read never hits the database', async () => {
    const inner = new CountingStore();
    const store = new FixtureCachingStore(inner);
    await store.append({
      stream: FIXTURE,
      expectedVersion: 0,
      key: 'import',
      fingerprint: 'd',
      events: [
        { type: 'fixture.loaded', payload: { source: 's', digest: 'd' } },
        {
          type: 'requests.observed',
          payload: { rows: [{ zeta: 1, a: 2, skip: undefined } as never] },
        },
      ],
      messages: [],
      result: {},
    });
    const events = await store.read(FIXTURE);
    expect(inner.reads.get(FIXTURE)).toBeUndefined();
    expect(events.map((e) => e.version)).toEqual([1, 2]);
    expect(JSON.stringify(events[1].payload)).toBe(
      '{"rows":[{"a":2,"zeta":1}]}',
    );
  });
});

describe('asJsonb', () => {
  it('orders keys like Postgres jsonb (shorter first, then bytewise) and drops undefined', () => {
    expect(
      JSON.stringify(
        asJsonb({
          bb: 1,
          a: 2,
          c: undefined,
          aa: [3, undefined],
          d: new Date(0),
        }),
      ),
    ).toBe('{"a":2,"d":"1970-01-01T00:00:00.000Z","aa":[3,null],"bb":1}');
  });
});
