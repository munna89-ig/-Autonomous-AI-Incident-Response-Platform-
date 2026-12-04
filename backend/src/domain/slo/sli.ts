import { exclusionSpecs, firstMatch } from './exclusions.js';
import {
  burnRate,
  ratio,
  round,
  type ExclusionKey,
  type SliRecord,
} from './policy.js';

export interface Tally {
  total: number;
  bad: number;
}

export interface ExclusionReport {
  rule: ExclusionKey;
  label: string;
  enabled: boolean;
  removed: number;
  removedBad: number;
  /** Health of the excluded cohort itself, e.g. canary health or the shed rate. */
  cohortErrorRate: number | null;
  shareOfTraffic: number | null;
  explanation: string;
  /** SLI when only this rule is switched off and the others stay as configured. */
  sliWithoutThisExclusion: number | null;
  errorRateWithoutThisExclusion: number | null;
  burnRateWithoutThisExclusion: number | null;
}

export interface SliResult {
  total: number;
  bad: number;
  good: number;
  sli: number | null;
  errorRate: number | null;
  burnRate: number | null;
  raw: Tally & { errorRate: number | null; burnRate: number | null };
  exclusions: ExclusionReport[];
}

function tallyIncluded(
  records: SliRecord[],
  enabled: Record<ExclusionKey, boolean>,
): Tally {
  const t = { total: 0, bad: 0 };
  for (const r of records) {
    if (firstMatch(r.attrs, enabled)) continue;
    t.total += r.total;
    t.bad += r.bad;
  }
  return t;
}

export function includedRecords(
  records: SliRecord[],
  enabled: Record<ExclusionKey, boolean>,
) {
  return records.filter((r) => !firstMatch(r.attrs, enabled));
}

export function computeSli(
  records: SliRecord[],
  enabled: Record<ExclusionKey, boolean>,
  objective: number,
): SliResult {
  const raw = { total: 0, bad: 0 };
  const removed = new Map<ExclusionKey, Tally>();
  for (const r of records) {
    raw.total += r.total;
    raw.bad += r.bad;
    const spec = firstMatch(r.attrs, enabled);
    if (!spec) continue;
    const t = removed.get(spec.key) ?? { total: 0, bad: 0 };
    t.total += r.total;
    t.bad += r.bad;
    removed.set(spec.key, t);
  }
  const kept = tallyIncluded(records, enabled);
  const errorRate = ratio(kept.bad, kept.total);
  const rawRate = ratio(raw.bad, raw.total);
  const exclusions = exclusionSpecs.map((spec): ExclusionReport => {
    const isOn = enabled[spec.key];
    // A disabled rule still reports the cohort it would remove.
    const cohort = isOn
      ? (removed.get(spec.key) ?? { total: 0, bad: 0 })
      : tallyIncluded(
          records.filter((r) => spec.isSatisfiedBy(r.attrs)),
          enabled,
        );
    const without = isOn
      ? tallyIncluded(records, { ...enabled, [spec.key]: false })
      : kept;
    const rate = ratio(without.bad, without.total);
    return {
      rule: spec.key,
      label: spec.label,
      enabled: isOn,
      removed: isOn ? cohort.total : 0,
      removedBad: isOn ? cohort.bad : 0,
      cohortErrorRate: round(ratio(cohort.bad, cohort.total)),
      shareOfTraffic: round(ratio(cohort.total, raw.total)),
      explanation: isOn
        ? spec.explain(cohort.total)
        : `disabled: would remove ${cohort.total} requests`,
      sliWithoutThisExclusion: round(rate === null ? null : 1 - rate),
      errorRateWithoutThisExclusion: round(rate),
      burnRateWithoutThisExclusion: round(burnRate(rate, objective), 4),
    };
  });
  return {
    total: kept.total,
    bad: kept.bad,
    good: kept.total - kept.bad,
    sli: round(errorRate === null ? null : 1 - errorRate),
    errorRate: round(errorRate),
    burnRate: round(burnRate(errorRate, objective), 4),
    raw: {
      ...raw,
      errorRate: round(rawRate),
      burnRate: round(burnRate(rawRate, objective), 4),
    },
    exclusions,
  };
}
