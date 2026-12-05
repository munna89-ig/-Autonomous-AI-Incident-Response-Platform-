import type { DataSource } from 'typeorm';
import { describe, expect, it, vi } from 'vitest';
import { BcryptPasswordHasher } from '../../../src/adapters/driven/auth/bcrypt-password-hasher.adapter.js';
import { HmacTokenService } from '../../../src/adapters/driven/auth/hmac-token.adapter.js';
import { NodeAuthCrypto } from '../../../src/adapters/driven/auth/node-crypto.adapter.js';
import { PostgresUserRepository } from '../../../src/adapters/driven/persistence/postgres-user-repository.adapter.js';
import { AuthController } from '../../../src/adapters/driving/http/controllers/auth.controller.js';
import {
  type CreateUserRecord,
  Team,
  type User,
  UserRole,
} from '../../../src/domain/entities/user.entity.js';
import type {
  MailMessage,
  TransactionalMailerPort,
} from '../../../src/domain/ports/driven/notification.port.js';
import type { UserRepository } from '../../../src/domain/ports/driven/user-repository.port.js';

class InMemoryProfileUserRepo implements UserRepository {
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

  async updateProfile(
    id: string,
    input: { fullName: string; avatarUrl: string | null },
    at: Date,
  ): Promise<User | null> {
    const u = this.byId.get(id);
    if (!u) return null;
    const updated: User = {
      ...u,
      fullName: input.fullName,
      avatarUrl: input.avatarUrl,
      updatedAt: at,
    };
    this.byId.set(id, updated);
    return { ...updated };
  }
}

function buildHarness() {
  const users = new InMemoryProfileUserRepo();
  const hasher = new BcryptPasswordHasher(4);
  const tokens = new HmacTokenService('profile-test-secret-0123456789abcdef');
  const sentEmails: MailMessage[] = [];
  const mailer: TransactionalMailerPort = {
    async sendMail(message) {
      sentEmails.push(message);
    },
  };
  const clock = { now: () => new Date('2026-12-05T05:30:00Z') };
  const controller = new AuthController(
    users,
    hasher,
    tokens,
    clock,
    undefined,
    new NodeAuthCrypto(),
    mailer,
  );
  return { users, controller, sentEmails };
}

describe('AuthController profile & password management', () => {
  it('requires authentication on PATCH /auth/me and POST /auth/change-password', async () => {
    const { controller } = buildHarness();

    await expect(
      controller.updateMe({}, { fullName: 'Hacker' }),
    ).rejects.toMatchObject({ status: 401 });

    await expect(
      controller.changePassword(
        {},
        { currentPassword: 'OldPassword!1', newPassword: 'NewPassword!2' },
      ),
    ).rejects.toMatchObject({ status: 401 });
  });

  it('updates fullName and raster/URL avatarUrl while preventing role or email escalation', async () => {
    const { controller, users } = buildHarness();
    const signup = await controller.signup({
      fullName: 'Farhana Akter',
      email: 'farhana.profile@kolapata.example',
      password: 'Password!123',
      role: UserRole.SERVICE_OWNER,
      teamId: Team.LEDGER,
    });
    const authHeaders = { authorization: `Bearer ${signup.accessToken}` };

    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

    const updated = await controller.updateMe(authHeaders, {
      fullName: 'Farhana Akter (Lead)',
      avatarUrl: tinyPng,
      role: UserRole.SRE,
      email: 'admin@kolapata.example',
    });

    expect(updated.fullName).toBe('Farhana Akter (Lead)');
    expect(updated.avatarUrl).toBe(tinyPng);
    expect(updated.role).toBe(UserRole.SERVICE_OWNER);
    expect(updated.email).toBe('farhana.profile@kolapata.example');

    const persisted = await users.findById(signup.user.id);
    expect(persisted?.fullName).toBe('Farhana Akter (Lead)');
    expect(persisted?.avatarUrl).toBe(tinyPng);

    // Reject SVG data URL (XSS risk)
    await expect(
      controller.updateMe(authHeaders, {
        avatarUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Allow clearing avatar
    const cleared = await controller.updateMe(authHeaders, { avatarUrl: null });
    expect(cleared.avatarUrl).toBeNull();
  });

  it('changes password only when currentPassword matches, enforces strength, and logs in with the new password', async () => {
    const { controller, sentEmails } = buildHarness();
    const signup = await controller.signup({
      fullName: 'Tanvir Ahmed',
      email: 'tanvir.pass@kolapata.example',
      password: 'OldPassword!123',
      role: UserRole.SRE,
    });
    const authHeaders = { authorization: `Bearer ${signup.accessToken}` };

    // Wrong current password -> 400
    await expect(
      controller.changePassword(authHeaders, {
        currentPassword: 'WrongPassword!123',
        newPassword: 'NewPassword!456',
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Same password -> 400
    await expect(
      controller.changePassword(authHeaders, {
        currentPassword: 'OldPassword!123',
        newPassword: 'OldPassword!123',
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Weak new password -> 400
    await expect(
      controller.changePassword(authHeaders, {
        currentPassword: 'OldPassword!123',
        newPassword: 'weak',
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Valid change
    const res = await controller.changePassword(authHeaders, {
      currentPassword: 'OldPassword!123',
      newPassword: 'NewPassword!456',
    });
    expect(res).toEqual({ ok: true, message: 'Password updated successfully.' });
    expect(sentEmails.some((e) => e.subject.toLowerCase().includes('password'))).toBe(true);

    // Old password no longer works; new password works
    await expect(
      controller.login({
        email: 'tanvir.pass@kolapata.example',
        password: 'OldPassword!123',
      }),
    ).rejects.toMatchObject({ status: 401 });

    const loggedIn = await controller.login({
      email: 'tanvir.pass@kolapata.example',
      password: 'NewPassword!456',
    });
    expect(loggedIn.accessToken).toBeTruthy();
  });
});

describe('PostgresUserRepository.updateProfile TypeORM RETURNING tuple handling', () => {
  it('unwraps [rows[], affectedCount] returned by TypeORM for PostgreSQL UPDATE ... RETURNING', async () => {
    const avatar =
      'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
    const dbRow = {
      id: '11111111-1111-4111-8111-111111111111',
      full_name: 'Nusrat Jahan',
      email: 'sre@chabagan.ops',
      password_hash: '$2b$04$hash',
      role: 'SRE',
      team_id: 'TEAM-PLATFORM',
      avatar_url: avatar,
      is_active: true,
      last_login_at: '2026-12-05T05:00:00.000Z',
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-05T06:58:00.000Z',
    };
    const query = vi
      .fn()
      .mockResolvedValueOnce([[dbRow], 1])
      .mockResolvedValueOnce([[], 0]);
    const repo = new PostgresUserRepository({ query } as unknown as DataSource);

    const updated = await repo.updateProfile(
      dbRow.id,
      { fullName: dbRow.full_name, avatarUrl: avatar },
      new Date('2026-12-05T06:58:00.000Z'),
    );
    expect(updated).not.toBeNull();
    expect(updated?.id).toBe(dbRow.id);
    expect(updated?.role).toBe(UserRole.SRE);
    expect(updated?.avatarUrl).toBe(avatar);

    const missing = await repo.updateProfile(
      '99999999-9999-4999-8999-999999999999',
      { fullName: 'Missing User', avatarUrl: null },
      new Date('2026-12-05T06:58:00.000Z'),
    );
    expect(missing).toBeNull();
  });
});
