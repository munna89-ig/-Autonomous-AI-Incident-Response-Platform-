import type {
  DomainEvent,
  Fields,
  RecordedEvent,
} from '../../entities/audit-event.entity.js';
export interface AppendCommand {
  stream: string;
  expectedVersion: number;
  key: string;
  fingerprint: string;
  events: DomainEvent[];
  messages: DomainEvent[];
  result: Fields;
}
export interface AuditStore {
  append(command: AppendCommand): Promise<Fields>;
  read(stream: string): Promise<RecordedEvent[]>;
}
