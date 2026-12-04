import type { Fields } from '../../entities/audit-event.entity.js';
export interface RemediationCommand {
  idempotencyKey: string;
  target: string;
  precondition: Fields;
  parameters: Fields;
}
export interface Remediation {
  execute(command: RemediationCommand): Promise<Fields>;
  undo(command: RemediationCommand): Promise<Fields>;
}
