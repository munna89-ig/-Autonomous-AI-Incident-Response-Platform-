import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PasswordResetTokens1796256003000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS cha_bagan_ops.password_reset_tokens (
        id UUID PRIMARY KEY,
        user_id UUID NOT NULL REFERENCES cha_bagan_ops.users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TIMESTAMPTZ NOT NULL,
        used_at TIMESTAMPTZ NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_cha_bagan_pwd_reset_user ON cha_bagan_ops.password_reset_tokens (user_id)`,
    );
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_cha_bagan_pwd_reset_expires ON cha_bagan_ops.password_reset_tokens (expires_at)`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS cha_bagan_ops.password_reset_tokens`);
  }
}
