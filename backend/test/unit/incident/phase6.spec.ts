import { describe, expect, it } from 'vitest';
import { CommandError } from '../../../src/domain/incident/commands.js';
import {
  fieldLevelRevert,
  predictRegression,
} from '../../../src/domain/saga/gitops-saga.js';
import type { ChangeEvent } from '../../../src/domain/attribution/change-events.js';
import { scenarioA } from '../../support/phase4-scenarios.js';
import {
  harness6,
  healthyAfter,
  longHealthyAfter,
  outageAfter,
  regressedAfter,
  scenarioFlux,
  scenarioH,
  scenarioM,
  stormAfter,
} from '../../support/phase6-scenarios.js';

async function rejects(p: Promise<unknown>, status: number, error: string) {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(CommandError);
  expect({
    status: (err as CommandError).status,
    error: (err as CommandError).error,
  }).toEqual({ status, error });
  return err as CommandError;
}

const change = (
  id: string,
  at: number,
  fields: [string, unknown, unknown][],
  extra: Partial<ChangeEvent> = {},
): ChangeEvent => ({
  id,
  ref: id,
  source: 'git',
  object: 'DestinationRule/ledger-service',
  kind: 'DestinationRule',
  name: 'ledger-service',
  fields: fields.map(([path, from, to]) => ({
    path,
    from,
    to,
  })) as ChangeEvent['fields'],
  times: {},
  effectiveAt: at,
  effectiveBasis: 'test',
  ...extra,
});

describe('field-level revert and regression prediction', () => {
  const cause = change('c1', 1000, [
    ['tcp.maxConnections', 200, 20],
    ['http.http1MaxPendingRequests', 1024, 32],
  ]);
  it('restores untouched fields and reports fields changed again as conflicts', () => {
    const later = [
      change('c2', 2000, [['http.http1MaxPendingRequests', 32, 64]]),
      change('sync', 1500, [['tcp.maxConnections', 200, 20]], {
        source: 'gitops',
      }),
    ];
    const r = fieldLevelRevert(cause, later);
    expect(r.restores).toEqual([
      { path: 'tcp.maxConnections', from: 20, to: 200 },
    ]);
    expect(r.conflicts).toEqual([
      {
        path: 'http.http1MaxPendingRequests',
        expected: 32,
        current: 64,
        by: 'c2',
      },
    ]);
  });
  it('predicts a Flux-style silent regression at the next reconciliation', () => {
    const app = {
      name: 'mesh',
      controller: 'flux',
      selfHeal: false,
      autoSync: true,
      reconcileSeconds: 600,
      objects: [cause.object],
    };
    expect(predictRegression(app, 0, [])?.at).toBe(600_000);
    expect(
      predictRegression(
        { ...app, controller: 'argocd', reconcileSeconds: 30 },
        0,
        [],
      ),
    ).toBeNull();
  });
});

describe('Phase 6: execute -> verify -> close (Scenario A)', () => {
  it('duplicate action submission: one effect, two audit records, original 200 outcome', async () => {
    const h = harness6();
    const id = await h.approved(scenarioA());
    expect((await h.read(id)).status).toBe('EXECUTING');

    const first = await h.execute(id, { key: 'exec-1' });
    expect(first.result).toMatchObject({
      outcome: 'synced',
      status: 'VERIFYING',
      mechanism: 'git-revert-pr',
    });
    const again = await h.execute(id, { key: 'exec-1' });
    expect(again).toMatchObject({
      replayed: true,
      result: { outcome: 'synced', replayed: true },
    });
    const other = await h.execute(id, { key: 'exec-2', role: 'Platform' });
    expect(other.replayed).toBe(true);

    const history = await h.store.read(`incident/${id}`);
    expect(history.filter((e) => e.type === 'action.applied')).toHaveLength(1);
    expect(history.filter((e) => e.type === 'action.replayed')).toHaveLength(2);
    expect(h.gateway.effects.filter((e) => e.kind === 'open-pr')).toHaveLength(
      1,
    );
    expect(
      h.gateway.effects.filter((e) => e.kind === 'merge-and-sync'),
    ).toHaveLength(1);
    const steps = (await h.read(id)).saga.map((s) => `${s.name}:${s.status}`);
    expect(steps).toEqual([
      'open-revert-pr:completed',
      'ci-and-approval:completed',
      'merge-and-sync:completed',
    ]);
  });

  it('verifies cause_removed and symptom_resolved separately, then a human closes with the budget recorded', async () => {
    const h = harness6();
    const id = await h.approved(scenarioA());
    await h.execute(id);
    await rejects(
      h.command('closure', id, { key: 'c0', role: 'SRE', body: {} }),
      409,
      'STATE_CONFLICT',
    );
    const v = await h.verify(id, await h.load(healthyAfter()));
    expect(v.result).toMatchObject({
      verdict: 'verified',
      causeRemoved: true,
      symptomResolved: true,
      holdSatisfied: true,
      recoveryVerified: true,
      status: 'VERIFYING',
    });
    const view = await h.read(id);
    expect(view.recoveryVerified).toBe(true);
    await rejects(
      h.command('closure', id, { key: 'c1', role: 'Manager', body: {} }),
      403,
      'FORBIDDEN',
    );
    const closed = await h.command('closure', id, {
      key: 'c2',
      role: 'SRE',
      actor: 'sre.alice',
      body: {},
    });
    expect(closed.result).toMatchObject({ status: 'RESOLVED' });
    const budget = (
      closed.result as {
        errorBudgetConsumed: {
          consumedBadRequests: number;
          consumedFraction: number;
        };
      }
    ).errorBudgetConsumed;
    expect(budget.consumedBadRequests).toBeGreaterThanOrEqual(4260);
    expect(budget.consumedFraction).toBeGreaterThan(0);
    expect((await h.read(id)).budget).toMatchObject({
      consumedBadRequests: budget.consumedBadRequests,
    });
  });

  it('validates execute in order: 400, 404, 403, 409', async () => {
    const h = harness6();
    const id = await h.approved(scenarioA());
    await rejects(h.execute(id, { key: '' }), 400, 'VALIDATION_FAILED');
    await rejects(h.execute('INC-ffffffffffff'), 404, 'NOT_FOUND');
    await rejects(h.execute(id, { role: 'Manager' }), 403, 'FORBIDDEN');
    await h.execute(id);
    // a fresh step that was never dispatched is a state conflict
    await rejects(
      h.execute(id, { key: 'x', body: { step: 3 } }),
      409,
      'STATE_CONFLICT',
    );
    await rejects(h.verify(id, 'fixture/none'), 404, 'NOT_FOUND');
  });

  it('refuses verification telemetry from before the action took effect', async () => {
    const h = harness6();
    const id = await h.approved(scenarioA());
    await h.execute(id);
    await rejects(
      h.verify(id, await h.load(healthyAfter('2026-12-03T02:05:00+06:00'))),
      422,
      'UNPROCESSABLE',
    );
  });
});

describe('Reopen after closure (RESOLVED -> ATTRIBUTING)', () => {
  it('reopens when recovery did not hold, keeping the original closure and budget', async () => {
    const h = harness6();
    const id = await h.approved(scenarioA());
    await h.execute(id);
    await h.verify(id, await h.load(healthyAfter()));
    await h.command('closure', id, {
      key: 'close-1',
      role: 'SRE',
      actor: 'sre.alice',
      body: {},
    });
    const closed = await h.read(id);
    expect(closed.status).toBe('RESOLVED');

    const r = await h.command('reopen', id, {
      key: 'reopen-1',
      role: 'Service Owner',
      actor: 'owner.bob',
      body: { reason: 'p99 regressed 40 min after closure' },
    });
    expect(r.result).toMatchObject({
      status: 'NEEDS_REVIEW',
      previousStatus: 'RESOLVED',
    });
    const view = await h.read(id);
    expect(view).toMatchObject({
      reopened: 1,
      recoveryVerified: false,
      decisions: { closure: null },
    });
    expect(view.rounds.at(-1)).toMatchObject({
      endedBy: 'reopened',
      decisions: { closure: { value: 'closed', actor: 'sre.alice' } },
      budget: { consumedBadRequests: closed.budget?.consumedBadRequests },
    });
    const history = await h.store.read(`incident/${id}`);
    const kinds = history.map((e) => e.type);
    expect(kinds.filter((k) => k === 'budget.recorded')).toHaveLength(1);
    const moves = history
      .filter((e) => e.type === 'incident.transitioned')
      .map((e) => `${e.payload.from as string}->${e.payload.to as string}`);
    expect(moves.slice(-2)).toEqual([
      'RESOLVED->ATTRIBUTING',
      'ATTRIBUTING->NEEDS_REVIEW',
    ]);
    expect(
      history.find(
        (e) =>
          e.type === 'incident.transitioned' && e.payload.from === 'RESOLVED',
      )?.payload.reason,
    ).toMatch(/p99 regressed/);
    // closing again needs a fresh verification
    await rejects(
      h.command('closure', id, { key: 'close-2', role: 'SRE', body: {} }),
      409,
      'STATE_CONFLICT',
    );
  });
});

describe('Scenario H: remediation failed', () => {
  it('compensates, escalates with the evidence bundle and never retries', async () => {
    const h = harness6();
    const id = await h.approved(scenarioH());
    await h.execute(id);
    const v = await h.verify(id, await h.load(outageAfter()));
    expect(v.result).toMatchObject({
      verdict: 'failed',
      status: 'ESCALATED',
      recoveryVerified: false,
    });
    const view = await h.read(id);
    expect(view.escalation?.reason).toMatch(/fully down/);
    expect(
      view.escalation?.evidence.some((e) => e.startsWith('verification:')),
    ).toBe(true);
    expect(view.saga.at(-1)).toMatchObject({
      name: 'merge-and-sync',
      status: 'compensated',
    });
    expect(h.gateway.effects.map((e) => e.kind)).toEqual([
      'open-pr',
      'merge-and-sync',
      'reapply-revision',
    ]);
    // no loop: the action is not re-run, status and history stay readable
    const again = await h.execute(id, { key: 'retry' });
    expect(again.replayed).toBe(true);
    expect(h.gateway.effects).toHaveLength(3);
    await rejects(
      h.command('closure', id, { key: 'c', role: 'SRE', body: {} }),
      409,
      'STATE_CONFLICT',
    );
  });

  it('a CI failure runs the reverse compensations and escalates', async () => {
    const h = harness6();
    const id = await h.approved({
      ...scenarioA(),
      remediation_sim: { ci: 'failed' },
    });
    const r = await h.execute(id);
    expect(r.result).toMatchObject({
      outcome: 'failed',
      status: 'ESCALATED',
      failure: { step: 'ci-and-approval' },
    });
    expect(h.gateway.effects.map((e) => e.kind)).toEqual([
      'open-pr',
      'close-pr',
    ]);
  });
});

describe('Scenario M: metastable retry storm', () => {
  it('records cause_removed=true, symptom_resolved=false and proposes a held load-shedding step, once', async () => {
    const h = harness6();
    const id = await h.approved(scenarioM());
    await h.execute(id);
    const v = await h.verify(id, await h.load(stormAfter()));
    expect(v.result).toMatchObject({
      verdict: 'metastable',
      causeRemoved: true,
      symptomResolved: false,
      status: 'AWAITING_APPROVAL',
    });
    let view = await h.read(id);
    const shed = view.plan.find((a) => a.mechanism === 'load-shed')!;
    expect(shed).toMatchObject({ recommended: true, blastRadius: 'high' });
    expect(
      view.safety.find((s) => s.step === shed.step)?.guards[5].verdict,
    ).toBe('require-approval');
    expect(view.verification).toMatchObject({ retryStorm: { detected: true } });

    await h.command('plan-decision', id, {
      key: 'approve-shed',
      role: 'SRE',
      actor: 'sre.alice',
      body: { decision: 'approve' },
    });
    const exec = await h.execute(id, { key: 'exec-shed' });
    expect(exec.result).toMatchObject({
      mechanism: 'load-shed',
      outcome: 'applied',
      status: 'VERIFYING',
    });
    // still storming after shedding: escalate, no second load-shed
    const v2 = await h.verify(
      id,
      await h.load(stormAfter('2026-12-03T02:20:00+06:00')),
    );
    expect(v2.result).toMatchObject({
      verdict: 'metastable',
      status: 'ESCALATED',
    });
    view = await h.read(id);
    expect(view.plan.filter((a) => a.mechanism === 'load-shed')).toHaveLength(
      1,
    );
  });

  it('recovers once load shedding drains the retries', async () => {
    const h = harness6();
    const id = await h.approved(scenarioM());
    await h.execute(id);
    await h.verify(id, await h.load(stormAfter()));
    await h.command('plan-decision', id, {
      key: 'a2',
      role: 'SRE',
      body: { decision: 'approve' },
    });
    await h.execute(id, { key: 'e2' });
    const v = await h.verify(
      id,
      await h.load(healthyAfter('2026-12-03T02:20:00+06:00')),
    );
    expect(v.result).toMatchObject({
      verdict: 'verified',
      causeRemoved: true,
      symptomResolved: true,
    });
  });
});

describe('Flux: suspend/resume auto-sync, predicted regression and hold', () => {
  it('holds verification past the predicted reconciliation and catches a silent regression', async () => {
    const h = harness6();
    const id = await h.approved(scenarioFlux());
    const r = await h.execute(id);
    expect(r.result).toHaveProperty('regressionPredictedAt');
    const view = await h.read(id);
    expect(view.saga.map((s) => s.name)).toEqual([
      'open-revert-pr',
      'ci-and-approval',
      'suspend-auto-sync',
      'merge-and-sync',
      'resume-auto-sync',
    ]);
    // 5 healthy minutes do not cover the 10-minute reconcile
    const short = await h.verify(id, await h.load(healthyAfter()));
    expect(short.result).toMatchObject({
      verdict: 'pending-hold',
      status: 'VERIFYING',
      recoveryVerified: false,
    });
    const long = await h.verify(id, await h.load(longHealthyAfter()));
    expect(long.result).toMatchObject({ verdict: 'verified' });
  });

  it('a re-applied attributed value means the cause was not removed', async () => {
    const h = harness6();
    const id = await h.approved(scenarioFlux());
    await h.execute(id);
    const v = await h.verify(id, await h.load(regressedAfter()));
    expect(v.result).toMatchObject({
      causeRemoved: false,
      status: 'ESCALATED',
    });
    expect((await h.read(id)).escalation?.reason).toMatch(/regressed/);
  });
});
