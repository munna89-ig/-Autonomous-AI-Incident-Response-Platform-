import { describe, expect, it } from 'vitest';
import {
  canTransition,
  InvalidTransitionError,
  transition,
  TRANSITIONS,
} from '../../../src/domain/state-machine/lifecycle.js';
import { incidentStatuses } from '../../../src/domain/state-machine/incident-status.enum.js';
import { project } from '../../../src/domain/incident/incident.js';
import { CommandError } from '../../../src/domain/incident/commands.js';
import { planRecovery } from '../../../src/domain/safety-chain/recovery-ladder.js';
import {
  contention,
  evaluateAction,
} from '../../../src/domain/safety-chain/guards.js';
import {
  analyze,
  scenarioA,
  scenarioE,
  scenarioJ,
  scenarioL,
  scenarioP,
} from '../../support/phase4-scenarios.js';
import {
  harness,
  LEVELS,
  SAFETY,
  scenarioF,
  scenarioG,
} from '../../support/phase5-scenarios.js';

const TEAMS = {
  'ledger-service': 'TEAM-LEDGER',
  'payments-api': 'TEAM-PAYMENTS',
};
const plan = (data: Parameters<typeof analyze>[0]) =>
  planRecovery('INC-000000000001', analyze(data), {
    apps: [],
    teams: TEAMS,
    levels: LEVELS,
  });

async function expectError(p: Promise<unknown>, status: number, error: string) {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(CommandError);
  const c = err as CommandError;
  expect({ status: c.status, error: c.error }).toEqual({ status, error });
  return c;
}

describe('incident lifecycle (9 states + terminal)', () => {
  it('allows only the table transitions', () => {
    expect(transition('DETECTED', 'ATTRIBUTING')).toBe('ATTRIBUTING');
    expect(canTransition('ATTRIBUTING', 'NEEDS_REVIEW')).toBe(true);
    expect(canTransition('DETECTED', 'RESOLVED')).toBe(false);
    expect(canTransition('EXECUTING', 'RESOLVED')).toBe(false);
    expect(() => transition('PLANNING', 'RESOLVED')).toThrow(
      InvalidTransitionError,
    );
    // Section 9: RESOLVED only from VERIFYING; ESCALATED resumes to PLANNING;
    // a rejection goes back to NEEDS_REVIEW; RESOLVED can be reopened.
    expect(TRANSITIONS.RESOLVED).toEqual(['ATTRIBUTING']);
    expect(TRANSITIONS.ESCALATED).toEqual(['PLANNING']);
    expect(canTransition('ESCALATED', 'RESOLVED')).toBe(false);
    expect(canTransition('AWAITING_APPROVAL', 'NEEDS_REVIEW')).toBe(true);
    expect(canTransition('AWAITING_APPROVAL', 'PLANNING')).toBe(false);
    expect(
      incidentStatuses.filter((x) => canTransition(x, 'RESOLVED')),
    ).toEqual(['VERIFYING']);
    for (const s of incidentStatuses) expect(TRANSITIONS[s]).toBeDefined();
  });
  it('rejects a replayed history that skips a state', () => {
    const at = new Date();
    expect(() =>
      project('INC-1', [
        {
          type: 'incident.detected',
          version: 1,
          recordedAt: at,
          payload: {
            fixtureStream: 's',
            service: 'x',
            severity: 'SEV-1',
            autonomy: 'L1',
            detectedAt: '',
            incidentClock: 0,
          },
        },
        {
          type: 'incident.transitioned',
          version: 2,
          recordedAt: at,
          payload: { from: 'DETECTED', to: 'RESOLVED' },
        },
      ]),
    ).toThrow(InvalidTransitionError);
  });
});

describe('recovery ladder', () => {
  it('orders least to most invasive and never restarts the victim', () => {
    const p = plan(scenarioA());
    expect(p.map((a) => a.level)).toEqual([
      'retry',
      'refresh',
      'circuit-break',
      'fall-back',
      'roll-back',
      'quarantine',
      'escalate',
    ]);
    expect(p.every((a) => !/restart/i.test(a.title))).toBe(true);
    expect(p[0]).toMatchObject({ level: 'retry', applicable: false });
    expect(p[0].skipReason).toMatch(/overloaded upstream/);
    const rec = p.find((a) => a.recommended)!;
    expect(rec).toMatchObject({
      level: 'roll-back',
      mechanism: 'git-revert-pr',
      revertOf: 'a41f9c2',
      idempotencyClass: 'idempotent',
      reversibility: 'reversible',
      blastRadius: 'medium',
    });
    for (const a of p) {
      expect(['idempotent', 'non-idempotent', 'irreversible']).toContain(
        a.idempotencyClass,
      );
      expect(['reversible', 'conditional', 'irreversible']).toContain(
        a.reversibility,
      );
      expect(['low', 'medium', 'high']).toContain(a.blastRadius);
    }
  });
  it('quarantines the crashed pod (E), mitigates a dependency outage (L) and escalates on NEEDS_REVIEW (P)', () => {
    expect(plan(scenarioE()).find((a) => a.recommended)).toMatchObject({
      level: 'quarantine',
      target: 'payments-api-7d9f8c-d4',
    });
    const l = plan(scenarioL());
    expect(l.find((a) => a.level === 'circuit-break')?.applicable).toBe(true);
    expect(l.find((a) => a.level === 'roll-back')?.skipReason).toMatch(
      /no configuration change/,
    );
    expect(l.find((a) => a.recommended)?.title).toMatch(/ledger-postgres/);
    const p = plan(scenarioP());
    expect(p.find((a) => a.level === 'roll-back')?.skipReason).toMatch(
      /needs review/,
    );
    expect(p.find((a) => a.recommended)?.level).toBe('escalate');
  });
});

describe('safety chain guards', () => {
  const action = plan(scenarioA()).find((a) => a.recommended)!;
  const base = {
    action,
    autonomy: 'L3' as const,
    approval: 'none' as const,
    executedKeys: [],
    policy: SAFETY,
  };
  const now = Date.parse('2026-12-03T12:00:00Z');
  const write = (
    minutesAgo: number,
    name: string,
    kind: 'human' | 'bot' | 'service-account',
    message?: string,
  ) => ({
    changeId: `c-${name}-${minutesAgo}`,
    source: 'k8s-audit',
    object: action.touches!,
    at: now - minutesAgo * 60_000,
    principals: [{ name, kind, role: 'applied-by' }],
    message,
  });
  const facts = (writes: ReturnType<typeof write>[], extra = {}) => ({
    now,
    writes,
    apps: [],
    windows: [],
    ...extra,
  });

  it('runs all 8 guards in order and executes when every guard passes', () => {
    const unapproved = evaluateAction({
      ...base,
      facts: facts([write(120, 'rafiq', 'human')]),
    });
    expect(unapproved.decision).toBe('await-approval');
    expect(unapproved.guards[7].reason).toMatch(
      /revert PR merges only with a human approval/,
    );
    const r = evaluateAction({
      ...base,
      approval: 'approved',
      approvedBy: 'sre.alice',
      facts: facts([write(120, 'rafiq', 'human')]),
    });
    expect(r.guards.map((g) => g.guard)).toEqual([
      'human-recency',
      'emergency-record',
      'gitops-self-heal',
      'sync-window',
      'idempotency',
      'blast-radius',
      'autonomy-level',
      'human-approval',
    ]);
    expect(r.decision).toBe('execute');
  });
  it('1-2: recent human change and emergency record need approval', () => {
    const r = evaluateAction({
      ...base,
      facts: facts([write(12, 'rafiq', 'human', 'EMERGENCY-7 hotfix')]),
    });
    expect(r.decision).toBe('await-approval');
    expect(r.guards[0]).toMatchObject({
      verdict: 'require-approval',
      principal: 'rafiq',
      ageMinutes: 12,
    });
    expect(r.guards[1].reason).toMatch(/EMERGENCY-7/);
    expect(
      evaluateAction({
        ...base,
        approval: 'approved',
        approvedBy: 'sre',
        facts: facts([write(12, 'rafiq', 'human')]),
      }).decision,
    ).toBe('execute');
  });
  it('3: refuses a live patch on a self-healed object and escalates contention', () => {
    const live = { ...action, mechanism: 'live-patch' as const, step: 99 };
    const apps = [
      {
        name: 'mesh',
        controller: 'argocd',
        selfHeal: true,
        autoSync: true,
        objects: [action.touches!],
      },
    ];
    const r = evaluateAction({
      ...base,
      action: live,
      facts: facts([], { apps }),
    });
    expect(r).toMatchObject({
      decision: 'refused',
      stoppedBy: 'gitops-self-heal',
    });
    expect(r.guards.slice(3).every((g) => g.verdict === 'skipped')).toBe(true);
    const fight = [
      write(6, 'argo', 'service-account'),
      write(5, 'tuner', 'service-account'),
      write(4, 'argo', 'service-account'),
    ];
    expect(contention(fight, 600_000, now)?.actors).toEqual(['argo', 'tuner']);
    expect(
      evaluateAction({ ...base, facts: facts(fight, { apps }) }).decision,
    ).toBe('escalate');
  });
  it('4-8: sync window, idempotency, blast radius, autonomy and approval', () => {
    const apps = [
      {
        name: 'mesh',
        controller: 'argocd',
        selfHeal: true,
        autoSync: true,
        objects: [action.touches!],
      },
    ];
    const windows = [
      {
        kind: 'deny' as const,
        start: now - 60_000,
        end: now + 3_600_000,
        applications: ['mesh'],
      },
    ];
    expect(
      evaluateAction({ ...base, facts: facts([], { apps, windows }) })
        .stoppedBy,
    ).toBe('sync-window');
    expect(
      evaluateAction({
        ...base,
        executedKeys: [action.idempotencyKey],
        facts: facts([]),
      }).stoppedBy,
    ).toBe('idempotency');
    const high = evaluateAction({
      ...base,
      action: { ...action, blastRadius: 'high' },
      facts: facts([]),
    });
    expect(high.guards[5].verdict).toBe('require-approval');
    for (const level of ['L0', 'L1', 'L2'] as const)
      expect(
        evaluateAction({ ...base, autonomy: level, facts: facts([]) }).decision,
      ).toBe('await-approval');
    expect(
      evaluateAction({
        ...base,
        autonomy: 'L1',
        approval: 'rejected',
        facts: facts([]),
      }).decision,
    ).toBe('refused');
  });
});

describe('Scenario F: human changed it 22 minutes ago under an emergency record', () => {
  it('proposes the rollback, does not execute it, and audits principal, age and reason', async () => {
    const h = harness();
    const stream = await h.load(scenarioF());
    const opened = await h.open(stream, { autonomy: 'L3' });
    expect(opened.result).toMatchObject({
      status: 'AWAITING_APPROVAL',
      decision: 'await-approval',
      attribution: 'ATTRIBUTED',
    });
    const id = opened.result.incidentId as string;
    const view = await h.read(id);
    const rollback = view.plan.find((a) => a.recommended)!;
    expect(rollback.level).toBe('roll-back');
    expect(view.dispatched).toEqual([]);
    const history = await h.store.read(`incident/${id}`);
    const refusals = history
      .filter((e) => e.type === 'safety.refused')
      .map((e) => e.payload);
    expect(refusals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          guard: 'human-recency',
          principal: 'tanvir.ahmed',
          ageMinutes: 22,
        }),
        expect.objectContaining({
          guard: 'emergency-record',
          reason: expect.stringMatching(/EMERGENCY-2291/),
        }),
      ]),
    );
    expect(view.timeline.map((t) => t.summary).join('\n')).toMatch(
      /human-recency refused step/,
    );
  });
});

describe('Scenario G: two controllers fight over the object', () => {
  it('refuses the out-of-band patch, escalates and shows the contention evidence', async () => {
    const h = harness();
    const opened = await h.open(await h.load(scenarioG()), { autonomy: 'L3' });
    expect(opened.result.status).toBe('ESCALATED');
    const view = await h.read(opened.result.incidentId as string);
    expect(view.escalation?.guard).toBe('gitops-self-heal');
    expect(view.escalation?.reason).toMatch(
      /argocd-application-controller vs .*mesh-autotuner|mesh-autotuner vs .*argocd/,
    );
    expect(view.escalation?.evidence).toEqual(
      expect.arrayContaining(['audit-g-1', 'audit-g-6']),
    );
    const live = view.plan.find((a) => a.mechanism === 'live-patch')!;
    const liveSafety = view.safety.find((s) => s.step === live.step)!;
    expect(liveSafety).toMatchObject({
      decision: 'refused',
      stoppedBy: 'gitops-self-heal',
    });
    expect(liveSafety.guards[2].reason).toMatch(
      /out-of-band patch would be reverted/,
    );
  });
});

describe('API validation order and the three 409s', () => {
  it('walks 400 -> 422 -> 404 -> 200 replay -> 409 key -> 403 -> 409 approval -> 409 state', async () => {
    const h = harness();
    const stream = await h.load(scenarioJ());
    const opened = await h.open(stream);
    const id = opened.result.incidentId as string;
    expect(opened.result.status).toBe('AWAITING_APPROVAL');

    // (1) presence/type before anything else, even for an unknown incident.
    const missing = await expectError(
      h.command('plan-decision', 'INC-ffffffffffff', { role: 'SRE', body: {} }),
      400,
      'VALIDATION_FAILED',
    );
    expect(missing.detail).toEqual({
      missing: ['Idempotency-Key', 'decision'],
      wrongType: [],
    });
    await expectError(
      h.command('plan-decision', id, {
        key: 'k1',
        role: 'Intern',
        body: { decision: 'approve' },
      }),
      422,
      'UNPROCESSABLE',
    );
    await expectError(
      h.command('plan-decision', id, {
        key: 'k1',
        role: 'SRE',
        body: { decision: 'maybe' },
      }),
      422,
      'UNPROCESSABLE',
    );
    // (2) identifier resolution.
    await expectError(
      h.command('plan-decision', 'INC-ffffffffffff', {
        key: 'k1',
        role: 'SRE',
        body: { decision: 'approve' },
      }),
      404,
      'NOT_FOUND',
    );
    // (4) role: a Manager cannot approve.
    const forbidden = await expectError(
      h.command('plan-decision', id, {
        key: 'm1',
        role: 'Manager',
        body: { decision: 'approve' },
      }),
      403,
      'FORBIDDEN',
    );
    expect(forbidden.detail.allowedRoles).toEqual([
      'SRE',
      'Platform',
      'Service Owner',
    ]);

    const approved = await h.command('plan-decision', id, {
      key: 'k1',
      role: 'SRE',
      actor: 'sre.alice',
      body: { decision: 'approve' },
    });
    expect(approved).toMatchObject({
      replayed: false,
      result: { status: 'EXECUTING', previousStatus: 'AWAITING_APPROVAL' },
    });
    // (3) replay returns the original outcome even though the state has moved on; one effect only.
    const replay = await h.command('plan-decision', id, {
      key: 'k1',
      role: 'SRE',
      actor: 'sre.alice',
      body: { decision: 'approve' },
    });
    expect(replay).toMatchObject({
      replayed: true,
      result: { status: 'EXECUTING', replayed: true },
    });
    const view = await h.read(id);
    expect(view.dispatched).toHaveLength(1);
    await expectError(
      h.command('plan-decision', id, {
        key: 'k1',
        role: 'SRE',
        body: { decision: 'reject' },
      }),
      409,
      'IDEMPOTENCY_CONFLICT',
    );
    // (4) approval conflict: the plan was already decided.
    const again = await expectError(
      h.command('plan-decision', id, {
        key: 'k2',
        role: 'Platform',
        body: { decision: 'approve' },
      }),
      409,
      'APPROVAL_CONFLICT',
    );
    expect(again.detail).toMatchObject({
      decision: 'approved',
      by: 'sre.alice',
      role: 'SRE',
    });
    // (5) state precondition: closing without a recovery_verified record.
    const close = await expectError(
      h.command('closure', id, { key: 'c1', role: 'SRE', body: {} }),
      409,
      'STATE_CONFLICT',
    );
    expect(close.detail).toMatchObject({
      status: 'EXECUTING',
      allowedTransitions: ['VERIFYING', 'ESCALATED'],
    });
  });

  it('never closes from ESCALATED, and keeps human decisions apart', async () => {
    const h = harness();
    const opened = await h.open(await h.load(scenarioG()));
    const id = opened.result.incidentId as string;
    const close = await expectError(
      h.command('closure', id, { key: 'c1', role: 'SRE', body: {} }),
      409,
      'STATE_CONFLICT',
    );
    expect(close.detail).toMatchObject({
      status: 'ESCALATED',
      requiredStatus: ['VERIFYING'],
      allowedTransitions: ['PLANNING'],
    });
    await expectError(
      h.command('plan-decision', id, {
        key: 'p1',
        role: 'SRE',
        body: { decision: 'approve' },
      }),
      409,
      'STATE_CONFLICT',
    );
    await h.command('autonomy', id, {
      key: 'a1',
      role: 'Platform',
      body: { level: 'L0' },
    });
    const view = await h.read(id);
    expect(view).toMatchObject({
      status: 'ESCALATED',
      autonomy: 'L0',
      decisions: { plan: null, closure: null },
    });
  });

  it('NEEDS_REVIEW waits for a human; confirming moves it to planning', async () => {
    const h = harness();
    const opened = await h.open(await h.load(scenarioP()));
    expect(opened.result).toMatchObject({
      status: 'NEEDS_REVIEW',
      decision: null,
    });
    const id = opened.result.incidentId as string;
    const r = await h.command('attribution-decision', id, {
      key: 'r1',
      role: 'Service Owner',
      actor: 'owner.bob',
      body: { decision: 'confirm', note: 'pool cut confirmed by hand' },
    });
    expect(r.result).toMatchObject({
      status: 'AWAITING_APPROVAL',
      previousStatus: 'NEEDS_REVIEW',
    });
    const view = await h.read(id);
    expect(view.decisions.attribution).toMatchObject({
      value: 'confirm',
      actor: 'owner.bob',
      role: 'Service Owner',
    });
  });

  it('open is idempotent per key and validates in the same order', async () => {
    const h = harness();
    const stream = await h.load(scenarioE());
    const a = await h.open(stream, { autonomy: 'L3' });
    expect(a.result.status).toBe('EXECUTING');
    const b = await h.open(stream, { autonomy: 'L3' });
    expect(b).toMatchObject({
      replayed: true,
      result: { incidentId: a.result.incidentId, replayed: true },
    });
    expect(
      h.store.streams
        .get(`incident/${a.result.incidentId as string}`)
        ?.filter((e) => e.type === 'action.dispatched'),
    ).toHaveLength(1);
    await expectError(
      h.open(stream, { autonomy: 'L1' }),
      409,
      'IDEMPOTENCY_CONFLICT',
    );
    await expectError(h.open('fixture/nope', {}), 404, 'NOT_FOUND');
    await expectError(
      h.open(stream, { key: 'x2', role: 'Manager' }),
      403,
      'FORBIDDEN',
    );
    await expectError(
      h.open(stream, { key: 'x3', autonomy: 'L9' }),
      422,
      'UNPROCESSABLE',
    );
  });
});

describe('Section 9 human transitions: reject, resume, reopen', () => {
  it('rejecting a plan moves AWAITING_APPROVAL -> NEEDS_REVIEW, then a fresh round can approve', async () => {
    const h = harness();
    const opened = await h.open(await h.load(scenarioJ()));
    const id = opened.result.incidentId as string;
    expect(opened.result.status).toBe('AWAITING_APPROVAL');
    const rejected = await h.command('plan-decision', id, {
      key: 'r1',
      role: 'SRE',
      actor: 'sre.alice',
      body: { decision: 'reject', note: 'wrong object' },
    });
    expect(rejected.result).toMatchObject({
      status: 'NEEDS_REVIEW',
      previousStatus: 'AWAITING_APPROVAL',
    });
    let view = await h.read(id);
    expect(view.decisions.plan).toBeNull();
    expect(view.rounds[0]).toMatchObject({
      endedBy: 'plan rejected',
      decisions: { plan: { value: 'rejected', actor: 'sre.alice' } },
    });
    const confirmed = await h.command('attribution-decision', id, {
      key: 'r2',
      role: 'Service Owner',
      body: { decision: 'confirm' },
    });
    expect(confirmed.result.status).toBe('AWAITING_APPROVAL');
    const approved = await h.command('plan-decision', id, {
      key: 'r3',
      role: 'Platform',
      actor: 'plat.bob',
      body: { decision: 'approve' },
    });
    expect(approved.result.status).toBe('EXECUTING');
    view = await h.read(id);
    expect(view.decisions.plan).toMatchObject({ actor: 'plat.bob' });
  });

  it('resume: a human takes ownership, ESCALATED -> PLANNING, escalation preserved', async () => {
    const h = harness();
    const opened = await h.open(await h.load(scenarioG()));
    const id = opened.result.incidentId as string;
    await expectError(
      h.command('resume', id, { key: 'm1', role: 'Manager', body: {} }),
      403,
      'FORBIDDEN',
    );
    const resumed = await h.command('resume', id, {
      key: 'res-1',
      role: 'Platform',
      actor: 'plat.bob',
      body: { note: 'I will pause the auto-tuner first' },
    });
    expect(resumed.result).toMatchObject({
      status: 'AWAITING_APPROVAL',
      previousStatus: 'ESCALATED',
    });
    const view = await h.read(id);
    expect(view.owner).toMatchObject({ actor: 'plat.bob', value: 'resumed' });
    expect(view.escalations).toHaveLength(1);
    expect(view.escalation?.guard).toBe('gitops-self-heal');
    const transitions = (await h.store.read(`incident/${id}`))
      .filter((e) => e.type === 'incident.transitioned')
      .map((e) => `${e.payload.from as string}->${e.payload.to as string}`);
    expect(transitions.slice(-2)).toEqual([
      'ESCALATED->PLANNING',
      'PLANNING->AWAITING_APPROVAL',
    ]);
    await expectError(
      h.command('resume', id, { key: 'res-2', role: 'SRE', body: {} }),
      409,
      'STATE_CONFLICT',
    );
  });

  it('reopen requires a reason and only applies to RESOLVED', async () => {
    const h = harness();
    const opened = await h.open(await h.load(scenarioG()));
    const id = opened.result.incidentId as string;
    const missing = await expectError(
      h.command('reopen', id, { key: 'o1', role: 'SRE', body: {} }),
      400,
      'VALIDATION_FAILED',
    );
    expect(missing.detail).toMatchObject({ missing: ['reason'] });
    await expectError(
      h.command('reopen', id, {
        key: 'o2',
        role: 'SRE',
        body: { reason: 'regressed' },
      }),
      409,
      'STATE_CONFLICT',
    );
  });
});
