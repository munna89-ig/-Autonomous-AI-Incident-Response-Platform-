import type { DataSource } from 'typeorm';
import {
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
}
