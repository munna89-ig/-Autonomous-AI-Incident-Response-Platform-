import { randomBytes } from 'node:crypto';
import type {
  PlatformLogRecord,
  PlatformSpan,
  SelfObservabilityPort,
} from '../../../domain/ports/driven/observability.port.js';
import {
  MetaObservabilityCore,
  type MetaSignalInput,
} from '../../../domain/observability/meta.js';

const hex = (bytes: number) => randomBytes(bytes).toString('hex');

/**
 * Driven OTel Self-Telemetry Adapter (R13).
 * Aggregates platform spans, logs, metrics, SLO, dead-man's switch, and the 3 mandatory
 * 14B alerts in MetaObservabilityCore, and exports spans/logs non-blockingly via OTLP/HTTP
 * to the local OpenTelemetry Collector when OTEL_EXPORTER_OTLP_ENDPOINT is reachable.
 */
export class OtelSelfTelemetryAdapter implements SelfObservabilityPort {
  private readonly core: MetaObservabilityCore;
  private readonly otlpEndpoint: string | null;
  private inFlightExports = 0;
  private readonly maxInFlightExports = 8;

  constructor(otlpEndpoint?: string) {
    this.core = new MetaObservabilityCore(Date.now());
    this.otlpEndpoint =
      otlpEndpoint ?? process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() ?? null;
  }

  recordSpan(
    span: Omit<PlatformSpan, 'traceId' | 'spanId'> & {
      traceId?: string;
      spanId?: string;
    },
  ): PlatformSpan {
    const full: PlatformSpan = {
      ...span,
      traceId: span.traceId ?? hex(16),
      spanId: span.spanId ?? hex(8),
    };
    this.core.recordSpan(full);
    this.core.touchDeadMansSwitch(Date.now(), `span:${full.kind}:${full.name}`);
    this.exportOtlpSpan(full);
    return full;
  }

  recordLog(log: PlatformLogRecord): void {
    this.core.recordLog(log);
    this.exportOtlpLog(log);
  }

  recordActionOutcome(ok: boolean): void {
    this.core.recordActionOutcome(ok);
  }

  recordLlmCall(input: {
    durationMs: number;
    tokens: number;
    fallback: boolean;
    ok: boolean;
    model?: string;
  }): void {
    this.core.recordLlmCall(input);
    const ended = new Date();
    const started = new Date(ended.getTime() - Math.max(0, input.durationMs));
    this.recordSpan({
      kind: 'llm',
      name: input.model ? `llm:${input.model}` : 'llm:reasoning',
      status: input.ok ? 'OK' : 'ERROR',
      durationMs: input.durationMs,
      startedAt: started.toISOString(),
      endedAt: ended.toISOString(),
      attributes: {
        tokens: input.tokens,
        fallback: input.fallback,
        model: input.model ?? 'rules',
      },
    });
  }

  recordControllerRevert(detail: string): void {
    this.core.recordControllerRevert(detail);
  }

  clearControllerRevert(detail: string): void {
    this.core.clearControllerRevert(detail);
  }

  recordObservedBurn(burnRate: number, detail: string): void {
    this.core.recordObservedBurn(burnRate, detail);
  }

  touchDeadMansSwitch(source: string): void {
    this.core.touchDeadMansSwitch(Date.now(), source);
  }

  snapshot(input: MetaSignalInput) {
    return this.core.toSnapshotFields(input);
  }

  prometheusText(input: MetaSignalInput): string {
    return this.core.formatPrometheus(input);
  }

  /** Non-blocking OTLP/HTTP trace export (bounded concurrency; never amplifies load). */
  private exportOtlpSpan(span: PlatformSpan) {
    if (!this.otlpEndpoint || this.inFlightExports >= this.maxInFlightExports)
      return;
    this.inFlightExports += 1;
    const startNano = `${BigInt(Date.parse(span.startedAt)) * 1_000_000n}`;
    const endNano = `${BigInt(Date.parse(span.endedAt)) * 1_000_000n}`;
    const body = {
      resourceSpans: [
        {
          resource: {
            attributes: [
              {
                key: 'service.name',
                value: { stringValue: 'cha-bagan-ops-platform' },
              },
            ],
          },
          scopeSpans: [
            {
              scope: { name: 'cha-bagan-ops.meta' },
              spans: [
                {
                  traceId: span.traceId,
                  spanId: span.spanId,
                  name: `${span.kind}.${span.name}`,
                  kind: 1,
                  startTimeUnixNano: startNano,
                  endTimeUnixNano: endNano,
                  status: { code: span.status === 'OK' ? 1 : 2 },
                },
              ],
            },
          ],
        },
      ],
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    fetch(`${this.otlpEndpoint.replace(/\/$/, '')}/v1/traces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify(body),
    })
      .catch(() => undefined)
      .finally(() => {
        clearTimeout(timer);
        this.inFlightExports = Math.max(0, this.inFlightExports - 1);
      });
  }

  private exportOtlpLog(log: PlatformLogRecord) {
    if (!this.otlpEndpoint || this.inFlightExports >= this.maxInFlightExports)
      return;
    this.inFlightExports += 1;
    const timeNano = `${BigInt(Date.parse(log.timestamp)) * 1_000_000n}`;
    const body = {
      resourceLogs: [
        {
          resource: {
            attributes: [
              {
                key: 'service.name',
                value: { stringValue: 'cha-bagan-ops-platform' },
              },
            ],
          },
          scopeLogs: [
            {
              scope: { name: 'cha-bagan-ops.meta' },
              logRecords: [
                {
                  timeUnixNano: timeNano,
                  severityText: log.severity,
                  body: { stringValue: log.body },
                },
              ],
            },
          ],
        },
      ],
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    fetch(`${this.otlpEndpoint.replace(/\/$/, '')}/v1/logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify(body),
    })
      .catch(() => undefined)
      .finally(() => {
        clearTimeout(timer);
        this.inFlightExports = Math.max(0, this.inFlightExports - 1);
      });
  }
}
