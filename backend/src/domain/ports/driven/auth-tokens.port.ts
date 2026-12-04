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
  sign(claims: Omit<AuthTokenClaims, 'iat' | 'exp' | 'jti'>, ttlSeconds?: number): string;
  verify(token: string): AuthTokenClaims | null;
  revoke(token: string): void;
}

export interface AuthCryptoPort {
  generateId(): string;
  generateResetToken(): string;
  hashToken(rawToken: string): string;
}
