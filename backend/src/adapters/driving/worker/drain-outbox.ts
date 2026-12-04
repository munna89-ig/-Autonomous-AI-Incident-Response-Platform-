import type { NotificationQueue } from '../../../domain/events.js';

export async function drainOutbox(queue: NotificationQueue, batchSize = 50) {
  let delivered = 0;
  let count: number;
  do {
    count = await queue.deliverPending(batchSize);
    delivered += count;
  } while (count === batchSize);
  return delivered;
}
