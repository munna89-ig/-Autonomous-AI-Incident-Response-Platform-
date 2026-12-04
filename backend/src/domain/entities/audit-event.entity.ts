export type Json =
  null | boolean | number | string | Json[] | { [key: string]: Json };
export type Fields = { [key: string]: Json };
export interface DomainEvent {
  readonly type: string;
  readonly payload: Fields;
}
export interface RecordedEvent extends DomainEvent {
  readonly version: number;
  readonly recordedAt: Date;
}
