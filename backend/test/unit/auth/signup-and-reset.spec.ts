import { describe, expect, it } from 'vitest';
import { BcryptPasswordHasher } from '../../../src/adapters/driven/auth/bcrypt-password-hasher.adapter.js';
import { HmacTokenService } from '../../../src/adapters/driven/auth/hmac-token.adapter.js';
import { NodeAuthCrypto } from '../../../src/adapters/driven/auth/node-crypto.adapter.js';
import { AuthController } from '../../../src/adapters/driving/http/controllers/auth.controller.js';
import {
  type CreateUserRecord,
  type PasswordResetTokenRecord,
  Team,
  type User,
  UserRole,
} from '../../../src/domain/entities/user.entity.js';
import type {
  MailMessage,
  TransactionalMailerPort,
} from '../../../src/domain/ports/driven/notification.port.js';
import type {
  PasswordResetRepository,
  UserRepository,
} from '../../../src/domain/ports/driven/user-repository.port.js';

class InMemoryUserRepo implements UserRepository {
  private readonly byId = new Map<string, User>();

  async findById(id: string): Promise<User | null> {
    const u = this.byId.get(id);
    return u ? { ...u } : null;
  }

  async findByEmail(email: string): Promise<User | null> {
    const target = email.trim().toLowerCase();
    for (const u of this.byId.values()) {
      if (u.email.toLowerCase() === target) return { ...u };
    }
    return null;
  }

  async listAll(): Promise<User[]> {
    return [...this.byId.values()].map((u) => ({ ...u }));
  }

  async updateLastLogin(id: string, at: Date): Promise<void> {
    const u = this.byId.get(id);
    if (u) this.byId.set(id, { ...u, lastLoginAt: at, updatedAt: at });
  }

  async create(record: CreateUserRecord): Promise<User> {
    const dup = await this.findByEmail(record.email);
    if (dup) throw new Error('User with this email already exists (23505)');
    const user: User = { ...record };
    this.byId.set(user.id, user);
    return { ...user };
  }

  async updatePassword(
    id: string,
    passwordHash: string,
    at: Date,
  ): Promise<void> {
    const u = this.byId.get(id);
    if (u) this.byId.set(id, { ...u, passwordHash, updatedAt: at });
  }
}

class InMemoryResetRepo implements PasswordResetRepository {
  readonly tokens = new Map<string, PasswordResetTokenRecord>();

  async createToken(record: PasswordResetTokenRecord): Promise<void> {
    this.tokens.set(record.id, { ...record });
  }

  async findActiveByTokenHash(
    tokenHash: string,
    now: Date,
  ): Promise<PasswordResetTokenRecord | null> {
    for (const rec of this.tokens.values()) {
      if (
        rec.tokenHash === tokenHash &&
        rec.usedAt === null &&
        rec.expiresAt.getTime() > now.getTime()
      ) {
        return { ...rec };
      }
    }
    return null;
  }

  async markUsed(id: string, usedAt: Date): Promise<void> {
    const rec = this.tokens.get(id);
    if (rec && rec.usedAt === null) {
      this.tokens.set(id, { ...rec, usedAt });
    }
  }

  async invalidateForUser(userId: string, usedAt: Date): Promise<void> {
    for (const [id, rec] of this.tokens.entries()) {
      if (rec.userId === userId && rec.usedAt === null) {
        this.tokens.set(id, { ...rec, usedAt });
      }
    }
  }
}

class SpyMailer implements TransactionalMailerPort {
  readonly sent: MailMessage[] = [];
  failNext = false;

  async sendMail(message: MailMessage): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('Simulated Gmail outage');
    }
    this.sent.push(message);
  }
}

describe('Auth signup, login rememberMe, and forgot/reset password mailing', () => {
  it('registers a new user, enforces User entity rules, prevents duplicates, and sends welcome email', async () => {
    const users = new InMemoryUserRepo();
    const resets = new InMemoryResetRepo();
    const hasher = new BcryptPasswordHasher(4);
    const tokens = new HmacTokenService('signup-test-secret');
    const crypto = new NodeAuthCrypto();
    const mailer = new SpyMailer();
    const clock = { now: () => new Date('2026-12-05T10:00:00Z') };

    const auth = new AuthController(
      users,
      hasher,
      tokens,
      clock,
      resets,
      crypto,
      mailer,
    );

    // Metadata endpoint reflects all 4 roles and 5 teams
    const meta = auth.metadata();
    expect(meta.roles.map((r) => r.value)).toEqual([
      UserRole.SRE,
      UserRole.PLATFORM_ENGINEER,
      UserRole.SERVICE_OWNER,
      UserRole.ENGINEERING_MANAGER,
    ]);
    expect(meta.teams.map((t) => t.id)).toContain(Team.PAYMENTS);

    // SERVICE_OWNER without a team must fail with 400
    await expect(
      auth.signup({
        fullName: 'Nadia Islam',
        email: 'nadia@kolapatapay.com',
        password: 'StrongPassword!2026',
        role: UserRole.SERVICE_OWNER,
        teamId: null,
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Weak password must fail with 400
    await expect(
      auth.signup({
        fullName: 'Nadia Islam',
        email: 'nadia@kolapatapay.com',
        password: 'weak',
        role: UserRole.SRE,
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Invalid avatarUrl must fail with 400
    await expect(
      auth.signup({
        fullName: 'Nadia Islam',
        email: 'nadia@kolapatapay.com',
        password: 'StrongPassword!2026',
        role: UserRole.SRE,
        avatarUrl: 'javascript:alert(1)',
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Valid signup succeeds, returns Bearer token, omits passwordHash, sends welcome email
    const created = await auth.signup({
      fullName: 'Nadia Islam',
      email: 'Nadia@KolapataPay.com',
      password: 'StrongPassword!2026',
      role: UserRole.SERVICE_OWNER,
      teamId: Team.PAYMENTS,
      avatarUrl: 'https://cdn.example.com/nadia.png',
    });
    expect(created.tokenType).toBe('Bearer');
    expect(created.user.email).toBe('nadia@kolapatapay.com');
    expect(created.user.role).toBe(UserRole.SERVICE_OWNER);
    expect(created.user.teamId).toBe(Team.PAYMENTS);
    expect(created.user.avatarUrl).toBe('https://cdn.example.com/nadia.png');
    expect('passwordHash' in created.user).toBe(false);

    // Duplicate signup (case-insensitive) returns 409 Conflict
    await expect(
      auth.signup({
        fullName: 'Duplicate User',
        email: 'NADIA@kolapatapay.com',
        password: 'StrongPassword!2026',
        role: UserRole.SRE,
      }),
    ).rejects.toMatchObject({ status: 409 });

    // Welcome email dispatched asynchronously
    await new Promise((r) => setTimeout(r, 10));
    expect(mailer.sent.length).toBe(1);
    expect(mailer.sent[0].to).toBe('nadia@kolapatapay.com');
    expect(mailer.sent[0].html).toContain('Nadia Islam');

    // Login remembers shorter vs longer TTL based on rememberMe
    const shortLogin = await auth.login({
      email: 'nadia@kolapatapay.com',
      password: 'StrongPassword!2026',
      rememberMe: false,
    });
    const longLogin = await auth.login({
      email: 'nadia@kolapatapay.com',
      password: 'StrongPassword!2026',
      rememberMe: true,
    });
    expect(shortLogin.expiresInSeconds).toBeLessThan(longLogin.expiresInSeconds);
  });

  it('runs complete forgot-password -> verify -> reset-password flow with hashed single-use tokens and emails', async () => {
    const users = new InMemoryUserRepo();
    const resets = new InMemoryResetRepo();
    const hasher = new BcryptPasswordHasher(4);
    let nowMs = Date.parse('2026-12-05T10:00:00Z');
    const clock = { now: () => new Date(nowMs) };
    const tokens = new HmacTokenService('reset-test-secret', () => nowMs);
    const crypto = new NodeAuthCrypto();
    const mailer = new SpyMailer();

    const auth = new AuthController(
      users,
      hasher,
      tokens,
      clock,
      resets,
      crypto,
      mailer,
    );

    await auth.signup({
      fullName: 'Tariq Hasan',
      email: 'tariq@kolapatapay.com',
      password: 'OldPassword!2026',
      role: UserRole.SRE,
      teamId: Team.PLATFORM,
    });
    await new Promise((r) => setTimeout(r, 10));
    mailer.sent.length = 0;

    // Unknown email returns generic 200 without sending email (anti-enumeration)
    const unknownRes = await auth.forgotPassword({
      email: 'nobody@kolapatapay.com',
    });
    expect(unknownRes.ok).toBe(true);
    expect(mailer.sent.length).toBe(0);

    // Known user triggers reset email with one-time link & hashed token in DB
    const forgotRes = await auth.forgotPassword({
      email: 'TARIQ@kolapatapay.com',
    });
    expect(forgotRes.ok).toBe(true);
    expect(mailer.sent.length).toBe(1);
    const resetMail = mailer.sent[0];
    expect(resetMail.to).toBe('tariq@kolapatapay.com');
    expect(resetMail.html).toContain('Reset Password');

    const match = /\/reset-password\?token=([A-Za-z0-9_-]+)/.exec(
      resetMail.text,
    );
    expect(match).not.toBeNull();
    const rawToken = match![1];

    // Stored record hashes the token rather than saving plaintext
    const storedRecords = [...resets.tokens.values()];
    expect(storedRecords.length).toBe(1);
    expect(storedRecords[0].tokenHash).not.toBe(rawToken);
    expect(storedRecords[0].tokenHash).toBe(crypto.hashToken(rawToken));

    // Verify endpoint confirms token validity and masks email
    const verified = await auth.verifyResetToken(rawToken);
    expect(verified.valid).toBe(true);
    expect(verified.emailMasked).toBe('ta***@kolapatapay.com');

    // Reset password succeeds
    const resetRes = await auth.resetPassword({
      token: rawToken,
      password: 'NewPassword!2026',
    });
    expect(resetRes.ok).toBe(true);

    // Reusing the same token is rejected
    expect((await auth.verifyResetToken(rawToken)).valid).toBe(false);
    await expect(
      auth.resetPassword({
        token: rawToken,
        password: 'AnotherPassword!2026',
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Old password rejected, new password accepted
    await expect(
      auth.login({
        email: 'tariq@kolapatapay.com',
        password: 'OldPassword!2026',
      }),
    ).rejects.toMatchObject({ status: 401 });

    const signedIn = await auth.login({
      email: 'tariq@kolapatapay.com',
      password: 'NewPassword!2026',
    });
    expect(signedIn.user.email).toBe('tariq@kolapatapay.com');

    // Confirmation email sent after reset
    await new Promise((r) => setTimeout(r, 10));
    expect(mailer.sent.length).toBe(2);
    expect(mailer.sent[1].subject).toContain('password was changed');

    // Expired token is rejected
    await auth.forgotPassword({ email: 'tariq@kolapatapay.com' });
    const match2 = /\/reset-password\?token=([A-Za-z0-9_-]+)/.exec(
      mailer.sent[2].text,
    );
    const secondToken = match2![1];
    nowMs += 31 * 60 * 1000;
    expect((await auth.verifyResetToken(secondToken)).valid).toBe(false);
    await expect(
      auth.resetPassword({
        token: secondToken,
        password: 'ExpiredAttempt!2026',
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('rate-limits excessive forgot-password requests and surfaces mail transport errors cleanly', async () => {
    const users = new InMemoryUserRepo();
    const resets = new InMemoryResetRepo();
    const hasher = new BcryptPasswordHasher(4);
    const clock = { now: () => new Date('2026-12-05T11:00:00Z') };
    const tokens = new HmacTokenService('rate-test-secret');
    const crypto = new NodeAuthCrypto();
    const mailer = new SpyMailer();

    const auth = new AuthController(
      users,
      hasher,
      tokens,
      clock,
      resets,
      crypto,
      mailer,
    );

    await auth.signup({
      fullName: 'Rate Test',
      email: 'rate@kolapatapay.com',
      password: 'StrongPassword!2026',
      role: UserRole.SRE,
    });

    // Mailer outage surfaces 503 and invalidates the created token
    mailer.failNext = true;
    await expect(
      auth.forgotPassword({ email: 'rate@kolapatapay.com' }),
    ).rejects.toMatchObject({ status: 503 });

    // 4 more requests succeed (total 5 in window), 6th hits 429
    for (let i = 0; i < 4; i++) {
      await auth.forgotPassword({ email: 'rate@kolapatapay.com' });
    }
    await expect(
      auth.forgotPassword({ email: 'rate@kolapatapay.com' }),
    ).rejects.toMatchObject({ status: 429 });
  });
});
