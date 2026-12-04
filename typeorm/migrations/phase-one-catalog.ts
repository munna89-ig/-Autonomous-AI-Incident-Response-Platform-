import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PhaseOneCatalog1796256001000 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`
      CREATE TABLE cha_bagan_ops.services (id text PRIMARY KEY, team text NOT NULL, on_edge_path boolean NOT NULL);
      CREATE TABLE cha_bagan_ops.control_plane_objects (id text PRIMARY KEY, service text NOT NULL REFERENCES cha_bagan_ops.services);
      CREATE TABLE cha_bagan_ops.service_slos (service text PRIMARY KEY REFERENCES cha_bagan_ops.services,
        initial_target double precision NOT NULL CHECK(initial_target > 0 AND initial_target <= 1),
        target_override double precision CHECK(target_override > 0 AND target_override <= 1));
      CREATE TABLE cha_bagan_ops.worker_heartbeat (id text PRIMARY KEY, last_seen timestamptz NOT NULL);
      CREATE VIEW cha_bagan_ops.observations AS
        SELECT e.stream, e.version, r.position, r.observation FROM cha_bagan_ops.events e
        CROSS JOIN LATERAL jsonb_array_elements(e.payload->'rows') WITH ORDINALITY r(observation, position)
        WHERE e.type = 'requests.observed';
      CREATE VIEW cha_bagan_ops.incidents AS
        SELECT DISTINCT ON (stream) stream, version, payload->>'status' AS status, recorded_at
        FROM cha_bagan_ops.events WHERE type IN ('incident_detected', 'incident_status_changed')
        ORDER BY stream, version DESC;
    `);
  }
  async down(db: QueryRunner) {
    await db.query(`DROP VIEW cha_bagan_ops.incidents, cha_bagan_ops.observations;
      DROP TABLE cha_bagan_ops.worker_heartbeat, cha_bagan_ops.service_slos, cha_bagan_ops.control_plane_objects, cha_bagan_ops.services;`);
  }
}
