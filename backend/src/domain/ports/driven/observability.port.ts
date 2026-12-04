import type { Fields } from '../../entities/audit-event.entity.js';

export type TelemetrySpanKind = 'stage' | 'tool' | 'llm' | 'http';

export interface PlatformSpan {
  traceId: string;
  spanId: string;
  kind: TelemetrySpanKind;
  name: string;
  status: 'OK' | 'ERROR';
  durationMs: number;
  startedAt: string;
  endedAt: string;
  attributes: Fields;
}

export interface PlatformLogRecord {
  timestamp: string;
  severity: 'INFO' | 'WARN' | 'ERROR';
  body: string;
  traceId?: string;
  attributes: Fields;
}

export interface SelfObservabilityPort {
  recordSpan(span: Omit<PlatformSpan, 'traceId' | 'spanId'> & {
    traceId?: string;
    spanId?: string;
  }): PlatformSpan;
  recordLog(log: PlatformLogRecord): void;
  recordActionOutcome(ok: boolean): void;
  recordLlmCall(input: {
    durationMs: number;
    tokens: number;
    fallback: boolean;
    ok: boolean;
    model?: string;
  }): void;
  recordControllerRevert(detail: string): void;
  clearControllerRevert(detail: string): void;
  recordObservedBurn(burnRate: number, detail: string): void;
  touchDeadMansSwitch(source: string): void;
  snapshot(input: {
    nowMs: number;
    workerHeartbeatAgeMs: number | null;
    queueDepth: number;
    oldestQueueAgeMs: number;
    llmFallbackActive: boolean;
    telemetryDegraded: boolean;
  }): Fields;
  prometheusText(input: {
    nowMs: number;
    workerHeartbeatAgeMs: number | null;
    queueDepth: number;
    oldestQueueAgeMs: number;
    llmFallbackActive: boolean;
    telemetryDegraded: boolean;
  }): string;
}
