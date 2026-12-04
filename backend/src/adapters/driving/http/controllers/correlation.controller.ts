import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Query,
} from '@nestjs/common';
import type { AuditStore } from '../../../../domain/ports/driven/audit-store.port.js';
import type { Clock } from '../../../../domain/ports/driven/clock.port.js';
import type { LogQuery } from '../../../../domain/ports/driven/log-query.port.js';
import type { MetricsQuery } from '../../../../domain/ports/driven/metrics-query.port.js';
import type { TraceQuery } from '../../../../domain/ports/driven/trace-query.port.js';
import { TOKENS } from '../../../../domain/ports/tokens.js';
import {
  collectEvidence,
  correlateStream,
  healthStatus,
} from '../../../../domain/use-cases/collect-correlate.js';
import { StreamNotFoundError } from '../../../../domain/use-cases/slo-evaluation.js';
import { adapterConfig } from '../../../../config/config.loader.js';

const MAX_WINDOW_MS = 24 * 3600_000;

@Controller()
export class CorrelationController {
  constructor(
    @Inject(TOKENS.auditStore) private readonly store: AuditStore,
    @Inject(TOKENS.clock) private readonly clock: Clock,
    @Inject(TOKENS.metrics) private readonly metrics: MetricsQuery,
    @Inject(TOKENS.logs) private readonly logs: LogQuery,
    @Inject(TOKENS.traces) private readonly traces: TraceQuery,
  ) {}

  @Get('correlate') async correlate(@Query('stream') stream?: string) {
    if (!stream?.trim())
      throw new BadRequestException('Expected a stream query parameter');
    return correlateStream(this.store, stream).catch((err: unknown) => {
      if (err instanceof StreamNotFoundError)
        throw new NotFoundException(err.message);
      throw err;
    });
  }

  @Get('telemetry/status') async status() {
    return {
      telemetry: adapterConfig().telemetry,
      ...(await healthStatus(this.store, this.clock)),
    };
  }

  @Get('telemetry/evidence') async evidence(
    @Query('service') service?: string,
    @Query('start') start?: string,
    @Query('end') end?: string,
    @Query('metric') metric?: string,
    @Query('traceId') traceId?: string,
    @Query('traceql') traceql?: string,
  ) {
    if (!service || !/^[a-zA-Z0-9._-]+$/.test(service))
      throw new BadRequestException('Expected a service name');
    const endMs = end ? Date.parse(end) : this.clock.now().getTime();
    const startMs = start ? Date.parse(start) : endMs - 15 * 60_000;
    if (
      !Number.isFinite(startMs) ||
      !Number.isFinite(endMs) ||
      startMs >= endMs
    )
      throw new BadRequestException('Expected ISO start < end');
    if (endMs - startMs > MAX_WINDOW_MS)
      throw new BadRequestException(
        'Window limited to 24 hours to bound query load',
      );
    if (traceId && !/^[0-9a-f]{32}$/.test(traceId))
      throw new BadRequestException('traceId must be 32 lower-case hex digits');
    if (metric && !/^[a-zA-Z_:][a-zA-Z0-9_:]*$/.test(metric))
      throw new BadRequestException('Invalid metric name');
    return collectEvidence(
      { metrics: this.metrics, logs: this.logs, traces: this.traces },
      this.store,
      this.clock,
      {
        service,
        window: {
          start: new Date(startMs).toISOString(),
          end: new Date(endMs).toISOString(),
        },
        metric,
        traceId,
        traceql,
      },
    );
  }
}
