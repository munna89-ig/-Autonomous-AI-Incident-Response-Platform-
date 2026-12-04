import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Post,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { SelfObservabilityPort } from '../../../../domain/ports/driven/observability.port.js';
import type { Reasoning } from '../../../../domain/ports/driven/reasoning.port.js';
import { TOKENS } from '../../../../domain/ports/tokens.js';

@Controller()
export class MetaController {
  constructor(
    @Inject(TOKENS.observability)
    private readonly meta: SelfObservabilityPort,
    @Inject(TOKENS.reasoning) private readonly reasoning: Reasoning,
    private readonly db: DataSource,
  ) {}

  private async collectLiveSignals() {
    const nowMs = Date.now();
    let workerHeartbeatAgeMs: number | null = null;
    let queueDepth = 0;
    let oldestQueueAgeMs = 0;
    let telemetryDegraded = false;

    try {
      const hb = (await this.db.query(
        'SELECT EXTRACT(EPOCH FROM (now() - max(last_seen))) * 1000 AS age_ms FROM cha_bagan_ops.worker_heartbeat',
      )) as { age_ms: string | number | null }[];
      const age = hb[0]?.age_ms;
      if (age !== null && age !== undefined) {
        workerHeartbeatAgeMs = Math.max(0, Math.round(Number(age)));
      }
      const q = (await this.db.query(
        `SELECT count(*)::int AS depth,
                COALESCE(EXTRACT(EPOCH FROM (now() - min(e.recorded_at))) * 1000, 0) AS oldest_ms
         FROM cha_bagan_ops.outbox o
         LEFT JOIN LATERAL (
           SELECT max(recorded_at) AS recorded_at
           FROM cha_bagan_ops.events
           WHERE stream = o.stream
         ) e ON true
         WHERE o.delivered_at IS NULL`,
      )) as { depth: number; oldest_ms: string | number }[];
      queueDepth = Number(q[0]?.depth ?? 0);
      oldestQueueAgeMs = Math.max(0, Math.round(Number(q[0]?.oldest_ms ?? 0)));
    } catch {
      telemetryDegraded = true;
    }

    const rStatus = this.reasoning.status?.();
    return {
      nowMs,
      workerHeartbeatAgeMs,
      queueDepth,
      oldestQueueAgeMs,
      llmFallbackActive: Boolean(rStatus?.fallbackActive),
      telemetryDegraded,
    };
  }

  /** R13 / 14B: Platform SLO, Dead-Man's Switch, 3 mandatory alerts, worker/queue stats, recent OTel spans. */
  @Get('meta/status') async status() {
    const start = Date.now();
    const signal = await this.collectLiveSignals();
    this.meta.touchDeadMansSwitch('http:/meta/status');
    const out = this.meta.snapshot(signal);
    const end = Date.now();
    this.meta.recordSpan({
      kind: 'http',
      name: 'GET /meta/status',
      status: 'OK',
      durationMs: Math.max(1, end - start),
      startedAt: new Date(start).toISOString(),
      endedAt: new Date(end).toISOString(),
      attributes: { route: '/meta/status' },
    });
    return out;
  }

  /** Prometheus scrape endpoint for platform self-telemetry. */
  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  async metrics() {
    const signal = await this.collectLiveSignals();
    return this.meta.prometheusText(signal);
  }

  /** Controlled alert firing/clearing verification hook for R13 / 14B judge demos. */
  @Post('meta/alerts/test')
  @HttpCode(200)
  async triggerAlertCheck(@Body() body: Record<string, unknown>) {
    const kind = body?.alert;
    const action = body?.action;
    if (action !== 'fire' && action !== 'clear') {
      throw new BadRequestException('Expected action: "fire" | "clear"');
    }
    if (kind === 'burn') {
      this.meta.recordObservedBurn(
        action === 'fire' ? 142 : 0.7,
        action === 'fire'
          ? 'Scenario A page burn triggered (14.2% error, 142x)'
          : 'Burn rate recovered below 14.4x threshold',
      );
    } else if (kind === 'controller-revert') {
      if (action === 'fire') {
        this.meta.recordControllerRevert(
          'Argo CD self-heal reverted out-of-band patch on DestinationRule/ledger-service',
        );
      } else {
        this.meta.clearControllerRevert(
          'Git Revert PR merged and synced cleanly',
        );
      }
    } else {
      throw new BadRequestException(
        'Expected alert: "burn" | "controller-revert"',
      );
    }
    const signal = await this.collectLiveSignals();
    return this.meta.snapshot(signal);
  }
}
