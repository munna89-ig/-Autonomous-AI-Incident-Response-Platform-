import type { Json } from '../entities/audit-event.entity.js';
import type { RequestObservation } from '../entities/observation.entity.js';
import {
  budgetingMethods,
  errorBudget,
  evaluateLadder,
  minuteBuckets,
} from './burn-rate.js';
import { counterIncreases } from './counters.js';
import { counterSamples, metricSeries, requestRecords } from './evidence.js';
import { retries } from './exclusions.js';
import {
  burnRate,
  ratio,
  round,
  type SliRecord,
  type SloPolicy,
} from './policy.js';
import { latencyRecords, routeLatency, segmentSli } from './segments.js';
import { computeSli, includedRecords } from './sli.js';

function serviceOf(r: SliRecord) {
  const a = r.attrs;
  return a.service ?? a.destination_service_name ?? a.destination_workload;
}

/** Keep records measured at the policy's service, or all when none carry one. */
function scope(
  records: SliRecord[],
  service: string,
  notes: string[],
  path: string,
) {
  const matching = records.filter((r) => serviceOf(r) === service);
  if (matching.length || !records.length) return matching;
  const others = [
    ...new Set(records.map(serviceOf).filter((s) => s !== undefined)),
  ];
  if (others.length) {
    // Labelled for other services: never treat internal traffic as the user-visible SLI.
    notes.push(
      `${path}: ${records.length} records are labelled for ${others.map(String).join(', ')}, none measured at ${service}; not used for its SLI.`,
    );
    return [];
  }
  notes.push(
    `${path}: no record is labelled service=${service}; all ${records.length} records are treated as measured at ${service}.`,
  );
  return records;
}

function pageBurn(policy: SloPolicy) {
  return policy.tiers[0]?.threshold ?? 14.4;
}

/** Availability SLI, ladder, budget and budgeting methods for one record set. */
function availability(records: SliRecord[], policy: SloPolicy, end?: number) {
  const sli = computeSli(records, policy.exclusions, policy.objective);
  const buckets = minuteBuckets(includedRecords(records, policy.exclusions));
  const ladder = evaluateLadder(buckets, {
    objective: policy.objective,
    windowDays: policy.windowDays,
    tiers: policy.tiers,
    history: policy.history,
    minRequests: policy.lowTrafficMinRequests,
    end,
  });
  return {
    ...sli,
    ladder,
    errorBudget: errorBudget(buckets, policy.objective, policy.windowDays),
    budgetingMethods: budgetingMethods(buckets, policy.objective),
  };
}

function retryAnalysis(records: SliRecord[], envoy: Record<string, number>) {
  let total = 0;
  let retryAttempts = 0;
  let failedAttempts = 0;
  let failedFirst = 0;
  for (const r of records) {
    total += r.total;
    failedAttempts += r.bad;
    if (retries.isSatisfiedBy(r.attrs)) retryAttempts += r.total;
    else failedFirst += r.bad;
  }
  const fromEnvoy =
    envoy.upstream_rq_total !== undefined &&
    envoy.upstream_rq_retry !== undefined;
  const attempts = fromEnvoy ? envoy.upstream_rq_total : total;
  const retried = fromEnvoy ? envoy.upstream_rq_retry : retryAttempts;
  return {
    source: fromEnvoy
      ? 'envoy upstream_rq_total / upstream_rq_retry'
      : 'derived from attempt_number',
    upstream_rq_total: attempts,
    upstream_rq_retry: retried,
    failedAttempts,
    failedAttemptRate: round(ratio(failedAttempts, total)),
    userVisibleFailures: failedFirst,
    attemptsPerFailedRequest: round(ratio(failedAttempts, failedFirst), 4),
    loadAmplification: round(ratio(attempts, attempts - retried), 4),
  };
}

export interface SloEvaluationInput {
  observations: RequestObservation[];
  evidence: Json;
}

export function evaluateSlo(input: SloEvaluationInput, policy: SloPolicy) {
  const notes: string[] = [];
  const req = requestRecords(input.observations);
  const requests = scope(req.records, policy.service, notes, 'requests');
  const metrics = metricSeries(input.evidence);
  const series = scope(
    metrics.requests,
    policy.service,
    notes,
    'metric_series',
  );
  const counters = counterSamples(input.evidence);

  const requestPath = requests.length ? availability(requests, policy) : null;
  const metricPath = series.length ? availability(series, policy) : null;

  let counterPath = null;
  if (counters.present) {
    const inc = counterIncreases(counters.samples, policy.counters);
    const scoped = scope(inc.records, policy.service, notes, 'counters');
    const end = counters.samples.length
      ? Math.max(...counters.samples.map((s) => s.timestamp))
      : undefined;
    counterPath = {
      series: inc.series,
      rejectedSamples: counters.rejected,
      resets: inc.resets,
      scrapeGaps: inc.gaps,
      noDataAlert: inc.noDataAlert,
      ...availability(scoped, policy, end),
      perMerchant: segmentSli(
        includedRecords(scoped, policy.exclusions),
        policy.segmentField,
        {
          objective: policy.objective,
          minRequests: policy.lowTrafficMinRequests,
          pageBurn: pageBurn(policy),
        },
      ),
    };
  }

  const primary = requestPath ?? metricPath ?? counterPath;
  const gaps: string[] = [];
  if (!requestPath) gaps.push('request observations unavailable');
  if (!metricPath)
    gaps.push(
      metrics.present
        ? 'metric_series present but no request-count series for this service'
        : 'metric series unavailable',
    );
  if (req.rejected.length)
    gaps.push(`${req.rejected.length} observations rejected`);
  if (metrics.rejected) gaps.push(`${metrics.rejected} metric series rejected`);

  const included = includedRecords(requests, policy.exclusions);
  const latency = latencyRecords(included, policy.latency.thresholdMs);
  const latencyPolicy = { ...policy, objective: policy.latency.objective };
  const latencyBuckets = minuteBuckets(latency);
  const latencyLadder = evaluateLadder(latencyBuckets, {
    objective: policy.latency.objective,
    windowDays: policy.windowDays,
    tiers: policy.tiers,
    history: policy.history,
    minRequests: policy.lowTrafficMinRequests,
  });
  const slow = latency.reduce((n, r) => n + r.bad, 0);
  const latencyRate = ratio(slow, latency.length);

  const exclusionsByRule = Object.fromEntries(
    (primary?.exclusions ?? []).map((e) => [e.rule, e]),
  );

  return {
    service: policy.service,
    measurementPoint: policy.measurementPoint,
    userVisible: policy.userVisible,
    objective: policy.objective,
    windowDays: policy.windowDays,
    history: policy.history,
    status: !primary
      ? 'NO_DATA'
      : primary.ladder.firing
        ? 'BURNING'
        : 'WITHIN_POLICY',
    assumptions: [...notes, ...(primary?.ladder.assumptions ?? [])],
    evidenceGaps: gaps,
    requestPath,
    metricPath,
    pathAgreement:
      requestPath && metricPath
        ? {
            requestErrorRate: requestPath.errorRate,
            metricErrorRate: metricPath.errorRate,
            absoluteDelta: round(
              Math.abs(
                (requestPath.errorRate ?? 0) - (metricPath.errorRate ?? 0),
              ),
            ),
          }
        : null,
    counters: counterPath,
    canaryHealth: exclusionsByRule.activeCanary
      ? {
          requests: exclusionsByRule.activeCanary.removed,
          errors: exclusionsByRule.activeCanary.removedBad,
          errorRate: exclusionsByRule.activeCanary.cohortErrorRate,
        }
      : null,
    shedRate: exclusionsByRule.localRateLimit?.shareOfTraffic ?? null,
    retries: retryAnalysis(requests, metrics.envoy),
    envoyCounters: metrics.envoy,
    latency: {
      thresholdMs: policy.latency.thresholdMs,
      objective: policy.latency.objective,
      requests: latency.length,
      slowRequests: slow,
      sli: round(latencyRate === null ? null : 1 - latencyRate),
      burnRate: round(burnRate(latencyRate, latencyPolicy.objective), 4),
      firing: latencyLadder.firing,
      ladder: latencyLadder,
      ...routeLatency(included, {
        thresholdMs: policy.latency.thresholdMs,
        minRequests: policy.lowTrafficMinRequests,
      }),
    },
    perMerchant: segmentSli(included, policy.segmentField, {
      objective: policy.objective,
      minRequests: policy.lowTrafficMinRequests,
      pageBurn: pageBurn(policy),
    }),
  };
}

export type SloReport = ReturnType<typeof evaluateSlo>;
