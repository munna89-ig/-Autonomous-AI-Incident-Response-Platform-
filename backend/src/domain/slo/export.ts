import type { Json } from '../entities/audit-event.entity.js';
import type { SloPolicy } from './policy.js';

function duration(minutes: number) {
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

/** PromQL label matchers that mirror the enabled exclusion specifications. */
export function exclusionMatchers(policy: SloPolicy) {
  const m = [`destination_service_name="${policy.service}"`];
  if (policy.exclusions.activeCanary) m.push('rollout!="canary"');
  if (policy.exclusions.localRateLimit) m.push('response_flags!="RL"');
  if (policy.exclusions.retries) m.push('attempt_number=~"1|"');
  return m.join(',');
}

function slug(service: string) {
  return service.replace(/[^a-zA-Z0-9]+/g, '_');
}

export function openSlo(policy: SloPolicy): Json {
  const sel = exclusionMatchers(policy);
  return {
    apiVersion: 'openslo/v1',
    kind: 'SLO',
    metadata: {
      name: `${policy.service}-availability`,
      displayName: `${policy.service} user-visible availability`,
    },
    spec: {
      service: policy.service,
      description: `Measured at ${policy.measurementPoint}; excludes ${
        Object.entries(policy.exclusions)
          .filter(([, on]) => on)
          .map(([k]) => k)
          .join(', ') || 'nothing'
      }.`,
      indicator: {
        metadata: { name: `${policy.service}-good-ratio` },
        spec: {
          ratioMetric: {
            counter: true,
            bad: {
              metricSource: {
                type: 'Prometheus',
                spec: {
                  query: `sum(rate(istio_requests_total{${sel},response_code=~"5..|429"}[1m]))`,
                },
              },
            },
            total: {
              metricSource: {
                type: 'Prometheus',
                spec: { query: `sum(rate(istio_requests_total{${sel}}[1m]))` },
              },
            },
          },
        },
      },
      timeWindow: [{ duration: `${policy.windowDays}d`, isRolling: true }],
      budgetingMethod: 'Occurrences',
      objectives: [{ displayName: 'availability', target: policy.objective }],
      alertPolicies: policy.tiers.map(
        (t, i) => `${policy.service}-burn-tier-${i + 1}`,
      ),
    },
  };
}

export function prometheusRules(policy: SloPolicy): Json {
  const sel = exclusionMatchers(policy);
  const name = slug(policy.service);
  const budget = +(1 - policy.objective).toPrecision(6);
  const windows = [
    ...new Set(policy.tiers.flatMap((t) => [t.longMinutes, t.shortMinutes])),
  ].sort((a, b) => a - b);
  const record = (m: number) =>
    `${name}:slo_errors_per_request:ratio_rate${duration(m)}`;
  return {
    groups: [
      {
        name: `${name}-slo-recording`,
        rules: windows.map((m) => ({
          record: record(m),
          expr: `sum(rate(istio_requests_total{${sel},response_code=~"5..|429"}[${duration(m)}])) / sum(rate(istio_requests_total{${sel}}[${duration(m)}]))`,
        })),
      },
      {
        name: `${name}-slo-alerts`,
        rules: [
          ...policy.tiers.map((t, i) => ({
            alert: `${name}_ErrorBudgetBurnTier${i + 1}`,
            expr: `${record(t.longMinutes)} > (${t.threshold} * ${budget}) and ${record(t.shortMinutes)} > (${t.threshold} * ${budget})`,
            labels: {
              severity: i < 2 ? 'page' : 'ticket',
              tier: String(i + 1),
            },
            annotations: {
              summary: `${policy.service} burning budget at >= ${t.threshold}x over ${duration(t.longMinutes)} and ${duration(t.shortMinutes)}`,
            },
          })),
          {
            alert: `${name}_SLINoData`,
            expr: `absent_over_time(istio_requests_total{destination_service_name="${policy.service}"}[${policy.counters.intervalSeconds * (policy.counters.gapToleranceIntervals + 1)}s])`,
            labels: { severity: 'ticket' },
            annotations: {
              summary: `No SLI data scraped for ${policy.service}`,
            },
          },
        ],
      },
    ],
  };
}
