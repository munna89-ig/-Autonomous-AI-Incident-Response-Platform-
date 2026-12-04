export type Json =
  null | boolean | number | string | Json[] | { [key: string]: Json };
export type Fields = { [key: string]: Json };

export interface DomainEvent {
  type: string;
  payload: Fields;
}

export interface RecordedEvent extends DomainEvent {
  version: number;
  recordedAt: Date;
}

export interface AppendCommand {
  stream: string;
  expectedVersion: number;
  key: string;
  fingerprint: string;
  events: DomainEvent[];
  messages: DomainEvent[];
  result: Fields;
}

/** State, budget changes and audit history share one ordered stream. */
export interface AuditStore {
  append(command: AppendCommand): Promise<Fields>;
  read(stream: string): Promise<RecordedEvent[]>;
}

export interface NotificationQueue {
  deliverPending(limit: number): Promise<number>;
}
