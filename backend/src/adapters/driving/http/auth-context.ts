import { HttpException } from '@nestjs/common';
import {
  type AuthenticatedUser,
  toOperatorRole,
} from '../../../domain/entities/user.entity.js';
import type { TokenService } from '../../../domain/ports/driven/auth-tokens.port.js';
import type { UserRepository } from '../../../domain/ports/driven/user-repository.port.js';
import {
  AuthError,
  resolveAuthenticatedUser,
} from '../../../domain/use-cases/auth.js';

export type HttpHeaders = Record<string, string | undefined>;

export interface RequestIdentity {
  authenticated: boolean;
  user?: AuthenticatedUser;
  actor: string | undefined;
  operatorRole: string | undefined;
  actorUserId: string | undefined;
  teamId: string | undefined;
}

export function extractBearerToken(headers: HttpHeaders): string | null {
  const raw = headers.authorization ?? headers.Authorization;
  if (!raw || typeof raw !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match?.[1]?.trim() || null;
}

export async function resolveRequestIdentity(
  headers: HttpHeaders,
  users: UserRepository,
  tokens: TokenService,
): Promise<RequestIdentity> {
  const token = extractBearerToken(headers);
  if (!token) {
    return {
      authenticated: false,
      actor: headers['x-operator'],
      operatorRole: headers['x-operator-role'],
      actorUserId: undefined,
      teamId: headers['x-operator-team'],
    };
  }

  try {
    const user = await resolveAuthenticatedUser({ users, tokens }, token);
    return {
      authenticated: true,
      user,
      actor: user.email,
      operatorRole: toOperatorRole(user.role),
      actorUserId: user.id,
      teamId: user.teamId ?? undefined,
    };
  } catch (err) {
    if (err instanceof AuthError) {
      throw new HttpException(
        { error: err.error, message: err.message },
        err.status,
      );
    }
    throw err;
  }
}

export async function requireAuthenticatedIdentity(
  headers: HttpHeaders,
  users: UserRepository,
  tokens: TokenService,
): Promise<RequestIdentity & { authenticated: true; user: AuthenticatedUser }> {
  const token = extractBearerToken(headers);
  if (!token) {
    throw new HttpException(
      { error: 'UNAUTHORIZED', message: 'Missing Bearer token' },
      401,
    );
  }
  const identity = await resolveRequestIdentity(headers, users, tokens);
  if (!identity.authenticated || !identity.user) {
    throw new HttpException(
      { error: 'UNAUTHORIZED', message: 'Authentication required' },
      401,
    );
  }
  return identity as RequestIdentity & {
    authenticated: true;
    user: AuthenticatedUser;
  };
}
