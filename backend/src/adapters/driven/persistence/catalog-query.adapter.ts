import type { DataSource } from 'typeorm';
import type { CatalogQuery } from '../../../domain/ports/driven/catalog-query.port.js';
import type {
  Fields,
  RecordedEvent,
} from '../../../domain/entities/audit-event.entity.js';
export class PostgresCatalog implements CatalogQuery {
  constructor(private readonly db: DataSource) {}
  services(): ReturnType<CatalogQuery['services']> {
    return this.db.query(
      'SELECT s.*, p.initial_target, p.target_override FROM cha_bagan_ops.services s JOIN cha_bagan_ops.service_slos p ON s.id=p.service ORDER BY s.id',
    );
  }
  controlPlaneObjects(): ReturnType<CatalogQuery['controlPlaneObjects']> {
    return this.db.query(
      'SELECT id, service FROM cha_bagan_ops.control_plane_objects ORDER BY id',
    );
  }
  incidents(limit: number): ReturnType<CatalogQuery['incidents']> {
    return this.db.query(
      `SELECT stream, max(version)::int AS version, min(recorded_at) AS opened_at
       FROM cha_bagan_ops.events WHERE stream LIKE 'incident/%'
       GROUP BY stream ORDER BY min(recorded_at) DESC LIMIT $1`,
      [limit],
    );
  }
  async eventsForStreams(
    streams: readonly string[],
  ): Promise<Map<string, RecordedEvent[]>> {
    const grouped = new Map<string, RecordedEvent[]>();
    if (!streams.length) return grouped;
    const rows = (await this.db.query(
      `SELECT stream, version, type, payload, recorded_at AS "recordedAt"
       FROM cha_bagan_ops.events
       WHERE stream = ANY($1::text[])
       ORDER BY stream, version ASC`,
      [streams],
    )) as (RecordedEvent & { stream: string })[];
    for (const row of rows) {
      const event: RecordedEvent = {
        version: row.version,
        type: row.type,
        payload: row.payload,
        recordedAt: row.recordedAt,
      };
      const list = grouped.get(row.stream);
      if (list) list.push(event);
      else grouped.set(row.stream, [event]);
    }
    return grouped;
  }
  async setTarget(service: string, target: number) {
    const [, count] = await this.db.query(
      'UPDATE cha_bagan_ops.service_slos SET target_override=$2 WHERE service=$1 RETURNING service',
      [service, target],
    );
    return count > 0;
  }
  observations(
    stream: string | undefined,
    limit: number,
    offset: number,
  ): Promise<Fields[]> {
    return this.db.query(
      'SELECT stream, observation FROM cha_bagan_ops.observations WHERE ($1::text IS NULL OR stream=$1) ORDER BY stream, version, position LIMIT $2 OFFSET $3',
      [stream ?? null, limit, offset],
    );
  }
  revisions(limit: number, offset: number): Promise<Fields[]> {
    return this.db.query(
      `SELECT e.stream, r.revision FROM cha_bagan_ops.events e
      CROSS JOIN LATERAL jsonb_array_elements(e.payload->'evidence'->'config_revisions') WITH ORDINALITY r(revision, position)
      WHERE e.type='fixture.loaded' ORDER BY e.stream,e.version,r.position LIMIT $1 OFFSET $2`,
      [limit, offset],
    );
  }
  async ready() {
    const [row] = await this.db.query(
      "SELECT EXISTS (SELECT 1 FROM cha_bagan_ops.worker_heartbeat WHERE last_seen > now() - interval '15 seconds') AS ready",
    );
    return row.ready === true;
  }
}
