import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Inject,
  Post,
} from '@nestjs/common';
import type { PasswordHasher, TokenService } from '../../../../domain/ports/driven/auth-tokens.port.js';
import type { Clock } from '../../../../domain/ports/driven/clock.port.js';
import type { UserRepository } from '../../../../domain/ports/driven/user-repository.port.js';
import { TOKENS } from '../../../../domain/ports/tokens.js';
import {
  AuthError,
  getCurrentUserProfile,
  loginWithEmailPassword,
} from '../../../../domain/use-cases/auth.js';
import {
  type HttpHeaders,
  extractBearerToken,
  requireAuthenticatedIdentity,
} from '../auth-context.js';

@Controller('auth')
export class AuthController {
  constructor(
    @Inject(TOKENS.users) private readonly users: UserRepository,
    @Inject(TOKENS.hasher) private readonly hasher: PasswordHasher,
    @Inject(TOKENS.tokens) private readonly tokens: TokenService,
    @Inject(TOKENS.clock) private readonly clock: Clock,
  ) {}

  @Post('login')
  @HttpCode(200)
  async login(@Body() body: Record<string, unknown> | undefined) {
    const email = typeof body?.email === 'string' ? body.email : '';
    const password = typeof body?.password === 'string' ? body.password : '';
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
      );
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
      if (err instanceof AuthError) {
        throw new HttpException(
          { error: err.error, message: err.message },
          err.status,
        );
      }
      throw err;
    }
  }

  @Post('logout')
  @HttpCode(200)
  logout(@Headers() headers: HttpHeaders) {
    const token = extractBearerToken(headers);
    if (token) {
      this.tokens.revoke(token);
    }
    return { ok: true };
  }
}
