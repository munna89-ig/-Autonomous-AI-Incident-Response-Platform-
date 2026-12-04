import type { Fields, Json } from '../entities/audit-event.entity.js';
import type { RequestObservation } from '../entities/observation.entity.js';
import { str } from '../correlation/semconv.js';
import { normalizeChanges, rawChangeRows } from './change-events.js';
import { isObject, rowId, rows } from './rows.js';

/**
 * Resolves an evidence ID cited by an attribution back to the stored record,
 * using the same ID scheme as the ACLs (explicit id, else PREFIX-nnnnn by position).
 */
export function findEvidence(
  observations: RequestObservation[],
  evidence: Json,
  id: string,
): { kind: string; record: Fields } | undefined {
  const ev = isObject(evidence) ? evidence : {};
  const tables: [string, string, Json | undefined][] = [
    ['metric', 'MET', ev.metric_series],
    ['log', 'LOG', ev.log_lines ?? ev.logs],
    ['trace', 'SPAN', ev.trace_spans ?? ev.spans],
    ['pod', 'POD', ev.pod_status ?? ev.pods],
  ];
  for (const [kind, prefix, table] of tables) {
    const list = rows(table);
    const hit = list.find((r, i) => (str(r.id) ?? rowId(prefix, i)) === id);
    if (hit) return { kind, record: hit };
  }
  const request = observations.find((o) => o.id === id);
  if (request) return { kind: 'request', record: request };
  const change = normalizeChanges(rawChangeRows(evidence)).changes.find(
    (c) => c.id === id || c.ref === id,
  );
  if (change)
    return {
      kind: 'change',
      record: JSON.parse(JSON.stringify(change)) as Fields,
    };
  return undefined;
}
