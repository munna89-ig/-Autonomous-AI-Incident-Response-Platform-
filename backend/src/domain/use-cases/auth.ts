import {
  type AuthenticatedUser,
  type Team,
  UserRole,
  type UserResponseDto,
  isTeam,
  isValidEmail,
  maskEmailAddress,
  normalizeAvatarUrl,
  normalizeEmail,
  toUserResponse,
  toUserRole,
  validateFullName,
  validatePasswordStrength,
} from '../entities/user.entity.js';
import {
  buildPasswordChangedEmail,
  buildPasswordResetEmail,
  buildWelcomeEmail,
} from '../notifications/auth-emails.js';
import type {
  AuthCryptoPort,
  PasswordHasher,
  TokenService,
} from '../ports/driven/auth-tokens.port.js';
import type { TransactionalMailerPort } from '../ports/driven/notification.port.js';
import type {
  PasswordResetRepository,
  UserRepository,
} from '../ports/driven/user-repository.port.js';

export type AuthErrorStatus = 400 | 401 | 403 | 409 | 429 | 503;
export type AuthErrorCode =
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'CONFLICT'
  | 'TOO_MANY_REQUESTS'
  | 'SERVICE_UNAVAILABLE';

export class AuthError extends Error {
  constructor(
    public readonly status: AuthErrorStatus,
    public readonly error: AuthErrorCode,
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

export interface RegisterUserDeps extends AuthUseCaseDeps {
  crypto: AuthCryptoPort;
  mailer?: TransactionalMailerPort;
  appBaseUrl?: string;
}

export interface RegisterUserInput {
  fullName: string;
  email: string;
  password: string;
  role: string;
  teamId?: string | null;
  avatarUrl?: string | null;
  rememberMe?: boolean;
}

export interface PasswordResetDeps {
  users: UserRepository;
  passwordResets: PasswordResetRepository;
  hasher: PasswordHasher;
  crypto: AuthCryptoPort;
  mailer?: TransactionalMailerPort;
  now?: () => Date;
  resetTtlMinutes?: number;
  appBaseUrl?: string;
}

export interface PasswordResetRequestResult {
  ok: true;
  message: string;
}

export interface VerifyResetTokenResult {
  valid: boolean;
  emailMasked?: string;
  expiresAt?: string;
}

const DEFAULT_TTL_SECONDS = 60 * 60 * 12;
const REMEMBER_ME_TTL_SECONDS = 60 * 60 * 24 * 7;
const SESSION_ONLY_TTL_SECONDS = 60 * 60 * 4;
const DEFAULT_RESET_TTL_MINUTES = 30;
const DEFAULT_APP_URL = 'http://localhost:3001';

function resolveAppBaseUrl(appBaseUrl?: string): string {
  const trimmed = appBaseUrl?.trim();
  if (!trimmed) return DEFAULT_APP_URL;
  return trimmed.replace(/\/+$/, '');
}

export async function loginWithEmailPassword(
  deps: AuthUseCaseDeps,
  email: string,
  password: string,
  options?: { rememberMe?: boolean },
): Promise<LoginResult> {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail || !password) {
    throw new AuthError(401, 'UNAUTHORIZED', 'Email and password are required');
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

  const ttl =
    deps.tokenTtlSeconds ??
    (options?.rememberMe === true
      ? REMEMBER_ME_TTL_SECONDS
      : options?.rememberMe === false
        ? SESSION_ONLY_TTL_SECONDS
        : DEFAULT_TTL_SECONDS);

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

export async function registerUser(
  deps: RegisterUserDeps,
  input: RegisterUserInput,
): Promise<LoginResult> {
  if (!deps.users.create) {
    throw new AuthError(
      503,
      'SERVICE_UNAVAILABLE',
      'User registration repository is unavailable',
    );
  }

  const fullName =
    typeof input.fullName === 'string' ? input.fullName.trim() : '';
  if (fullName.length < 2 || fullName.length > 120) {
    throw new AuthError(
      400,
      'BAD_REQUEST',
      'Full name must be between 2 and 120 characters',
    );
  }

  const email =
    typeof input.email === 'string' ? normalizeEmail(input.email) : '';
  if (!isValidEmail(email)) {
    throw new AuthError(
      400,
      'BAD_REQUEST',
      'Please enter a valid email address',
    );
  }

  const passwordIssue = validatePasswordStrength(input.password);
  if (passwordIssue) {
    throw new AuthError(400, 'BAD_REQUEST', passwordIssue);
  }

  const role = toUserRole(input.role);
  if (!role) {
    throw new AuthError(
      400,
      'BAD_REQUEST',
      'Role must be one of SRE, PLATFORM_ENGINEER, SERVICE_OWNER, or ENGINEERING_MANAGER',
    );
  }

  let teamId: Team | null = null;
  if (
    input.teamId !== undefined &&
    input.teamId !== null &&
    String(input.teamId).trim() !== ''
  ) {
    const rawTeam = String(input.teamId).trim();
    if (!isTeam(rawTeam)) {
      throw new AuthError(
        400,
        'BAD_REQUEST',
        'Invalid teamId. Must be one of TEAM-PLATFORM, TEAM-PAYMENTS, TEAM-LEDGER, TEAM-SETTLEMENT, or TEAM-RISK',
      );
    }
    teamId = rawTeam;
  }

  if (role === UserRole.SERVICE_OWNER && !teamId) {
    throw new AuthError(
      400,
      'BAD_REQUEST',
      'SERVICE_OWNER accounts must be assigned to a team',
    );
  }

  const avatarResult = normalizeAvatarUrl(input.avatarUrl);
  if (!avatarResult.ok) {
    throw new AuthError(400, 'BAD_REQUEST', avatarResult.reason);
  }

  const existing = await deps.users.findByEmail(email);
  if (existing) {
    throw new AuthError(
      409,
      'CONFLICT',
      'An account with this email address already exists',
    );
  }

  const now = deps.now ? deps.now() : new Date();
  const passwordHash = await deps.hasher.hash(input.password);

  let created;
  try {
    created = await deps.users.create({
      id: deps.crypto.generateId(),
      fullName,
      email,
      passwordHash,
      role,
      teamId,
      avatarUrl: avatarResult.value,
      isActive: true,
      lastLoginAt: now,
      createdAt: now,
      updatedAt: now,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (
      message.toLowerCase().includes('already exists') ||
      message.includes('23505')
    ) {
      throw new AuthError(
        409,
        'CONFLICT',
        'An account with this email address already exists',
      );
    }
    throw err;
  }

  const ttl =
    deps.tokenTtlSeconds ??
    (input.rememberMe === false
      ? SESSION_ONLY_TTL_SECONDS
      : REMEMBER_ME_TTL_SECONDS);

  const accessToken = deps.tokens.sign(
    {
      sub: created.id,
      email: created.email,
      role: created.role,
      teamId: created.teamId,
    },
    ttl,
  );

  // Best-effort onboarding email; never block account creation on mail failure.
  if (deps.mailer) {
    const loginUrl = `${resolveAppBaseUrl(deps.appBaseUrl)}/login`;
    void deps.mailer
      .sendMail(
        buildWelcomeEmail({
          fullName: created.fullName,
          email: created.email,
          role: created.role,
          teamId: created.teamId,
          loginUrl,
        }),
      )
      .catch(() => undefined);
  }

  return {
    accessToken,
    tokenType: 'Bearer',
    expiresInSeconds: ttl,
    user: toUserResponse(created),
  };
}

export async function requestPasswordReset(
  deps: Pick<
    PasswordResetDeps,
    | 'users'
    | 'passwordResets'
    | 'crypto'
    | 'mailer'
    | 'now'
    | 'resetTtlMinutes'
    | 'appBaseUrl'
  >,
  email: string,
): Promise<PasswordResetRequestResult> {
  const normalizedEmail =
    typeof email === 'string' ? normalizeEmail(email) : '';
  if (!isValidEmail(normalizedEmail)) {
    throw new AuthError(
      400,
      'BAD_REQUEST',
      'Please enter a valid email address',
    );
  }

  const genericResponse: PasswordResetRequestResult = {
    ok: true,
    message:
      'If an active account exists for that email address, password reset instructions have been sent.',
  };

  const user = await deps.users.findByEmail(normalizedEmail);
  if (!user || !user.isActive) {
    return genericResponse;
  }

  if (!deps.mailer) {
    throw new AuthError(
      503,
      'SERVICE_UNAVAILABLE',
      'Email delivery service is not configured. Contact your administrator.',
    );
  }

  const now = deps.now ? deps.now() : new Date();
  const ttlMinutes = Math.max(
    5,
    deps.resetTtlMinutes ?? DEFAULT_RESET_TTL_MINUTES,
  );
  const expiresAt = new Date(now.getTime() + ttlMinutes * 60 * 1000);

  await deps.passwordResets.invalidateForUser(user.id, now);

  const rawToken = deps.crypto.generateResetToken();
  const tokenHash = deps.crypto.hashToken(rawToken);
  const tokenId = deps.crypto.generateId();

  await deps.passwordResets.createToken({
    id: tokenId,
    userId: user.id,
    tokenHash,
    expiresAt,
    usedAt: null,
    createdAt: now,
  });

  const resetUrl = `${resolveAppBaseUrl(deps.appBaseUrl)}/reset-password?token=${encodeURIComponent(rawToken)}`;

  try {
    await deps.mailer.sendMail(
      buildPasswordResetEmail({
        fullName: user.fullName,
        email: user.email,
        resetUrl,
        expiresInMinutes: ttlMinutes,
      }),
    );
  } catch {
    await deps.passwordResets.markUsed(tokenId, now);
    throw new AuthError(
      503,
      'SERVICE_UNAVAILABLE',
      'Unable to deliver password reset email right now. Please try again shortly.',
    );
  }

  return genericResponse;
}

export async function verifyPasswordResetToken(
  deps: Pick<PasswordResetDeps, 'users' | 'passwordResets' | 'crypto' | 'now'>,
  rawToken: string,
): Promise<VerifyResetTokenResult> {
  const trimmed = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (!trimmed || trimmed.length < 16) {
    return { valid: false };
  }

  const now = deps.now ? deps.now() : new Date();
  const tokenHash = deps.crypto.hashToken(trimmed);
  const record = await deps.passwordResets.findActiveByTokenHash(
    tokenHash,
    now,
  );
  if (
    !record ||
    record.usedAt !== null ||
    record.expiresAt.getTime() <= now.getTime()
  ) {
    return { valid: false };
  }

  const user = await deps.users.findById(record.userId);
  if (!user || !user.isActive) {
    return { valid: false };
  }

  return {
    valid: true,
    emailMasked: maskEmailAddress(user.email),
    expiresAt: record.expiresAt.toISOString(),
  };
}

export async function resetPasswordWithToken(
  deps: PasswordResetDeps,
  rawToken: string,
  newPassword: string,
): Promise<{ ok: true; message: string }> {
  if (!deps.users.updatePassword) {
    throw new AuthError(
      503,
      'SERVICE_UNAVAILABLE',
      'Password update repository is unavailable',
    );
  }

  const trimmed = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (!trimmed || trimmed.length < 16) {
    throw new AuthError(
      400,
      'BAD_REQUEST',
      'Reset link is invalid or has expired. Please request a new one.',
    );
  }

  const passwordIssue = validatePasswordStrength(newPassword);
  if (passwordIssue) {
    throw new AuthError(400, 'BAD_REQUEST', passwordIssue);
  }

  const now = deps.now ? deps.now() : new Date();
  const tokenHash = deps.crypto.hashToken(trimmed);
  const record = await deps.passwordResets.findActiveByTokenHash(
    tokenHash,
    now,
  );
  if (
    !record ||
    record.usedAt !== null ||
    record.expiresAt.getTime() <= now.getTime()
  ) {
    throw new AuthError(
      400,
      'BAD_REQUEST',
      'Reset link is invalid or has expired. Please request a new one.',
    );
  }

  const user = await deps.users.findById(record.userId);
  if (!user) {
    throw new AuthError(
      400,
      'BAD_REQUEST',
      'Reset link is invalid or has expired. Please request a new one.',
    );
  }
  if (!user.isActive) {
    throw new AuthError(403, 'FORBIDDEN', 'Account is deactivated');
  }

  const passwordHash = await deps.hasher.hash(newPassword);
  await deps.users.updatePassword(user.id, passwordHash, now);
  await deps.passwordResets.markUsed(record.id, now);
  await deps.passwordResets.invalidateForUser(user.id, now);

  if (deps.mailer) {
    const loginUrl = `${resolveAppBaseUrl(deps.appBaseUrl)}/login`;
    void deps.mailer
      .sendMail(
        buildPasswordChangedEmail({
          fullName: user.fullName,
          email: user.email,
          changedAtIso: now.toISOString(),
          loginUrl,
        }),
      )
      .catch(() => undefined);
  }

  return {
    ok: true,
    message:
      'Password has been reset successfully. You can now sign in with your new password.',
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
  if (deps.tokens.isRevoked && (await deps.tokens.isRevoked(claims))) {
    throw new AuthError(401, 'UNAUTHORIZED', 'Session has been signed out');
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

export interface UpdateProfileInput {
  fullName?: string;
  avatarUrl?: string | null;
}

export async function updateCurrentUserProfile(
  deps: Pick<AuthUseCaseDeps, 'users' | 'now'>,
  userId: string,
  input: UpdateProfileInput,
): Promise<UserResponseDto> {
  const user = await deps.users.findById(userId);
  if (!user) {
    throw new AuthError(401, 'UNAUTHORIZED', 'Authenticated user not found');
  }
  if (!user.isActive) {
    throw new AuthError(403, 'FORBIDDEN', 'Account is deactivated');
  }
  if (!deps.users.updateProfile) {
    throw new AuthError(
      503,
      'SERVICE_UNAVAILABLE',
      'Profile updates are not supported by the active user store',
    );
  }

  let nextFullName = user.fullName;
  if (input.fullName !== undefined) {
    const nameError = validateFullName(input.fullName);
    if (nameError) {
      throw new AuthError(400, 'BAD_REQUEST', nameError);
    }
    nextFullName = input.fullName.trim();
  }

  let nextAvatarUrl = user.avatarUrl;
  if (input.avatarUrl !== undefined) {
    const avatarCheck = normalizeAvatarUrl(input.avatarUrl);
    if (!avatarCheck.ok) {
      throw new AuthError(400, 'BAD_REQUEST', avatarCheck.reason);
    }
    nextAvatarUrl = avatarCheck.value;
  }

  const updatedAt = deps.now ? deps.now() : new Date();
  const updated = await deps.users.updateProfile(
    user.id,
    { fullName: nextFullName, avatarUrl: nextAvatarUrl },
    updatedAt,
  );
  if (!updated) {
    throw new AuthError(401, 'UNAUTHORIZED', 'Authenticated user not found');
  }
  return toUserResponse(updated);
}

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
}

export async function changeCurrentUserPassword(
  deps: Pick<AuthUseCaseDeps, 'users' | 'hasher' | 'now'> & {
    mailer?: TransactionalMailerPort;
    appBaseUrl?: string;
  },
  userId: string,
  input: ChangePasswordInput,
): Promise<{ ok: true; message: string }> {
  const user = await deps.users.findById(userId);
  if (!user) {
    throw new AuthError(401, 'UNAUTHORIZED', 'Authenticated user not found');
  }
  if (!user.isActive) {
    throw new AuthError(403, 'FORBIDDEN', 'Account is deactivated');
  }
  if (!deps.users.updatePassword) {
    throw new AuthError(
      503,
      'SERVICE_UNAVAILABLE',
      'Password updates are not supported by the active user store',
    );
  }
  if (!input.currentPassword || !input.newPassword) {
    throw new AuthError(
      400,
      'BAD_REQUEST',
      'Current password and new password are required',
    );
  }

  const currentValid = await deps.hasher.verify(
    input.currentPassword,
    user.passwordHash,
  );
  if (!currentValid) {
    throw new AuthError(
      400,
      'BAD_REQUEST',
      'Current password is incorrect',
    );
  }

  const strengthError = validatePasswordStrength(input.newPassword);
  if (strengthError) {
    throw new AuthError(400, 'BAD_REQUEST', strengthError);
  }

  if (input.currentPassword === input.newPassword) {
    throw new AuthError(
      400,
      'BAD_REQUEST',
      'New password must be different from your current password',
    );
  }

  const now = deps.now ? deps.now() : new Date();
  const newHash = await deps.hasher.hash(input.newPassword);
  await deps.users.updatePassword(user.id, newHash, now);

  if (deps.mailer) {
    const emailMessage = buildPasswordChangedEmail({
      email: user.email,
      fullName: user.fullName,
      changedAtIso: now.toISOString(),
      loginUrl: `${resolveAppBaseUrl(deps.appBaseUrl)}/login`,
    });
    await deps.mailer.sendMail(emailMessage).catch(() => undefined);
  }

  return {
    ok: true,
    message: 'Password updated successfully.',
  };
}
