import {
  burnRate,
  ratio,
  round,
  type BurnTier,
  type HistoryAssumption,
  type SliRecord,
} from './policy.js';

const MINUTE = 60_000;

export interface Bucket {
  start: number;
  total: number;
  bad: number;
}

export function minuteBuckets(records: SliRecord[]): Bucket[] {
  const map = new Map<number, Bucket>();
  for (const r of records) {
    const start = Math.floor(r.timestamp / MINUTE) * MINUTE;
    const b = map.get(start) ?? { start, total: 0, bad: 0 };
    b.total += r.total;
    b.bad += r.bad;
    map.set(start, b);
  }
  return [...map.values()].sort((a, b) => a.start - b.start);
}

export interface WindowResult {
  minutes: number;
  total: number;
  bad: number;
  errorRate: number | null;
  burnRate: number | null;
  observedMinutes: number;
  assumedCleanMinutes: number;
}

interface Span {
  first: number;
  end: number;
  perMinute: number;
}

function span(buckets: Bucket[], end?: number): Span | undefined {
  if (!buckets.length) return undefined;
  const first = buckets[0].start;
  const stop = end ?? buckets.at(-1)!.start + MINUTE;
  const minutes = Math.max(1, (stop - first) / MINUTE);
  const total = buckets.reduce((n, b) => (b.start < stop ? n + b.total : n), 0);
  return { first, end: stop, perMinute: total / minutes };
}

export function windowResult(
  buckets: Bucket[],
  s: Span,
  minutes: number,
  objective: number,
  history: HistoryAssumption,
): WindowResult {
  const from = s.end - minutes * MINUTE;
  let total = 0;
  let bad = 0;
  for (const b of buckets) {
    if (b.start < from || b.start >= s.end) continue;
    total += b.total;
    bad += b.bad;
  }
  const missing = Math.min(minutes, Math.max(0, (s.first - from) / MINUTE));
  const assumed = history === 'assume-clean' ? missing : 0;
  total += assumed * s.perMinute;
  const rate = ratio(bad, total);
  return {
    minutes,
    total: round(total, 2)!,
    bad,
    errorRate: round(rate),
    burnRate: round(burnRate(rate, objective), 4),
    observedMinutes: minutes - missing,
    assumedCleanMinutes: assumed,
  };
}

export interface TierDecision extends BurnTier {
  tier: number;
  long: WindowResult;
  short: WindowResult;
  /** Naive single-window decision (short window only), shown for contrast. */
  singleWindowFiring: boolean;
  /** Long AND short window both at or above the threshold. */
  multiWindowFiring: boolean;
  lowTraffic: boolean;
  insufficientHistory: boolean;
  exhaustsBudgetInDays: number;
  action: 'page' | 'ticket';
}

export interface LadderOptions {
  objective: number;
  windowDays: number;
  tiers: BurnTier[];
  history: HistoryAssumption;
  minRequests: number;
  end?: number;
}

export function evaluateLadder(buckets: Bucket[], o: LadderOptions) {
  const s = span(buckets, o.end);
  if (!s)
    return { firing: false, tiers: [] as TierDecision[], assumptions: [] };
  const tiers = o.tiers.map((t, i): TierDecision => {
    const long = windowResult(
      buckets,
      s,
      t.longMinutes,
      o.objective,
      o.history,
    );
    const short = windowResult(
      buckets,
      s,
      t.shortMinutes,
      o.objective,
      o.history,
    );
    const lowTraffic = short.total < o.minRequests;
    const over = (w: WindowResult) =>
      w.burnRate !== null && w.burnRate >= t.threshold;
    const insufficientHistory =
      o.history === 'observed-only' && long.observedMinutes < t.longMinutes;
    return {
      tier: i + 1,
      ...t,
      long,
      short,
      singleWindowFiring: !lowTraffic && over(short),
      multiWindowFiring:
        !lowTraffic && !insufficientHistory && over(long) && over(short),
      lowTraffic,
      insufficientHistory,
      exhaustsBudgetInDays: round(o.windowDays / t.threshold, 2)!,
      action: i < 2 ? 'page' : 'ticket',
    };
  });
  const assumptions: string[] = [];
  const longest = Math.max(...o.tiers.map((t) => t.longMinutes));
  const observed = (s.end - s.first) / MINUTE;
  if (observed < longest)
    assumptions.push(
      o.history === 'assume-clean'
        ? `Only ${observed} min of data; windows reaching before ${new Date(s.first).toISOString()} assume a clean history at the observed rate of ${round(s.perMinute, 2)} requests/min.`
        : `Only ${observed} min of data; long windows without full history are marked insufficientHistory and never fire.`,
    );
  return {
    firing: tiers.some((t) => t.multiWindowFiring),
    tiers,
    assumptions,
  };
}

/** Budget over the SLO period, assuming the observed request rate is steady. */
export function errorBudget(
  buckets: Bucket[],
  objective: number,
  windowDays: number,
) {
  const s = span(buckets);
  if (!s) return null;
  const bad = buckets.reduce((n, b) => n + b.bad, 0);
  const periodRequests = s.perMinute * windowDays * 1440;
  const allowed = (1 - objective) * periodRequests;
  const consumed = allowed > 0 ? bad / allowed : null;
  return {
    windowDays,
    allowedBadRequests: round(allowed, 2),
    consumedBadRequests: bad,
    consumedFraction: round(consumed),
    remainingFraction: round(consumed === null ? null : 1 - consumed),
    assumption: `Period traffic projected at ${round(s.perMinute, 2)} requests/min over ${windowDays} days.`,
  };
}

/** Occurrences counts requests; Timeslices counts good minutes. */
export function budgetingMethods(buckets: Bucket[], objective: number) {
  const total = buckets.reduce((n, b) => n + b.total, 0);
  const bad = buckets.reduce((n, b) => n + b.bad, 0);
  const slices = buckets.filter((b) => b.total > 0);
  const good = slices.filter((b) => b.bad / b.total <= 1 - objective).length;
  return {
    occurrences: {
      good: total - bad,
      total,
      sli: round(total ? 1 - bad / total : null),
    },
    timeslices: {
      sliceMinutes: 1,
      goodSlices: good,
      totalSlices: slices.length,
      sli: round(ratio(good, slices.length)),
    },
  };
}
