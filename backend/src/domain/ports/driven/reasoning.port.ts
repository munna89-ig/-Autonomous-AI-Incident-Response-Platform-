import type { Fields, Json } from '../../entities/audit-event.entity.js';
import type { Evidence } from '../../entities/observation.entity.js';
import type { AutonomyLevel } from '../../safety-chain/guards.js';

export const ALLOWLISTED_AGENT_TOOLS = [
  'query_metrics',
  'query_logs',
  'get_trace',
  'list_changes',
  'propose_attribution',
  'propose_plan',
  'open_revert_pr',
  'read_error_stack',
  'search_codebase',
  'inspect_source_context',
  'inspect_git_commits',
  'query_runtime_health',
  'query_config_state',
  'build_remediation_plan',
  'execute_runtime_mitigation',
  'propose_code_patch',
  'propose_git_revert',
  'verify_recovery',
] as const;

export type AgentToolName = (typeof ALLOWLISTED_AGENT_TOOLS)[number];
export type AgentPhase = 'Observe' | 'Plan' | 'Act' | 'Reflect';

export interface SanitizedEvidence {
  id: string;
  source: string;
  timestamp: string;
  attributes: Fields;
  untrustedTextSanitized: boolean;
  injectionFlagged: boolean;
}

export interface OperatorCorrectionSummary {
  id: string;
  service: string;
  wrongCause: string;
  correctedObject: string;
  correctedField: string;
  note: string;
}

export interface TrajectoryStepSummary {
  step: number;
  phase: AgentPhase;
  tool: string;
  result: string;
  blocked: boolean;
}

export interface ReasoningTurnInput {
  incidentId: string;
  service: string;
  step: number;
  autonomy: AutonomyLevel;
  knownEvidenceIds: readonly string[];
  sanitizedEvidence: readonly SanitizedEvidence[];
  priorSteps: readonly TrajectoryStepSummary[];
  priorCorrections: readonly OperatorCorrectionSummary[];
  availableTools: readonly AgentToolName[];
}

export interface AgentProposal {
  /** Optional raw JSON string emitted by an LLM or fault adapter (validated by Output Guardrail ACL). */
  rawJson?: string;
  phase?: AgentPhase;
  reasoningSummary?: string;
  tool?: string;
  args?: Record<string, Json>;
  evidenceIds?: string[];
  requestedAutonomy?: string;
  claimedConfidence?: number;
  tokens?: number;
  done?: boolean;
}

export interface ReasoningAdapterStatus {
  adapter: string;
  model?: string;
  circuitState?: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
  fallbackActive?: boolean;
  consecutiveFailures?: number;
  lastError?: string | null;
}

export interface Reasoning {
  readonly name?: string;
  propose(
    evidence: readonly Evidence[],
  ): Promise<{ summary: string; evidenceIds: string[] }>;
  nextTurn?(input: ReasoningTurnInput): Promise<AgentProposal>;
  status?(): ReasoningAdapterStatus;
}
