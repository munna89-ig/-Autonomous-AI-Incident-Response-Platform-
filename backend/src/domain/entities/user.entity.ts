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

export interface CreateUserRecord {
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

export interface PasswordResetTokenRecord {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

export const TEAM_LABELS: Record<Team, string> = {
  [Team.PLATFORM]: 'Platform Engineering',
  [Team.PAYMENTS]: 'Payments Team',
  [Team.LEDGER]: 'Ledger Team',
  [Team.SETTLEMENT]: 'Settlement Team',
  [Team.RISK]: 'Risk Team',
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  const normalized = normalizeEmail(email);
  return normalized.length <= 254 && EMAIL_PATTERN.test(normalized);
}

export function validatePasswordStrength(password: string): string | null {
  if (typeof password !== 'string' || password.length < 8) {
    return 'Password must be at least 8 characters long';
  }
  if (password.length > 128) {
    return 'Password must be at most 128 characters long';
  }
  if (!/[A-Z]/.test(password)) {
    return 'Password must include at least one uppercase letter';
  }
  if (!/[a-z]/.test(password)) {
    return 'Password must include at least one lowercase letter';
  }
  if (!/[0-9]/.test(password)) {
    return 'Password must include at least one number';
  }
  if (!/[^A-Za-z0-9]/.test(password)) {
    return 'Password must include at least one special character';
  }
  return null;
}

export function validateFullName(name: string): string | null {
  if (typeof name !== 'string') {
    return 'Full name is required';
  }
  const trimmed = name.trim();
  if (trimmed.length < 2) {
    return 'Full name must be at least 2 characters long';
  }
  if (trimmed.length > 80) {
    return 'Full name must be at most 80 characters long';
  }
  if (/[\r\n\t\0]/.test(trimmed)) {
    return 'Full name contains invalid characters';
  }
  return null;
}

const DATA_IMAGE_PATTERN =
  /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const MAX_AVATAR_DATA_URL_LENGTH = 90_000;

export function normalizeAvatarUrl(
  value: string | null | undefined,
): { ok: true; value: string | null } | { ok: false; reason: string } {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }
  if (trimmed.startsWith('data:')) {
    if (!DATA_IMAGE_PATTERN.test(trimmed)) {
      return {
        ok: false,
        reason:
          'Uploaded avatar must be a PNG, JPEG, WebP, or GIF base64 image',
      };
    }
    if (trimmed.length > MAX_AVATAR_DATA_URL_LENGTH) {
      return {
        ok: false,
        reason: 'Uploaded avatar image is too large (max ~65 KB encoded)',
      };
    }
    return { ok: true, value: trimmed };
  }
  if (trimmed.length > 500) {
    return { ok: false, reason: 'Avatar URL must be at most 500 characters' };
  }
  if (!/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(trimmed)) {
    return {
      ok: false,
      reason:
        'Avatar URL must be a valid http:// or https:// URL, or an uploaded PNG/JPEG/WebP/GIF image',
    };
  }
  return { ok: true, value: trimmed };
}

export function maskEmailAddress(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${domain}`;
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
