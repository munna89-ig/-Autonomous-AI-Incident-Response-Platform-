import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PhaseOne1796256000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      CREATE SCHEMA cha_bagan_ops;
      CREATE TABLE cha_bagan_ops.events (
        stream text NOT NULL, version integer NOT NULL CHECK (version > 0),
        type text NOT NULL, payload jsonb NOT NULL,
        recorded_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (stream, version)
      );
      CREATE TABLE cha_bagan_ops.idempotency_keys (
        stream text NOT NULL, key text NOT NULL, fingerprint text NOT NULL,
        result jsonb NOT NULL, PRIMARY KEY (stream, key)
      );
      CREATE TABLE cha_bagan_ops.outbox (
        id uuid PRIMARY KEY, stream text NOT NULL, type text NOT NULL,
        payload jsonb NOT NULL, delivered_at timestamptz
      );
      CREATE INDEX outbox_pending ON cha_bagan_ops.outbox (id) WHERE delivered_at IS NULL;
      CREATE TABLE cha_bagan_ops.notifications (
        message_id uuid PRIMARY KEY REFERENCES cha_bagan_ops.outbox(id),
        stream text NOT NULL, type text NOT NULL, payload jsonb NOT NULL
      );
    `);
  }

  async down(runner: QueryRunner) {
    await runner.query(`
      DROP TABLE cha_bagan_ops.notifications, cha_bagan_ops.outbox,
        cha_bagan_ops.idempotency_keys, cha_bagan_ops.events;
      DROP SCHEMA cha_bagan_ops;
    `);
  }
}
