export const incidentStatuses = [
  'DETECTED',
  'ATTRIBUTING',
  'ATTRIBUTED',
  'NEEDS_REVIEW',
  'PLANNING',
  'AWAITING_APPROVAL',
  'EXECUTING',
  'VERIFYING',
  'RESOLVED',
  'ESCALATED',
] as const;
export type IncidentStatus = (typeof incidentStatuses)[number];
