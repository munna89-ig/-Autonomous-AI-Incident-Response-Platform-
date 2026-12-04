import type { Fields, Json } from '../entities/audit-event.entity.js';
import type { ExclusionKey } from './policy.js';

/** Specification pattern: each rule decides membership and explains itself. */
export interface ExclusionSpec {
  readonly key: ExclusionKey;
  readonly label: string;
  isSatisfiedBy(attrs: Fields): boolean;
  explain(removed: number): string;
}

export function flag(value: Json | undefined): boolean {
  return value === true || value === 1 || value === 'true' || value === '1';
}

function numeric(value: Json | undefined): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(+value))
    return +value;
  return undefined;
}

export function statusCode(attrs: Fields): number | undefined {
  return numeric(
    attrs.status_code ??
      attrs.response_code ??
      attrs.http_status ??
      attrs.status ??
      attrs['http.response.status_code'],
  );
}

export function responseFlags(attrs: Fields): string[] {
  const raw = attrs.response_flags ?? attrs.RESPONSE_FLAGS;
  return typeof raw === 'string' && raw !== '-' ? raw.split(',') : [];
}

const GOOD_OUTCOMES = new Set(['success', 'ok', 'good', '2xx']);

/** A request (or series) is bad when its outcome or HTTP status says the user saw a failure. */
export function isBad(attrs: Fields): boolean {
  if (typeof attrs.outcome === 'string')
    return !GOOD_OUTCOMES.has(attrs.outcome.toLowerCase());
  const code = statusCode(attrs);
  return code !== undefined && (code >= 500 || code === 429);
}

export const activeCanary: ExclusionSpec = {
  key: 'activeCanary',
  label: 'active canary route',
  isSatisfiedBy: (a) =>
    flag(a.is_canary) ||
    a.rollout === 'canary' ||
    a.canary === true ||
    a.version === 'canary',
  explain: (n) => `removed ${n} requests: rollout = canary`,
};

export const localRateLimit: ExclusionSpec = {
  key: 'localRateLimit',
  label: 'mesh local rate limiter',
  isSatisfiedBy: (a) =>
    flag(a.mesh_rejected) ||
    responseFlags(a).includes('RL') ||
    (statusCode(a) === 429 && a.mesh_rejected === undefined),
  explain: (n) =>
    `removed ${n} requests: mesh local rate limit (429, response_flags = RL)`,
};

export const retries: ExclusionSpec = {
  key: 'retries',
  label: 'retry attempts',
  isSatisfiedBy: (a) =>
    (numeric(a.attempt_number ?? a.attempt ?? a.retry_attempt) ?? 1) > 1,
  explain: (n) => `removed ${n} requests: attempt_number > 1`,
};

/** Evaluation order: the first matching enabled rule claims a record, so counts never overlap. */
export const exclusionSpecs: readonly ExclusionSpec[] = [
  activeCanary,
  localRateLimit,
  retries,
];

export function firstMatch(
  attrs: Fields,
  enabled: Record<ExclusionKey, boolean>,
): ExclusionSpec | undefined {
  return exclusionSpecs.find((s) => enabled[s.key] && s.isSatisfiedBy(attrs));
}
