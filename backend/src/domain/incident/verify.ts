import type { Fields, Json } from '../entities/audit-event.entity.js';
import type { ChangeEvent } from '../attribution/change-events.js';
import type { SloReport } from '../slo/evaluate.js';

export interface VerificationPolicy {
  /** Minutes the symptom must stay inside the objective. */
  holdMinutes: number;
  /** Load amplification at or above this with failures persisting is a retry storm. */
  retryStormAmplification: number;
  /** User-visible error rate treated as a full outage. */
  outageErrorRate: number;
}

export interface Check {
  value: boolean;
  reason: string;
}

export interface RecoveryAssessment {
  causeRemoved: Check;
  symptomResolved: Check & {
    errorRate: number | null;
    burnRate: number | null;
    goodMinutes: number;
    observedMinutes: number;
  };
  hold: {
    requiredMinutes: number;
    observedMinutes: number;
    until: string | null;
    satisfied: boolean;
    reason: string;
  };
  retryStorm: {
    detected: boolean;
    loadAmplification: number | null;
    reason: string;
  };
  outage: boolean;
  verdict: 'verified' | 'pending-hold' | 'metastable' | 'failed';
}

type Path = NonNullable<SloReport['requestPath']>;

/**
 * R12: cause removal and symptom resolution are judged separately. The
 * symptom is measured by the SLO evaluator (R8) on telemetry taken after the
 * action, and must stay within the objective for every minute of the hold.
 */
export function assessRecovery(o: {
  report: SloReport;
  window: { start: number; end: number };
  postChanges: readonly ChangeEvent[];
  cause: ChangeEvent | undefined;
  causeKind: string | undefined;
  /** Effects applied so far, oldest first. */
  effects: { mechanism: string; outcome: string; effect: Fields }[];
  /** cause_removed already established by an earlier check. */
  causeRemovedBefore: boolean;
  predictionAt: number | null;
  policy: VerificationPolicy;
}): RecoveryAssessment {
  const path = (o.report.requestPath ?? o.report.metricPath) as Path | null;
  const errorRate = path?.errorRate ?? null;
  const burnRate =
    (path as { burnRate?: number | null } | null)?.burnRate ?? null;
  const slices = path?.budgetingMethods?.timeslices;
  const goodMinutes = slices?.goodSlices ?? 0;
  const observedMinutes = slices?.totalSlices ?? 0;

  /* cause_removed */
  let causeRemoved: Check;
  const revert = o.effects.find(
    (e) => e.mechanism === 'git-revert-pr' && e.outcome === 'synced',
  );
  const quarantine = o.effects.find(
    (e) => e.mechanism === 'pod-quarantine' && e.outcome === 'applied',
  );
  const flag = o.effects.find(
    (e) => e.mechanism === 'flag-rollback' && e.outcome === 'applied',
  );
  const patch = o.effects.find(
    (e) => e.mechanism === 'live-patch' && e.outcome === 'applied',
  );
  if (o.cause && (revert || flag || patch)) {
    const bad = new Set(
      o.cause.fields.map((f) => `${f.path}=${JSON.stringify(f.to)}`),
    );
    const regressed = o.postChanges.find(
      (c) =>
        c.object === o.cause!.object &&
        c.fields.some((f) => bad.has(`${f.path}=${JSON.stringify(f.to)}`)),
    );
    causeRemoved = regressed
      ? {
          value: false,
          reason: `${o.cause.object} regressed: ${regressed.id} (${regressed.actor?.name ?? regressed.source}) re-applied the attributed values after the fix`,
        }
      : {
          value: true,
          reason: `${o.cause.object} restored (${o.cause.fields.map((f) => `${f.path} ${JSON.stringify(f.to)} -> ${JSON.stringify(f.from)}`).join('; ')}); no later write re-applied the attributed values`,
        };
  } else if (quarantine && o.causeKind === 'pod-failure')
    causeRemoved = {
      value: true,
      reason: `pod ${JSON.stringify(quarantine.effect.target ?? '').replace(/"/g, '')} removed from endpoints`,
    };
  else if (o.causeRemovedBefore)
    causeRemoved = {
      value: true,
      reason:
        'established by the earlier check; the latest step is a mitigation',
    };
  else
    causeRemoved = {
      value: false,
      reason:
        o.causeKind === 'upstream-dependency'
          ? 'the dependency is outside the platform; mitigation only'
          : 'no applied action removes the attributed cause',
    };

  /* symptom_resolved over the hold */
  const holdUntil = Math.max(
    o.window.start + o.policy.holdMinutes * 60_000,
    o.predictionAt ?? 0,
  );
  const holdSatisfied =
    o.window.end >= holdUntil && observedMinutes >= o.policy.holdMinutes;
  const allGood = observedMinutes > 0 && goodMinutes === observedMinutes;
  const symptomResolved = {
    value: allGood && (burnRate === null || burnRate <= 1),
    reason: !path
      ? 'no SLI measurement in the verification telemetry'
      : allGood
        ? `${goodMinutes}/${observedMinutes} minutes within the objective (error rate ${errorRate}, burn ${burnRate}x)`
        : `${observedMinutes - goodMinutes}/${observedMinutes} minutes outside the objective (error rate ${errorRate}, burn ${burnRate}x)`,
    errorRate,
    burnRate,
    goodMinutes,
    observedMinutes,
  };
  const hold = {
    requiredMinutes: Math.round((holdUntil - o.window.start) / 60_000),
    observedMinutes,
    until: new Date(holdUntil).toISOString(),
    satisfied: holdSatisfied,
    reason: holdSatisfied
      ? `held ${observedMinutes} min${o.predictionAt ? ', past the predicted reconciliation' : ''}`
      : `telemetry ends ${new Date(o.window.end).toISOString()}; the hold runs until ${new Date(holdUntil).toISOString()}${o.predictionAt ? ' (past the predicted reconciliation)' : ''}`,
  };

  const amp = o.report.retries?.loadAmplification ?? null;
  const storm =
    !symptomResolved.value &&
    amp !== null &&
    amp >= o.policy.retryStormAmplification;
  const retryStorm = {
    detected: storm,
    loadAmplification: amp,
    reason: storm
      ? `retries sustain the overload after the trigger was removed: load amplification ${amp}x (>= ${o.policy.retryStormAmplification}x)`
      : `load amplification ${amp ?? 'unknown'}x`,
  };
  const outage = errorRate !== null && errorRate >= o.policy.outageErrorRate;

  const verdict: RecoveryAssessment['verdict'] =
    outage || !causeRemoved.value
      ? 'failed'
      : !symptomResolved.value
        ? storm
          ? 'metastable'
          : 'failed'
        : holdSatisfied
          ? 'verified'
          : 'pending-hold';
  return { causeRemoved, symptomResolved, hold, retryStorm, outage, verdict };
}

/** Total error budget consumed: incident window plus the verification window. */
export function budgetConsumed(
  incident: SloReport,
  post: SloReport | null,
): Fields {
  const a = (incident.requestPath ?? incident.metricPath)?.errorBudget ?? null;
  const b = post
    ? ((post.requestPath ?? post.metricPath)?.errorBudget ?? null)
    : null;
  if (!a)
    return {
      consumedFraction: null,
      note: 'no SLI measurement for the incident window',
    };
  const bad = a.consumedBadRequests + (b?.consumedBadRequests ?? 0);
  const allowed = a.allowedBadRequests ?? 0;
  return {
    windowDays: a.windowDays,
    allowedBadRequests: allowed,
    incidentBadRequests: a.consumedBadRequests,
    verificationBadRequests: b?.consumedBadRequests ?? 0,
    consumedBadRequests: bad,
    consumedFraction:
      allowed > 0 ? Math.round((bad / allowed) * 1e6) / 1e6 : null,
    assumption: a.assumption as Json,
  };
}
