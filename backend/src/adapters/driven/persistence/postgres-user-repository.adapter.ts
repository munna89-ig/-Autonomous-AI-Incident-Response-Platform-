import type { DataSource } from 'typeorm';
import {
  type CreateUserRecord,
  isTeam,
  toUserRole,
  type User,
} from '../../../domain/entities/user.entity.js';
import type { UserRepository } from '../../../domain/ports/driven/user-repository.port.js';

interface DbUserRow {
  id: string;
  full_name: string;
  email: string;
  password_hash: string;
  role: string;
  team_id: string | null;
  avatar_url: string | null;
  is_active: boolean;
  last_login_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function extractReturningRow<T>(result: unknown): T | null {
  if (!Array.isArray(result) || result.length === 0) return null;
  const first: unknown = result[0];
  // TypeORM returns [rows[], affectedCount] for PostgreSQL UPDATE/DELETE ... RETURNING
  // and rows[] directly for SELECT and INSERT ... RETURNING.
  if (Array.isArray(first)) {
    return (first[0] as T | undefined) ?? null;
  }
  return first as T;
}

function mapUser(row: DbUserRow): User {
  const role = toUserRole(row.role);
  if (!role) {
    throw new Error(`Invalid persisted user role "${row.role}" for ${row.id}`);
  }
  return {
    id: row.id,
    fullName: row.full_name,
    email: row.email,
    passwordHash: row.password_hash,
    role,
    teamId: isTeam(row.team_id) ? row.team_id : null,
    avatarUrl: row.avatar_url ?? null,
    isActive: Boolean(row.is_active),
    lastLoginAt: row.last_login_at ? new Date(row.last_login_at) : null,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

const SELECT_USER_COLUMNS = `
  SELECT
    id::text AS id,
    full_name,
    email,
    password_hash,
    role,
    team_id,
    avatar_url,
    is_active,
    last_login_at,
    created_at,
    updated_at
  FROM cha_bagan_ops.users
`;

export class PostgresUserRepository implements UserRepository {
  constructor(private readonly db: DataSource) {}

  async findById(id: string): Promise<User | null> {
    const rows = (await this.db.query(
      `${SELECT_USER_COLUMNS} WHERE id::text = $1 LIMIT 1`,
      [id],
    )) as DbUserRow[];
    return rows[0] ? mapUser(rows[0]) : null;
  }

  async findByEmail(email: string): Promise<User | null> {
    const rows = (await this.db.query(
      `${SELECT_USER_COLUMNS} WHERE LOWER(email) = LOWER($1) LIMIT 1`,
      [email.trim()],
    )) as DbUserRow[];
    return rows[0] ? mapUser(rows[0]) : null;
  }

  async listAll(): Promise<User[]> {
    const rows = (await this.db.query(
      `${SELECT_USER_COLUMNS} ORDER BY created_at ASC`,
    )) as DbUserRow[];
    return rows.map(mapUser);
  }

  async updateLastLogin(id: string, at: Date): Promise<void> {
    await this.db.query(
      `UPDATE cha_bagan_ops.users SET last_login_at = $2, updated_at = $2 WHERE id::text = $1`,
      [id, at.toISOString()],
    );
  }

  async create(record: CreateUserRecord): Promise<User> {
    try {
      const result: unknown = await this.db.query(
        `INSERT INTO cha_bagan_ops.users (
          id, full_name, email, password_hash, role, team_id, avatar_url,
          is_active, last_login_at, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        RETURNING
          id::text AS id,
          full_name,
          email,
          password_hash,
          role,
          team_id,
          avatar_url,
          is_active,
          last_login_at,
          created_at,
          updated_at`,
        [
          record.id,
          record.fullName,
          record.email,
          record.passwordHash,
          record.role,
          record.teamId,
          record.avatarUrl,
          record.isActive,
          record.lastLoginAt ? record.lastLoginAt.toISOString() : null,
          record.createdAt.toISOString(),
          record.updatedAt.toISOString(),
        ],
      );
      const created = extractReturningRow<DbUserRow>(result);
      if (!created) {
        throw new Error('Failed to create user record');
      }
      return mapUser(created);
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (code === '23505') {
        throw new Error('User with this email already exists (23505)');
      }
      throw err;
    }
  }

  async updatePassword(
    id: string,
    passwordHash: string,
    at: Date,
  ): Promise<void> {
    await this.db.query(
      `UPDATE cha_bagan_ops.users SET password_hash = $2, updated_at = $3 WHERE id::text = $1`,
      [id, passwordHash, at.toISOString()],
    );
  }

  async updateProfile(
    id: string,
    input: { fullName: string; avatarUrl: string | null },
    at: Date,
  ): Promise<User | null> {
    const result: unknown = await this.db.query(
      `UPDATE cha_bagan_ops.users
       SET full_name = $2, avatar_url = $3, updated_at = $4
       WHERE id::text = $1
       RETURNING
         id::text AS id,
         full_name,
         email,
         password_hash,
         role,
         team_id,
         avatar_url,
         is_active,
         last_login_at,
         created_at,
         updated_at`,
      [id, input.fullName, input.avatarUrl, at.toISOString()],
    );
    const updated = extractReturningRow<DbUserRow>(result);
    return updated ? mapUser(updated) : null;
  }
}
