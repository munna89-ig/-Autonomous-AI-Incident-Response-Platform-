import type { AuditStore, DomainEvent, Fields } from '../events.js';
import type { Fixture, FixtureSource } from '../fixtures.js';

export async function importFixture(
  source: FixtureSource,
  store: AuditStore,
  path: string,
) {
  return persistFixture(await source.load(path), store);
}

export async function persistFixture(fixture: Fixture, store: AuditStore) {
  const stream = `fixture/${fixture.source}/${fixture.digest}`;
  const events: DomainEvent[] = [
    {
      type: 'fixture.loaded',
      payload: {
        source: fixture.source,
        digest: fixture.digest,
        evidence: fixture.evidence,
      },
    },
  ];
  // Batch observations to keep transactions and stream replay manageable.
  for (let i = 0; i < fixture.observations.length; i += 500) {
    const rows = fixture.observations.slice(i, i + 500).map((row) => ({
      ...row,
      timestamp: new Date(row.timestamp).toISOString(),
    }));
    events.push({ type: 'requests.observed', payload: { rows } });
  }
  const result: Fields = {
    stream,
    source: fixture.source,
    requests: fixture.observations.length,
  };
  return store.append({
    stream,
    expectedVersion: 0,
    key: 'import',
    fingerprint: fixture.digest,
    events,
    messages: [{ type: 'fixture.imported', payload: result }],
    result,
  });
}

export async function replayFixture(store: AuditStore, stream: string) {
  const history = await store.read(stream);
  if (history[0]?.type !== 'fixture.loaded')
    throw new Error('Fixture stream not found');
  let requests = 0;
  let errors = 0;
  for (const event of history) {
    if (event.type !== 'requests.observed') continue;
    const rows = event.payload.rows;
    if (!Array.isArray(rows))
      throw new Error('Invalid requests.observed event');
    for (const row of rows) {
      if (
        !row ||
        typeof row !== 'object' ||
        Array.isArray(row) ||
        typeof row.outcome !== 'string'
      ) {
        throw new Error('Invalid persisted observation');
      }
      requests++;
      if (row.outcome === 'error') errors++;
    }
  }
  return {
    stream,
    requests,
    errors,
    errorPercent: requests ? (100 * errors) / requests : null,
  };
}
