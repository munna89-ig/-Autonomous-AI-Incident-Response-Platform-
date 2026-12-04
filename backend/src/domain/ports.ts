import type { Fields } from './events.js';

export interface TimeWindow {
  start: string;
  end: string;
}

export interface Evidence {
  id: string;
  source: string;
  timestamp: string;
  attributes: Fields;
}

export interface EvidenceResult {
  records: Evidence[];
  gaps: string[];
}

export interface MetricsQuery {
  queryMetrics(
    metric: string,
    labels: Record<string, string>,
    window: TimeWindow,
  ): Promise<EvidenceResult>;
}

export interface LogQuery {
  queryLogs(service: string, window: TimeWindow): Promise<EvidenceResult>;
}

export interface TraceQuery {
  getTrace(traceId: string): Promise<EvidenceResult>;
}

export interface ChangeEventQuery {
  listChanges(object: string, window: TimeWindow): Promise<EvidenceResult>;
}

export interface RemediationCommand {
  idempotencyKey: string;
  target: string;
  precondition: Fields;
  parameters: Fields;
}

export interface Remediation {
  execute(command: RemediationCommand): Promise<Fields>;
  undo(command: RemediationCommand): Promise<Fields>;
}

export interface Reasoning {
  propose(
    evidence: readonly Evidence[],
  ): Promise<{ summary: string; evidenceIds: string[] }>;
}

export interface Clock {
  now(): Date;
}

export interface NotificationPort {
  deliver(messageId: string, topic: string, payload: Fields): Promise<void>;
}

export interface IncidentCommand {
  submit(
    incidentId: string,
    command: string,
    idempotencyKey: string,
    input: Fields,
  ): Promise<Fields>;
}
