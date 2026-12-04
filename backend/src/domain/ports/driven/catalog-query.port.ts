import type {
  Fields,
  RecordedEvent,
} from '../../entities/audit-event.entity.js';
export interface CatalogQuery {
  services(): Promise<
    {
      id: string;
      team: string;
      on_edge_path: boolean;
      initial_target: number;
      target_override: number | null;
    }[]
  >;
  /** Control-plane objects (Kind/name) and the service each belongs to. */
  controlPlaneObjects(): Promise<{ id: string; service: string }[]>;
  /** Incident streams, newest first. */
  incidents(
    limit: number,
  ): Promise<{ stream: string; version: number; opened_at: string }[]>;
  /** Batch-read all events for a list of streams in one query (avoids N+1 under load). */
  eventsForStreams?(
    streams: readonly string[],
  ): Promise<Map<string, RecordedEvent[]>>;
  setTarget(service: string, target: number): Promise<boolean>;
  observations(
    stream: string | undefined,
    limit: number,
    offset: number,
  ): Promise<Fields[]>;
  revisions(limit: number, offset: number): Promise<Fields[]>;
  ready(): Promise<boolean>;
}
