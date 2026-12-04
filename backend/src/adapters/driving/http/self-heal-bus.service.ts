import { Injectable } from '@nestjs/common';
import type { SelfHealProgressEvent } from '../../../domain/use-cases/self-heal.js';

export type ProgressListener = (event: SelfHealProgressEvent) => void;

/**
 * In-process real-time broadcast bus for Self-Heal SSE streams.
 * Retains a bounded ring buffer of recent progress events for instant UI hydration.
 */
@Injectable()
export class SelfHealEventBus {
  private readonly listeners = new Set<ProgressListener>();
  private readonly recent: SelfHealProgressEvent[] = [];
  private readonly maxRecent = 80;

  publish(event: SelfHealProgressEvent): void {
    this.recent.push(event);
    if (this.recent.length > this.maxRecent) {
      this.recent.splice(0, this.recent.length - this.maxRecent);
    }
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // ignore broken listener
      }
    }
  }

  subscribe(listener: ProgressListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  recentEvents(limit = 30): SelfHealProgressEvent[] {
    return this.recent.slice(-Math.min(limit, this.maxRecent));
  }

  subscriberCount(): number {
    return this.listeners.size;
  }
}
