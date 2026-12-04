export type OperatorRole = "SRE" | "Platform" | "Service Owner" | "Manager";

export type AutonomyLevel = "L0" | "L1" | "L2" | "L3";

export type EvidenceTag = "implemented" | "simulated" | "measured" | "proposed";

export type Severity = "SEV-1" | "SEV-2" | "SEV-3" | "UNATTRIBUTED" | "NONE";

export type IncidentStatus =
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

export interface ServiceRecord {
  id: string;
  team: string;
  onEdgePath: boolean;
  objective: number;
  sli: number;
  errorRate: number;
  p99Ms: number;
  burnRate1h: number;
  burnRate5m: number;
  budgetRemainingPct: number;
  status: "healthy" | "degraded" | "burning" | "off-path";
}

export interface ExclusionRuleResult {
  id: string;
  label: string;
  predicate: string;
  removedCount: number;
  sliWithoutRulePct: number;
  note: string;
}

export interface BurnTier {
  tier: number;
  label: string;
  longWindow: string;
  shortWindow: string;
  threshold: number;
  longRate: number;
  shortRate: number;
  singleWindowRate: number;
  exhaustionWindow: string;
  firing: boolean;
}

export interface EvidenceLink {
  id: string;
  kind: "metric" | "log" | "trace" | "change";
  title: string;
  source: string;
  query: string;
  timestampBst: string;
  snippet: string;
  status: "verified" | "gap" | "positive-absence";
}

export interface AttributionSummary {
  decision: "ATTRIBUTED" | "NEEDS_REVIEW" | "NO_INCIDENT";
  controlPlaneObject: string;
  field: string;
  oldValue: string;
  newValue: string;
  changeEventId: string;
  changeSource: string;
  author: string;
  responseFlags: string;
  reporter: string;
  summary: string;
  ruledOutAlternatives: { candidate: string; reason: string }[];
  missingEvidence: string[];
  evidenceLinks: EvidenceLink[];
}

export interface BlastRadius {
  severity: Severity;
  affectedServices: string[];
  affectedRoutes: string[];
  userVisibleJourneys: string[];
  userVisibleErrorPct: number;
  internalErrorPct: number;
  retryAmplification: number;
  canaryErrorPct?: number;
  shedRatePct?: number;
}

export interface SafetyGuardCheck {
  order: number;
  name: string;
  status: "pass" | "blocked" | "warn";
  detail: string;
}

export interface RecoveryAction {
  step: number;
  ladderLevel:
    | "retry"
    | "refresh"
    | "circuit-break"
    | "fall-back"
    | "roll-back"
    | "quarantine"
    | "escalate";
  title: string;
  target: string;
  idempotencyClass: "idempotent" | "non-idempotent" | "irreversible";
  reversibility: "reversible" | "conditional" | "irreversible";
  blastRadius: "low" | "medium" | "high";
  recommended: boolean;
  blockedByGuard?: string;
}

export interface AgentTrajectoryStep {
  step: number;
  phase: "Observe" | "Plan" | "Act" | "Reflect";
  timestampBst: string;
  inputDigest: string;
  reasoningSummary: string;
  tool: string;
  args: string;
  result: string;
  guardrailLayer: "Input" | "Tool" | "Output" | "Policy" | "Budget";
  guardrailVerdict: "ALLOW" | "FLAGGED" | "BLOCKED";
  durationMs: number;
  tokens: number;
}

export interface AuditEventItem {
  id: string;
  timestampBst: string;
  actor: string;
  eventType: string;
  summary: string;
  idempotencyKey?: string;
  tag: EvidenceTag;
}

export interface ScenarioDataset {
  id: string;
  code: string;
  name: string;
  subtitle: string;
  lifecycle: IncidentStatus;
  recoveryVerified: boolean;
  causeRemoved: boolean;
  symptomResolved: boolean;
  totalRequests: number;
  rawErrors: number;
  userVisibleErrors: number;
  userVisibleTotal: number;
  windowAssumption: string;
  exclusions: ExclusionRuleResult[];
  services: ServiceRecord[];
  attribution: AttributionSummary;
  blastRadius: BlastRadius;
  safetyChain: SafetyGuardCheck[];
  recoveryPlan: RecoveryAction[];
  trajectory: AgentTrajectoryStep[];
  initialAudit: AuditEventItem[];
  promptInjectionDetected?: boolean;
}

export interface BackendHealth {
  alive: boolean;
  ready: boolean;
  checkedAtBst: string;
  mode: "live" | "degraded" | "offline";
  message: string;
}
