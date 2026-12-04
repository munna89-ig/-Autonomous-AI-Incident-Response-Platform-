import type { DataSource } from 'typeorm';
import type { TokenRevocationStore } from '../../../domain/ports/driven/auth-tokens.port.js';

const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS cha_bagan_ops.revoked_tokens (
    jti TEXT PRIMARY KEY,
    user_id UUID NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;
const CREATE_INDEX = `CREATE INDEX IF NOT EXISTS idx_cha_bagan_revoked_tokens_expires
  ON cha_bagan_ops.revoked_tokens (expires_at)`;

/**
 * Signed-out tokens, shared by every API replica. Rows only matter until the
 * token itself expires, so expired rows are pruned on write.
 */
export class PostgresTokenRevocationStore implements TokenRevocationStore {
  private ready?: Promise<void>;

  constructor(private readonly db: DataSource) {}

  /** The migration creates the table; this keeps auth working before it has been run. */
  private ensureTable() {
    this.ready ??= (async () => {
      await this.db.query(CREATE_TABLE);
      await this.db.query(CREATE_INDEX);
    })().catch((err: unknown) => {
      this.ready = undefined;
      throw err;
    });
    return this.ready;
  }

  async revoke(
    jti: string,
    userId: string | null,
    expiresAt: Date,
  ): Promise<void> {
    await this.ensureTable();
    await this.db.query(
      `INSERT INTO cha_bagan_ops.revoked_tokens (jti, user_id, expires_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (jti) DO NOTHING`,
      [jti, userId, expiresAt.toISOString()],
    );
    await this.db.query(
      `DELETE FROM cha_bagan_ops.revoked_tokens WHERE expires_at < now()`,
    );
  }

  async isRevoked(jti: string): Promise<boolean> {
    await this.ensureTable();
    const rows = (await this.db.query(
      `SELECT 1 FROM cha_bagan_ops.revoked_tokens
       WHERE jti = $1 AND expires_at > now() LIMIT 1`,
      [jti],
    )) as unknown[];
    return rows.length > 0;
  }
}
