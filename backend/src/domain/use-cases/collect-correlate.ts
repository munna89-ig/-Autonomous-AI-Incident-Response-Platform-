import type { Clock } from '../ports/driven/clock.port.js';
import type { AuditStore } from '../ports/driven/audit-store.port.js';
import type { LogQuery } from '../ports/driven/log-query.port.js';
import type { MetricsQuery } from '../ports/driven/metrics-query.port.js';
import type { TraceQuery } from '../ports/driven/trace-query.port.js';
import type { TelemetryProbe } from '../ports/driven/telemetry-probe.port.js';
import type {
  EvidenceResult,
  TimeWindow,
} from '../entities/observation.entity.js';
import {
  outageLabels,
  projectHealth,
  text,
  type SourceHealthTracker,
} from '../correlation/collect-health.js';
import { correlate, correlationInput } from '../correlation/correlate.js';
import { isBad } from '../slo/exclusions.js';
import { loadStoredFixture } from './slo-evaluation.js';

export const HEALTH_STREAM = 'telemetry/health';

/* ---------- Correlate a stored fixture stream ---------- */

export async function correlateStream(store: AuditStore, stream: string) {
  const { observations, evidence } = await loadStoredFixture(store, stream);
  const { renamed, ...input } = correlationInput(observations, evidence, isBad);
  const report = correlate(input);
  return {
    stream,
    ...report,
    semconv: {
      normalizedAttributes: renamed,
      note: renamed.length
        ? 'Legacy OTel attribute names were translated at the boundary'
        : 'All attributes already used current semantic conventions',
    },
  };
}

/* ---------- Telemetry health (event sourced) ---------- */

export async function healthStatus(store: AuditStore, clock: Clock) {
  const events = await store.read(HEALTH_STREAM);
  return {
    ...projectHealth(events, clock.now()),
    lastTransition: events.at(-1)?.recordedAt ?? null,
    transitions: events.length,
  };
}

export async function recordProbe(
  store: AuditStore,
  probe: TelemetryProbe,
  tracker: SourceHealthTracker,
  clock: Clock,
) {
  const results = await probe.probe();
  const events = tracker.observe(results, clock.now());
  if (events.length) {
    const version = (await store.read(HEALTH_STREAM)).length;
    const key = events
      .map((e) => `${e.type}:${text(e.payload.source)}:${text(e.payload.at)}`)
      .join('|');
    await store.append({
      stream: HEALTH_STREAM,
      expectedVersion: version,
      key,
      fingerprint: key,
      events,
      messages: events,
      result: { transitions: events.length },
    });
  }
  return { results, transitions: events };
}

/* ---------- Collect live evidence through the ports ---------- */

export interface CollectRequest {
  service: string;
  window: TimeWindow;
  metric?: string;
  traceId?: string;
  traceql?: string;
}

async function settle(source: string, run: () => Promise<EvidenceResult>) {
  try {
    return await run();
  } catch (err) {
    // Evidence unavailable is a recorded finding, never a crash of the stage.
    return {
      records: [],
      gaps: [
        `${source} unavailable: ${err instanceof Error ? err.message : 'query failed'}`,
      ],
    } satisfies EvidenceResult;
  }
}

export async function collectEvidence(
  ports: { metrics: MetricsQuery; logs: LogQuery; traces: TraceQuery },
  store: AuditStore,
  clock: Clock,
  req: CollectRequest,
) {
  const traceql =
    req.traceql ??
    `{ resource.service.name = "${req.service}" && status = error }`;
  const [metrics, logs, traceSearch, trace, health] = await Promise.all([
    settle('metrics', () =>
      ports.metrics.queryMetrics(
        req.metric ?? 'istio_requests_total',
        { destination_service_name: req.service },
        req.window,
      ),
    ),
    settle('logs', () => ports.logs.queryLogs(req.service, req.window)),
    settle('traces', () => ports.traces.searchTraces(traceql, req.window)),
    req.traceId
      ? settle('traces', () => ports.traces.getTrace(req.traceId!))
      : Promise.resolve(null),
    healthStatus(store, clock),
  ]);
  const labels = [
    ...health.labels,
    ...outageLabels(health.outages, req.window),
  ];
  return {
    service: req.service,
    window: req.window,
    mode: health.mode,
    labels,
    metrics,
    logs,
    traces: { search: traceSearch, trace },
    gaps: [
      ...metrics.gaps,
      ...logs.gaps,
      ...traceSearch.gaps,
      ...(trace?.gaps ?? []),
    ],
  };
}
