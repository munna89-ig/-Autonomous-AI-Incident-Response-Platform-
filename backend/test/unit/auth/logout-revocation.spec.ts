import { describe, expect, it } from 'vitest';
import { HmacTokenService } from '../../../src/adapters/driven/auth/hmac-token.adapter.js';
import type { TokenRevocationStore } from '../../../src/domain/ports/driven/auth-tokens.port.js';
import {
  Team,
  UserRole,
  type User,
} from '../../../src/domain/entities/user.entity.js';
import type { UserRepository } from '../../../src/domain/ports/driven/user-repository.port.js';
import {
  AuthError,
  resolveAuthenticatedUser,
} from '../../../src/domain/use-cases/auth.js';

class MemoryRevocations implements TokenRevocationStore {
  readonly rows = new Map<string, Date>();
  failWrites = false;
  async revoke(jti: string, _userId: string | null, expiresAt: Date) {
    if (this.failWrites) throw new Error('db down');
    this.rows.set(jti, expiresAt);
  }
  async isRevoked(jti: string) {
    return this.rows.has(jti);
  }
}

const user: User = {
  id: '10000000-0000-4000-8000-000000000001',
  fullName: 'SRE',
  email: 'sre@chabagan.ops',
  passwordHash: 'x',
  role: UserRole.SRE,
  teamId: Team.PLATFORM,
  avatarUrl: null,
  isActive: true,
  lastLoginAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};
const users = {
  findById: async (id: string) => (id === user.id ? user : null),
} as unknown as UserRepository;

const claims = {
  sub: user.id,
  email: user.email,
  role: user.role,
  teamId: user.teamId,
};

describe('logout / token revocation', () => {
  it('a logout on one replica is honoured by another replica', async () => {
    const store = new MemoryRevocations();
    const replicaA = new HmacTokenService(
      'shared-test-secret-123',
      undefined,
      store,
    );
    const replicaB = new HmacTokenService(
      'shared-test-secret-123',
      undefined,
      store,
    );
    const token = replicaA.sign(claims);

    await expect(
      resolveAuthenticatedUser({ users, tokens: replicaB }, token),
    ).resolves.toMatchObject({ id: user.id });

    await replicaA.revoke(token);

    await expect(
      resolveAuthenticatedUser({ users, tokens: replicaA }, token),
    ).rejects.toBeInstanceOf(AuthError);
    await expect(
      resolveAuthenticatedUser({ users, tokens: replicaB }, token),
    ).rejects.toMatchObject({
      status: 401,
      message: 'Session has been signed out',
    });
  });

  it('survives a restart: a fresh service with the same store still rejects the token', async () => {
    const store = new MemoryRevocations();
    const before = new HmacTokenService(
      'shared-test-secret-123',
      undefined,
      store,
    );
    const token = before.sign(claims);
    await before.revoke(token);
    const afterRestart = new HmacTokenService(
      'shared-test-secret-123',
      undefined,
      store,
    );
    await expect(
      resolveAuthenticatedUser({ users, tokens: afterRestart }, token),
    ).rejects.toBeInstanceOf(AuthError);
  });

  it('only revokes the signed-out session, not other sessions of the same user', async () => {
    const store = new MemoryRevocations();
    const svc = new HmacTokenService(
      'shared-test-secret-123',
      undefined,
      store,
    );
    const laptop = svc.sign(claims);
    const phone = svc.sign(claims);
    await svc.revoke(laptop);
    await expect(
      resolveAuthenticatedUser({ users, tokens: svc }, phone),
    ).resolves.toMatchObject({ id: user.id });
  });

  it('is idempotent and ignores garbage tokens', async () => {
    const store = new MemoryRevocations();
    const svc = new HmacTokenService(
      'shared-test-secret-123',
      undefined,
      store,
    );
    const token = svc.sign(claims);
    await svc.revoke(token);
    await svc.revoke(token);
    await svc.revoke('not-a-token');
    expect(store.rows.size).toBe(1);
  });

  it('still rejects locally when the shared store write fails', async () => {
    const store = new MemoryRevocations();
    store.failWrites = true;
    const svc = new HmacTokenService(
      'shared-test-secret-123',
      undefined,
      store,
    );
    const token = svc.sign(claims);
    await expect(svc.revoke(token)).rejects.toThrow('db down');
    await expect(
      resolveAuthenticatedUser({ users, tokens: svc }, token),
    ).rejects.toBeInstanceOf(AuthError);
  });
});
