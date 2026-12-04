import type { Fields, Json } from '../entities/audit-event.entity.js';
import type { RequestObservation } from '../entities/observation.entity.js';
import { correlate, correlationInput } from '../correlation/correlate.js';
import type { SloReport } from '../slo/evaluate.js';
import { requestRecords } from '../slo/evidence.js';
import { isBad } from '../slo/exclusions.js';
import type { SloPolicy } from '../slo/policy.js';
import { includedRecords } from '../slo/sli.js';
import {
  attribute,
  podStates,
  rankCandidates,
  type AttributionContext,
  type Citation,
} from './attribute.js';
import {
  normalizeChanges,
  rawChangeRows,
  type ChangeSource,
} from './change-events.js';
import { failureEvidence, failureProfile } from './failure-modes.js';
import {
  alertsOf,
  blastRadius,
  callGraph,
  groupAlerts,
  severity,
  type ServiceInfo,
} from './impact.js';
import { isObject, rows, timeRecord } from './rows.js';
import { str } from '../correlation/semconv.js';

export interface AttributionPolicy {
  effectiveGraceSeconds: number;
  minExplainedShare: number;
  sev1Burn: number;
  sev2Burn: number;
  alertWindowSeconds: number;
  journeys: Record<string, string>;
}

export interface AnalyzeInput {
  observations: RequestObservation[];
  evidence: Json;
  slo: SloReport | null;
  sloPolicy: SloPolicy;
  /** Rows returned by live change adapters, merged with any in the fixture. */
  liveChanges?: Partial<Record<ChangeSource, Fields[]>>;
  catalog: {
    services: Map<string, ServiceInfo>;
    objects: Record<string, string>;
  };
  policy: AttributionPolicy;
  link: (kind: Citation['kind'], id: string) => string | undefined;
}

function metricGaps(evidence: Json, slo: SloReport | null) {
  const out: string[] = [];
  const ev = isObject(evidence) ? evidence : {};
  for (const g of rows(ev.scrape_gaps))
    out.push(
      `scrape gap ${str(g.series) ?? str(g.job) ?? ''} ${str(g.from) ?? ''} .. ${str(g.to) ?? ''}`
        .replace(/\s+/g, ' ')
        .trim(),
    );
  for (const g of slo?.counters?.scrapeGaps ?? [])
    out.push(
      `scrape gap on ${g.series}: ${g.missingIntervals} interval(s) missing ${g.from} .. ${g.to}`,
    );
  return out;
}

/** Attribute stage (R2, R3, R10): failure modes, ranked changes, cause, blast radius, severity. */
export function analyzeIncident(input: AnalyzeInput) {
  const failures = failureEvidence(input.observations, input.evidence);
  const profile = failureProfile(failures);
  const corrInput = correlationInput(input.observations, input.evidence, isBad);
  const correlation = correlate(corrInput, { maxGroups: 0 });

  const grouped = rawChangeRows(input.evidence);
  for (const [source, list] of Object.entries(input.liveChanges ?? {}) as [
    ChangeSource,
    Fields[],
  ][])
    grouped[source] = [...(grouped[source] ?? []), ...list];
  const history = normalizeChanges(grouped);
  const pods = podStates(input.evidence);

  const failureTimes = [
    ...failures.metrics,
    ...failures.logs,
    ...failures.requests,
  ]
    .map((r) => r.at)
    .filter((t): t is number => t !== undefined);
  const edgeFailures = requestRecords(input.observations)
    .records.filter((r) => r.bad > 0)
    .map((r) => r.timestamp);
  const times = [...failureTimes, ...edgeFailures];
  const onset = times.length ? Math.min(...times) : undefined;

  const ctx: AttributionContext = {
    profile,
    failures,
    changes: history.changes,
    changeGaps: history.gaps,
    searched: history.searched,
    objectService: input.catalog.objects,
    services: new Set(input.catalog.services.keys()),
    onset,
    spans: corrInput.spans,
    orphans: correlation.orphanClientSpans,
    logs: corrInput.logs,
    correlationGaps: correlation.gaps,
    metricGaps: metricGaps(input.evidence, input.slo),
    pods,
    link: input.link,
    config: {
      effectiveGraceSeconds: input.policy.effectiveGraceSeconds,
      minExplainedShare: input.policy.minExplainedShare,
    },
  };
  const candidates = rankCandidates(ctx);
  const attribution = attribute(ctx, candidates);

  const failedRoutes = new Map<string, number>();
  for (const r of includedRecords(
    requestRecords(input.observations).records,
    input.sloPolicy.exclusions,
  )) {
    if (!r.bad) continue;
    const route = str(r.attrs.route ?? r.attrs['http.route']);
    if (route) failedRoutes.set(route, (failedRoutes.get(route) ?? 0) + r.bad);
  }
  const edges = callGraph(input.evidence, corrInput.spans, profile);
  const blast = blastRadius({
    attribution,
    profile,
    slo: input.slo,
    edges,
    services: input.catalog.services,
    journeys: input.policy.journeys,
    pods,
    failedRoutes,
  });
  const sev = severity(input.slo, blast, attribution, input.policy);
  const alerts = alertsOf(input.evidence);

  return {
    stage: 'Attribute' as const,
    onset: timeRecord(onset),
    failureModes: profile,
    changeHistory: {
      searched: history.searched,
      gaps: history.gaps,
      events: history.changes.map((c) => ({
        id: c.id,
        source: c.source,
        object: c.object,
        fields: c.fields,
        author: c.author,
        committer: c.committer,
        merger: c.merger,
        actor: c.actor,
        times: c.times,
        effectiveAt: c.effectiveAt ?? null,
        effectiveBasis: c.effectiveBasis,
        message: c.message ?? null,
      })),
    },
    candidates,
    attribution,
    blastRadius: blast,
    severity: sev,
    alertCorrelation: alerts.length
      ? {
          alerts: alerts.length,
          services: new Set(alerts.map((a) => a.service)).size,
          incidents: groupAlerts(
            alerts,
            edges,
            input.policy.alertWindowSeconds,
          ),
        }
      : null,
    correlation: { stats: correlation.stats, gaps: correlation.gaps },
  };
}

export type IncidentAnalysis = ReturnType<typeof analyzeIncident>;
