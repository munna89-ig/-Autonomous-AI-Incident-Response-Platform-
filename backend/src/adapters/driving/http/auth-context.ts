import { ForbiddenException, HttpException } from '@nestjs/common';
import {
  checkPermission,
  type Permission,
} from '../../../domain/auth/rbac.js';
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

export function isHeaderAuthAllowed(): boolean {
  return process.env.ALLOW_HEADER_AUTH === 'true';
}

export async function resolveRequestIdentity(
  headers: HttpHeaders,
  users: UserRepository | undefined,
  tokens: TokenService | undefined,
): Promise<RequestIdentity> {
  const token = extractBearerToken(headers);
  if (token) {
    if (!users || !tokens) {
      throw new HttpException(
        { error: 'UNAUTHORIZED', message: 'Authentication service unavailable' },
        401,
      );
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

  if (isHeaderAuthAllowed()) {
    return {
      authenticated: false,
      actor: headers['x-operator'],
      operatorRole: headers['x-operator-role'],
      actorUserId: undefined,
      teamId: headers['x-operator-team'],
    };
  }

  return {
    authenticated: false,
    actor: undefined,
    operatorRole: undefined,
    actorUserId: undefined,
    teamId: undefined,
  };
}

export async function requireAuthenticatedIdentity(
  headers: HttpHeaders,
  users: UserRepository | undefined,
  tokens: TokenService | undefined,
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

/**
 * Requires an authenticated Bearer session by default. When
 * `ALLOW_HEADER_AUTH=true` is explicitly enabled for local/demo scripts,
 * accepts `X-Operator-Role` (still rejecting completely anonymous requests).
 */
export async function requireMutatingIdentity(
  headers: HttpHeaders,
  users: UserRepository | undefined,
  tokens: TokenService | undefined,
): Promise<RequestIdentity> {
  const token = extractBearerToken(headers);
  if (token) {
    return requireAuthenticatedIdentity(headers, users, tokens);
  }
  if (!isHeaderAuthAllowed()) {
    throw new HttpException(
      { error: 'UNAUTHORIZED', message: 'Authentication required' },
      401,
    );
  }
  const identity = await resolveRequestIdentity(headers, users, tokens);
  if (!identity.operatorRole) {
    throw new HttpException(
      {
        error: 'UNAUTHORIZED',
        message: 'Authentication or X-Operator-Role required',
      },
      401,
    );
  }
  return identity;
}

export function assertIdentityPermission(
  identity: RequestIdentity,
  permission: Permission,
  incidentTeamIds: readonly string[] = [],
): void {
  if (!identity.operatorRole) {
    throw new HttpException(
      { error: 'UNAUTHORIZED', message: 'Authentication required' },
      401,
    );
  }
  const authz = checkPermission(
    { role: identity.operatorRole, teamId: identity.teamId ?? null },
    permission,
    incidentTeamIds,
  );
  if (!authz.allowed) {
    throw new ForbiddenException(
      authz.reason ??
        `Role ${identity.operatorRole} is not permitted to perform ${permission}`,
    );
  }
}
