import { readStoredSession } from "./auth";
import type { BackendHealth } from "./types";

const API_BASE = "/api/ops";

export interface BackendServiceRow {
  id: string;
  team: string;
  on_edge_path: boolean;
}

export interface BackendSloRow {
  service: string;
  objective: number;
  scope: "edge-path" | "internal";
  windowDays: number;
  measurementPoint: string;
}

export interface LiveSloEvaluation {
  stream: string;
  service: string;
  objective: number;
  status: string;
  assumptions: string[];
  requestPath: { burnRate: number | null } | null;
}

export interface BackendHistoryEvent {
  version?: number;
  seq?: number;
  type: string;
  recordedAt?: string;
  payload?: Record<string, unknown>;
}

export function formatBst(date: Date = new Date()): string {
  const bstMs = date.getTime() + 6 * 60 * 60 * 1000;
  const iso = new Date(bstMs).toISOString();
  return `${iso.slice(0, 19)}+06:00`;
}

async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  const token = readStoredSession()?.accessToken;
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
    cache: "no-store",
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status}: ${text || res.statusText}`);
  }
  return (await res.json()) as T;
}

export async function checkBackendHealth(): Promise<BackendHealth> {
  const checkedAtBst = formatBst();
  try {
    const liveRes = await fetch(`${API_BASE}/healthz`, { cache: "no-store" });
    const alive = liveRes.ok;
    const readyRes = await fetch(`${API_BASE}/readyz`, { cache: "no-store" });
    const ready = readyRes.ok;
    if (alive && ready) {
      return {
        alive: true,
        ready: true,
        checkedAtBst,
        mode: "live",
        message: "API + PostgreSQL + Worker heartbeat healthy",
      };
    }
    if (alive) {
      return {
        alive: true,
        ready: false,
        checkedAtBst,
        mode: "degraded",
        message: "API alive (read-only); worker heartbeat or DB not ready",
      };
    }
    return {
      alive: false,
      ready: false,
      checkedAtBst,
      mode: "offline",
      message: "Backend unreachable — showing verified scenario telemetry",
    };
  } catch {
    return {
      alive: false,
      ready: false,
      checkedAtBst,
      mode: "offline",
      message: "Backend unreachable — showing verified scenario telemetry",
    };
  }
}

export async function getServices(): Promise<BackendServiceRow[]> {
  return fetchJson<BackendServiceRow[]>("/services");
}

export async function getSlos(): Promise<BackendSloRow[]> {
  return fetchJson<BackendSloRow[]>("/slo");
}

export async function updateServiceSlo(
  service: string,
  objective: number,
): Promise<unknown> {
  return fetchJson(`/slo/${encodeURIComponent(service)}`, {
    method: "PATCH",
    body: JSON.stringify({ objective }),
  });
}

export async function loadFixturePath(
  path: string,
): Promise<{ stream: string; observations?: number; errors?: number }> {
  return fetchJson("/fixtures/load", {
    method: "POST",
    body: JSON.stringify({ path }),
  });
}

export async function evaluateSloStream(
  stream: string,
  service = "gateway-edge",
): Promise<LiveSloEvaluation> {
  return fetchJson<LiveSloEvaluation>(
    `/slo/evaluate?stream=${encodeURIComponent(stream)}&service=${encodeURIComponent(service)}`,
  );
}

export async function exportSloYaml(
  service: string,
  format: "openslo" | "prometheus",
): Promise<string> {
  const res = await fetch(
    `${API_BASE}/slo/export?service=${encodeURIComponent(service)}&format=${format}`,
    { cache: "no-store" },
  );
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.text();
}

export async function getAuditHistory(
  entityId: string,
): Promise<BackendHistoryEvent[]> {
  return fetchJson<BackendHistoryEvent[]>(
    `/history/${encodeURIComponent(entityId)}`,
  );
}

export interface LiveAgentStatus {
  configuredAdapter: "rules" | "llm" | "fault";
  adapterStatus: {
    adapter: string;
    model?: string;
    circuitState?: "CLOSED" | "OPEN" | "HALF_OPEN";
    fallbackActive?: boolean;
    consecutiveFailures?: number;
    lastError?: string | null;
  };
  killSwitch: {
    active: boolean;
    updatedAt: string | null;
    actor: string | null;
    reason: string | null;
    version: number;
  };
}

export interface LiveAgentRunResponse {
  runId: string;
  incidentId: string;
  service: string;
  adapter: LiveAgentStatus["adapterStatus"];
  outcome: "COMPLETED" | "NEEDS_REVIEW" | "ESCALATED" | "HALTED_KILL_SWITCH";
  effectiveAutonomy: "L0" | "L1" | "L2" | "L3";
  haltReason: string | null;
  promptInjections: {
    evidenceId: string;
    source: string;
    pattern: string;
    excerpt: string;
  }[];
  reusedCorrectionIds: string[];
  trajectory: {
    step: number;
    phase: "Observe" | "Plan" | "Act" | "Reflect";
    timestamp: string;
    inputDigest: string;
    reasoningSummary: string;
    tool: string;
    args: Record<string, unknown>;
    result: string;
    guardrailDecisions: {
      layer: "Input" | "Tool" | "Output" | "Policy" | "Budget";
      rule: string;
      verdict: "ALLOW" | "FLAGGED" | "BLOCKED";
      reason: string;
    }[];
    durationMs: number;
    tokens: number;
    blocked: boolean;
  }[];
}

export async function getAgentStatus(): Promise<LiveAgentStatus> {
  return fetchJson<LiveAgentStatus>("/agent/status");
}

export async function setBackendKillSwitch(
  active: boolean,
  actor: string,
  reason: string,
): Promise<LiveAgentStatus["killSwitch"]> {
  return fetchJson<LiveAgentStatus["killSwitch"]>("/agent/kill-switch", {
    method: "POST",
    body: JSON.stringify({ active, actor, reason }),
  });
}

export async function runLiveAgent(payload: {
  incidentId: string;
  service: string;
  autonomy: "L0" | "L1" | "L2" | "L3";
  adapter: "llm" | "rules" | "fault";
  evidence: {
    id: string;
    source: string;
    timestamp: string;
    attributes: Record<string, unknown>;
  }[];
}): Promise<LiveAgentRunResponse> {
  return fetchJson<LiveAgentRunResponse>("/agent/run", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export interface PlatformAlertItem {
  id:
    | "IndicatorPageBurnThreshold"
    | "WorkerStallOrQueueAgeExceeded"
    | "SelfHealingControllerRevertedPlatformAction";
  severity: "page" | "warning";
  state: "FIRING" | "RESOLVED";
  condition: string;
  window: string;
  recoveryCondition: string;
  evidence: string;
  lastTransitionAt: string;
  transitions: { state: "FIRING" | "RESOLVED"; at: string; evidence: string }[];
}

export interface PlatformMetaStatus {
  platformSlo: {
    objectiveAvailability: number;
    objectiveP95Ms: number;
    requestsTotal: number;
    errorsTotal: number;
    availabilitySli: number;
    burnRate: number;
    budgetRemainingPct: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    status: "HEALTHY" | "DEGRADED" | "BURNING";
    degradedReasons: string[];
  };
  deadMansSwitch: {
    name: "WatchdogDeadMansSwitch";
    state: "ALIVE" | "FIRING";
    expectedIntervalMs: number;
    ageMs: number;
    lastHeartbeatAt: string;
    source: string;
  };
  alerts: PlatformAlertItem[];
  worker: {
    heartbeatAgeMs: number | null;
    queueDepth: number;
    oldestQueueAgeMs: number;
    stalled: boolean;
  };
  counters: {
    actionsSucceeded: number;
    actionsFailed: number;
    llmCallsTotal: number;
    llmFallbacksTotal: number;
    llmTokensTotal: number;
    stageCounts: Record<string, number>;
    toolCounts: Record<string, number>;
  };
  recentSpans: {
    kind: string;
    name: string;
    status: string;
    durationMs: number;
    startedAt: string;
  }[];
}

export async function getPlatformMeta(): Promise<PlatformMetaStatus> {
  return fetchJson<PlatformMetaStatus>("/meta/status");
}

export async function triggerPlatformAlert(
  alert: "burn" | "controller-revert",
  action: "fire" | "clear",
): Promise<PlatformMetaStatus> {
  return fetchJson<PlatformMetaStatus>("/meta/alerts/test", {
    method: "POST",
    body: JSON.stringify({ alert, action }),
  });
}
