import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  isTeam,
  toUserRole,
} from '../../../domain/entities/user.entity.js';
import type {
  AuthTokenClaims,
  TokenService,
} from '../../../domain/ports/driven/auth-tokens.port.js';

function encodeBase64Url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function decodeBase64Url(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf8');
}

const DEFAULT_DEV_SECRET = 'cha-bagan-ops-dev-auth-secret-change-in-prod';

export class HmacTokenService implements TokenService {
  private readonly secret: string;

  constructor(
    secret = process.env.AUTH_TOKEN_SECRET ??
      process.env.JWT_SECRET ??
      DEFAULT_DEV_SECRET,
    private readonly nowMs: () => number = () => Date.now(),
  ) {
    this.secret = secret;
  }

  sign(
    claims: Omit<AuthTokenClaims, 'iat' | 'exp'>,
    ttlSeconds = 60 * 60 * 12,
  ): string {
    const iat = Math.floor(this.nowMs() / 1000);
    const exp = iat + Math.max(60, Math.floor(ttlSeconds));
    const header = encodeBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payload = encodeBase64Url(
      JSON.stringify({
        sub: claims.sub,
        email: claims.email,
        role: claims.role,
        teamId: claims.teamId,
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

  verify(token: string): AuthTokenClaims | null {
    if (!token || typeof token !== 'string') return null;
    const parts = token.trim().split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    if (!headerB64 || !payloadB64 || !sigB64) return null;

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

      const teamId =
        typeof parsed.teamId === 'string' && isTeam(parsed.teamId)
          ? parsed.teamId
          : null;

      return {
        sub: parsed.sub,
        email: parsed.email,
        role,
        teamId,
        iat: parsed.iat,
        exp: parsed.exp,
      };
    } catch {
      return null;
    }
  }
}
