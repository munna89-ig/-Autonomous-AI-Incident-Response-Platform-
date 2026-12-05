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
  requiresTeam: boolean;
  defaultTeam: TeamId | null;
}

export const ROLE_OPTIONS: readonly RoleOption[] = [
  {
    value: "SRE",
    label: "SRE Operator",
    requiresTeam: false,
    defaultTeam: "TEAM-PLATFORM",
  },
  {
    value: "PLATFORM_ENGINEER",
    label: "Platform Engineer",
    requiresTeam: false,
    defaultTeam: "TEAM-PLATFORM",
  },
  {
    value: "SERVICE_OWNER",
    label: "Service Owner",
    requiresTeam: true,
    defaultTeam: "TEAM-PAYMENTS",
  },
  {
    value: "ENGINEERING_MANAGER",
    label: "Engineering Manager",
    requiresTeam: false,
    defaultTeam: null,
  },
];

export interface TeamOption {
  id: TeamId;
  name: string;
}

export const TEAM_OPTIONS: readonly TeamOption[] = [
  { id: "TEAM-PLATFORM", name: "Platform Engineering" },
  { id: "TEAM-PAYMENTS", name: "Payments" },
  { id: "TEAM-LEDGER", name: "Ledger" },
  { id: "TEAM-SETTLEMENT", name: "Settlement" },
  { id: "TEAM-RISK", name: "Risk" },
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

async function requestAuthJson<T>(
  path: string,
  init: RequestInit,
  fallbackError: string,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/ops${path}`, {
      ...init,
      cache: "no-store",
    });
  } catch {
    throw new Error(
      "Unable to connect to the server. Please check that the service is running and try again.",
    );
  }

  const text = await res.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    parsed = null;
  }

  if (!res.ok) {
    if (res.status >= 500) {
      const serverMsg =
        typeof parsed?.message === "string" &&
        parsed.message !== "Internal server error"
          ? parsed.message
          : "Something went wrong on the server. Please try again in a moment.";
      throw new Error(serverMsg);
    }
    const msg =
      typeof parsed?.message === "string"
        ? parsed.message
        : Array.isArray(parsed?.message)
          ? parsed.message.join(", ")
          : fallbackError;
    throw new Error(msg);
  }

  return parsed as unknown as T;
}

export async function loginWithBackend(
  email: string,
  password: string,
  rememberMe = true,
): Promise<LoginApiResponse> {
  return requestAuthJson<LoginApiResponse>(
    "/auth/login",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, rememberMe }),
    },
    "Invalid email or password.",
  );
}

export async function signupWithBackend(
  payload: SignupPayload,
): Promise<LoginApiResponse> {
  return requestAuthJson<LoginApiResponse>(
    "/auth/signup",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    "Unable to create your account.",
  );
}

export async function requestPasswordReset(
  email: string,
): Promise<{ ok: true; message: string }> {
  return requestAuthJson<{ ok: true; message: string }>(
    "/auth/forgot-password",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    },
    "Unable to send password reset email.",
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
  return requestAuthJson<{ ok: true; message: string }>(
    "/auth/reset-password",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, password }),
    },
    "Unable to reset password.",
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
      // Never let a slow or down backend block the user from signing out.
      signal: AbortSignal.timeout(5000),
      keepalive: true,
    });
  } catch {
    // Best-effort revocation when backend is reachable.
  }
}

export async function updateMyProfile(
  accessToken: string,
  input: { fullName?: string; avatarUrl?: string | null },
): Promise<AuthUserDto> {
  return requestAuthJson<AuthUserDto>(
    "/auth/me",
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(input),
    },
    "Could not update your profile.",
  );
}

export async function changeMyPassword(
  accessToken: string,
  input: { currentPassword: string; newPassword: string },
): Promise<{ ok: boolean; message: string }> {
  return requestAuthJson<{ ok: boolean; message: string }>(
    "/auth/change-password",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(input),
    },
    "Could not update your password.",
  );
}
