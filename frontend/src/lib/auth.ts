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
  accessToken?: string;
  signedInAt: string;
}

export interface LoginApiResponse {
  accessToken: string;
  tokenType: "Bearer";
  expiresInSeconds: number;
  user: AuthUserDto;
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

export async function loginWithBackend(
  email: string,
  password: string,
): Promise<LoginApiResponse> {
  const res = await fetch("/api/ops/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
    cache: "no-store",
  });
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
        : `Sign-in failed (HTTP ${res.status})`;
    throw new Error(msg);
  }
  return parsed as unknown as LoginApiResponse;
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
