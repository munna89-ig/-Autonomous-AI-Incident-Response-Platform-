import type { DataSource } from 'typeorm';
import type { PasswordResetTokenRecord } from '../../../domain/entities/user.entity.js';
import type { PasswordResetRepository } from '../../../domain/ports/driven/user-repository.port.js';

interface DbPasswordResetRow {
  id: string;
  user_id: string;
  token_hash: string;
  expires_at: Date | string;
  used_at: Date | string | null;
  created_at: Date | string;
}

function mapToken(row: DbPasswordResetRow): PasswordResetTokenRecord {
  return {
    id: row.id,
    userId: row.user_id,
    tokenHash: row.token_hash,
    expiresAt: new Date(row.expires_at),
    usedAt: row.used_at ? new Date(row.used_at) : null,
    createdAt: new Date(row.created_at),
  };
}

export class PostgresPasswordResetRepository
  implements PasswordResetRepository
{
  constructor(private readonly db: DataSource) {}

  async createToken(record: PasswordResetTokenRecord): Promise<void> {
    await this.db.query(
      `INSERT INTO cha_bagan_ops.password_reset_tokens (
        id, user_id, token_hash, expires_at, used_at, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        record.id,
        record.userId,
        record.tokenHash,
        record.expiresAt.toISOString(),
        record.usedAt ? record.usedAt.toISOString() : null,
        record.createdAt.toISOString(),
      ],
    );
  }

  async findActiveByTokenHash(
    tokenHash: string,
    now: Date,
  ): Promise<PasswordResetTokenRecord | null> {
    const rows = (await this.db.query(
      `SELECT
        id::text AS id,
        user_id::text AS user_id,
        token_hash,
        expires_at,
        used_at,
        created_at
      FROM cha_bagan_ops.password_reset_tokens
      WHERE token_hash = $1
        AND used_at IS NULL
        AND expires_at > $2
      LIMIT 1`,
      [tokenHash, now.toISOString()],
    )) as DbPasswordResetRow[];
    return rows[0] ? mapToken(rows[0]) : null;
  }

  async markUsed(id: string, usedAt: Date): Promise<void> {
    await this.db.query(
      `UPDATE cha_bagan_ops.password_reset_tokens
       SET used_at = $2
       WHERE id::text = $1 AND used_at IS NULL`,
      [id, usedAt.toISOString()],
    );
  }

  async invalidateForUser(userId: string, usedAt: Date): Promise<void> {
    await this.db.query(
      `UPDATE cha_bagan_ops.password_reset_tokens
       SET used_at = $2
       WHERE user_id::text = $1 AND used_at IS NULL`,
      [userId, usedAt.toISOString()],
    );
  }
}
