import type { DataSource } from 'typeorm';
import bcrypt from 'bcryptjs';
import type { ServiceNode } from '../src/domain/entities/service-node.entity.js';
import { Team, UserRole } from '../src/domain/entities/user.entity.js';
import { sloConfig } from '../src/config/config.loader.js';

const TEAMS = [
  { id: Team.PLATFORM, name: 'Platform Engineering' },
  { id: Team.PAYMENTS, name: 'Payments Team' },
  { id: Team.LEDGER, name: 'Ledger Team' },
  { id: Team.RISK, name: 'Risk Team' },
  { id: Team.SETTLEMENT, name: 'Settlement Team' },
] as const;

const DEMO_USERS = [
  {
    id: '10000000-0000-4000-8000-000000000001',
    fullName: 'SRE Operator',
    email: 'sre@chabagan.ops',
    role: UserRole.SRE,
    teamId: Team.PLATFORM,
  },
  {
    id: '10000000-0000-4000-8000-000000000002',
    fullName: 'Platform Engineer',
    email: 'platform@chabagan.ops',
    role: UserRole.PLATFORM_ENGINEER,
    teamId: Team.PLATFORM,
  },
  {
    id: '10000000-0000-4000-8000-000000000003',
    fullName: 'Ledger Owner',
    email: 'ledger.owner@chabagan.ops',
    role: UserRole.SERVICE_OWNER,
    teamId: Team.LEDGER,
  },
  {
    id: '10000000-0000-4000-8000-000000000004',
    fullName: 'Payments Owner',
    email: 'payments.owner@chabagan.ops',
    role: UserRole.SERVICE_OWNER,
    teamId: Team.PAYMENTS,
  },
  {
    id: '10000000-0000-4000-8000-000000000005',
    fullName: 'Engineering Manager',
    email: 'manager@chabagan.ops',
    role: UserRole.ENGINEERING_MANAGER,
    teamId: null,
  },
] as const;

const services: ServiceNode[] = [
  { id: 'gateway-edge', team: 'TEAM-PLATFORM', onEdgePath: true },
  { id: 'payments-api', team: 'TEAM-PAYMENTS', onEdgePath: true },
  { id: 'ledger-service', team: 'TEAM-LEDGER', onEdgePath: true },
  { id: 'kyc-service', team: 'TEAM-RISK', onEdgePath: true },
  { id: 'fx-rates-service', team: 'TEAM-PLATFORM', onEdgePath: true },
  { id: 'fx-rates-cache', team: 'TEAM-PLATFORM', onEdgePath: false },
  { id: 'notification-service', team: 'TEAM-PLATFORM', onEdgePath: false },
  { id: 'settlement-service', team: 'TEAM-SETTLEMENT', onEdgePath: false },
];
const objects = {
  'DestinationRule/ledger-service': 'ledger-service',
  'DestinationRule/ledger-service-canary': 'ledger-service',
  'DestinationRule/fx-rates-service': 'fx-rates-service',
  'DestinationRule/fx-rates-cache': 'fx-rates-cache',
  'VirtualService/payments-to-ledger': 'payments-api',
  'Service/ledger-service': 'ledger-service',
  'Deployment/payments-api': 'payments-api',
  'Rollout/payments-api': 'payments-api',
};
export async function seed(db: DataSource) {
  const config = sloConfig();
  const demoPassword =
    process.env.DEMO_USER_PASSWORD ?? 'ChaBaganDemo!2026';
  const passwordHash = await bcrypt.hash(demoPassword, 10);

  await db.transaction(async (tx) => {
    for (const t of TEAMS) {
      await tx.query(
        'INSERT INTO cha_bagan_ops.teams(id, name) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING',
        [t.id, t.name],
      );
    }
    for (const u of DEMO_USERS) {
      await tx.query(
        `INSERT INTO cha_bagan_ops.users (id, full_name, email, password_hash, role, team_id, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, true)
         ON CONFLICT (email) DO UPDATE SET
           full_name = EXCLUDED.full_name,
           role = EXCLUDED.role,
           team_id = EXCLUDED.team_id,
           is_active = true`,
        [u.id, u.fullName, u.email, passwordHash, u.role, u.teamId],
      );
    }
    for (const s of services) {
      await tx.query(
        'INSERT INTO cha_bagan_ops.services VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
        [s.id, s.team, s.onEdgePath],
      );
      await tx.query(
        'INSERT INTO cha_bagan_ops.service_slos(service,initial_target) VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [s.id, config.services[s.id]],
      );
    }
    for (const [id, service] of Object.entries(objects))
      await tx.query(
        'INSERT INTO cha_bagan_ops.control_plane_objects VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [id, service],
      );
  });
  return {
    teams: TEAMS.length,
    users: DEMO_USERS.length,
    services: services.length,
    objects: Object.keys(objects).length,
  };
}
