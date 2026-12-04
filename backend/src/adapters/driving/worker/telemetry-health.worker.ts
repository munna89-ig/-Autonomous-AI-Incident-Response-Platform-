import {
  Inject,
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import type { AuditStore } from '../../../domain/ports/driven/audit-store.port.js';
import type { Clock } from '../../../domain/ports/driven/clock.port.js';
import type { TelemetryProbe } from '../../../domain/ports/driven/telemetry-probe.port.js';
import { TOKENS } from '../../../domain/ports/tokens.js';
import {
  SourceHealthTracker,
  text,
} from '../../../domain/correlation/collect-health.js';
import {
  healthStatus,
  recordProbe,
} from '../../../domain/use-cases/collect-correlate.js';
import {
  adapterConfig,
  liveTelemetryConfig,
} from '../../../config/config.loader.js';

/** Probes telemetry backends and records down/up transitions in the event store. */
@Injectable()
export class TelemetryHealthPoller
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private timer?: NodeJS.Timeout;
  private work?: Promise<void>;
  private stopping = false;
  private tracker?: SourceHealthTracker;

  constructor(
    @Inject(TOKENS.auditStore) private readonly store: AuditStore,
    @Inject(TOKENS.probe) private readonly probe: TelemetryProbe,
    @Inject(TOKENS.clock) private readonly clock: Clock,
  ) {}

  async onApplicationBootstrap() {
    if (adapterConfig().telemetry !== 'live') return;
    const { probe } = liveTelemetryConfig();
    // Resume from the persisted projection so a restarted worker does not re-open outages.
    const { down } = await healthStatus(this.store, this.clock);
    this.tracker = new SourceHealthTracker(new Set(down), probe.failuresToOpen);
    this.schedule(0, probe.intervalMs);
  }

  private schedule(delay: number, interval: number) {
    this.timer = setTimeout(() => {
      this.work = this.tick(interval);
    }, delay);
  }

  private async tick(interval: number) {
    try {
      const { transitions } = await recordProbe(
        this.store,
        this.probe,
        this.tracker!,
        this.clock,
      );
      for (const t of transitions)
        Logger.warn(`${t.type} ${text(t.payload.source)}`, 'TelemetryHealth');
    } catch (err) {
      Logger.error(
        `Telemetry probe failed: ${err instanceof Error ? err.message : 'unknown error'}`,
        'TelemetryHealth',
      );
    }
    if (!this.stopping) this.schedule(interval, interval);
  }

  async beforeApplicationShutdown() {
    this.stopping = true;
    clearTimeout(this.timer);
    await this.work;
  }
}
