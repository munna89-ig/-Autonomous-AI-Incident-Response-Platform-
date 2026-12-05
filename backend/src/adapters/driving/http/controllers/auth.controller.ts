import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Inject,
  Logger,
  Optional,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ROLE_PERMISSIONS } from '../../../../domain/auth/rbac.js';
import {
  TEAMS,
  TEAM_LABELS,
  USER_ROLES,
  UserRole,
  normalizeEmail,
  toOperatorRole,
} from '../../../../domain/entities/user.entity.js';
import type {
  AuthCryptoPort,
  PasswordHasher,
  TokenService,
} from '../../../../domain/ports/driven/auth-tokens.port.js';
import type { Clock } from '../../../../domain/ports/driven/clock.port.js';
import type { TransactionalMailerPort } from '../../../../domain/ports/driven/notification.port.js';
import type {
  PasswordResetRepository,
  UserRepository,
} from '../../../../domain/ports/driven/user-repository.port.js';
import { TOKENS } from '../../../../domain/ports/tokens.js';
import {
  AuthError,
  changeCurrentUserPassword,
  getCurrentUserProfile,
  loginWithEmailPassword,
  registerUser,
  requestPasswordReset,
  resetPasswordWithToken,
  updateCurrentUserProfile,
  verifyPasswordResetToken,
} from '../../../../domain/use-cases/auth.js';
import { NodeAuthCrypto } from '../../../driven/auth/node-crypto.adapter.js';
import {
  type HttpHeaders,
  extractBearerToken,
  requireAuthenticatedIdentity,
} from '../auth-context.js';

const RESET_WINDOW_MS = 15 * 60 * 1000;
const RESET_MAX_REQUESTS = 5;

function resolveFrontendBaseUrl(): string {
  const configured =
    process.env.FRONTEND_URL ?? process.env.APP_URL ?? 'http://localhost:3001';
  return configured.trim().replace(/\/+$/, '');
}

function rethrowAuthError(err: unknown): never {
  if (err instanceof AuthError) {
    throw new HttpException(
      { error: err.error, message: err.message },
      err.status,
    );
  }
  throw err;
}

@Controller('auth')
export class AuthController {
  private readonly crypto: AuthCryptoPort;
  private readonly resetRateBuckets = new Map<string, number[]>();

  constructor(
    @Inject(TOKENS.users) private readonly users: UserRepository,
    @Inject(TOKENS.hasher) private readonly hasher: PasswordHasher,
    @Inject(TOKENS.tokens) private readonly tokens: TokenService,
    @Inject(TOKENS.clock) private readonly clock: Clock,
    @Optional()
    @Inject(TOKENS.passwordResets)
    private readonly passwordResets?: PasswordResetRepository,
    @Optional()
    @Inject(TOKENS.authCrypto)
    authCrypto?: AuthCryptoPort,
    @Optional()
    @Inject(TOKENS.mailer)
    private readonly mailer?: TransactionalMailerPort,
  ) {
    this.crypto = authCrypto ?? new NodeAuthCrypto();
  }

  private enforceResetRateLimit(email: string, nowMs: number): void {
    const key = normalizeEmail(email);
    if (!key) return;
    const cutoff = nowMs - RESET_WINDOW_MS;
    const timestamps = (this.resetRateBuckets.get(key) ?? []).filter(
      (ts) => ts > cutoff,
    );
    if (timestamps.length >= RESET_MAX_REQUESTS) {
      throw new HttpException(
        {
          error: 'TOO_MANY_REQUESTS',
          message:
            'Too many password reset requests for this email. Please wait a few minutes before trying again.',
        },
        429,
      );
    }
    timestamps.push(nowMs);
    this.resetRateBuckets.set(key, timestamps);
  }

  @Get('metadata')
  metadata() {
    return {
      roles: USER_ROLES.map((role) => ({
        value: role,
        label: toOperatorRole(role),
        requiresTeam: role === UserRole.SERVICE_OWNER,
        permissions: [...ROLE_PERMISSIONS[role]],
      })),
      teams: TEAMS.map((id) => ({
        id,
        name: TEAM_LABELS[id],
      })),
    };
  }

  @Post('signup')
  @HttpCode(201)
  async signup(@Body() body: Record<string, unknown> | undefined) {
    const fullName = typeof body?.fullName === 'string' ? body.fullName : '';
    const email = typeof body?.email === 'string' ? body.email : '';
    const password = typeof body?.password === 'string' ? body.password : '';
    const role = typeof body?.role === 'string' ? body.role : '';
    const teamId =
      typeof body?.teamId === 'string' || body?.teamId === null
        ? body.teamId
        : undefined;
    const avatarUrl =
      typeof body?.avatarUrl === 'string' || body?.avatarUrl === null
        ? body.avatarUrl
        : undefined;
    const rememberMe =
      typeof body?.rememberMe === 'boolean' ? body.rememberMe : true;

    try {
      return await registerUser(
        {
          users: this.users,
          hasher: this.hasher,
          tokens: this.tokens,
          crypto: this.crypto,
          mailer: this.mailer,
          now: () => this.clock.now(),
          appBaseUrl: resolveFrontendBaseUrl(),
        },
        {
          fullName,
          email,
          password,
          role,
          teamId,
          avatarUrl,
          rememberMe,
        },
      );
    } catch (err) {
      rethrowAuthError(err);
    }
  }

  @Post('login')
  @HttpCode(200)
  async login(@Body() body: Record<string, unknown> | undefined) {
    const email = typeof body?.email === 'string' ? body.email : '';
    const password = typeof body?.password === 'string' ? body.password : '';
    const rememberMe =
      typeof body?.rememberMe === 'boolean' ? body.rememberMe : undefined;
    if (!email.trim() || !password) {
      throw new BadRequestException('Email and password are required');
    }
    try {
      return await loginWithEmailPassword(
        {
          users: this.users,
          hasher: this.hasher,
          tokens: this.tokens,
          now: () => this.clock.now(),
        },
        email,
        password,
        rememberMe !== undefined ? { rememberMe } : undefined,
      );
    } catch (err) {
      rethrowAuthError(err);
    }
  }

  @Post('forgot-password')
  @HttpCode(200)
  async forgotPassword(@Body() body: Record<string, unknown> | undefined) {
    const email = typeof body?.email === 'string' ? body.email : '';
    if (!email.trim()) {
      throw new BadRequestException('Email address is required');
    }
    if (!this.passwordResets) {
      throw new HttpException(
        {
          error: 'SERVICE_UNAVAILABLE',
          message: 'Password reset service is not initialized',
        },
        503,
      );
    }
    this.enforceResetRateLimit(email, this.clock.now().getTime());
    try {
      return await requestPasswordReset(
        {
          users: this.users,
          passwordResets: this.passwordResets,
          crypto: this.crypto,
          mailer: this.mailer,
          now: () => this.clock.now(),
          appBaseUrl: resolveFrontendBaseUrl(),
        },
        email,
      );
    } catch (err) {
      rethrowAuthError(err);
    }
  }

  @Get('reset-password/verify')
  async verifyResetToken(@Query('token') token: string | undefined) {
    if (!this.passwordResets) {
      return { valid: false };
    }
    return verifyPasswordResetToken(
      {
        users: this.users,
        passwordResets: this.passwordResets,
        crypto: this.crypto,
        now: () => this.clock.now(),
      },
      token ?? '',
    );
  }

  @Post('reset-password')
  @HttpCode(200)
  async resetPassword(@Body() body: Record<string, unknown> | undefined) {
    const token = typeof body?.token === 'string' ? body.token : '';
    const password = typeof body?.password === 'string' ? body.password : '';
    if (!token.trim() || !password) {
      throw new BadRequestException(
        'Reset token and new password are required',
      );
    }
    if (!this.passwordResets) {
      throw new HttpException(
        {
          error: 'SERVICE_UNAVAILABLE',
          message: 'Password reset service is not initialized',
        },
        503,
      );
    }
    try {
      return await resetPasswordWithToken(
        {
          users: this.users,
          passwordResets: this.passwordResets,
          hasher: this.hasher,
          crypto: this.crypto,
          mailer: this.mailer,
          now: () => this.clock.now(),
          appBaseUrl: resolveFrontendBaseUrl(),
        },
        token,
        password,
      );
    } catch (err) {
      rethrowAuthError(err);
    }
  }

  @Get('me')
  async me(@Headers() headers: HttpHeaders) {
    const identity = await requireAuthenticatedIdentity(
      headers,
      this.users,
      this.tokens,
    );
    try {
      return await getCurrentUserProfile(
        { users: this.users },
        identity.user.id,
      );
    } catch (err) {
      rethrowAuthError(err);
    }
  }

  @Patch('me')
  @HttpCode(200)
  async updateMe(
    @Headers() headers: HttpHeaders,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    const identity = await requireAuthenticatedIdentity(
      headers,
      this.users,
      this.tokens,
    );
    const fullName =
      typeof body?.fullName === 'string' ? body.fullName : undefined;
    const avatarUrl =
      body?.avatarUrl === null || typeof body?.avatarUrl === 'string'
        ? body.avatarUrl
        : undefined;
    if (fullName === undefined && avatarUrl === undefined) {
      throw new BadRequestException(
        'Provide fullName or avatarUrl to update your profile',
      );
    }
    try {
      return await updateCurrentUserProfile(
        { users: this.users, now: () => this.clock.now() },
        identity.user.id,
        { fullName, avatarUrl },
      );
    } catch (err) {
      rethrowAuthError(err);
    }
  }

  @Post('change-password')
  @HttpCode(200)
  async changePassword(
    @Headers() headers: HttpHeaders,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    const identity = await requireAuthenticatedIdentity(
      headers,
      this.users,
      this.tokens,
    );
    const currentPassword =
      typeof body?.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword =
      typeof body?.newPassword === 'string' ? body.newPassword : '';
    if (!currentPassword || !newPassword) {
      throw new BadRequestException(
        'Current password and new password are required',
      );
    }
    try {
      return await changeCurrentUserPassword(
        {
          users: this.users,
          hasher: this.hasher,
          mailer: this.mailer,
          now: () => this.clock.now(),
          appBaseUrl: resolveFrontendBaseUrl(),
        },
        identity.user.id,
        { currentPassword, newPassword },
      );
    } catch (err) {
      rethrowAuthError(err);
    }
  }

  /**
   * Signs the bearer token out on every replica. Idempotent: a missing,
   * expired or already-revoked token still returns ok, so the client can
   * always finish its own sign-out.
   */
  @Post('logout')
  @HttpCode(200)
  async logout(@Headers() headers: HttpHeaders) {
    const token = extractBearerToken(headers);
    if (!token) return { ok: true, revoked: false };
    try {
      await this.tokens.revoke(token);
      return { ok: true, revoked: true };
    } catch (err) {
      // This replica already rejects the token; only the shared record failed.
      Logger.error(
        `Durable token revocation failed: ${err instanceof Error ? err.message : String(err)}`,
        'AuthController',
      );
      return { ok: true, revoked: false };
    }
  }
}
