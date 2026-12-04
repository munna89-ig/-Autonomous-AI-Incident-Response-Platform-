import type { DataSource } from 'typeorm';
import type { ServiceNode } from '../src/domain/entities/service-node.entity.js';
import { sloConfig } from '../src/config/config.loader.js';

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
  await db.transaction(async (tx) => {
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
  return { services: services.length, objects: Object.keys(objects).length };
}
