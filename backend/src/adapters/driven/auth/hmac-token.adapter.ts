import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { isTeam, toUserRole } from '../../../domain/entities/user.entity.js';
import type {
  AuthTokenClaims,
  TokenRevocationStore,
  TokenService,
} from '../../../domain/ports/driven/auth-tokens.port.js';

function encodeBase64Url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function decodeBase64Url(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf8');
}

function resolveSigningSecret(explicitSecret?: string): string {
  const configured =
    explicitSecret ?? process.env.AUTH_TOKEN_SECRET ?? process.env.JWT_SECRET;
  if (configured && configured.trim().length >= 16) {
    return configured.trim();
  }
  if (configured && configured.trim().length > 0) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'AUTH_TOKEN_SECRET / JWT_SECRET must be at least 16 characters in production',
      );
    }
    return configured.trim();
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Missing AUTH_TOKEN_SECRET (or JWT_SECRET) in production environment',
    );
  }
  // Ephemeral cryptographically random per-process secret for dev/test when unset.
  return randomBytes(32).toString('hex');
}

export class HmacTokenService implements TokenService {
  private readonly secret: string;
  private readonly revoked = new Map<string, number>();

  constructor(
    secret?: string,
    private readonly nowMs: () => number = () => Date.now(),
    /** Shared store so a logout holds across replicas and restarts. */
    private readonly store?: TokenRevocationStore,
  ) {
    this.secret = resolveSigningSecret(secret);
  }

  private tokenFingerprint(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private pruneRevocations(nowSec: number): void {
    for (const [key, exp] of this.revoked.entries()) {
      if (exp <= nowSec) this.revoked.delete(key);
    }
  }

  sign(
    claims: Omit<AuthTokenClaims, 'iat' | 'exp' | 'jti'>,
    ttlSeconds = 60 * 60 * 12,
  ): string {
    const iat = Math.floor(this.nowMs() / 1000);
    const exp = iat + Math.max(60, Math.floor(ttlSeconds));
    const jti = randomUUID();
    const header = encodeBase64Url(
      JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
    );
    const payload = encodeBase64Url(
      JSON.stringify({
        sub: claims.sub,
        email: claims.email,
        role: claims.role,
        teamId: claims.teamId,
        jti,
        iat,
        exp,
      }),
    );
    const unsigned = `${header}.${payload}`;
    const signature = createHmac('sha256', this.secret)
      .update(unsigned)
      .digest('base64url');
    return `${unsigned}.${signature}`;
  }

  async revoke(token: string): Promise<void> {
    const claims = this.verify(token);
    const key = claims?.jti ?? this.tokenFingerprint(token.trim());
    const exp = claims?.exp ?? Math.floor(this.nowMs() / 1000) + 60 * 60 * 12;
    // Local first: this replica rejects the token immediately even if the store write fails.
    this.revoked.set(key, exp);
    // Only a valid, unexpired token needs a durable record; anything else is already rejected.
    if (this.store && claims?.jti) {
      await this.store.revoke(
        claims.jti,
        claims.sub,
        new Date(claims.exp * 1000),
      );
    }
  }

  async isRevoked(claims: AuthTokenClaims): Promise<boolean> {
    if (!claims.jti) return false;
    if (this.revoked.has(claims.jti)) return true;
    if (!this.store) return false;
    const revoked = await this.store.isRevoked(claims.jti);
    if (revoked) this.revoked.set(claims.jti, claims.exp);
    return revoked;
  }

  verify(token: string): AuthTokenClaims | null {
    if (!token || typeof token !== 'string') return null;
    const trimmed = token.trim();
    const parts = trimmed.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    if (!headerB64 || !payloadB64 || !sigB64) return null;

    let header: Record<string, unknown>;
    try {
      header = JSON.parse(decodeBase64Url(headerB64)) as Record<
        string,
        unknown
      >;
    } catch {
      return null;
    }
    if (header.alg !== 'HS256') return null;
    if (header.typ !== undefined && header.typ !== 'JWT') return null;

    const unsigned = `${headerB64}.${payloadB64}`;
    const expectedSig = createHmac('sha256', this.secret)
      .update(unsigned)
      .digest('base64url');
    const actualBuf = Buffer.from(sigB64, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (
      actualBuf.length !== expectedBuf.length ||
      !timingSafeEqual(actualBuf, expectedBuf)
    ) {
      return null;
    }

    try {
      const parsed = JSON.parse(decodeBase64Url(payloadB64)) as Record<
        string,
        unknown
      >;
      if (
        typeof parsed.sub !== 'string' ||
        typeof parsed.email !== 'string' ||
        typeof parsed.iat !== 'number' ||
        typeof parsed.exp !== 'number'
      ) {
        return null;
      }
      const role = toUserRole(
        typeof parsed.role === 'string' ? parsed.role : null,
      );
      if (!role) return null;

      const nowSec = Math.floor(this.nowMs() / 1000);
      if (parsed.exp <= nowSec) return null;
      this.pruneRevocations(nowSec);

      const jti = typeof parsed.jti === 'string' ? parsed.jti : undefined;
      if (
        (jti && this.revoked.has(jti)) ||
        this.revoked.has(this.tokenFingerprint(trimmed))
      ) {
        return null;
      }

      const teamId =
        typeof parsed.teamId === 'string' && isTeam(parsed.teamId)
          ? parsed.teamId
          : null;

      return {
        sub: parsed.sub,
        email: parsed.email,
        role,
        teamId,
        ...(jti ? { jti } : {}),
        iat: parsed.iat,
        exp: parsed.exp,
      };
    } catch {
      return null;
    }
  }
}
