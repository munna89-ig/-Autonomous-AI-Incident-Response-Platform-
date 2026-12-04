import type { Fields } from '../../entities/audit-event.entity.js';
import type { TimeWindow } from '../../entities/observation.entity.js';
import type { ChangeSource } from '../../attribution/change-events.js';

/** Raw change rows from one source; the domain ACL normalises them. */
export interface ChangeFeed {
  source: ChangeSource;
  rows: Fields[];
}

/**
 * Live change sources (Git history, GitOps controller, Kubernetes audit log,
 * feature flags). An adapter returns only the sources it actually searched.
 */
export interface ChangeEventQuery {
  listChanges(window: TimeWindow): Promise<ChangeFeed[]>;
}
