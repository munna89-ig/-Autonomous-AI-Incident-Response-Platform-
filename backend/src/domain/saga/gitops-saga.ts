import type {
  DomainEvent,
  Fields,
  Json,
} from '../entities/audit-event.entity.js';
import type { ChangeEvent } from '../attribution/change-events.js';
import type {
  FieldRestore,
  RemediationGateway,
  RevertRequest,
} from '../ports/driven/remediation.port.js';
import type { GitOpsApp } from '../safety-chain/facts.js';
import type { RecoveryAction } from '../safety-chain/recovery-ladder.js';

const asJson = <T>(v: T) => JSON.parse(JSON.stringify(v ?? null)) as Json;

/* ---------- Field-level revert ---------- */

export interface FieldConflict {
  path: string;
  /** Value the attributed change set. */
  expected: unknown;
  /** Value written later by someone else. */
  current: unknown;
  by: string;
}

/**
 * A revert is computed per field, not per file: fields that a later write
 * changed again are conflicts left for a human; the rest are restored.
 * Later writes that set the same value (a controller applying the same
 * commit) are not conflicts.
 */
export function fieldLevelRevert(
  cause: ChangeEvent,
  later: readonly ChangeEvent[],
): { restores: FieldRestore[]; conflicts: FieldConflict[] } {
  const restores: FieldRestore[] = [];
  const conflicts: FieldConflict[] = [];
  const after = later
    .filter(
      (c) =>
        c.id !== cause.id &&
        c.object === cause.object &&
        (c.effectiveAt ?? 0) > (cause.effectiveAt ?? 0),
    )
    .sort((a, b) => (a.effectiveAt ?? 0) - (b.effectiveAt ?? 0));
  for (const f of cause.fields) {
    const last = after
      .flatMap((c) =>
        c.fields.filter((x) => x.path === f.path).map((x) => ({ c, x })),
      )
      .at(-1);
    if (last && JSON.stringify(last.x.to) !== JSON.stringify(f.to))
      conflicts.push({
        path: f.path,
        expected: f.to,
        current: last.x.to,
        by: last.c.id,
      });
    else restores.push({ path: f.path, from: f.to, to: f.from });
  }
  return { restores, conflicts };
}

/* ---------- Silent regression prediction ---------- */

export interface RegressionPrediction {
  at: number;
  controller: string;
  reason: string;
}

/**
 * A pull-based controller with a long reconcile interval (Flux, 10 min)
 * re-applies whatever its source says on the next reconciliation, often
 * silently. Verification must hold past that point.
 */
export function predictRegression(
  app: GitOpsApp | undefined,
  syncedAt: number,
  liveWritesAfterCause: readonly ChangeEvent[],
): RegressionPrediction | null {
  if (!app) return null;
  const interval =
    app.reconcileSeconds ?? (app.controller === 'flux' ? 600 : 180);
  const outOfBand = liveWritesAfterCause.filter(
    (c) => c.source === 'k8s-audit' && c.actor?.kind === 'human',
  );
  if (interval < 300 && !outOfBand.length) return null;
  return {
    at: syncedAt + interval * 1000,
    controller: app.controller,
    reason: outOfBand.length
      ? `${app.controller} will overwrite live edits (${outOfBand.map((c) => c.id).join(', ')}) at its next reconciliation in ${Math.round(interval / 60)} min`
      : `${app.controller} reconciles every ${Math.round(interval / 60)} min; a drifted source would silently regress the fix then, so verification holds past ${new Date(syncedAt + interval * 1000).toISOString()}`,
  };
}

/* ---------- Saga ---------- */

export type SagaOutcome = 'synced' | 'applied' | 'failed';

export interface SagaResult {
  outcome: SagaOutcome;
  events: DomainEvent[];
  failure?: { step: string; reason: string };
  effect: Fields;
  prediction: RegressionPrediction | null;
  conflicts: FieldConflict[];
}

interface Completed {
  name: string;
  undo: () => Promise<Fields>;
}

const step = (
  name: string,
  status: 'completed' | 'failed',
  detail: Fields,
): DomainEvent => ({
  type: 'saga.step',
  payload: { name, status, ...detail },
});

/** Runs reverse compensations for every completed step, newest first. */
async function compensate(done: Completed[], events: DomainEvent[]) {
  for (const s of [...done].reverse()) {
    try {
      const detail = await s.undo();
      events.push({
        type: 'saga.compensated',
        payload: { step: s.name, ok: true, detail: asJson(detail) },
      });
    } catch (err) {
      events.push({
        type: 'saga.compensated',
        payload: {
          step: s.name,
          ok: false,
          detail: err instanceof Error ? err.message : 'compensation failed',
        },
      });
    }
  }
}

export interface SagaInput {
  incidentId: string;
  action: RecoveryAction;
  cause: ChangeEvent | undefined;
  changes: readonly ChangeEvent[];
  app: GitOpsApp | undefined;
  approvedBy: string | null;
  evidence: string[];
  at: number;
  previousRevision: string | null;
  simulation: Fields;
}

/**
 * GitOps-native remediation (R11): open a revert PR with evidence, wait for
 * human approval and CI, confirm the controller synced it, then hand over to
 * verification. A failure runs the compensations of the completed steps in
 * reverse (close the PR, re-apply the previous revision, re-enable auto-sync).
 * Mitigations that are not Git changes run as one step with an undo.
 */
export async function runSaga(
  input: SagaInput,
  gw: RemediationGateway,
): Promise<SagaResult> {
  const events: DomainEvent[] = [];
  const done: Completed[] = [];
  const a = input.action;
  const fail = async (name: string, reason: string, detail: Fields = {}) => {
    events.push(step(name, 'failed', { reason, ...detail }));
    await compensate(done, events);
    return { outcome: 'failed' as const, failure: { step: name, reason } };
  };

  if (a.mechanism !== 'git-revert-pr') {
    const m = {
      idempotencyKey: a.idempotencyKey,
      incidentId: input.incidentId,
      mechanism: a.mechanism,
      target: a.target,
      at: input.at,
      simulation: input.simulation,
    };
    const r = await gw.apply(m);
    if (!r.applied) {
      const f = await fail('apply', r.detail);
      return { ...f, events, effect: {}, prediction: null, conflicts: [] };
    }
    events.push(
      step('apply', 'completed', {
        mechanism: a.mechanism,
        target: a.target,
        detail: r.detail,
      }),
    );
    return {
      outcome: 'applied',
      events,
      effect: { mechanism: a.mechanism, target: a.target, at: r.at },
      prediction: null,
      conflicts: [],
    };
  }

  if (!input.cause)
    return {
      outcome: 'failed',
      events: [
        step('open-revert-pr', 'failed', {
          reason: 'no attributed change to revert',
        }),
      ],
      failure: {
        step: 'open-revert-pr',
        reason: 'no attributed change to revert',
      },
      effect: {},
      prediction: null,
      conflicts: [],
    };
  const { restores, conflicts } = fieldLevelRevert(input.cause, input.changes);
  if (!restores.length) {
    const f = await fail(
      'open-revert-pr',
      'every field was changed again after the cause; a revert would overwrite later work',
      { conflicts: asJson(conflicts) },
    );
    return { ...f, events, effect: {}, prediction: null, conflicts };
  }
  const req: RevertRequest = {
    idempotencyKey: a.idempotencyKey,
    incidentId: input.incidentId,
    object: input.cause.object,
    revertOf: input.cause.id,
    restores,
    evidence: input.evidence,
    at: input.at,
    simulation: input.simulation,
  };

  const pr = await gw.openRevertPr(req);
  events.push(
    step('open-revert-pr', 'completed', {
      pr: pr.pr,
      url: pr.url,
      branch: pr.branch,
      restores: asJson(restores),
      conflicts: asJson(conflicts),
    }),
  );
  done.push({ name: 'open-revert-pr', undo: () => gw.closePr(pr.pr, req) });

  const check = await gw.checkPr(pr.pr, req);
  const approver = check.approvedBy ?? input.approvedBy;
  if (check.ci !== 'passed') {
    const f = await fail(
      'ci-and-approval',
      `CI ${check.ci}: ${check.checks.join(', ')}`,
    );
    return { ...f, events, effect: { pr: pr.pr }, prediction: null, conflicts };
  }
  if (!approver) {
    const f = await fail(
      'ci-and-approval',
      'no human approval recorded for the PR',
    );
    return { ...f, events, effect: { pr: pr.pr }, prediction: null, conflicts };
  }
  events.push(
    step('ci-and-approval', 'completed', {
      ci: check.ci,
      checks: check.checks,
      approvedBy: approver,
    }),
  );

  // Hold the controller while the revert merges so a half-merged state is
  // never reconciled; re-enabled after the sync (or by compensation).
  const app = input.app;
  if (app?.autoSync) {
    await gw.setAutoSync(app.name, false, `${a.idempotencyKey}:suspend`);
    events.push(
      step('suspend-auto-sync', 'completed', {
        app: app.name,
        controller: app.controller,
      }),
    );
    done.push({
      name: 'suspend-auto-sync',
      undo: () => gw.setAutoSync(app.name, true, `${a.idempotencyKey}:resume`),
    });
  }
  const sync = await gw.mergeAndSync(pr.pr, req);
  if (sync.synced && input.previousRevision)
    done.push({
      name: 'merge-and-sync',
      undo: () => gw.reapplyRevision(req.object, input.previousRevision!, req),
    });
  if (!sync.synced) {
    const f = await fail('merge-and-sync', sync.detail, {
      revision: sync.revision,
    });
    return { ...f, events, effect: { pr: pr.pr }, prediction: null, conflicts };
  }
  events.push(
    step('merge-and-sync', 'completed', {
      revision: sync.revision,
      controller: sync.controller,
      syncedAt: new Date(sync.syncedAt).toISOString(),
      detail: sync.detail,
    }),
  );
  if (app?.autoSync) {
    await gw.setAutoSync(app.name, true, `${a.idempotencyKey}:resume`);
    events.push(step('resume-auto-sync', 'completed', { app: app.name }));
  }
  const prediction = predictRegression(
    input.app,
    sync.syncedAt,
    input.changes.filter(
      (c) =>
        c.object === req.object &&
        (c.effectiveAt ?? 0) > (input.cause!.effectiveAt ?? 0),
    ),
  );
  if (prediction)
    events.push({
      type: 'regression.predicted',
      payload: {
        at: new Date(prediction.at).toISOString(),
        controller: prediction.controller,
        reason: prediction.reason,
      },
    });
  return {
    outcome: 'synced',
    events,
    effect: {
      pr: pr.pr,
      url: pr.url,
      revision: sync.revision,
      previousRevision: input.previousRevision,
      syncedAt: sync.syncedAt,
      object: req.object,
      restores: asJson(restores),
    },
    prediction,
    conflicts,
  };
}

/** Compensations to run after a failed verification (H): undo the applied effect. */
export async function rollbackEffect(
  input: {
    action: RecoveryAction;
    effect: Fields;
    incidentId: string;
    simulation: Fields;
    at: number;
  },
  gw: RemediationGateway,
): Promise<DomainEvent[]> {
  const events: DomainEvent[] = [];
  const done: Completed[] = [];
  const e = input.effect;
  if (
    input.action.mechanism === 'git-revert-pr' &&
    typeof e.previousRevision === 'string' &&
    typeof e.object === 'string'
  ) {
    const req: RevertRequest = {
      idempotencyKey: `${input.action.idempotencyKey}:compensate`,
      incidentId: input.incidentId,
      object: e.object,
      revertOf: JSON.stringify(e.revision ?? null),
      restores: [],
      evidence: [],
      at: input.at,
      simulation: input.simulation,
    };
    done.push({
      name: 'merge-and-sync',
      undo: () =>
        gw.reapplyRevision(req.object, e.previousRevision as string, req),
    });
  } else if (input.action.mechanism !== 'git-revert-pr')
    done.push({
      name: 'apply',
      undo: () =>
        gw.undo({
          idempotencyKey: input.action.idempotencyKey,
          incidentId: input.incidentId,
          mechanism: input.action.mechanism,
          target: input.action.target,
          at: input.at,
          simulation: input.simulation,
        }),
    });
  await compensate(done, events);
  return events;
}
