export enum UserRole {
  SRE = 'SRE',
  PLATFORM_ENGINEER = 'PLATFORM_ENGINEER',
  SERVICE_OWNER = 'SERVICE_OWNER',
  ENGINEERING_MANAGER = 'ENGINEERING_MANAGER',
}

export enum Team {
  PAYMENTS = 'TEAM-PAYMENTS',
  LEDGER = 'TEAM-LEDGER',
  SETTLEMENT = 'TEAM-SETTLEMENT',
  RISK = 'TEAM-RISK',
  PLATFORM = 'TEAM-PLATFORM',
}

export type LegacyOperatorRole = 'SRE' | 'Platform' | 'Service Owner' | 'Manager';

export interface User {
  id: string;
  fullName: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  teamId: Team | null;
  avatarUrl: string | null;
  isActive: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface UserResponseDto {
  id: string;
  fullName: string;
  email: string;
  role: UserRole;
  teamId: Team | null;
  avatarUrl: string | null;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuthenticatedUser {
  id: string;
  fullName: string;
  email: string;
  role: UserRole;
  teamId: Team | null;
  avatarUrl: string | null;
  isActive: boolean;
}

export const USER_ROLES: readonly UserRole[] = [
  UserRole.SRE,
  UserRole.PLATFORM_ENGINEER,
  UserRole.SERVICE_OWNER,
  UserRole.ENGINEERING_MANAGER,
];

export const TEAMS: readonly Team[] = [
  Team.PAYMENTS,
  Team.LEDGER,
  Team.SETTLEMENT,
  Team.RISK,
  Team.PLATFORM,
];

export function toOperatorRole(role: UserRole): LegacyOperatorRole {
  switch (role) {
    case UserRole.SRE:
      return 'SRE';
    case UserRole.PLATFORM_ENGINEER:
      return 'Platform';
    case UserRole.SERVICE_OWNER:
      return 'Service Owner';
    case UserRole.ENGINEERING_MANAGER:
      return 'Manager';
  }
}

export function toUserRole(role: string | undefined | null): UserRole | null {
  switch (role) {
    case UserRole.SRE:
      return UserRole.SRE;
    case UserRole.PLATFORM_ENGINEER:
    case 'Platform':
      return UserRole.PLATFORM_ENGINEER;
    case UserRole.SERVICE_OWNER:
    case 'Service Owner':
      return UserRole.SERVICE_OWNER;
    case UserRole.ENGINEERING_MANAGER:
    case 'Manager':
      return UserRole.ENGINEERING_MANAGER;
    default:
      return null;
  }
}

export function isTeam(value: string | null | undefined): value is Team {
  return TEAMS.includes(value as Team);
}

export function toUserResponse(user: User): UserResponseDto {
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    role: user.role,
    teamId: user.teamId,
    avatarUrl: user.avatarUrl,
    isActive: user.isActive,
    lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}
