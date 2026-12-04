import {
  Inject,
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import type { AuditStore } from '../../../domain/ports/driven/audit-store.port.js';
import type { CatalogQuery } from '../../../domain/ports/driven/catalog-query.port.js';
import type { Clock } from '../../../domain/ports/driven/clock.port.js';
import type { RemediationGateway } from '../../../domain/ports/driven/remediation.port.js';
import { TOKENS } from '../../../domain/ports/tokens.js';
import {
  fnv1a,
  incidentStream,
  project,
} from '../../../domain/incident/incident.js';
import {
  executeAction,
  pendingAction,
} from '../../../domain/use-cases/remediation.js';

/**
 * Picks up actions the safety chain dispatched and runs them. The request key
 * is derived from the action's idempotency key, so a restarted or duplicated
 * worker only ever records replays. Disable with REMEDIATION_WORKER=off.
 */
@Injectable()
export class RemediationPoller
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private timer?: NodeJS.Timeout;
  private work?: Promise<void>;
  private stopping = false;
  constructor(
    @Inject(TOKENS.auditStore) private readonly store: AuditStore,
    @Inject(TOKENS.catalog) private readonly catalog: CatalogQuery,
    @Inject(TOKENS.clock) private readonly clock: Clock,
    @Inject(TOKENS.remediation) private readonly gateway: RemediationGateway,
  ) {}
  onApplicationBootstrap() {
    if (process.env.REMEDIATION_WORKER === 'off') return;
    this.schedule(1000);
  }
  private schedule(delay: number) {
    this.timer = setTimeout(() => {
      this.work = this.tick();
    }, delay);
  }
  private async tick() {
    try {
      for (const row of await this.catalog.incidents(50)) {
        const id = row.stream.slice('incident/'.length);
        const view = project(id, await this.store.read(incidentStream(id)));
        const action = view && pendingAction(view);
        if (!action) continue;
        await executeAction(
          { store: this.store, clock: this.clock, gateway: this.gateway },
          id,
          {
            idempotencyKey: `worker:${fnv1a(action.idempotencyKey)}`,
            role: 'Platform',
            actor: 'remediation-worker',
            body: { step: action.step },
          },
        ).catch((err: unknown) =>
          Logger.warn(
            `${id}: ${err instanceof Error ? err.message : 'execute failed'}`,
            'RemediationPoller',
          ),
        );
      }
    } catch {
      Logger.error('Remediation poll failed. Retrying.', 'RemediationPoller');
    }
    if (!this.stopping) this.schedule(2000);
  }
  async beforeApplicationShutdown() {
    this.stopping = true;
    clearTimeout(this.timer);
    await this.work;
  }
}
