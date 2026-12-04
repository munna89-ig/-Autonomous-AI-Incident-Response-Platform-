import { ForbiddenException, HttpException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { BcryptPasswordHasher } from '../../../src/adapters/driven/auth/bcrypt-password-hasher.adapter.js';
import { HmacTokenService } from '../../../src/adapters/driven/auth/hmac-token.adapter.js';
import { AgentController } from '../../../src/adapters/driving/http/controllers/agent.controller.js';
import { AuthController } from '../../../src/adapters/driving/http/controllers/auth.controller.js';
import { IncidentsController } from '../../../src/adapters/driving/http/controllers/incidents.controller.js';
import { checkPermission, hasPermission } from '../../../src/domain/auth/rbac.js';
import {
  Team,
  UserRole,
  toUserResponse,
  type User,
} from '../../../src/domain/entities/user.entity.js';
import { CommandError } from '../../../src/domain/incident/commands.js';
import type { CatalogQuery } from '../../../src/domain/ports/driven/catalog-query.port.js';
import type { UserRepository } from '../../../src/domain/ports/driven/user-repository.port.js';
import {
  AuthError,
  getCurrentUserProfile,
  loginWithEmailPassword,
  resolveAuthenticatedUser,
} from '../../../src/domain/use-cases/auth.js';
import {
  commandIncident,
  readIncident,
} from '../../../src/domain/use-cases/incidents.js';
import { MemoryStore } from '../../support/memory-store.js';
import { scenarioA } from '../../support/phase4-scenarios.js';
import { harness, SAFETY } from '../../support/phase5-scenarios.js';
import { harness6, healthyAfter } from '../../support/phase6-scenarios.js';

class MemoryUserRepository implements UserRepository {
  private readonly byId = new Map<string, User>();

  constructor(users: User[]) {
    for (const u of users) this.byId.set(u.id, { ...u });
  }

  async findById(id: string): Promise<User | null> {
    const u = this.byId.get(id);
    return u ? { ...u } : null;
  }

  async findByEmail(email: string): Promise<User | null> {
    const needle = email.trim().toLowerCase();
    for (const u of this.byId.values()) {
      if (u.email.toLowerCase() === needle) return { ...u };
    }
    return null;
  }

  async listAll(): Promise<User[]> {
    return [...this.byId.values()].map((u) => ({ ...u }));
  }

  async updateLastLogin(id: string, at: Date): Promise<void> {
    const existing = this.byId.get(id);
    if (!existing) return;
    this.byId.set(id, { ...existing, lastLoginAt: at, updatedAt: at });
  }
}

async function seedTestUsers(hasher: BcryptPasswordHasher): Promise<User[]> {
  const createdAt = new Date('2026-12-04T00:00:00Z');
  const passwordHash = await hasher.hash('ChaBaganDemo!2026');
  return [
    {
      id: '10000000-0000-4000-8000-000000000001',
      fullName: 'SRE Operator',
      email: 'sre@chabagan.ops',
      passwordHash,
      role: UserRole.SRE,
      teamId: Team.PLATFORM,
      avatarUrl: null,
      isActive: true,
      lastLoginAt: null,
      createdAt,
      updatedAt: createdAt,
    },
    {
      id: '10000000-0000-4000-8000-000000000002',
      fullName: 'Platform Engineer',
      email: 'platform@chabagan.ops',
      passwordHash,
      role: UserRole.PLATFORM_ENGINEER,
      teamId: Team.PLATFORM,
      avatarUrl: null,
      isActive: true,
      lastLoginAt: null,
      createdAt,
      updatedAt: createdAt,
    },
    {
      id: '10000000-0000-4000-8000-000000000003',
      fullName: 'Ledger Owner',
      email: 'ledger.owner@chabagan.ops',
      passwordHash,
      role: UserRole.SERVICE_OWNER,
      teamId: Team.LEDGER,
      avatarUrl: null,
      isActive: true,
      lastLoginAt: null,
      createdAt,
      updatedAt: createdAt,
    },
    {
      id: '10000000-0000-4000-8000-000000000004',
      fullName: 'Payments Owner',
      email: 'payments.owner@chabagan.ops',
      passwordHash,
      role: UserRole.SERVICE_OWNER,
      teamId: Team.PAYMENTS,
      avatarUrl: null,
      isActive: true,
      lastLoginAt: null,
      createdAt,
      updatedAt: createdAt,
    },
    {
      id: '10000000-0000-4000-8000-000000000005',
      fullName: 'Engineering Manager',
      email: 'manager@chabagan.ops',
      passwordHash,
      role: UserRole.ENGINEERING_MANAGER,
      teamId: null,
      avatarUrl: null,
      isActive: true,
      lastLoginAt: null,
      createdAt,
      updatedAt: createdAt,
    },
    {
      id: '10000000-0000-4000-8000-000000000099',
      fullName: 'Suspended Operator',
      email: 'suspended@chabagan.ops',
      passwordHash,
      role: UserRole.SRE,
      teamId: Team.PLATFORM,
      avatarUrl: null,
      isActive: false,
      lastLoginAt: null,
      createdAt,
      updatedAt: createdAt,
    },
  ];
}

function makeCatalog(store: MemoryStore): CatalogQuery {
  return {
    services: async () => [
      {
        id: 'gateway-edge',
        team: 'TEAM-PLATFORM',
        on_edge_path: true,
        initial_target: 0.999,
        target_override: null,
      },
      {
        id: 'payments-api',
        team: 'TEAM-PAYMENTS',
        on_edge_path: true,
        initial_target: 0.999,
        target_override: null,
      },
      {
        id: 'ledger-service',
        team: 'TEAM-LEDGER',
        on_edge_path: true,
        initial_target: 0.999,
        target_override: null,
      },
      {
        id: 'fx-rates-service',
        team: 'TEAM-PLATFORM',
        on_edge_path: true,
        initial_target: 0.999,
        target_override: null,
      },
    ],
    controlPlaneObjects: async () => [
      { id: 'DestinationRule/ledger-service', service: 'ledger-service' },
      { id: 'Deployment/payments-api', service: 'payments-api' },
    ],
    incidents: async () =>
      [...store.streams.keys()]
        .filter((s) => s.startsWith('incident/'))
        .map((stream) => ({
          stream,
          version: store.streams.get(stream)?.length ?? 0,
          opened_at: '2026-12-04T00:00:00Z',
        })),
    setTarget: async () => true,
    observations: async () => [],
    revisions: async () => [],
    ready: async () => true,
  };
}

describe('User entity, authentication & RBAC matrix', () => {
  it('omits passwordHash from UserResponseDto and updates lastLoginAt on sign-in', async () => {
    const hasher = new BcryptPasswordHasher(4);
    const repo = new MemoryUserRepository(await seedTestUsers(hasher));
    const tokens = new HmacTokenService('unit-test-secret');
    const now = new Date('2026-12-04T12:00:00Z');

    const raw = await repo.findByEmail('sre@chabagan.ops');
    expect(raw?.passwordHash).toMatch(/^\$2[aby]\$/);
    const dto = toUserResponse(raw!);
    expect('passwordHash' in dto).toBe(false);

    const login = await loginWithEmailPassword(
      { users: repo, hasher, tokens, now: () => now },
      'SRE@CHABAGAN.OPS',
      'ChaBaganDemo!2026',
    );
    expect(login.tokenType).toBe('Bearer');
    expect(login.user.email).toBe('sre@chabagan.ops');
    expect(login.user.lastLoginAt).toBe(now.toISOString());
    expect('passwordHash' in login.user).toBe(false);

    const resolved = await resolveAuthenticatedUser(
      { users: repo, tokens },
      login.accessToken,
    );
    expect(resolved.id).toBe(raw!.id);
    expect(resolved.role).toBe(UserRole.SRE);

    const profile = await getCurrentUserProfile({ users: repo }, resolved.id);
    expect('passwordHash' in profile).toBe(false);
    expect(profile.teamId).toBe(Team.PLATFORM);
  });

  it('rejects bad passwords, tampered/expired tokens, and deactivated users', async () => {
    const hasher = new BcryptPasswordHasher(4);
    const repo = new MemoryUserRepository(await seedTestUsers(hasher));
    let clockMs = Date.parse('2026-12-04T12:00:00Z');
    const tokens = new HmacTokenService('unit-test-secret', () => clockMs);

    await expect(
      loginWithEmailPassword(
        { users: repo, hasher, tokens },
        'sre@chabagan.ops',
        'wrong-password',
      ),
    ).rejects.toMatchObject({ status: 401, error: 'UNAUTHORIZED' });

    await expect(
      loginWithEmailPassword(
        { users: repo, hasher, tokens },
        'suspended@chabagan.ops',
        'ChaBaganDemo!2026',
      ),
    ).rejects.toMatchObject({ status: 403, error: 'FORBIDDEN' });

    const { accessToken } = await loginWithEmailPassword(
      { users: repo, hasher, tokens },
      'sre@chabagan.ops',
      'ChaBaganDemo!2026',
    );
    const tampered = `${accessToken.slice(0, -4)}xxxx`;
    expect(tokens.verify(tampered)).toBeNull();

    clockMs += 13 * 60 * 60 * 1000;
    await expect(
      resolveAuthenticatedUser({ users: repo, tokens }, accessToken),
    ).rejects.toBeInstanceOf(AuthError);
  });

  it('enforces the RBAC permission matrix across all 4 roles and SERVICE_OWNER team scope', () => {
    expect(hasPermission(UserRole.SRE, 'incident:close')).toBe(true);
    expect(hasPermission(UserRole.PLATFORM_ENGINEER, 'kill_switch:activate')).toBe(true);
    expect(hasPermission(UserRole.SERVICE_OWNER, 'incident:close')).toBe(false);
    expect(hasPermission(UserRole.SERVICE_OWNER, 'plan:edit')).toBe(false);
    expect(hasPermission(UserRole.SERVICE_OWNER, 'autonomy:control')).toBe(false);
    expect(hasPermission(UserRole.SERVICE_OWNER, 'kill_switch:activate')).toBe(false);
    expect(hasPermission(UserRole.ENGINEERING_MANAGER, 'dashboard:view')).toBe(true);
    expect(hasPermission(UserRole.ENGINEERING_MANAGER, 'audit:view')).toBe(true);
    expect(hasPermission(UserRole.ENGINEERING_MANAGER, 'attribution:decide')).toBe(false);
    expect(hasPermission(UserRole.ENGINEERING_MANAGER, 'remediation:decide')).toBe(false);

    expect(
      checkPermission(
        { role: UserRole.SERVICE_OWNER, teamId: Team.LEDGER },
        'remediation:decide',
        ['TEAM-LEDGER'],
      ).allowed,
    ).toBe(true);

    const crossTeam = checkPermission(
      { role: UserRole.SERVICE_OWNER, teamId: Team.PAYMENTS },
      'remediation:decide',
      ['TEAM-LEDGER'],
    );
    expect(crossTeam.allowed).toBe(false);
    expect(crossTeam.reason).toContain('TEAM-PAYMENTS');
  });

  it('derives actor identity from Bearer session, blocks spoofed headers, enforces team scope, and records actorUserId', async () => {
    const hasher = new BcryptPasswordHasher(4);
    const repo = new MemoryUserRepository(await seedTestUsers(hasher));
    const tokens = new HmacTokenService('unit-test-secret');
    const clock = { now: () => new Date('2026-12-04T12:15:00Z') };

    const h = harness6();
    const stream = await h.load(scenarioA());
    const opened = await h.open(stream, { autonomy: 'L2' });
    const incidentId = opened.result.incidentId as string;
    const viewBefore = await h.read(incidentId);
    expect(viewBefore.service).toBe('ledger-service');

    const authCtrl = new AuthController(repo, hasher, tokens, clock);
    const ledgerOwnerLogin = await authCtrl.login({
      email: 'ledger.owner@chabagan.ops',
      password: 'ChaBaganDemo!2026',
    });
    const paymentsOwnerLogin = await authCtrl.login({
      email: 'payments.owner@chabagan.ops',
      password: 'ChaBaganDemo!2026',
    });
    const managerLogin = await authCtrl.login({
      email: 'manager@chabagan.ops',
      password: 'ChaBaganDemo!2026',
    });
    const sreLogin = await authCtrl.login({
      email: 'sre@chabagan.ops',
      password: 'ChaBaganDemo!2026',
    });

    const me = await authCtrl.me({
      authorization: `Bearer ${ledgerOwnerLogin.accessToken}`,
    });
    expect(me.email).toBe('ledger.owner@chabagan.ops');
    expect('passwordHash' in me).toBe(false);

    const incidentsCtrl = new IncidentsController(
      h.store,
      makeCatalog(h.store),
      undefined as never,
      clock,
      h.gateway,
      { mode: 'rules', describe: () => ({ adapter: 'rules' }) } as never,
      repo,
      tokens,
    );

    // Cross-team SERVICE_OWNER (TEAM-PAYMENTS) is denied on TEAM-LEDGER incident,
    // even if spoofing X-Operator-Role: SRE.
    await expect(
      incidentsCtrl.command(
        incidentId,
        'plan-decision',
        {
          authorization: `Bearer ${paymentsOwnerLogin.accessToken}`,
          'x-operator-role': 'SRE',
          'x-operator': 'spoofed.admin',
          'idempotency-key': 'rbac-cross-team-1',
        },
        { decision: 'approve' },
      ),
    ).rejects.toMatchObject({ status: 403 });

    // ENGINEERING_MANAGER is denied even if spoofing X-Operator-Role: SRE.
    await expect(
      incidentsCtrl.command(
        incidentId,
        'plan-decision',
        {
          authorization: `Bearer ${managerLogin.accessToken}`,
          'x-operator-role': 'SRE',
          'idempotency-key': 'rbac-mgr-1',
        },
        { decision: 'approve' },
      ),
    ).rejects.toMatchObject({ status: 403 });

    // Ledger Owner (TEAM-LEDGER) approves TEAM-LEDGER incident; actor identity comes from Bearer token!
    const approved = await incidentsCtrl.command(
      incidentId,
      'plan-decision',
      {
        authorization: `Bearer ${ledgerOwnerLogin.accessToken}`,
        'x-operator': 'spoofed.name',
        'idempotency-key': 'rbac-ledger-approve-1',
      },
      { decision: 'approve', actor: 'spoofed.body', note: 'Verified ledger pool change' },
    );
    expect(approved).toMatchObject({ status: 'EXECUTING' });

    const afterApprove = await readIncident(h.store, incidentId);
    expect(afterApprove.decisions.plan).toMatchObject({
      value: 'approved',
      actor: 'ledger.owner@chabagan.ops',
      actorUserId: ledgerOwnerLogin.user.id,
      role: 'Service Owner',
      teamId: 'TEAM-LEDGER',
      note: 'Verified ledger pool change',
    });

    // Execute & verify, then verify SERVICE_OWNER cannot close verified incident while SRE can.
    await h.execute(incidentId, { key: 'exec-1' });
    await h.verify(incidentId, await h.load(healthyAfter()), { key: 'ver-1' });

    await expect(
      incidentsCtrl.command(
        incidentId,
        'closure',
        {
          authorization: `Bearer ${ledgerOwnerLogin.accessToken}`,
          'idempotency-key': 'rbac-owner-close-1',
        },
        {},
      ),
    ).rejects.toMatchObject({ status: 403 });

    const closed = await incidentsCtrl.command(
      incidentId,
      'closure',
      {
        authorization: `Bearer ${sreLogin.accessToken}`,
        'idempotency-key': 'rbac-sre-close-1',
      },
      { note: 'Recovery verified' },
    );
    expect(closed).toMatchObject({ status: 'RESOLVED' });
    const closedView = await readIncident(h.store, incidentId);
    expect(closedView.decisions.closure?.actorUserId).toBe(sreLogin.user.id);
  });

  it('enforces RBAC on AgentController kill-switch and plan-edit endpoints', async () => {
    const hasher = new BcryptPasswordHasher(4);
    const repo = new MemoryUserRepository(await seedTestUsers(hasher));
    const tokens = new HmacTokenService('unit-test-secret');
    const h = harness();
    const catalog = makeCatalog(h.store);
    const clock = { now: () => new Date('2026-12-04T12:30:00Z') };

    const authCtrl = new AuthController(repo, hasher, tokens, clock);
    const ownerLogin = await authCtrl.login({
      email: 'ledger.owner@chabagan.ops',
      password: 'ChaBaganDemo!2026',
    });
    const managerLogin = await authCtrl.login({
      email: 'manager@chabagan.ops',
      password: 'ChaBaganDemo!2026',
    });
    const platformLogin = await authCtrl.login({
      email: 'platform@chabagan.ops',
      password: 'ChaBaganDemo!2026',
    });

    const opened = await h.open(await h.load(scenarioA()), {
      key: 'open-agent-rbac',
      autonomy: 'L2',
    });
    const incidentId = opened.result.incidentId as string;

    const agentCtrl = new AgentController(
      h.store,
      catalog,
      clock,
      {
        mode: 'rules',
        describe: () => ({ adapter: 'rules' }),
        infer: async () => ({ summary: 'test', confidence: 0.8, recommendedStep: 1 }),
      } as never,
      { record: async () => undefined, summary: async () => ({}) } as never,
      repo,
      tokens,
    );

    await expect(
      agentCtrl.toggleKillSwitch(
        { authorization: `Bearer ${ownerLogin.accessToken}` },
        { active: true, reason: 'unauthorized' },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expect(
      agentCtrl.editPlan(
        incidentId,
        { authorization: `Bearer ${managerLogin.accessToken}` },
        { step: 1, title: 'Unauthorized edit' },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const ks = await agentCtrl.toggleKillSwitch(
      { authorization: `Bearer ${platformLogin.accessToken}` },
      { active: true, actor: 'spoofed.body', reason: 'Platform safety halt' },
    );
    expect(ks.active).toBe(true);
    expect(ks.actor).toBe('platform@chabagan.ops');

    // Domain commandIncident unit check for missing/invalid Bearer HTTP exception helper
    await expect(
      commandIncident(
        { store: h.store, clock },
        'closure',
        incidentId,
        { idempotencyKey: 'k-err', actor: 'owner', role: 'Service Owner', body: {} },
        SAFETY,
      ),
    ).rejects.toBeInstanceOf(CommandError);
    await expect(
      authCtrl.me({ authorization: 'Bearer invalid.token.here' }),
    ).rejects.toBeInstanceOf(HttpException);
  });
});
