import type { Team, UserRole } from '../../entities/user.entity.js';

export interface PasswordHasher {
  hash(plain: string): Promise<string>;
  verify(plain: string, passwordHash: string): Promise<boolean>;
}

export interface AuthTokenClaims {
  sub: string;
  email: string;
  role: UserRole;
  teamId: Team | null;
  jti?: string;
  iat: number;
  exp: number;
}

export interface TokenService {
  sign(
    claims: Omit<AuthTokenClaims, 'iat' | 'exp' | 'jti'>,
    ttlSeconds?: number,
  ): string;
  verify(token: string): AuthTokenClaims | null;
  /** Signs a token out. Durable implementations persist it so every replica and restart honours it. */
  revoke(token: string): void | Promise<void>;
  /** True when the token was signed out on any replica. Optional for purely in-memory services. */
  isRevoked?(claims: AuthTokenClaims): Promise<boolean>;
}

/** Durable, shared record of signed-out tokens (keyed by the token's jti). */
export interface TokenRevocationStore {
  revoke(jti: string, userId: string | null, expiresAt: Date): Promise<void>;
  isRevoked(jti: string): Promise<boolean>;
}

export interface AuthCryptoPort {
  generateId(): string;
  generateResetToken(): string;
  hashToken(rawToken: string): string;
}
