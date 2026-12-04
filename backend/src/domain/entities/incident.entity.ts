import type { RecordedEvent } from './audit-event.entity.js';
import {
  incidentStatuses,
  type IncidentStatus,
} from '../state-machine/incident-status.enum.js';
export interface Incident {
  id: string;
  status: IncidentStatus;
  version: number;
}
export function rebuildIncident(
  id: string,
  history: readonly RecordedEvent[],
): Incident | undefined {
  let incident: Incident | undefined;
  for (const e of history) {
    if (e.type !== 'incident_detected' && e.type !== 'incident_status_changed')
      continue;
    const status = incidentStatuses.find((s) => s === e.payload.status);
    if (!status) throw new Error('Invalid incident status in history');
    incident = { id, status, version: e.version };
  }
  return incident;
}
