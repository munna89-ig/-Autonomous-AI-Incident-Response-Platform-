/**
 * Simulated Phase 5 incidents (F, G) built from the blueprint descriptions,
 * plus a harness that runs the real use cases over an in-memory event store.
 * Not the official fixture pack.
 */
import type { Fields } from '../../src/domain/entities/audit-event.entity.js';
import { decodeFixture } from '../../src/adapters/driven/telemetry/compact.js';
import { persistFixture } from '../../src/domain/use-cases/fixture-history.js';
import {
  commandIncident,
  openIncident,
  readIncident,
} from '../../src/domain/use-cases/incidents.js';
import type { CommandName } from '../../src/domain/incident/commands.js';
import type { SafetyPolicy } from '../../src/domain/safety-chain/guards.js';
import { MemoryStore } from './memory-store.js';
import type { IncidentDeps } from '../../src/domain/use-cases/incidents.js';
import {
  accessLog,
  edgeRows,
  envoyCounter,
  fixture,
  istio,
  OBJECTS,
  orphanTrace,
  POLICY,
  POOL_COMMIT,
  SERVICES,
  SYNC,
} from './phase4-scenarios.js';
import { policy as sloPolicy } from './scenarios.js';

export const SAFETY: SafetyPolicy = {
  humanRecencyMinutes: 30,
  emergencyPattern: /EMERGENCY-[A-Za-z0-9]+/,
  changeRecordPattern: /\b(?:CHG|CR)-\d+\b/,
  maxAutoBlastRadius: 'medium',
  contentionWindowMinutes: 10,
};
export const LEVELS = [
  'retry',
  'refresh',
  'circuit-break',
  'fall-back',
  'roll-back',
  'quarantine',
  'escalate',
];

const poolFailures = (start: string, bad: number) => ({
  metric_series: [
    istio('source', 'payments-api', 'ledger-service', 503, bad, 'UO', start),
    istio(
      'source',
      'payments-api',
      'ledger-service',
      200,
      30_000 - bad,
      '-',
      start,
    ),
    envoyCounter('upstream_cx_overflow', 'ledger-service', bad * 3),
    envoyCounter('upstream_rq_pending_overflow', 'ledger-service', bad),
  ],
  trace_spans: orphanTrace('payments-api', 'ledger-service', 503),
});

/**
 * F: the on-call engineer live-edited DestinationRule/ledger-service 22
 * minutes before the incident under an emergency record. The rollback is
 * proposed but must not run automatically.
 */
export function scenarioF() {
  const start = '2026-12-03T10:00:00+06:00';
  return fixture(start, edgeRows(30_000, 2700), {
    ...poolFailures(start, 2700),
    log_lines: [
      accessLog(
        '2026-12-03T04:00:02.000Z',
        'payments-api',
        'outbound',
        'ledger-service',
        503,
        'UO',
      ),
    ],
    git_commits: [],
    gitops_syncs: [],
    feature_flags: [],
    k8s_audit: [
      {
        auditID: 'audit-f-1',
        verb: 'patch',
        user: { username: 'tanvir.ahmed' },
        objectRef: {
          resource: 'destinationrules',
          name: 'ledger-service',
          namespace: 'payments',
        },
        message: 'EMERGENCY-2291 cap ledger connections during DB failover',
        changes: [
          {
            field: 'trafficPolicy.connectionPool.tcp.maxConnections',
            old: 200,
            new: 20,
          },
        ],
        stageTimestamp: '2026-12-03T03:43:00Z',
      },
    ],
  });
}

/**
 * G: Argo CD (self-heal) and a mesh auto-tuner keep overwriting
 * DestinationRule/ledger-service. A live patch would be reverted and even a
 * Git revert would flap, so the platform must escalate with the contention evidence.
 */
export function scenarioG() {
  const start = '2026-12-03T11:00:00+06:00';
  const argo = 'system:serviceaccount:argocd:argocd-application-controller';
  const tuner = 'system:serviceaccount:istio-system:mesh-autotuner';
  const writes = [
    ['04:59:00', tuner, 20, 200],
    ['04:59:30', argo, 200, 20],
    ['05:00:30', tuner, 20, 200],
    ['05:01:00', argo, 200, 20],
    ['05:02:00', tuner, 20, 200],
    ['05:02:30', argo, 200, 20],
  ] as const;
  return fixture(start, edgeRows(30_000, 2400), {
    ...poolFailures(start, 2400),
    log_lines: [
      accessLog(
        '2026-12-03T05:00:02.000Z',
        'payments-api',
        'outbound',
        'ledger-service',
        503,
        'UO',
      ),
    ],
    git_commits: [
      POOL_COMMIT(
        '6d1e7f0',
        '2026-12-03T09:00:00+06:00',
        '2026-12-03T09:10:00+06:00',
      ),
    ],
    gitops_syncs: [SYNC('6d1e7f0', '2026-12-03T09:11:00+06:00')],
    gitops_apps: [
      {
        name: 'mesh',
        controller: 'argocd',
        self_heal: true,
        auto_sync: true,
        reconcile_seconds: 30,
        objects: ['DestinationRule/ledger-service'],
      },
    ],
    feature_flags: [],
    k8s_audit: writes.map(([t, user, from, to], i) => ({
      auditID: `audit-g-${i + 1}`,
      verb: 'patch',
      user: { username: user },
      objectRef: {
        resource: 'destinationrules',
        name: 'ledger-service',
        namespace: 'payments',
      },
      changes: [
        {
          field: 'trafficPolicy.connectionPool.tcp.maxConnections',
          old: from,
          new: to,
        },
      ],
      stageTimestamp: `2026-12-03T${t}Z`,
    })),
  });
}

/** Real use cases over the in-memory event store with the Postgres idempotency rules. */
export function harness(
  now = '2026-12-04T12:00:00Z',
  extra: Pick<IncidentDeps, 'reasoning' | 'defer'> = {},
) {
  const store = new MemoryStore();
  const clock = { now: () => new Date(now) };
  const deps: IncidentDeps = { store, clock, ...extra };
  const options = {
    sloPolicy: async (service?: string) => {
      if (service && !(service in SERVICES)) throw new Error('unknown');
      return sloPolicy();
    },
    catalog: { services: new Map(Object.entries(SERVICES)), objects: OBJECTS },
    attribution: { ...POLICY, lookbackHours: 24 },
    safety: SAFETY,
    levels: LEVELS,
    defaultAutonomy: 'L1' as const,
    link: (stream: string, _kind: string, id: string) =>
      `/attribution/evidence?stream=${stream}&id=${id}`,
  };
  let n = 0;
  return {
    store,
    async load(data: Fields) {
      const { observations, evidence } = decodeFixture(data, true);
      const r = await persistFixture(
        { source: `test/${++n}.json`, digest: `d${n}`, evidence, observations },
        store,
      );
      return r.stream as string;
    },
    open(
      stream: string,
      opts: {
        key?: string;
        role?: string;
        autonomy?: string;
        actor?: string;
      } = {},
    ) {
      return openIncident(
        deps,
        {
          idempotencyKey: opts.key ?? 'open-1',
          role: opts.role ?? 'SRE',
          actor: opts.actor ?? 'sre.alice',
          body: {
            stream,
            ...(opts.autonomy ? { autonomy: opts.autonomy } : {}),
          },
        },
        options,
      );
    },
    command(
      command: CommandName,
      id: string,
      req: { key?: unknown; role?: unknown; actor?: string; body?: unknown },
    ) {
      return commandIncident(
        deps,
        command,
        id,
        {
          idempotencyKey: req.key,
          role: req.role,
          actor: req.actor ?? 'someone',
          body: req.body,
        },
        SAFETY,
      );
    },
    read: (id: string) => readIncident(store, id),
  };
}
