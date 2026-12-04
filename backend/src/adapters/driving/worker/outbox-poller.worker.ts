import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type BeforeApplicationShutdown,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { NotificationQueue } from '../../../domain/ports/driven/notification.port.js';
import { TOKENS } from '../../../domain/ports/tokens.js';
@Injectable()
export class OutboxPoller
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private timer?: NodeJS.Timeout;
  private work?: Promise<void>;
  private stopping = false;
  constructor(
    @Inject(DataSource) private readonly db: DataSource,
    @Inject(TOKENS.queue) private readonly queue: NotificationQueue,
  ) {}
  onApplicationBootstrap() {
    this.schedule(0);
  }
  private schedule(delay: number) {
    this.timer = setTimeout(() => {
      this.work = this.tick();
    }, delay);
  }
  private async tick() {
    let delay = 1000;
    try {
      const count = await this.queue.deliverPending(100);
      await this.db.query(
        "INSERT INTO cha_bagan_ops.worker_heartbeat VALUES ('outbox',now()) ON CONFLICT(id) DO UPDATE SET last_seen=excluded.last_seen",
      );
      if (count === 100) delay = 0;
    } catch {
      Logger.error(
        'Outbox poll failed. Retrying in one second.',
        'OutboxPoller',
      );
    }
    if (!this.stopping) this.schedule(delay);
  }
  async beforeApplicationShutdown() {
    this.stopping = true;
    clearTimeout(this.timer);
    await this.work;
  }
}
