import type { MigrationInterface, QueryRunner } from 'typeorm';

export class RevokedTokens1796256004000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS cha_bagan_ops.revoked_tokens (
        jti TEXT PRIMARY KEY,
        user_id UUID NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_cha_bagan_revoked_tokens_expires ON cha_bagan_ops.revoked_tokens (expires_at)`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS cha_bagan_ops.revoked_tokens`);
  }
}
