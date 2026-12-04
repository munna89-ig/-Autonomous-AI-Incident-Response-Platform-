import type { AutonomyLevel, OperatorRole } from "./types";

/** Phase 5 incident API (backend /incidents), proxied through /api/ops. */
const API_BASE = "/api/ops";

export type LiveStatus =
  | "DETECTED"
  | "ATTRIBUTING"
  | "ATTRIBUTED"
  | "NEEDS_REVIEW"
  | "PLANNING"
  | "AWAITING_APPROVAL"
  | "EXECUTING"
  | "VERIFYING"
  | "RESOLVED"
  | "ESCALATED";

export interface LiveGuard {
  order: number;
  guard: string;
  verdict: "pass" | "require-approval" | "block" | "escalate" | "skipped";
  reason: string;
  evidence?: string[];
  principal?: string;
  ageMinutes?: number;
}

export interface LiveAction {
  step: number;
  level: string;
  title: string;
  target: string;
  mechanism: string;
  idempotencyClass: string;
  reversibility: string;
  blastRadius: string;
  applicable: boolean;
  skipReason?: string;
  recommended: boolean;
  alternative?: boolean;
}

export interface LiveIncident {
  id: string;
  version: number;
  fixtureStream: string;
  service: string;
  status: LiveStatus;
  severity: string;
  autonomy: AutonomyLevel;
  decision: string | null;
  detectedAt: string;
  decisions: Record<
    string,
    { value: string; actor: string; role: string } | null
  >;
  attribution: {
    status?: string;
    cause?: { summary?: string };
    evidence?: { kind: string; id: string; link?: string; detail?: string }[];
    declineReasons?: string[];
    confidence?: number;
  } | null;
  plan: LiveAction[];
  safety: {
    step: number;
    decision: string;
    stoppedBy?: string;
    guards: LiveGuard[];
  }[];
  escalation: { guard?: string; reason?: string; evidence?: string[] } | null;
  dispatched: unknown[];
  recoveryVerified: boolean;
  owner: { value: string; actor: string; role: string } | null;
  escalations: { reason: string; guard?: string; at: string }[];
  rounds: { endedBy: string; at: string }[];
  reopened: number;
  agent?: {
    runs: {
      runId: string;
      outcome: string;
      reasoner: string;
      steps: number;
      rejections: number;
      injections: number;
      stop?: { layer: string; guard: string; reason: string } | null;
      fallbacks?: string[];
    }[];
    trajectory: {
      runId: string;
      step: number;
      tool: string | null;
      reflection: string;
      guardrails: { layer: string; guard: string; verdict: string }[];
    }[];
    injections: { source: string; id: string; excerpt: string }[];
  };
  applied: Record<string, { step: number; mechanism: string; outcome: string }>;
  replays: number;
  saga: { name: string; status: string; detail: Record<string, unknown> }[];
  prediction: { at?: string; reason?: string } | null;
  verification: {
    verdict?: string;
    causeRemoved?: { value: boolean; reason: string };
    symptomResolved?: { value: boolean; reason: string };
    hold?: { satisfied: boolean; reason: string };
    retryStorm?: { detected: boolean; reason: string };
    budget?: { consumedFraction?: number | null; consumedBadRequests?: number };
  } | null;
  budget: {
    consumedFraction?: number | null;
    consumedBadRequests?: number;
  } | null;
  timeline: { version: number; at?: string; type: string; summary: string }[];
}

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  body: T | { error: string; message: string; detail?: unknown };
}

export interface Operator {
  role: OperatorRole;
  name?: string;
}

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  op?: Operator,
  key?: string,
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (op) headers["X-Operator-Role"] = op.role;
  if (op?.name) headers["X-Operator"] = op.name;
  if (key) headers["Idempotency-Key"] = key;
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { error: `HTTP_${res.status}`, message: text };
  }
  return {
    ok: res.ok,
    status: res.status,
    body: parsed as ApiResult<T>["body"],
  };
}

export const newKey = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export const openIncident = (
  stream: string,
  op: Operator,
  autonomy?: AutonomyLevel,
  key = newKey("open"),
) =>
  call<{ incidentId: string | null; status: LiveStatus }>(
    "POST",
    "/incidents",
    { stream, ...(autonomy ? { autonomy } : {}) },
    op,
    key,
  );

export const listIncidents = () =>
  call<
    Pick<
      LiveIncident,
      | "id"
      | "status"
      | "service"
      | "severity"
      | "autonomy"
      | "detectedAt"
      | "decision"
    >[]
  >("GET", "/incidents");

export const getIncident = (id: string) =>
  call<LiveIncident>("GET", `/incidents/${encodeURIComponent(id)}`);

const command = (
  id: string,
  name: string,
  body: unknown,
  op: Operator,
  key: string,
) =>
  call<{ status: LiveStatus; replayed?: boolean }>(
    "POST",
    `/incidents/${encodeURIComponent(id)}/${name}`,
    body,
    op,
    key,
  );

export const decidePlan = (
  id: string,
  decision: "approve" | "reject",
  op: Operator,
  key = newKey("plan"),
) => command(id, "plan-decision", { decision }, op, key);
export const decideAttribution = (
  id: string,
  decision: "confirm" | "correct",
  op: Operator,
  key = newKey("attr"),
) => command(id, "attribution-decision", { decision }, op, key);
export const escalateIncident = (
  id: string,
  reason: string,
  op: Operator,
  key = newKey("esc"),
) => command(id, "escalate", { reason }, op, key);
export const closeIncident = (
  id: string,
  op: Operator,
  key = newKey("close"),
) => command(id, "closure", {}, op, key);
export const setIncidentAutonomy = (
  id: string,
  level: AutonomyLevel,
  op: Operator,
  key = newKey("auto"),
) => command(id, "autonomy", { level }, op, key);

export const getAttribution = (stream: string) =>
  call<unknown>("GET", `/attribution?stream=${encodeURIComponent(stream)}`);

export const executeIncidentAction = (
  id: string,
  op: Operator,
  key = newKey("exec"),
) => command(id, "execute", {}, op, key);
export const verifyIncident = (
  id: string,
  stream: string,
  op: Operator,
  key = newKey("verify"),
) => command(id, "verify", { stream }, op, key);
export const resumeIncident = (
  id: string,
  op: Operator,
  note?: string,
  key = newKey("resume"),
) => command(id, "resume", note ? { note } : {}, op, key);
export const reopenIncident = (
  id: string,
  reason: string,
  op: Operator,
  key = newKey("reopen"),
) => command(id, "reopen", { reason }, op, key);
export const runAgent = (id: string, op: Operator, key = newKey("agent")) =>
  command(id, "agent", {}, op, key);
