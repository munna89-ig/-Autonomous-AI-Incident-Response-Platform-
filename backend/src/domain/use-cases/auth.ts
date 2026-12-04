import {
  type AuthenticatedUser,
  type UserResponseDto,
  toUserResponse,
} from '../entities/user.entity.js';
import type {
  PasswordHasher,
  TokenService,
} from '../ports/driven/auth-tokens.port.js';
import type { UserRepository } from '../ports/driven/user-repository.port.js';

export class AuthError extends Error {
  constructor(
    public readonly status: 401 | 403,
    public readonly error: 'UNAUTHORIZED' | 'FORBIDDEN',
    message: string,
  ) {
    super(message);
  }
}

export interface LoginResult {
  accessToken: string;
  tokenType: 'Bearer';
  expiresInSeconds: number;
  user: UserResponseDto;
}

export interface AuthUseCaseDeps {
  users: UserRepository;
  hasher: PasswordHasher;
  tokens: TokenService;
  now?: () => Date;
  tokenTtlSeconds?: number;
}

const DEFAULT_TTL_SECONDS = 60 * 60 * 12;

export async function loginWithEmailPassword(
  deps: AuthUseCaseDeps,
  email: string,
  password: string,
): Promise<LoginResult> {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail || !password) {
    throw new AuthError(
      401,
      'UNAUTHORIZED',
      'Email and password are required',
    );
  }

  const user = await deps.users.findByEmail(normalizedEmail);
  if (!user) {
    throw new AuthError(401, 'UNAUTHORIZED', 'Invalid email or password');
  }
  if (!user.isActive) {
    throw new AuthError(403, 'FORBIDDEN', 'Account is deactivated');
  }

  const valid = await deps.hasher.verify(password, user.passwordHash);
  if (!valid) {
    throw new AuthError(401, 'UNAUTHORIZED', 'Invalid email or password');
  }

  const loginTime = deps.now ? deps.now() : new Date();
  await deps.users.updateLastLogin(user.id, loginTime);
  const updatedUser = {
    ...user,
    lastLoginAt: loginTime,
    updatedAt: loginTime,
  };

  const ttl = deps.tokenTtlSeconds ?? DEFAULT_TTL_SECONDS;
  const accessToken = deps.tokens.sign(
    {
      sub: updatedUser.id,
      email: updatedUser.email,
      role: updatedUser.role,
      teamId: updatedUser.teamId,
    },
    ttl,
  );

  return {
    accessToken,
    tokenType: 'Bearer',
    expiresInSeconds: ttl,
    user: toUserResponse(updatedUser),
  };
}

export async function resolveAuthenticatedUser(
  deps: Pick<AuthUseCaseDeps, 'users' | 'tokens'>,
  bearerToken: string,
): Promise<AuthenticatedUser> {
  const claims = deps.tokens.verify(bearerToken);
  if (!claims) {
    throw new AuthError(
      401,
      'UNAUTHORIZED',
      'Invalid or expired authentication token',
    );
  }

  const user = await deps.users.findById(claims.sub);
  if (!user) {
    throw new AuthError(401, 'UNAUTHORIZED', 'Authenticated user not found');
  }
  if (!user.isActive) {
    throw new AuthError(403, 'FORBIDDEN', 'Account is deactivated');
  }

  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    role: user.role,
    teamId: user.teamId,
    avatarUrl: user.avatarUrl,
    isActive: user.isActive,
  };
}

export async function getCurrentUserProfile(
  deps: Pick<AuthUseCaseDeps, 'users'>,
  userId: string,
): Promise<UserResponseDto> {
  const user = await deps.users.findById(userId);
  if (!user) {
    throw new AuthError(401, 'UNAUTHORIZED', 'Authenticated user not found');
  }
  if (!user.isActive) {
    throw new AuthError(403, 'FORBIDDEN', 'Account is deactivated');
  }
  return toUserResponse(user);
}
