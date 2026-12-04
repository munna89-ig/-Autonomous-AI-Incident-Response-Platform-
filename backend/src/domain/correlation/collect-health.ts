import type {
  DomainEvent,
  Fields,
  Json,
} from '../entities/audit-event.entity.js';

export const text = (v: Json | undefined) => (typeof v === 'string' ? v : '');

/**
 * Collect-stage resilience. Source health is event sourced: only transitions
 * (down / up) are stored, and every view is a projection of those events.
 */

export const TELEMETRY_SOURCES = [
  'prometheus',
  'collector',
  'loki',
  'tempo',
] as const;
export type TelemetrySource = (typeof TELEMETRY_SOURCES)[number];

export interface ProbeResult {
  source: string;
  ok: boolean;
  detail?: string;
}

export type CollectMode = 'normal' | 'degraded' | 'read-only';

export interface Outage {
  source: string;
  start: string;
  end: string | null;
  durationSeconds: number | null;
  reason: string;
}

export interface HealthProjection {
  mode: CollectMode;
  labels: string[];
  down: string[];
  outages: Outage[];
}

/** Consecutive-failure debounce held by the prober between probes. */
export class SourceHealthTracker {
  private failures = new Map<string, number>();
  constructor(
    private down: Set<string>,
    private readonly failuresToOpen = 2,
  ) {}

  /** Returns the transition events to persist for this probe round. */
  observe(results: ProbeResult[], at: Date): DomainEvent[] {
    const events: DomainEvent[] = [];
    for (const r of results) {
      if (r.ok) {
        this.failures.set(r.source, 0);
        if (this.down.delete(r.source))
          events.push({
            type: 'telemetry.source.up',
            payload: { source: r.source, at: at.toISOString() },
          });
        continue;
      }
      const n = (this.failures.get(r.source) ?? 0) + 1;
      this.failures.set(r.source, n);
      if (n >= this.failuresToOpen && !this.down.has(r.source)) {
        this.down.add(r.source);
        events.push({
          type: 'telemetry.source.down',
          payload: {
            source: r.source,
            at: at.toISOString(),
            reason: r.detail ?? 'probe failed',
          },
        });
      }
    }
    return events;
  }
}

export function modeFor(down: Iterable<string>): {
  mode: CollectMode;
  labels: string[];
} {
  const set = new Set(down);
  const labels: string[] = [];
  if (set.has('collector'))
    labels.push(
      'DEGRADED: OTel Collector unavailable; new telemetry is buffered at the source and not yet ingested',
    );
  if (set.has('prometheus'))
    labels.push(
      'DEGRADED: primary Prometheus unavailable; metrics served from the collector export',
    );
  if (set.has('loki')) labels.push('DEGRADED: logs unavailable');
  if (set.has('tempo')) labels.push('DEGRADED: traces unavailable');
  if (set.has('prometheus') && set.has('collector')) {
    labels.unshift(
      'READ-ONLY: both metric paths unavailable; serving stored evidence only',
    );
    return { mode: 'read-only', labels };
  }
  return { mode: set.size ? 'degraded' : 'normal', labels };
}

export function projectHealth(
  events: { type: string; payload: Fields }[],
  now: Date,
): HealthProjection {
  const open = new Map<string, Outage>();
  const outages: Outage[] = [];
  for (const e of events) {
    const source = text(e.payload.source);
    const at = text(e.payload.at);
    if (e.type === 'telemetry.source.down' && !open.has(source)) {
      const o: Outage = {
        source,
        start: at,
        end: null,
        durationSeconds: null,
        reason: text(e.payload.reason),
      };
      open.set(source, o);
      outages.push(o);
    } else if (e.type === 'telemetry.source.up') {
      const o = open.get(source);
      if (!o) continue;
      o.end = at;
      o.durationSeconds = Math.round(
        (Date.parse(at) - Date.parse(o.start)) / 1000,
      );
      open.delete(source);
    }
  }
  for (const o of open.values())
    o.durationSeconds = Math.round(
      (now.getTime() - Date.parse(o.start)) / 1000,
    );
  return { ...modeFor(open.keys()), down: [...open.keys()], outages };
}

/** Labels any evidence window that overlaps an outage. */
export function outageLabels(
  outages: Outage[],
  window: { start: string; end: string },
) {
  const s = Date.parse(window.start);
  const e = Date.parse(window.end);
  return outages
    .filter(
      (o) =>
        Date.parse(o.start) < e && (o.end === null || Date.parse(o.end) > s),
    )
    .map(
      (o) =>
        `${o.source} outage ${o.start} .. ${o.end ?? 'ongoing'} overlaps this window`,
    );
}

/**
 * Per-series high-water mark. When a source recovers and re-delivers its
 * buffered samples (or a range query overlaps an earlier poll) the replayed
 * samples are counted as duplicates instead of being added a second time.
 */
export class IngestLedger {
  private watermark = new Map<string, number>();
  readonly totals = { accepted: 0, duplicates: 0 };

  accept<T extends { series: string; timestamp: number }>(batch: T[]) {
    const accepted: T[] = [];
    let duplicates = 0;
    for (const s of [...batch].sort((a, b) => a.timestamp - b.timestamp)) {
      const mark = this.watermark.get(s.series) ?? -Infinity;
      if (s.timestamp <= mark) {
        duplicates++;
        continue;
      }
      this.watermark.set(s.series, s.timestamp);
      accepted.push(s);
    }
    this.totals.accepted += accepted.length;
    this.totals.duplicates += duplicates;
    return { accepted, duplicates };
  }
}
