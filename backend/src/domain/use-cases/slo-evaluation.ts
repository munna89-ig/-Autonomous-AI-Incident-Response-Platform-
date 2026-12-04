import type { Json } from '../entities/audit-event.entity.js';
import type { RequestObservation } from '../entities/observation.entity.js';
import type { AuditStore } from '../ports/driven/audit-store.port.js';
import { evaluateSlo } from '../slo/evaluate.js';
import type { SloPolicy } from '../slo/policy.js';

export class StreamNotFoundError extends Error {}

/** Rebuilds raw observations and evidence from the event stream (no re-ingest). */
export async function loadStoredFixture(store: AuditStore, stream: string) {
  const history = await store.read(stream);
  const loaded = history[0];
  if (loaded?.type !== 'fixture.loaded')
    throw new StreamNotFoundError('Fixture stream not found');
  const observations: RequestObservation[] = [];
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
        typeof row.outcome !== 'string' ||
        typeof row.timestamp !== 'string' ||
        typeof row.id !== 'string'
      )
        throw new Error('Invalid persisted observation');
      observations.push(row as RequestObservation);
    }
  }
  return {
    observations,
    evidence: (loaded.payload.evidence ?? null) as Json,
  };
}

export async function evaluateStream(
  store: AuditStore,
  stream: string,
  policy: SloPolicy,
) {
  const fixture = await loadStoredFixture(store, stream);
  return { stream, ...evaluateSlo(fixture, policy) };
}
