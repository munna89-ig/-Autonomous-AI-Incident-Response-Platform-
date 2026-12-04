import type { MigrationInterface, QueryRunner } from 'typeorm';

export class UserAuthRbac1796256002000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE SCHEMA IF NOT EXISTS cha_bagan_ops`);
    await q.query(`
      CREATE TABLE IF NOT EXISTS cha_bagan_ops.teams (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL
      )
    `);
    await q.query(`
      INSERT INTO cha_bagan_ops.teams (id, name) VALUES
        ('TEAM-PLATFORM', 'Platform Engineering'),
        ('TEAM-PAYMENTS', 'Payments Team'),
        ('TEAM-LEDGER', 'Ledger Team'),
        ('TEAM-SETTLEMENT', 'Settlement Team'),
        ('TEAM-RISK', 'Risk Team')
      ON CONFLICT (id) DO NOTHING
    `);
    await q.query(`
      CREATE TABLE IF NOT EXISTS cha_bagan_ops.users (
        id UUID PRIMARY KEY,
        full_name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK (
          role IN ('SRE', 'PLATFORM_ENGINEER', 'SERVICE_OWNER', 'ENGINEERING_MANAGER')
        ),
        team_id TEXT NULL REFERENCES cha_bagan_ops.teams(id) ON DELETE SET NULL,
        avatar_url TEXT NULL,
        is_active BOOLEAN NOT NULL DEFAULT true,
        last_login_at TIMESTAMPTZ NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await q.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_cha_bagan_users_email_lower ON cha_bagan_ops.users (LOWER(email))`,
    );
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_cha_bagan_users_role ON cha_bagan_ops.users (role)`,
    );
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_cha_bagan_users_team ON cha_bagan_ops.users (team_id)`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS cha_bagan_ops.users`);
    await q.query(`DROP TABLE IF EXISTS cha_bagan_ops.teams`);
  }
}
