import type {
  CreateUserRecord,
  PasswordResetTokenRecord,
  User,
} from '../../entities/user.entity.js';

export interface UserRepository {
  findById(id: string): Promise<User | null>;
  findByEmail(email: string): Promise<User | null>;
  listAll(): Promise<User[]>;
  updateLastLogin(id: string, at: Date): Promise<void>;
  create?(record: CreateUserRecord): Promise<User>;
  updatePassword?(id: string, passwordHash: string, at: Date): Promise<void>;
  updateProfile?(
    id: string,
    input: { fullName: string; avatarUrl: string | null },
    at: Date,
  ): Promise<User | null>;
}

export interface PasswordResetRepository {
  createToken(record: PasswordResetTokenRecord): Promise<void>;
  findActiveByTokenHash(
    tokenHash: string,
    now: Date,
  ): Promise<PasswordResetTokenRecord | null>;
  markUsed(id: string, usedAt: Date): Promise<void>;
  invalidateForUser(userId: string, usedAt: Date): Promise<void>;
}
