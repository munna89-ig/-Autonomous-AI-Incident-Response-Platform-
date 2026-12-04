import type { Clock } from '../../../domain/ports/driven/clock.port.js';
export class SystemClock implements Clock {
  now() {
    return new Date();
  }
}
