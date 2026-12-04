import type { Fields } from '../../entities/audit-event.entity.js';
export interface IncidentCommand {
  submit(
    incidentId: string,
    command: string,
    idempotencyKey: string,
    input: Fields,
  ): Promise<Fields>;
}
