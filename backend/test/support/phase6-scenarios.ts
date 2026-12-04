/**
 * Simulated Phase 6 scenarios (H, M, Flux regression) and verification
 * telemetry, built from the blueprint descriptions. Not the official pack.
 */
import type { Fields } from '../../src/domain/entities/audit-event.entity.js';
import { SimulatedGitOps } from '../../src/adapters/driven/remediation/simulated-gitops.adapter.js';
import {
  executeAction,
  verifyIncident,
} from '../../src/domain/use-cases/remediation.js';
import type { VerificationPolicy } from '../../src/domain/incident/verify.js';
import {
  edgeRows,
  envoyCounter,
  fixture,
  scenarioA,
} from './phase4-scenarios.js';
import { harness, SAFETY } from './phase5-scenarios.js';
import { policy as sloPolicy } from './scenarios.js';

export const VERIFY: VerificationPolicy = {
  holdMinutes: 5,
  retryStormAmplification: 1.5,
  outageErrorRate: 0.95,
};

/** Scenario A's incident ends 2026-12-03T02:10+06:00; telemetry after the sync. */
export const AFTER_A = '2026-12-03T02:12:00+06:00';

/** Healthy edge traffic after the fix (0.01% errors). */
export const healthyAfter = (start = AFTER_A, extra: Fields = {}) =>
  fixture(start, edgeRows(30_000, 3), extra);

/** H: the previous revision is itself broken; after the revert the edge is fully down. */
export const scenarioH = () => ({
  ...scenarioA(),
  remediation_sim: { repo: 'infra/mesh', note: 'previous revision broken' },
});
export const outageAfter = (start = AFTER_A) =>
  fixture(start, edgeRows(30_000, 30_000));

/** M: the revert lands, but client retries keep ledger-service saturated. */
export const scenarioM = () => ({
  ...scenarioA(),
  remediation_sim: { repo: 'infra/mesh', note: 'metastable retry storm' },
});
export const stormAfter = (start = AFTER_A) =>
  fixture(start, edgeRows(30_000, 3_000), {
    metric_series: [
      envoyCounter('upstream_rq_total', 'ledger-service', 72_000),
      envoyCounter('upstream_rq_retry', 'ledger-service', 36_000),
    ],
  });

/** A with a Flux-managed object (10-min reconcile, auto-sync on). */
export const scenarioFlux = () => ({
  ...scenarioA(),
  gitops_apps: [
    {
      name: 'mesh',
      controller: 'flux',
      self_heal: false,
      auto_sync: true,
      reconcile_seconds: 600,
      objects: ['DestinationRule/ledger-service'],
    },
  ],
  remediation_sim: { controller: 'flux', sync_seconds: 60 },
});

/** A 15-minute healthy window (covers a 10-minute reconcile). */
export const longHealthyAfter = (start = AFTER_A) => {
  const f = healthyAfter(start);
  const end = new Date(Date.parse(start) + 15 * 60_000).toISOString();
  const rows = (f.request_observations as Fields).rows as unknown[][];
  // spread the same rows over 15 minutes (column 0 is the second offset)
  return {
    ...f,
    window: { start, end },
    request_observations: {
      ...(f.request_observations as Fields),
      rows: rows.map((r, i) => [
        Math.floor((i * 900) / rows.length),
        ...r.slice(1),
      ]),
    },
  } as Fields;
};

/** A live write that re-applies the attributed value after the fix. */
export const regressedAfter = (start = AFTER_A) =>
  healthyAfter(start, {
    k8s_audit: [
      {
        auditID: 'audit-regress-1',
        verb: 'patch',
        user: {
          username: 'system:serviceaccount:flux-system:kustomize-controller',
        },
        objectRef: {
          resource: 'destinationrules',
          name: 'ledger-service',
          namespace: 'payments',
        },
        changes: [
          {
            field: 'trafficPolicy.connectionPool.tcp.maxConnections',
            old: 200,
            new: 20,
          },
        ],
        stageTimestamp: '2026-12-02T20:14:00Z',
      },
    ],
  });

export function harness6() {
  const h = harness();
  const gateway = new SimulatedGitOps();
  const clock = { now: () => new Date('2026-12-04T12:00:00Z') };
  const deps = { store: h.store, clock, gateway };
  return {
    ...h,
    gateway,
    execute: (
      id: string,
      req: {
        key?: unknown;
        role?: unknown;
        actor?: string;
        body?: unknown;
      } = {},
    ) =>
      executeAction(deps, id, {
        idempotencyKey: req.key ?? 'exec-1',
        role: req.role ?? 'SRE',
        actor: req.actor ?? 'sre.alice',
        body: req.body ?? {},
      }),
    verify: (
      id: string,
      stream: string,
      req: { key?: string; role?: string } = {},
    ) =>
      verifyIncident(
        deps,
        id,
        {
          idempotencyKey:
            req.key ??
            `verify-${stream.length}-${Math.random().toString(36).slice(2, 8)}`,
          role: req.role ?? 'SRE',
          actor: 'sre.alice',
          body: { stream },
        },
        {
          sloPolicy: () => Promise.resolve(sloPolicy()),
          verification: VERIFY,
          safety: SAFETY,
        },
      ),
    /** Opens at L1 and approves the plan: EXECUTING with the recommended action dispatched. */
    async approved(data: Fields) {
      const stream = await h.load(data);
      const opened = await h.open(stream);
      const id = opened.result.incidentId as string;
      await h.command('plan-decision', id, {
        key: 'approve-1',
        role: 'SRE',
        actor: 'sre.alice',
        body: { decision: 'approve' },
      });
      return id;
    },
  };
}
