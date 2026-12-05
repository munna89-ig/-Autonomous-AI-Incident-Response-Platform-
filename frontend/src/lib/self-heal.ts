import { readStoredSession } from "./auth";

const API_BASE = "/api/ops";

export interface SelfHealStatusResponse {
  health: {
    dbConnected: boolean;
    dbLatencyMs: number | null;
    memoryRssMb: number;
    heapUsedMb: number;
    uptimeSec: number;
    activeFaults: string[];
    activeMitigations: string[];
    degradedModes: string[];
  };
  counts: {
    total: number;
    resolvedAuto: number;
    commitsAwaitingApproval?: number;
    commitsHealthy?: number;
    awaitingApproval: number;
    patchVerifiedAwaitingApproval: number;
    approvedAndApplied: number;
    needsReview: number;
    haltedKillSwitch: number;
    promptInjectionsBlocked: number;
  };
  streamSubscribers?: number;
  webhookHeader?: string;
}

export interface GitCommitItem {
  sha: string;
  author: string;
  date: string;
  subject: string;
  files: string[];
  diffExcerpt?: string;
}

export interface GuardrailDecisionItem {
  layer: "Input" | "Tool" | "Output" | "Policy" | "Budget";
  rule: string;
  verdict: "ALLOW" | "FLAGGED" | "BLOCKED";
  reason: string;
}

export interface AgentStepItem {
  step: number;
  phase: "Observe" | "Plan" | "Act" | "Reflect";
  timestamp: string;
  reasoningSummary: string;
  tool: string;
  args: Record<string, unknown>;
  result: string;
  evidenceIds: string[];
  guardrailDecisions: GuardrailDecisionItem[];
  durationMs: number;
  tokens: number;
  blocked: boolean;
}

export interface StructuredPlan {
  rootCause: string;
  category: string;
  blastRadius: "low" | "medium" | "high";
  strategy: string;
  steps: string[];
  rollbackPlan: string;
  verificationCheck: string;
}

export interface SelfHealCase {
  caseId: string;
  linkedIncidentId: string;
  fingerprint: string;
  status: string;
  category: string;
  severity: string;
  autonomy: string;
  firstSeenAt: string;
  lastSeenAt: string;
  occurrences: number;
  error: {
    sourceType?: string;
    externalSource?: string;
    method: string;
    route: string;
    statusCode: number;
    errorName: string;
    message: string;
    commitSha?: string;
    commitMessage?: string;
    sourceFile?: string;
    sourceLine?: number;
    faultTag?: string;
  };
  classification: {
    category: string;
    severity: string;
    autoMitigable: boolean;
    recommendedAction: string;
    recommendedTarget: string;
    rationale: string;
  };
  agentRunId: string | null;
  agentOutcome: string | null;
  adapter: {
    adapter: string;
    model?: string;
    circuitState?: string;
    fallbackActive?: boolean;
  } | null;
  promptInjectionsFlagged: number;
  remediationPlan: StructuredPlan | null;
  mitigation: {
    action: string;
    target: string;
    applied: boolean;
    dryRun: boolean;
    reversible: boolean;
    detail: string;
    verifiedHealthy: boolean;
  } | null;
  gitRevertProposal: {
    commitSha: string;
    reason: string;
    targetFiles: string[];
    idempotencyKey: string;
  } | null;
  verification: {
    causeRemoved: boolean;
    symptomResolved: boolean;
    detail: string;
  } | null;
  patchProposal: {
    filePath: string;
    originalSnippet: string;
    patchedSnippet: string;
    explanation: string;
  } | null;
  patchVerification: {
    verified: boolean;
    compileOk: boolean;
    testsOk: boolean;
    sandboxScope?: "live-repo-source" | "external-diff-sandbox";
    diff: string;
    commandOutput: string;
    checkedFiles: string[];
    rejectedReason?: string;
  } | null;
  appliedSourcePatch: {
    filePath: string;
    appliedToLiveSource: boolean;
    sandboxScope: "live-repo-source" | "external-diff-sandbox";
    beforeHash: string;
    afterHash: string;
    snapshotId: string;
    appliedAt: string;
    appliedBy: string;
    postVerifyPassed: boolean;
    postVerifyDetail: string;
    autoRolledBack: boolean;
    rolledBackAt?: string;
    rollbackDetail?: string;
    prBranch?: string;
    commitSha?: string;
  } | null;
  approval: {
    actor: string;
    role: string;
    at: string;
    reason: string;
    prBranch?: string;
    commitSha?: string;
  } | null;
  commitGate?: {
    decision: "PENDING" | "APPROVED_AND_PUSHED" | "REJECTED";
    actor?: string;
    role?: string;
    at?: string;
    reason?: string;
    postPushErrorDetected?: boolean;
    postPushErrorSummary?: string;
    autoHealTriggered?: boolean;
  } | null;
}

export interface SelfHealProgressEvent {
  caseId: string;
  linkedIncidentId: string;
  stage:
    | "INGEST"
    | "INCIDENT_CREATED"
    | "COMMIT_STAGED"
    | "COMMIT_PUSHED"
    | "POST_PUSH_ERROR"
    | "GUARDRAIL"
    | "AGENT_STEP"
    | "PLAN_READY"
    | "SANDBOX_START"
    | "SANDBOX_RESULT"
    | "MITIGATION_APPLIED"
    | "VERIFICATION"
    | "COMPLETE";
  timestamp: string;
  title: string;
  detail: string;
  category?: string;
  status?: string;
  step?: AgentStepItem;
  plan?: StructuredPlan;
  patchVerification?: SelfHealCase["patchVerification"];
  mitigation?: SelfHealCase["mitigation"];
  verification?: SelfHealCase["verification"];
  case?: SelfHealCase;
}

export interface SelfHealCaseDetail {
  case: SelfHealCase;
  agentTrajectory: Array<{
    type: string;
    version: number;
    payload: Record<string, unknown>;
  }>;
}

async function selfHealFetch<T>(path: string, init?: RequestInit): Promise<T> {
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
    const txt = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status}: ${txt || res.statusText}`);
  }
  return (await res.json()) as T;
}

export function fetchSelfHealStatus(): Promise<SelfHealStatusResponse> {
  return selfHealFetch<SelfHealStatusResponse>("/self-heal/status");
}

export function fetchSelfHealCases(): Promise<{
  count: number;
  cases: SelfHealCase[];
}> {
  return selfHealFetch<{ count: number; cases: SelfHealCase[] }>(
    "/self-heal/cases",
  );
}

export function fetchSelfHealCaseDetail(
  caseId: string,
): Promise<SelfHealCaseDetail> {
  return selfHealFetch<SelfHealCaseDetail>(
    `/self-heal/cases/${encodeURIComponent(caseId)}`,
  );
}

export function fetchRecentCommits(): Promise<{
  count: number;
  commits: GitCommitItem[];
}> {
  return selfHealFetch<{ count: number; commits: GitCommitItem[] }>(
    "/self-heal/commits",
  );
}

export function ingestUniversalSignal(input: {
  input?: string;
  sourceType?: string;
  commitSha?: string;
  commitMessage?: string;
  diff?: string;
  symptom?: string;
  inspectLatestCommit?: boolean;
  stageForApproval?: boolean;
  autonomy?: "L0" | "L1" | "L2" | "L3";
  adapter?: "llm" | "rules" | "fault";
  autoApplyVerifiedPatch?: boolean;
  maxSteps?: number;
  async?: boolean;
  forceRerun?: boolean;
}): Promise<{
  staged?: boolean;
  accepted?: boolean;
  async?: boolean;
  caseId?: string;
  linkedIncidentId?: string;
  case?: SelfHealCase;
}> {
  return selfHealFetch("/self-heal/ingest", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function simulateBackendFault(input: {
  fault:
    | "db_pool_exhausted"
    | "upstream_timeout"
    | "stale_cache_corruption"
    | "null_deref"
    | "prompt_injection_500";
  adapter?: "llm" | "rules" | "fault";
  autonomy?: "L0" | "L1" | "L2" | "L3";
  autoApplyVerifiedPatch?: boolean;
  forceRerun?: boolean;
}): Promise<{
  fault: string;
  case: SelfHealCase;
  deduplicated: boolean;
  postProbe: { healthy: boolean; status: string };
}> {
  return selfHealFetch("/self-heal/simulate", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function approveSelfHealCase(
  caseId: string,
  reason: string,
): Promise<{ case: SelfHealCase }> {
  return selfHealFetch(
    `/self-heal/cases/${encodeURIComponent(caseId)}/approve`,
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    },
  );
}

export function rollbackSelfHealCase(
  caseId: string,
  reason: string,
): Promise<{ case: SelfHealCase }> {
  return selfHealFetch(
    `/self-heal/cases/${encodeURIComponent(caseId)}/rollback`,
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    },
  );
}

export function approveAndPushCommit(
  caseId: string,
  input: {
    reason?: string;
    adapter?: "llm" | "rules" | "fault";
    maxSteps?: number;
    async?: boolean;
  } = {},
): Promise<{
  accepted?: boolean;
  case?: SelfHealCase;
  postPushErrorDetected?: boolean;
  autoHealed?: boolean;
}> {
  return selfHealFetch(
    `/self-heal/cases/${encodeURIComponent(caseId)}/approve-commit`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export function rejectStagedCommit(
  caseId: string,
  reason: string,
): Promise<{ case: SelfHealCase }> {
  return selfHealFetch(
    `/self-heal/cases/${encodeURIComponent(caseId)}/reject-commit`,
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    },
  );
}

export async function testLiveProbe(
  fault: string,
): Promise<{ httpStatus: number; body: Record<string, unknown> }> {
  const res = await fetch(
    `${API_BASE}/self-heal/probe/${encodeURIComponent(fault)}`,
    { cache: "no-store" },
  );
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { httpStatus: res.status, body };
}

export interface EmailAlertDeliveryItem {
  id: string;
  at: string;
  level: "CRITICAL" | "HIGH" | "ACTION_REQUIRED" | "IMPORTANT";
  eventType: string;
  subject: string;
  incidentId: string | null;
  caseId: string | null;
  recipientMasked: string;
  status: "sent" | "logged" | "failed" | "skipped";
  error?: string;
}

export interface EmailAlertStatusResponse {
  enabled: boolean;
  configured: boolean;
  provider: "gmail-oauth" | "console-log" | "disabled";
  recipientsMasked: string[];
  sentCount: number;
  loggedCount: number;
  failedCount: number;
  recent: EmailAlertDeliveryItem[];
}

export function fetchEmailAlertStatus(): Promise<EmailAlertStatusResponse> {
  return selfHealFetch<EmailAlertStatusResponse>("/notifications/email/status");
}

export function sendTestAlertEmail(
  to?: string,
): Promise<{ ok: boolean; delivery: EmailAlertDeliveryItem }> {
  return selfHealFetch("/notifications/email/test", {
    method: "POST",
    body: JSON.stringify(to?.trim() ? { to: to.trim() } : {}),
  });
}
