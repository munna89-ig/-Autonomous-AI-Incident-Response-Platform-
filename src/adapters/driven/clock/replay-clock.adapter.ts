import type { Clock } from '../../../domain/ports/driven/clock.port.js';
export class ReplayClock implements Clock {
  constructor(private readonly instant: Date) {}
  now() {
    return new Date(this.instant.getTime());
  }
}
