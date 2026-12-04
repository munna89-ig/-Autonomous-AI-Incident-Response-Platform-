import type { Fields } from '../entities/audit-event.entity.js';
import type { SliRecord } from './policy.js';

/** A cumulative counter sample (Prometheus semantics) for one label set. */
export interface CounterSample {
  timestamp: number;
  labels: Fields;
  total: number;
  bad: number;
}

export interface CounterReset {
  series: string;
  at: string;
  before: number;
  after: number;
}

export interface ScrapeGap {
  series: string;
  from: string;
  to: string;
  missingIntervals: number;
}

function seriesKey(labels: Fields) {
  return JSON.stringify(
    Object.keys(labels)
      .sort()
      .map((k) => [k, labels[k]]),
  );
}

function increase(prev: number, cur: number) {
  // A decrease means the process restarted; the counter began again at zero.
  return cur < prev ? cur : cur - prev;
}

/**
 * Converts cumulative counters into per-interval increases, records resets and
 * scrape gaps, and raises a no-data alert when coverage stops before `end`.
 */
export function counterIncreases(
  samples: CounterSample[],
  options: {
    intervalSeconds: number;
    gapToleranceIntervals: number;
    end?: number;
  },
) {
  const interval = options.intervalSeconds * 1000;
  const tolerance = interval * (1 + options.gapToleranceIntervals);
  const bySeries = new Map<string, CounterSample[]>();
  for (const s of samples) {
    const key = seriesKey(s.labels);
    const list = bySeries.get(key);
    if (list) list.push(s);
    else bySeries.set(key, [s]);
  }
  const records: SliRecord[] = [];
  const resets: CounterReset[] = [];
  const gaps: ScrapeGap[] = [];
  let last = -Infinity;
  for (const [key, list] of bySeries) {
    list.sort((a, b) => a.timestamp - b.timestamp);
    last = Math.max(last, list.at(-1)!.timestamp);
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1];
      const cur = list[i];
      const dt = cur.timestamp - prev.timestamp;
      if (dt > tolerance)
        gaps.push({
          series: key,
          from: new Date(prev.timestamp).toISOString(),
          to: new Date(cur.timestamp).toISOString(),
          missingIntervals: Math.round(dt / interval) - 1,
        });
      if (cur.total < prev.total || cur.bad < prev.bad)
        resets.push({
          series: key,
          at: new Date(cur.timestamp).toISOString(),
          before: prev.total,
          after: cur.total,
        });
      records.push({
        timestamp: prev.timestamp,
        attrs: cur.labels,
        total: increase(prev.total, cur.total),
        bad: increase(prev.bad, cur.bad),
      });
    }
  }
  const end = options.end ?? last;
  const stale = Number.isFinite(last) && end - last > tolerance;
  const noData = samples.length === 0 || stale || gaps.length > 0;
  return {
    records,
    resets,
    gaps,
    series: bySeries.size,
    noDataAlert: noData
      ? {
          firing: true,
          reason:
            samples.length === 0
              ? 'no counter samples'
              : stale
                ? `no samples since ${new Date(last).toISOString()}`
                : `${gaps.length} scrape gap(s) exceed ${options.gapToleranceIntervals} missed interval(s)`,
        }
      : { firing: false, reason: 'all series scraped within tolerance' },
  };
}
