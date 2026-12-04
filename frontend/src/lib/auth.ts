import type { OperatorRole } from "./types";

export const OPERATOR_SESSION_KEY = "cha_bagan_operator_session";

export type BackendUserRole =
  | "SRE"
  | "PLATFORM_ENGINEER"
  | "SERVICE_OWNER"
  | "ENGINEERING_MANAGER";

export type TeamId =
  | "TEAM-PAYMENTS"
  | "TEAM-LEDGER"
  | "TEAM-SETTLEMENT"
  | "TEAM-RISK"
  | "TEAM-PLATFORM";

export interface AuthUserDto {
  id: string;
  fullName: string;
  email: string;
  role: BackendUserRole;
  teamId: TeamId | null;
  avatarUrl: string | null;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OperatorSession {
  email: string;
  name: string;
  role: OperatorRole;
  backendRole?: BackendUserRole;
  userId?: string;
  teamId?: TeamId | null;
  avatarUrl?: string | null;
  accessToken?: string;
  signedInAt: string;
}

export interface LoginApiResponse {
  accessToken: string;
  tokenType: "Bearer";
  expiresInSeconds: number;
  user: AuthUserDto;
}

export interface SignupPayload {
  fullName: string;
  email: string;
  password: string;
  role: BackendUserRole;
  teamId: TeamId | null;
  avatarUrl?: string | null;
  rememberMe?: boolean;
}

export interface VerifyResetTokenResponse {
  valid: boolean;
  emailMasked?: string;
  expiresAt?: string;
}

export interface RoleOption {
  value: BackendUserRole;
  label: string;
  shortDesc: string;
  requiresTeam: boolean;
  defaultTeam: TeamId | null;
  capabilities: string[];
}

export const ROLE_OPTIONS: readonly RoleOption[] = [
  {
    value: "SRE",
    label: "SRE Operator",
    shortDesc: "Full incident command, autonomy & Kill Switch",
    requiresTeam: false,
    defaultTeam: "TEAM-PLATFORM",
    capabilities: [
      "Approve, edit, or reject remediation plans across all services",
      "Control L0–L3 autonomy levels and emergency Kill Switch",
      "Close verified incidents and review full audit trajectories",
    ],
  },
  {
    value: "PLATFORM_ENGINEER",
    label: "Platform Engineer",
    shortDesc: "Mesh policy, GitOps & Kill Switch ownership",
    requiresTeam: false,
    defaultTeam: "TEAM-PLATFORM",
    capabilities: [
      "Full SRE operational privileges plus GitOps policy ownership",
      "Edit recovery ladder plans and activate Kill Switch",
      "Manage service SLO overrides and telemetry ingestion",
    ],
  },
  {
    value: "SERVICE_OWNER",
    label: "Service Owner",
    shortDesc: "Team-scoped attribution & remediation approvals",
    requiresTeam: true,
    defaultTeam: "TEAM-PAYMENTS",
    capabilities: [
      "Confirm or correct attribution for incidents owned by your team",
      "Approve or reject remediation plans within your assigned team",
      "Inspect live SLO burn budgets, telemetry, and audit logs",
    ],
  },
  {
    value: "ENGINEERING_MANAGER",
    label: "Engineering Manager",
    shortDesc: "Read-only executive & SLO oversight",
    requiresTeam: false,
    defaultTeam: null,
    capabilities: [
      "Full read-only visibility across dashboards and incidents",
      "Inspect error budgets, blast radius, and audit trails",
      "Protected from mutating production plans or Kill Switch",
    ],
  },
];

export interface TeamOption {
  id: TeamId;
  name: string;
  scope: string;
}

export const TEAM_OPTIONS: readonly TeamOption[] = [
  {
    id: "TEAM-PLATFORM",
    name: "Platform Engineering",
    scope: "gateway-edge, fx-rates, notifications",
  },
  {
    id: "TEAM-PAYMENTS",
    name: "Payments Team",
    scope: "payments-api, checkout flow",
  },
  {
    id: "TEAM-LEDGER",
    name: "Ledger Team",
    scope: "ledger-service, double-entry postings",
  },
  {
    id: "TEAM-SETTLEMENT",
    name: "Settlement Team",
    scope: "settlement-service, bank clearing",
  },
  {
    id: "TEAM-RISK",
    name: "Risk Team",
    scope: "kyc-service, compliance checks",
  },
];

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export interface PasswordStrengthResult {
  minLength: boolean;
  hasUpper: boolean;
  hasLower: boolean;
  hasNumber: boolean;
  hasSymbol: boolean;
  score: 0 | 1 | 2 | 3 | 4;
  label: "Empty" | "Weak" | "Fair" | "Good" | "Strong";
  isValid: boolean;
  firstError: string | null;
}

export function evaluatePasswordStrength(
  password: string,
): PasswordStrengthResult {
  const minLength = password.length >= 8;
  const hasUpper = /[A-Z]/.test(password);
  const hasLower = /[a-z]/.test(password);
  const hasNumber = /[0-9]/.test(password);
  const hasSymbol = /[^A-Za-z0-9]/.test(password);

  const checksPassed = [
    minLength,
    hasUpper,
    hasLower,
    hasNumber,
    hasSymbol,
  ].filter(Boolean).length;

  let score: 0 | 1 | 2 | 3 | 4 = 0;
  let label: PasswordStrengthResult["label"] = "Empty";
  if (password.length > 0) {
    if (checksPassed <= 2) {
      score = 1;
      label = "Weak";
    } else if (checksPassed === 3) {
      score = 2;
      label = "Fair";
    } else if (checksPassed === 4) {
      score = 3;
      label = "Good";
    } else {
      score = 4;
      label = "Strong";
    }
  }

  let firstError: string | null = null;
  if (!minLength) firstError = "Password must be at least 8 characters long.";
  else if (password.length > 128)
    firstError = "Password must be at most 128 characters long.";
  else if (!hasUpper)
    firstError = "Password must include at least one uppercase letter.";
  else if (!hasLower)
    firstError = "Password must include at least one lowercase letter.";
  else if (!hasNumber)
    firstError = "Password must include at least one number.";
  else if (!hasSymbol)
    firstError = "Password must include at least one special character.";

  return {
    minLength,
    hasUpper,
    hasLower,
    hasNumber,
    hasSymbol,
    score,
    label,
    isValid: firstError === null,
    firstError,
  };
}

export function isValidOptionalAvatarUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed.length > 500) return false;
  return /^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(trimmed);
}

export function mapBackendRole(role: BackendUserRole): OperatorRole {
  switch (role) {
    case "SRE":
      return "SRE";
    case "PLATFORM_ENGINEER":
      return "Platform";
    case "SERVICE_OWNER":
      return "Service Owner";
    case "ENGINEERING_MANAGER":
      return "Manager";
  }
}

export function buildOperatorSession(auth: LoginApiResponse): OperatorSession {
  return {
    email: auth.user.email,
    name: auth.user.fullName,
    role: mapBackendRole(auth.user.role),
    backendRole: auth.user.role,
    userId: auth.user.id,
    teamId: auth.user.teamId,
    avatarUrl: auth.user.avatarUrl,
    accessToken: auth.accessToken,
    signedInAt: new Date().toISOString(),
  };
}

export function readStoredSession(): OperatorSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw =
      window.localStorage.getItem(OPERATOR_SESSION_KEY) ??
      window.sessionStorage.getItem(OPERATOR_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OperatorSession>;
    if (!parsed.email || !parsed.role) return null;
    return parsed as OperatorSession;
  } catch {
    return null;
  }
}

export function saveStoredSession(
  session: OperatorSession,
  remember: boolean,
): void {
  if (typeof window === "undefined") return;
  try {
    const primary = remember ? window.localStorage : window.sessionStorage;
    const secondary = remember ? window.sessionStorage : window.localStorage;
    primary.setItem(OPERATOR_SESSION_KEY, JSON.stringify(session));
    secondary.removeItem(OPERATOR_SESSION_KEY);
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

export function clearStoredSession(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(OPERATOR_SESSION_KEY);
    window.sessionStorage.removeItem(OPERATOR_SESSION_KEY);
  } catch {
    // Ignore storage errors.
  }
}

async function parseApiJson<T>(
  res: Response,
  fallbackError: string,
): Promise<T> {
  const text = await res.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    parsed = null;
  }
  if (!res.ok) {
    const msg =
      typeof parsed?.message === "string"
        ? parsed.message
        : Array.isArray(parsed?.message)
          ? parsed.message.join(", ")
          : `${fallbackError} (HTTP ${res.status})`;
    throw new Error(msg);
  }
  return parsed as unknown as T;
}

export async function loginWithBackend(
  email: string,
  password: string,
  rememberMe = true,
): Promise<LoginApiResponse> {
  const res = await fetch("/api/ops/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, rememberMe }),
    cache: "no-store",
  });
  return parseApiJson<LoginApiResponse>(res, "Sign-in failed");
}

export async function signupWithBackend(
  payload: SignupPayload,
): Promise<LoginApiResponse> {
  const res = await fetch("/api/ops/auth/signup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    cache: "no-store",
  });
  return parseApiJson<LoginApiResponse>(res, "Sign-up failed");
}

export async function requestPasswordReset(
  email: string,
): Promise<{ ok: true; message: string }> {
  const res = await fetch("/api/ops/auth/forgot-password", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
    cache: "no-store",
  });
  return parseApiJson<{ ok: true; message: string }>(
    res,
    "Password reset request failed",
  );
}

export async function verifyResetToken(
  token: string,
): Promise<VerifyResetTokenResponse> {
  try {
    const res = await fetch(
      `/api/ops/auth/reset-password/verify?token=${encodeURIComponent(token)}`,
      { cache: "no-store" },
    );
    if (!res.ok) return { valid: false };
    return (await res.json()) as VerifyResetTokenResponse;
  } catch {
    return { valid: false };
  }
}

export async function resetPasswordWithBackend(
  token: string,
  password: string,
): Promise<{ ok: true; message: string }> {
  const res = await fetch("/api/ops/auth/reset-password", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, password }),
    cache: "no-store",
  });
  return parseApiJson<{ ok: true; message: string }>(
    res,
    "Password reset failed",
  );
}

export type CurrentUserLookup =
  | { status: "ok"; user: AuthUserDto }
  | { status: "unauthorized" }
  | { status: "unreachable" };

export async function fetchCurrentUser(
  accessToken: string,
): Promise<CurrentUserLookup> {
  try {
    const res = await fetch("/api/ops/auth/me", {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
    });
    if (res.status === 401 || res.status === 403) {
      return { status: "unauthorized" };
    }
    if (!res.ok) {
      return { status: "unreachable" };
    }
    return { status: "ok", user: (await res.json()) as AuthUserDto };
  } catch {
    return { status: "unreachable" };
  }
}

export async function logoutWithBackend(
  accessToken?: string | null,
): Promise<void> {
  if (!accessToken) return;
  try {
    await fetch("/api/ops/auth/logout", {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
    });
  } catch {
    // Best-effort revocation when backend is reachable.
  }
}
