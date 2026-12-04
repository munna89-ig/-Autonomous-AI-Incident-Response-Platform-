import { UserRole, type Team, toUserRole } from '../entities/user.entity.js';

export type Permission =
  | 'dashboard:view'
  | 'incident:view'
  | 'telemetry:view'
  | 'budget:view'
  | 'audit:view'
  | 'attribution:decide'
  | 'remediation:decide'
  | 'plan:edit'
  | 'autonomy:control'
  | 'kill_switch:activate'
  | 'incident:close';

const ALL_VIEW_PERMISSIONS: readonly Permission[] = [
  'dashboard:view',
  'incident:view',
  'telemetry:view',
  'budget:view',
  'audit:view',
];

const ALL_PERMISSIONS: readonly Permission[] = [
  ...ALL_VIEW_PERMISSIONS,
  'attribution:decide',
  'remediation:decide',
  'plan:edit',
  'autonomy:control',
  'kill_switch:activate',
  'incident:close',
];

export const ROLE_PERMISSIONS: Record<UserRole, ReadonlySet<Permission>> = {
  [UserRole.SRE]: new Set<Permission>(ALL_PERMISSIONS),
  [UserRole.PLATFORM_ENGINEER]: new Set<Permission>(ALL_PERMISSIONS),
  [UserRole.SERVICE_OWNER]: new Set<Permission>([
    ...ALL_VIEW_PERMISSIONS,
    'attribution:decide',
    'remediation:decide',
  ]),
  [UserRole.ENGINEERING_MANAGER]: new Set<Permission>(ALL_VIEW_PERMISSIONS),
};

const TEAM_SCOPED_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
  'attribution:decide',
  'remediation:decide',
]);

export interface AuthorizationSubject {
  role: UserRole | string;
  teamId?: Team | string | null;
}

export interface AuthorizationResult {
  allowed: boolean;
  reason?: string;
}

export function hasPermission(role: UserRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

export function checkPermission(
  subject: AuthorizationSubject,
  permission: Permission,
  incidentTeamIds: readonly string[] = [],
): AuthorizationResult {
  const userRole = toUserRole(subject.role);
  if (!userRole) {
    return {
      allowed: false,
      reason: `Unknown role "${String(subject.role)}" is not authorized for ${permission}`,
    };
  }

  if (!hasPermission(userRole, permission)) {
    return {
      allowed: false,
      reason: `Role ${userRole} is not permitted to perform ${permission}`,
    };
  }

  if (
    userRole === UserRole.SERVICE_OWNER &&
    TEAM_SCOPED_PERMISSIONS.has(permission)
  ) {
    if (!subject.teamId) {
      return {
        allowed: false,
        reason: `SERVICE_OWNER must belong to a team to perform ${permission}`,
      };
    }
    if (
      incidentTeamIds.length > 0 &&
      !incidentTeamIds.includes(subject.teamId)
    ) {
      return {
        allowed: false,
        reason: `SERVICE_OWNER team ${subject.teamId} does not own incident teams [${incidentTeamIds.join(', ')}]`,
      };
    }
  }

  return { allowed: true };
}
