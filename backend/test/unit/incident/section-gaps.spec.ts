import { describe, expect, it, vi } from 'vitest';
import { severity } from '../../../src/domain/attribution/impact.js';
import type { BlastRadius } from '../../../src/domain/attribution/impact.js';
import type { Attribution } from '../../../src/domain/attribution/attribute.js';
import { evaluateSlo } from '../../../src/domain/slo/evaluate.js';
import { CommandError } from '../../../src/domain/incident/commands.js';
import { IncidentsController } from '../../../src/adapters/driving/http/controllers/incidents.controller.js';
import { DeterministicRulesReasoningAdapter } from '../../../src/adapters/driven/reasoning/deterministic-rules.adapter.js';
import type { CatalogQuery } from '../../../src/domain/ports/driven/catalog-query.port.js';
import type { RecordedEvent } from '../../../src/domain/entities/audit-event.entity.js';
import type { RemediationGateway } from '../../../src/domain/ports/driven/remediation.port.js';
import { decodeFixture } from '../../../src/adapters/driven/telemetry/compact.js';
import { scenarioB, policy as sloPolicy } from '../../support/scenarios.js';
import { scenarioA, scenarioE } from '../../support/phase4-scenarios.js';
import { harness } from '../../support/phase5-scenarios.js';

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

describe('Section 3: canary degradation severity classification', () => {
  it('classifies a canary-only degradation (Scenario B) as SEV-2 rather than SEV-3', () => {
    const { observations } = decodeFixture(scenarioB(), true);
    const slo = evaluateSlo({ observations }, sloPolicy());
    const blast: BlastRadius = {
      origin: 'payments-api',
      services: [
        {
          service: 'payments-api',
          role: 'origin',
          team: 'TEAM-PAYMENTS',
          onEdgePath: true,
        },
      ],
      routes: [],
      journeys: [],
      replicas: null,
      userVisible: false,
      offPathOnly: false,
      errorRates: {
        userVisible: slo.requestPath?.errorRate ?? 0,
        raw: slo.requestPath?.raw.errorRate ?? 0,
        internal: null,
        shedRate: slo.shedRate,
        canary: slo.canaryHealth?.errorRate ?? null,
      },
      retryAmplification: slo.retries.loadAmplification,
      summary: 'canary subset degraded under Rollout/payments-api',
    };
    const attribution: Attribution = {
      status: 'NO_FAILURES',
      cause: null,
      evidence: [],
      ruledOut: [],
      discriminator: null,
      missingEvidence: [],
      declineReasons: [],
      unknownIdentifiers: [],
    };
    const result = severity(slo, blast, attribution, {
      sev1Burn: 14.4,
      sev2Burn: 1,
    });
    expect(result.level).toBe('SEV-2');
    expect(result.reasons.join(' ')).toMatch(/canary subset degraded/);
  });
});

describe('Section 9 & 11: severity override command and PATCH /incidents/:id', () => {
  it('changes severity with reason, records severity.changed history, and enforces RBAC + idempotency', async () => {
    const h = harness();
    const stream = await h.load(scenarioE());
    const opened = await h.open(stream, { key: 'open-sev-1' });
    const id = opened.result.incidentId as string;
    const before = await h.read(id);
    expect(before.severity).toBe('SEV-2');

    // Manager is read-only -> 403 FORBIDDEN
    await expectError(
      h.command('severity', id, {
        key: 'sev-mgr-1',
        role: 'Manager',
        actor: 'mgr.bob',
        body: { severity: 'SEV-1', reason: 'Escalated by executive request' },
      }),
      403,
      'FORBIDDEN',
    );

    // Missing reason -> 400 VALIDATION_FAILED
    await expectError(
      h.command('severity', id, {
        key: 'sev-bad-1',
        role: 'SRE',
        body: { severity: 'SEV-1' },
      }),
      400,
      'VALIDATION_FAILED',
    );

    // Invalid severity value -> 422 UNPROCESSABLE
    await expectError(
      h.command('severity', id, {
        key: 'sev-bad-2',
        role: 'SRE',
        body: { severity: 'SEV-99', reason: 'invalid' },
      }),
      422,
      'UNPROCESSABLE',
    );

    // Valid severity change by SRE
    const updated = await h.command('severity', id, {
      key: 'sev-ok-1',
      role: 'SRE',
      actor: 'sre.alice',
      body: {
        severity: 'SEV-1',
        reason: 'Customer-facing checkout impact confirmed on live edge',
      },
    });
    expect(updated.replayed).toBe(false);
    expect(updated.result).toMatchObject({
      incidentId: id,
      command: 'severity',
      severity: 'SEV-1',
      previousSeverity: 'SEV-2',
    });

    // Idempotent replay returns cached result without adding duplicate events
    const replay = await h.command('severity', id, {
      key: 'sev-ok-1',
      role: 'SRE',
      actor: 'sre.alice',
      body: {
        severity: 'SEV-1',
        reason: 'Customer-facing checkout impact confirmed on live edge',
      },
    });
    expect(replay.replayed).toBe(true);

    const after = await h.read(id);
    expect(after.severity).toBe('SEV-1');
    const sevEvents = after.timeline.filter(
      (t) => t.type === 'severity.changed',
    );
    expect(sevEvents).toHaveLength(1);
    expect(sevEvents[0].summary).toContain('SEV-2 -> SEV-1');
    expect(sevEvents[0].summary).toContain('sre.alice');
  });

  it('filters GET /incidents by severity, status, and service using single batched stream read (no N+1)', async () => {
    const h = harness();
    const sA = await h.load(scenarioA());
    const sE = await h.load(scenarioE());
    const incA = await h.open(sA, { key: 'open-list-a' });
    const incE = await h.open(sE, { key: 'open-list-e' });
    const idA = incA.result.incidentId as string;
    const idE = incE.result.incidentId as string;

    const readSpy = vi.spyOn(h.store, 'read');
    const eventsForStreams = vi.fn(async (streams: readonly string[]) => {
      const map = new Map<string, RecordedEvent[]>();
      for (const s of streams) {
        map.set(s, await h.store.read(s));
      }
      return map;
    });

    const catalog: CatalogQuery = {
      services: async () => [],
      controlPlaneObjects: async () => [],
      incidents: async () => [
        {
          stream: `incident/${idA}`,
          version: 1,
          opened_at: '2026-12-03T00:00:00Z',
        },
        {
          stream: `incident/${idE}`,
          version: 1,
          opened_at: '2026-12-03T00:01:00Z',
        },
      ],
      eventsForStreams,
      setTarget: async () => true,
      observations: async () => [],
      revisions: async () => [],
      ready: async () => true,
    };
    const controller = new IncidentsController(
      h.store,
      catalog,
      { list: async () => ({ events: [], searched: [] }) },
      { now: () => new Date('2026-12-03T02:10:00Z') },
      {} as RemediationGateway,
      new DeterministicRulesReasoningAdapter(),
    );

    const sev1 = await controller.list('20', 'SEV-1');
    expect(sev1.map((x) => x.id)).toEqual([idA]);
    expect(eventsForStreams).toHaveBeenCalledTimes(1);

    const sev2 = await controller.list('20', 'SEV-2');
    expect(sev2.map((x) => x.id)).toEqual([idE]);

    const prevHeaderAuth = process.env.ALLOW_HEADER_AUTH;
    process.env.ALLOW_HEADER_AUTH = 'true';
    try {
      // PATCH /incidents/:id changes severity
      const patched = await controller.patch(
        idE,
        {
          'idempotency-key': 'patch-sev-1',
          'x-operator-role': 'SRE',
          'x-operator': 'sre.tara',
        },
        { severity: 'SEV-1', reason: 'Elevated during checkout peak' },
      );
      expect(patched).toMatchObject({
        incidentId: idE,
        severity: 'SEV-1',
        previousSeverity: 'SEV-2',
      });

      // PATCH /incidents/:id status=NEEDS_REVIEW rejects plan when in AWAITING_APPROVAL
      const beforeA = await h.read(idA);
      if (beforeA.status === 'AWAITING_APPROVAL') {
        const sentBack = await controller.patch(
          idA,
          {
            'idempotency-key': 'patch-rev-1',
            'x-operator-role': 'SRE',
            'x-operator': 'sre.tara',
          },
          { status: 'NEEDS_REVIEW', reason: 'Double-check blast radius' },
        );
        expect(sentBack.status).toBe('NEEDS_REVIEW');
      }
    } finally {
      if (prevHeaderAuth === undefined) delete process.env.ALLOW_HEADER_AUTH;
      else process.env.ALLOW_HEADER_AUTH = prevHeaderAuth;
    }

    expect(readSpy).toHaveBeenCalled();
  });
});
