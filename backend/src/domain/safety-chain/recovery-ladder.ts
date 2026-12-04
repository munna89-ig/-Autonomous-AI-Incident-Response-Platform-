import type { IncidentAnalysis } from '../attribution/analyze.js';
import type { GitOpsApp } from './facts.js';

export const LADDER = [
  'retry',
  'refresh',
  'circuit-break',
  'fall-back',
  'roll-back',
  'quarantine',
  'escalate',
] as const;
export type LadderLevel = (typeof LADDER)[number];

export type IdempotencyClass = 'idempotent' | 'non-idempotent' | 'irreversible';
export type Reversibility = 'reversible' | 'conditional' | 'irreversible';
export type BlastRadiusClass = 'low' | 'medium' | 'high';
export type ActionMechanism =
  | 'mesh-retry-policy'
  | 'endpoint-refresh'
  | 'mesh-circuit-breaker'
  | 'fallback-route'
  | 'git-revert-pr'
  | 'live-patch'
  | 'flag-rollback'
  | 'pod-quarantine'
  | 'canary-abort'
  | 'load-shed'
  | 'page-owner';

export interface RecoveryAction {
  step: number;
  level: LadderLevel;
  title: string;
  target: string;
  mechanism: ActionMechanism;
  /** Control-plane object the action writes, if any. */
  touches?: string;
  revertOf?: string;
  idempotencyClass: IdempotencyClass;
  reversibility: Reversibility;
  blastRadius: BlastRadiusClass;
  applicable: boolean;
  skipReason?: string;
  recommended: boolean;
  /** An out-of-band variant shown so the plan can say why it is refused. */
  alternative?: boolean;
  idempotencyKey: string;
}

type Draft = Omit<RecoveryAction, 'step' | 'recommended' | 'idempotencyKey'>;

/**
 * Proposes the recovery ladder, least to most invasive. Every rung is listed;
 * rungs that do not fit the evidence are kept with a skip reason, so the plan
 * shows why the platform did not, for example, retry into an overloaded pool.
 * Restarting the service that looks broken is never proposed: in a mesh
 * failure that service is usually the victim.
 */
export function planRecovery(
  incidentId: string,
  a: IncidentAnalysis,
  ctx: {
    apps: GitOpsApp[];
    teams: Record<string, string>;
    levels: readonly string[];
  },
): RecoveryAction[] {
  const cause = a.attribution.cause;
  const dest =
    a.blastRadius.origin ??
    a.failureModes.destinations[0]?.service ??
    'unknown';
  const destProfile = a.failureModes.destinations.find(
    (d) => d.service === dest,
  );
  const caller = destProfile?.callers[0] ?? 'caller';
  const mode = a.failureModes.dominant?.mode;
  const amp = a.blastRadius.retryAmplification ?? 1;
  const edge =
    a.blastRadius.services.find((s) => s.service === dest)?.onEdgePath ?? false;
  const scope: BlastRadiusClass = edge ? 'medium' : 'low';
  const overload =
    mode === 'UO' || mode === 'UT' || cause?.kind === 'upstream-dependency';
  const noFailures = a.failureModes.totalFailures === 0;
  const drafts: Draft[] = [];
  const skip = (
    d: Omit<Draft, 'applicable' | 'skipReason'>,
    reason?: string,
  ): Draft =>
    reason
      ? { ...d, applicable: false, skipReason: reason }
      : { ...d, applicable: true };

  drafts.push(
    skip(
      {
        level: 'retry',
        title: `Retry ${caller} -> ${dest} with exponential backoff and jitter (per-try timeout, retry budget 10%)`,
        target: `${caller}->${dest}`,
        mechanism: 'mesh-retry-policy',
        idempotencyClass: 'idempotent',
        reversibility: 'reversible',
        blastRadius: 'low',
      },
      noFailures
        ? 'no failing requests to retry'
        : overload
          ? `retries add load to an overloaded upstream (${mode ?? 'saturation'}; current amplification ${amp}x)`
          : mode === 'upstream-5xx'
            ? 'deterministic application errors are not fixed by retrying'
            : undefined,
    ),
  );
  drafts.push(
    skip(
      {
        level: 'refresh',
        title: `Refresh ${caller}'s endpoints and connection pool for ${dest}`,
        target: dest,
        mechanism: 'endpoint-refresh',
        idempotencyClass: 'idempotent',
        reversibility: 'reversible',
        blastRadius: 'low',
      },
      mode === 'UH' || mode === 'UC'
        ? undefined
        : 'no stale-endpoint or connection-reset signal (UH/UC)',
    ),
  );
  drafts.push(
    skip(
      {
        level: 'circuit-break',
        title: `Open a circuit breaker at ${caller} for ${dest}: fail fast instead of queueing`,
        target: `${caller}->${dest}`,
        mechanism: 'mesh-circuit-breaker',
        idempotencyClass: 'idempotent',
        reversibility: 'reversible',
        blastRadius: scope,
      },
      overload
        ? undefined
        : 'upstream is not saturated; breaking the circuit would only add errors',
    ),
  );
  drafts.push(
    skip(
      {
        level: 'fall-back',
        title: `Serve ${dest} requests from the degraded fallback path (queue and replay)`,
        target: dest,
        mechanism: 'fallback-route',
        idempotencyClass: 'non-idempotent',
        reversibility: 'conditional',
        blastRadius: scope,
      },
      cause?.kind === 'upstream-dependency'
        ? undefined
        : 'no dependency outage that a fallback would bypass',
    ),
  );

  if (cause?.kind === 'change') {
    const object = cause.change.object;
    const owner = ctx.apps.find((app) => app.objects.includes(object));
    const flag = cause.change.source === 'feature-flag';
    const viaGit =
      cause.change.source === 'git' ||
      cause.change.source === 'gitops' ||
      !!owner;
    drafts.push({
      level: 'roll-back',
      title: flag
        ? `Roll back ${object} to its previous value (${cause.change.fields.join('; ')})`
        : viaGit
          ? `Open a Git revert PR for ${cause.change.id} restoring ${object} (${cause.change.fields.join('; ')}); the GitOps controller applies it`
          : `Re-apply the previous revision of ${object}`,
      target: object,
      touches: object,
      revertOf: cause.change.id,
      mechanism: flag
        ? 'flag-rollback'
        : viaGit
          ? 'git-revert-pr'
          : 'live-patch',
      idempotencyClass: viaGit || flag ? 'idempotent' : 'non-idempotent',
      reversibility: 'reversible',
      blastRadius: scope,
      applicable: true,
    });
    if (owner && !flag)
      drafts.push({
        level: 'roll-back',
        title: `kubectl patch ${object} back to the previous values (out-of-band, bypasses Git)`,
        target: object,
        touches: object,
        revertOf: cause.change.id,
        mechanism: 'live-patch',
        idempotencyClass: 'non-idempotent',
        reversibility: 'conditional',
        blastRadius: 'high',
        applicable: true,
        alternative: true,
      });
  } else {
    drafts.push(
      skip(
        {
          level: 'roll-back',
          title: 'Roll back the attributed change',
          target: dest,
          mechanism: 'git-revert-pr',
          idempotencyClass: 'idempotent',
          reversibility: 'reversible',
          blastRadius: scope,
        },
        a.attribution.status === 'NEEDS_REVIEW'
          ? 'attribution needs review; nothing is rolled back on unconfirmed evidence'
          : 'no configuration change caused this incident',
      ),
    );
  }

  if (cause?.kind === 'pod-failure')
    drafts.push({
      level: 'quarantine',
      title: `Quarantine ${cause.pods.join(', ')}: remove from endpoints and keep for debugging`,
      target: cause.pods.join(','),
      mechanism: 'pod-quarantine',
      idempotencyClass: 'idempotent',
      reversibility: 'reversible',
      blastRadius: 'low',
      applicable: true,
    });
  else
    drafts.push(
      skip(
        {
          level: 'quarantine',
          title: `Quarantine unhealthy ${dest} replicas`,
          target: dest,
          mechanism: 'pod-quarantine',
          idempotencyClass: 'idempotent',
          reversibility: 'reversible',
          blastRadius: 'low',
        },
        'failures are not confined to individual replicas',
      ),
    );

  const team = ctx.teams[dest] ?? 'on-call';
  drafts.push({
    level: 'escalate',
    title: `Escalate to ${team} with the evidence bundle${cause?.kind === 'upstream-dependency' ? ` (dependency ${cause.dependency})` : ''}`,
    target: team,
    mechanism: 'page-owner',
    idempotencyClass: 'idempotent',
    reversibility: 'reversible',
    blastRadius: 'low',
    applicable: true,
  });

  const allowedLevels = new Set(ctx.levels);
  const ordered = drafts
    .filter((d) => allowedLevels.has(d.level))
    .sort((x, y) => LADDER.indexOf(x.level) - LADDER.indexOf(y.level));
  // The cause-removing rung is recommended; mitigations above it stay available.
  const recommendedIndex = (() => {
    const fix = ordered.findIndex(
      (d) =>
        d.applicable &&
        (d.level === 'roll-back' || d.level === 'quarantine') &&
        !d.alternative,
    );
    if (fix >= 0) return fix;
    return ordered.findIndex((d) => d.level === 'escalate');
  })();
  return ordered.map((d, i) => ({
    ...d,
    step: i + 1,
    recommended: i === recommendedIndex,
    idempotencyKey: `${incidentId}:${d.level}:${d.mechanism}:${d.target}`,
  }));
}
