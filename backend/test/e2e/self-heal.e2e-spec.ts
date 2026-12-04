import { Test, type TestingModule } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import { AppModule } from '../../src/app.module.js';
import { TOKENS } from '../../src/domain/ports/tokens.js';
import type {
  AppendCommand,
  AuditStore,
} from '../../src/domain/ports/driven/audit-store.port.js';
import type { RecordedEvent } from '../../src/domain/entities/audit-event.entity.js';
import { DeterministicRulesReasoningAdapter } from '../../src/adapters/driven/reasoning/deterministic-rules.adapter.js';
import { LiveRuntimeMitigatorAdapter } from '../../src/adapters/driven/self-heal/runtime-mitigation.adapter.js';
import { SelfHealCoordinator } from '../../src/adapters/driving/http/self-heal.coordinator.js';

class E2eMemoryAuditStore implements AuditStore {
  private readonly streams = new Map<string, RecordedEvent[]>();
  private readonly keys = new Set<string>();
  private seq = 0;

  async read(stream: string): Promise<RecordedEvent[]> {
    return [...(this.streams.get(stream) ?? [])];
  }

  async append(cmd: AppendCommand) {
    if (this.keys.has(cmd.key)) {
      return {
        stream: cmd.stream,
        version: (this.streams.get(cmd.stream) ?? []).length,
        replayed: true,
        result: cmd.result,
      };
    }
    const existing = this.streams.get(cmd.stream) ?? [];
    if (existing.length !== cmd.expectedVersion) {
      throw new Error(`Stream version conflict on ${cmd.stream}`);
    }
    let version = existing.length;
    for (const ev of cmd.events) {
      version += 1;
      this.seq += 1;
      existing.push({
        seq: this.seq,
        stream: cmd.stream,
        version,
        type: ev.type,
        payload: ev.payload,
        recordedAt: new Date(),
      });
    }
    this.streams.set(cmd.stream, existing);
    this.keys.add(cmd.key);
    return {
      stream: cmd.stream,
      version,
      replayed: false,
      result: cmd.result,
    };
  }
}

describe('Global Backend Self-Healing Filter & API (e2e)', () => {
  let app: INestApplication<App>;
  let mitigator: LiveRuntimeMitigatorAdapter;
  let coordinator: SelfHealCoordinator;

  beforeEach(async () => {
    mitigator = new LiveRuntimeMitigatorAdapter();
    const store = new E2eMemoryAuditStore();

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DataSource)
      .useValue({ isInitialized: false })
      .overrideProvider(TOKENS.auditStore)
      .useValue(store)
      .overrideProvider(TOKENS.catalog)
      .useValue({ ready: async () => true, services: async () => [] })
      .overrideProvider(TOKENS.reasoning)
      .useValue(new DeterministicRulesReasoningAdapter())
      .overrideProvider(TOKENS.runtimeMitigator)
      .useValue(mitigator)
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    coordinator = app.get(SelfHealCoordinator);
  });

  afterEach(async () => {
    await app.close();
  });

  it('preserves 4xx errors unchanged and auto-heals a real unhandled 500 end-to-end via GlobalBackendSelfHealFilter', async () => {
    // 1. 404 passes through untouched without creating a self-heal case
    await request(app.getHttpServer()).get('/does-not-exist-404').expect(404);
    const beforeCases = await request(app.getHttpServer())
      .get('/self-heal/cases')
      .expect(200);
    expect(beforeCases.body.count).toBe(0);

    // 2. Inject real runtime fault -> live HTTP request crashes with 500 & triggers agent
    mitigator.injectFault('db_pool_exhausted');
    const crashRes = await request(app.getHttpServer())
      .get('/self-heal/probe/db_pool_exhausted')
      .expect(500);

    expect(crashRes.body.selfHeal).toMatchObject({
      category: 'TRANSIENT_INFRA',
      status: 'TRIGGERED',
    });
    const caseId = crashRes.body.selfHeal.caseId as string;
    expect(caseId).toMatch(/^SH-/);

    // 3. Wait for async bounded self-heal agent to finish
    await coordinator.waitForIdle();

    // 4. Hit the exact same failing endpoint again -> now returns 200 OK HEALTHY!
    const healedRes = await request(app.getHttpServer())
      .get('/self-heal/probe/db_pool_exhausted')
      .expect(200);
    expect(healedRes.body).toMatchObject({
      ok: true,
      fault: 'db_pool_exhausted',
      status: 'HEALTHY',
    });

    // 5. Inspect persisted self-heal case & trajectory
    const detailRes = await request(app.getHttpServer())
      .get(`/self-heal/cases/${caseId}`)
      .expect(200);
    expect(detailRes.body.case.status).toBe('RESOLVED_AUTO');
    expect(detailRes.body.case.verification).toMatchObject({
      causeRemoved: true,
      symptomResolved: true,
    });
    expect(detailRes.body.agentTrajectory.length).toBeGreaterThan(0);
  });

  it('ingests external webhook pushes (freeform, GitHub commit push, Prometheus alert) and inspects real repo commits', async () => {
    // 1. Freeform external push using webhook header
    const freeform = await request(app.getHttpServer())
      .post('/self-heal/ingest')
      .set('X-Self-Heal-Webhook', 'cha-bagan-demo-webhook')
      .set('X-Webhook-Source', 'external-curl')
      .send({
        input: 'Retry storm overload 429 spike on /payments/settle',
        autonomy: 'L3',
      })
      .expect(200);
    expect(freeform.body.case.status).toBe('RESOLVED_AUTO');
    expect(freeform.body.case.mitigation.action).toBe('rate_limit_shed_load');
    expect(freeform.body.case.linkedIncidentId).toMatch(/^INC-[0-9a-f]{12}$/);

    // 2. GitHub push webhook payload
    const ghPush = await request(app.getHttpServer())
      .post('/self-heal/ingest')
      .set('X-Self-Heal-Webhook', 'cha-bagan-demo-webhook')
      .send({
        repository: { name: 'CHA-BAGAN-OPS-AI' },
        head_commit: {
          id: 'deadbeef99',
          message: 'chore: accidental breaking timeout config',
          author: { name: 'external-dev' },
          modified: ['backend/config/slo.config.yaml'],
        },
      })
      .expect(200);
    expect(ghPush.body.case.category).toBe('GIT_COMMIT_REGRESSION');
    expect(ghPush.body.case.gitRevertProposal.commitSha).toBe('deadbeef99');

    // 3. Prometheus Alertmanager webhook
    const prom = await request(app.getHttpServer())
      .post('/self-heal/ingest')
      .set('X-Self-Heal-Webhook', 'cha-bagan-demo-webhook')
      .send({
        alerts: [
          {
            labels: { alertname: 'Upstream503Spike', service: 'ledger-service' },
            annotations: { summary: 'Upstream gateway 503 Service Unavailable' },
          },
        ],
      })
      .expect(200);
    expect(prom.body.case.category).toBe('DEPENDENCY_FAILURE');
    expect(prom.body.case.status).toBe('RESOLVED_AUTO');

    // 4. Real repository commits endpoint
    const commitsRes = await request(app.getHttpServer())
      .get('/self-heal/commits')
      .expect(200);
    expect(commitsRes.body.count).toBeGreaterThan(0);
  });
});
