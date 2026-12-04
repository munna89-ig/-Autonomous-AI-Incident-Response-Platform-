import type { Json } from '../entities/audit-event.entity.js';
import type { CSpan } from '../correlation/correlate.js';
import { normalizeService, str } from '../correlation/semconv.js';
import type { SloReport } from '../slo/evaluate.js';
import type { Attribution, PodState } from './attribute.js';
import type { FailureProfile } from './failure-modes.js';
import { instant, isObject, rows, timeRecord, windowStart } from './rows.js';

export interface ServiceInfo {
  team: string;
  onEdgePath: boolean;
}

export interface Edge {
  caller: string;
  callee: string;
}

/** Call graph from declared topology, CLIENT spans and caller labels on failures. */
export function callGraph(
  evidence: Json,
  spans: CSpan[],
  profile: FailureProfile,
): Edge[] {
  const ev = isObject(evidence) ? evidence : {};
  const out = new Map<string, Edge>();
  const add = (a?: string, b?: string) => {
    if (a && b && a !== b) out.set(`${a}>${b}`, { caller: a, callee: b });
  };
  for (const r of rows(ev.topology ?? ev.dependencies))
    add(
      normalizeService(r.caller ?? r.source ?? r.from),
      normalizeService(r.callee ?? r.destination ?? r.to),
    );
  for (const s of spans) if (s.kind === 'CLIENT') add(s.service, s.peerService);
  for (const d of profile.destinations)
    for (const c of d.callers) add(c, d.service);
  return [...out.values()];
}

function upstreamOf(service: string, edges: Edge[]) {
  const seen = new Set<string>();
  const queue = [service];
  while (queue.length) {
    const s = queue.shift()!;
    for (const e of edges)
      if (e.callee === s && !seen.has(e.caller) && e.caller !== service) {
        seen.add(e.caller);
        queue.push(e.caller);
      }
  }
  return seen;
}

export interface BlastRadiusInput {
  attribution: Attribution;
  profile: FailureProfile;
  slo: SloReport | null;
  edges: Edge[];
  services: Map<string, ServiceInfo>;
  journeys: Record<string, string>;
  pods: PodState[];
  /** Routes of user-visible (post-exclusion) failed edge requests. */
  failedRoutes: Map<string, number>;
}

/** R10 blast radius: services, routes, journeys, user-visible vs internal error rates. */
export function blastRadius(i: BlastRadiusInput) {
  const cause = i.attribution.cause;
  const origin =
    cause?.kind === 'change'
      ? cause.target
      : cause?.kind === 'upstream-dependency'
        ? cause.service
        : cause?.kind === 'pod-failure'
          ? cause.service
          : i.profile.destinations[0]?.service;
  const affected = new Map<
    string,
    {
      service: string;
      role: string;
      team?: string;
      onEdgePath: boolean;
      failures?: number;
    }
  >();
  const info = (s: string) => i.services.get(s);
  if (origin)
    affected.set(origin, {
      service: origin,
      role: 'origin',
      team: info(origin)?.team,
      onEdgePath: info(origin)?.onEdgePath ?? false,
      failures: i.profile.destinations.find((d) => d.service === origin)
        ?.failures,
    });
  const podScoped = cause?.kind === 'pod-failure';
  if (origin && !podScoped && i.profile.totalFailures > 0)
    for (const s of upstreamOf(origin, i.edges))
      affected.set(s, {
        service: s,
        role: 'caller (victim)',
        team: info(s)?.team,
        onEdgePath: info(s)?.onEdgePath ?? false,
      });
  for (const d of i.profile.destinations)
    if (!affected.has(d.service) && d.service !== 'unknown')
      affected.set(d.service, {
        service: d.service,
        role: 'also failing',
        team: info(d.service)?.team,
        onEdgePath: info(d.service)?.onEdgePath ?? false,
        failures: d.failures,
      });

  const routes = new Map<
    string,
    { route: string; failures: number; latencyBreach: boolean }
  >();
  for (const [route, failures] of i.failedRoutes)
    routes.set(route, { route, failures, latencyBreach: false });
  if (i.slo?.latency.firing)
    for (const route of i.slo.latency.degradedRoutes)
      routes.set(route, {
        route,
        failures: routes.get(route)?.failures ?? 0,
        latencyBreach: true,
      });
  const journeys = [...routes.values()].map((r) => ({
    route: r.route,
    journey: i.journeys[r.route] ?? `unmapped route ${r.route}`,
  }));

  const primary = i.slo?.requestPath ?? i.slo?.metricPath ?? null;
  const unhealthy = i.pods.filter((p) => !p.ready);
  const replicas = podScoped
    ? {
        scope: 'replica',
        pods: unhealthy.map((p) => p.pod),
        of: i.pods.filter((p) => p.service === cause.service).length,
      }
    : null;
  const userVisible =
    [...affected.values()].some((a) => a.onEdgePath) &&
    (primary?.errorRate ?? 0) > 0;
  return {
    origin,
    services: [...affected.values()],
    routes: [...routes.values()],
    journeys,
    replicas,
    userVisible,
    offPathOnly:
      affected.size > 0 && [...affected.values()].every((a) => !a.onEdgePath),
    errorRates: {
      userVisible: primary?.errorRate ?? null,
      raw: primary?.raw.errorRate ?? null,
      internal:
        i.profile.destinations.find((d) => d.service === origin)
          ?.internalErrorRate ?? null,
      shedRate: i.slo?.shedRate ?? null,
      canary: i.slo?.canaryHealth?.errorRate ?? null,
    },
    retryAmplification: i.slo?.retries.loadAmplification ?? null,
    summary: podScoped
      ? `limited to ${replicas?.pods.join(', ')} (${replicas?.pods.length} of ${replicas?.of} replicas)`
      : routes.size
        ? `${affected.size} service(s), ${routes.size} route(s): ${[...routes.keys()].join(', ')}`
        : `${affected.size} service(s); no user-visible route affected`,
  };
}

export type BlastRadius = ReturnType<typeof blastRadius>;

export type SeverityLevel = 'SEV-1' | 'SEV-2' | 'SEV-3' | 'UNATTRIBUTED';

export interface SeverityPolicy {
  sev1Burn: number;
  sev2Burn: number;
}

/**
 * Severity from measured user-visible impact (burn rate, latency SLI, hidden
 * segments, lost edge capacity). Log volume is never an input. When impact
 * cannot be measured the severity is UNATTRIBUTED rather than a guess.
 */
export function severity(
  slo: SloReport | null,
  blast: BlastRadius,
  attribution: Attribution,
  policy: SloPolicyLike & SeverityPolicy,
) {
  const primary = slo?.requestPath ?? slo?.metricPath ?? slo?.counters ?? null;
  const reasons: string[] = [];
  if (!slo || !primary) {
    reasons.push(
      'user-visible impact cannot be measured: no SLI evidence for the incident window',
      'severity is never inferred from log or alert volume',
    );
    return { level: 'UNATTRIBUTED' as SeverityLevel, burnRate: null, reasons };
  }
  const burn = primary.burnRate ?? 0;
  const ladder = primary.ladder;
  const pageTier = ladder.tiers.find(
    (t) => t.action === 'page' && t.multiWindowFiring,
  );
  const sev = (level: SeverityLevel) => ({ level, burnRate: burn, reasons });
  if (burn >= policy.sev1Burn || pageTier) {
    reasons.push(
      `user-visible burn ${burn.toFixed(1)}x over the incident window${pageTier ? `; page tier ${pageTier.longMinutes / 60}h/${pageTier.shortMinutes}m firing` : ''} (SEV-1 at >= ${policy.sev1Burn}x)`,
    );
    return sev('SEV-1');
  }
  if (burn >= policy.sev2Burn) {
    reasons.push(
      `user-visible burn ${burn.toFixed(2)}x exceeds the budget rate (SEV-2 at >= ${policy.sev2Burn}x)`,
    );
    return sev('SEV-2');
  }
  if (slo.latency.firing) {
    reasons.push(
      `latency SLI (p${Math.round(slo.latency.objective * 100)} under ${slo.latency.thresholdMs} ms) is burning while availability is not`,
    );
    return sev('SEV-2');
  }
  const hidden = [
    ...slo.perMerchant.hiddenInAggregate,
    ...(slo.counters?.perMerchant.hiddenInAggregate ?? []),
  ];
  if (hidden.length) {
    reasons.push(`${hidden.join(', ')} failing inside a healthy aggregate`);
    return sev('SEV-2');
  }
  if (
    slo.canaryHealth &&
    slo.canaryHealth.requests > 0 &&
    slo.canaryHealth.errorRate !== null &&
    slo.canaryHealth.errorRate > 0
  ) {
    reasons.push(
      `canary subset degraded (${(slo.canaryHealth.errorRate * 100).toFixed(1)}% error across ${slo.canaryHealth.requests} requests; stable edge burn ${burn.toFixed(2)}x)`,
    );
    return sev('SEV-2');
  }
  const cause = attribution.cause;
  if (
    cause?.kind === 'pod-failure' &&
    blast.services.some((s) => s.onEdgePath)
  ) {
    reasons.push(
      `edge-path capacity lost: ${cause.pods.join(', ')} not ready; no budget burn (${burn.toFixed(2)}x)`,
    );
    return sev('SEV-2');
  }
  reasons.push(
    `user-visible burn ${burn.toFixed(2)}x is within budget${blast.offPathOnly ? '; impact is internal (off edge path)' : ''}`,
  );
  return sev('SEV-3');
}

interface SloPolicyLike {
  objective?: number;
}

export type Severity = ReturnType<typeof severity>;

/* ---------- Alert storm (Scenario O) ---------- */

export interface Alert {
  service: string;
  at: number;
  name?: string;
}

export function alertsOf(evidence: Json): Alert[] {
  const ev = isObject(evidence) ? evidence : {};
  const base = windowStart(evidence);
  return rows(ev.alerts).flatMap((r) => {
    const service = normalizeService(r.service);
    const at = instant(r.fired_at ?? r.timestamp ?? r.startsAt, base);
    return service && at !== undefined
      ? [{ service, at, name: str(r.alertname ?? r.name) }]
      : [];
  });
}

/**
 * Groups alerts that fire within `windowSeconds` into incidents. Inside a
 * group the root is the alerting service that the most other alerting
 * services (transitively) depend on and that has no alerting dependency of
 * its own: one upstream root cause, the rest are symptoms.
 */
export function groupAlerts(
  alerts: Alert[],
  edges: Edge[],
  windowSeconds: number,
) {
  const sorted = [...alerts].sort((a, b) => a.at - b.at);
  const groups: Alert[][] = [];
  for (const a of sorted) {
    const g = groups.at(-1);
    if (g && a.at - g[0].at <= windowSeconds * 1000) g.push(a);
    else groups.push([a]);
  }
  return groups.flatMap((g) => {
    let remaining = new Set(g.map((a) => a.service));
    const incidents = [];
    while (remaining.size) {
      const set = remaining;
      const roots = [...set]
        .filter((s) => !edges.some((e) => e.caller === s && set.has(e.callee)))
        .map((s) => ({
          s,
          covered: [...upstreamOf(s, edges)].filter((x) => set.has(x)),
        }))
        .sort(
          (a, b) =>
            b.covered.length - a.covered.length || a.s.localeCompare(b.s),
        );
      const root = roots[0] ?? { s: [...set][0], covered: [] };
      const first = g.find((a) => a.service === root.s)!;
      incidents.push({
        root: root.s,
        symptoms: root.covered.sort(),
        services: 1 + root.covered.length,
        firstAlert: timeRecord(g[0].at),
        rootAlert: timeRecord(first.at),
        finding: `${1 + root.covered.length} alerting service(s) within ${windowSeconds}s correlate to one upstream root cause: ${root.s}`,
      });
      remaining = new Set(
        [...set].filter((x) => x !== root.s && !root.covered.includes(x)),
      );
    }
    return incidents;
  });
}
