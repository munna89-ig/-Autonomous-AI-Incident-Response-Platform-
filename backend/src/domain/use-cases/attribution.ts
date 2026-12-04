import type { Fields } from '../entities/audit-event.entity.js';
import {
  analyzeIncident,
  type AttributionPolicy,
} from '../attribution/analyze.js';
import type { Citation } from '../attribution/attribute.js';
import type { ChangeSource } from '../attribution/change-events.js';
import type { ServiceInfo } from '../attribution/impact.js';
import { findEvidence } from '../attribution/lookup.js';
import { isObject } from '../attribution/rows.js';
import type { AuditStore } from '../ports/driven/audit-store.port.js';
import type { ChangeEventQuery } from '../ports/driven/change-event.port.js';
import { evaluateSlo } from '../slo/evaluate.js';
import type { SloPolicy } from '../slo/policy.js';
import { loadStoredFixture } from './slo-evaluation.js';

export interface AttributionCatalog {
  services: Map<string, ServiceInfo>;
  objects: Record<string, string>;
}

/** Change lookback window: from `lookbackHours` before the fixture window to its end. */
function changeWindow(evidence: Fields, lookbackHours: number) {
  const w = isObject(evidence.window) ? evidence.window : {};
  const start = typeof w.start === 'string' ? Date.parse(w.start) : NaN;
  const end = typeof w.end === 'string' ? Date.parse(w.end) : NaN;
  if (!Number.isFinite(start)) return undefined;
  return {
    start: new Date(start - lookbackHours * 3600_000).toISOString(),
    end: new Date(Number.isFinite(end) ? end : start + 3600_000).toISOString(),
  };
}

export async function attributeStream(
  deps: { store: AuditStore; changes?: ChangeEventQuery },
  stream: string,
  o: {
    sloPolicy: SloPolicy;
    catalog: AttributionCatalog;
    policy: AttributionPolicy & { lookbackHours: number };
    link: (
      stream: string,
      kind: Citation['kind'],
      id: string,
    ) => string | undefined;
  },
) {
  const fixture = await loadStoredFixture(deps.store, stream);
  const evidence = isObject(fixture.evidence) ? fixture.evidence : {};
  const slo = evaluateSlo(fixture, o.sloPolicy);
  const liveChanges: Partial<Record<ChangeSource, Fields[]>> = {};
  const liveGaps: string[] = [];
  const window = changeWindow(evidence, o.policy.lookbackHours);
  if (deps.changes && window) {
    try {
      for (const feed of await deps.changes.listChanges(window))
        liveChanges[feed.source] = [
          ...(liveChanges[feed.source] ?? []),
          ...feed.rows,
        ];
    } catch (err) {
      liveGaps.push(
        `live change sources unavailable: ${err instanceof Error ? err.message : 'query failed'}`,
      );
    }
  }
  const analysis = analyzeIncident({
    observations: fixture.observations,
    evidence: fixture.evidence,
    slo: slo.status === 'NO_DATA' ? null : slo,
    sloPolicy: o.sloPolicy,
    liveChanges,
    catalog: o.catalog,
    policy: o.policy,
    link: (kind, id) => o.link(stream, kind, id),
  });
  return {
    stream,
    changeWindow: window ?? null,
    liveChangeGaps: liveGaps,
    slo: {
      service: slo.service,
      status: slo.status,
      objective: slo.objective,
      errorRate: (slo.requestPath ?? slo.metricPath)?.errorRate ?? null,
      burnRate: (slo.requestPath ?? slo.metricPath)?.burnRate ?? null,
    },
    ...analysis,
  };
}

export async function evidenceRecord(
  store: AuditStore,
  stream: string,
  id: string,
) {
  const fixture = await loadStoredFixture(store, stream);
  return findEvidence(fixture.observations, fixture.evidence, id);
}
