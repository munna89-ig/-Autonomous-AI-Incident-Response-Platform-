import type { Fields, Json } from '../entities/audit-event.entity.js';
import type { Evidence } from '../entities/observation.entity.js';
import { canonical, fnv1a, text } from '../incident/incident.js';
import {
  ALLOWLISTED_AGENT_TOOLS,
  type AgentPhase,
  type AgentToolName,
  type Reasoning,
  type ReasoningAdapterStatus,
  type TrajectoryStepSummary,
} from '../ports/driven/reasoning.port.js';
import type { AutonomyLevel, GuardContext } from '../safety-chain/guards.js';
import {
  BudgetGuardrail,
  DEFAULT_AGENT_BUDGET,
  runInputGuardrail,
  runOutputGuardrail,
  runPolicyGuardrail,
  runToolGuardrail,
  type AgentBudgetLimits,
  type GuardrailDecision,
  type PromptInjectionFinding,
} from './guardrails.js';
import {
  matchRelevantCorrections,
  type OperatorCorrection,
} from './learn.js';

export interface AgentTrajectoryStep {
  step: number;
  phase: AgentPhase;
  timestamp: string;
  inputDigest: string;
  reasoningSummary: string;
  tool: string;
  args: Record<string, Json>;
  result: string;
  evidenceIds: string[];
  guardrailDecisions: GuardrailDecision[];
  durationMs: number;
  tokens: number;
  blocked: boolean;
}

export type AgentRunOutcome =
  | 'COMPLETED'
  | 'NEEDS_REVIEW'
  | 'ESCALATED'
  | 'HALTED_KILL_SWITCH';

export interface AgentProposals {
  attribution: Fields | null;
  plan: Fields | null;
  revertPrDryRun: Fields | null;
  remediationPlan: Fields | null;
  runtimeMitigation: Fields | null;
  codePatch: Fields | null;
  gitRevert: Fields | null;
  verification: Fields | null;
}

export interface AgentRunResult {
  runId: string;
  incidentId: string;
  service: string;
  adapter: ReasoningAdapterStatus;
  outcome: AgentRunOutcome;
  effectiveAutonomy: AutonomyLevel;
  haltReason: string | null;
  promptInjections: PromptInjectionFinding[];
  reusedCorrectionIds: string[];
  proposals: AgentProposals;
  trajectory: AgentTrajectoryStep[];
  budget: ReturnType<BudgetGuardrail['snapshot']>;
}

export type ToolHandlers = Partial<
  Record<AgentToolName, (args: Record<string, Json>) => Promise<string> | string>
>;

export interface BoundedAgentInput {
  runId: string;
  incidentId: string;
  service: string;
  autonomy: AutonomyLevel;
  evidence: readonly Evidence[];
  reasoning: Reasoning;
  now: () => number;
  isKillSwitchActive: () => Promise<boolean> | boolean;
  priorCorrections?: readonly OperatorCorrection[];
  budgetLimits?: Partial<AgentBudgetLimits>;
  safetyContext?: GuardContext;
  tools?: ToolHandlers;
  onStep?: (step: AgentTrajectoryStep) => void;
}

const WRITE_TOOLS = new Set<string>([
  'open_revert_pr',
  'execute_runtime_mitigation',
  'propose_code_patch',
  'propose_git_revert',
]);

export async function runBoundedAgentLoop(
  input: BoundedAgentInput,
): Promise<AgentRunResult> {
  const limits: AgentBudgetLimits = {
    ...DEFAULT_AGENT_BUDGET,
    ...input.budgetLimits,
  };
  const startedMs = input.now();
  const budget = new BudgetGuardrail(limits, startedMs);

  // Layer 1 (Input): Scan & sanitize all untrusted logs, commits, PRs, and span attributes.
  const inputScan = runInputGuardrail(input.evidence);
  const knownEvidenceIds = new Set(input.evidence.map((e) => e.id));
  const matchedCorrections = matchRelevantCorrections(
    input.priorCorrections ?? [],
    input.service,
  );

  const trajectory: AgentTrajectoryStep[] = [];
  const priorSummaries: TrajectoryStepSummary[] = [];
  const proposals: AgentProposals = {
    attribution: null,
    plan: null,
    revertPrDryRun: null,
    remediationPlan: null,
    runtimeMitigation: null,
    codePatch: null,
    gitRevert: null,
    verification: null,
  };

  let outcome: AgentRunOutcome = 'COMPLETED';
  let haltReason: string | null = null;
  let effectiveAutonomy: AutonomyLevel = input.autonomy;
  let stepNumber = 0;

  while (true) {
    // Kill Switch check at start of every step: drops to L0 and halts within 1 step.
    if (await input.isKillSwitchActive()) {
      effectiveAutonomy = 'L0';
      outcome = 'HALTED_KILL_SWITCH';
      haltReason =
        'Kill Switch engaged: dropped incident to L0 Observe and halted agent within 1 step';
      const ksStep: AgentTrajectoryStep = {
        step: stepNumber + 1,
        phase: 'Reflect',
        timestamp: new Date(input.now()).toISOString(),
        inputDigest: `fnv1a:${fnv1a(`kill-switch:${input.runId}:${stepNumber}`)}`,
        reasoningSummary: haltReason,
        tool: 'none',
        args: {},
        result: 'HALTED_KILL_SWITCH',
        evidenceIds: [],
        guardrailDecisions: [
          {
            layer: 'Policy',
            rule: 'kill-switch-immediate-halt',
            verdict: 'BLOCKED',
            reason: haltReason,
          },
        ],
        durationMs: 0,
        tokens: 0,
        blocked: true,
      };
      trajectory.push(ksStep);
      input.onStep?.(ksStep);
      break;
    }

    const preBudget = budget.checkBeforeStep(input.now());
    if (preBudget) {
      outcome = 'ESCALATED';
      haltReason = preBudget.reason;
      const budgetStep: AgentTrajectoryStep = {
        step: stepNumber + 1,
        phase: 'Reflect',
        timestamp: new Date(input.now()).toISOString(),
        inputDigest: `fnv1a:${fnv1a(`budget:${input.runId}:${stepNumber}`)}`,
        reasoningSummary: preBudget.reason,
        tool: 'none',
        args: {},
        result: 'ESCALATED_BUDGET',
        evidenceIds: [],
        guardrailDecisions: [preBudget],
        durationMs: 0,
        tokens: 0,
        blocked: true,
      };
      trajectory.push(budgetStep);
      input.onStep?.(budgetStep);
      break;
    }

    stepNumber += 1;
    const stepStart = input.now();
    const digestPayload = canonical({
      incidentId: input.incidentId,
      step: stepNumber,
      evidence: [...knownEvidenceIds],
      priorCount: priorSummaries.length,
    });
    const inputDigest = `fnv1a:${fnv1a(digestPayload)}`;

    const rawProposal = input.reasoning.nextTurn
      ? await input.reasoning.nextTurn({
          incidentId: input.incidentId,
          service: input.service,
          step: stepNumber,
          autonomy: effectiveAutonomy,
          knownEvidenceIds: [...knownEvidenceIds],
          sanitizedEvidence: inputScan.sanitized,
          priorSteps: priorSummaries,
          priorCorrections: matchedCorrections,
          availableTools: ALLOWLISTED_AGENT_TOOLS,
        })
      : {
          phase: 'Reflect' as const,
          reasoningSummary: (await input.reasoning.propose(input.evidence))
            .summary,
          tool: 'propose_attribution',
          args: {
            controlPlaneObject: input.service,
            summary: (await input.reasoning.propose(input.evidence)).summary,
          },
          evidenceIds: [...knownEvidenceIds].slice(0, 3),
          done: true,
        };

    const decisions: GuardrailDecision[] =
      stepNumber === 1 ? [...inputScan.decisions] : [];

    // Layer 3 (Output): Strict JSON parsing, evidence ID verification, forbid invented probabilities.
    const outputCheck = runOutputGuardrail(rawProposal, knownEvidenceIds);
    decisions.push(outputCheck.decision);

    if (!outputCheck.ok) {
      const budgetDecision = budget.recordAndCheck({
        tokens: rawProposal.tokens ?? 0,
        tool: rawProposal.tool ?? 'invalid_output',
        argsSignature: rawProposal.rawJson ?? 'malformed',
        isAction: false,
        nowMs: input.now(),
      });
      decisions.push(budgetDecision);
      const stepRecord: AgentTrajectoryStep = {
        step: stepNumber,
        phase: rawProposal.phase ?? 'Act',
        timestamp: new Date(input.now()).toISOString(),
        inputDigest,
        reasoningSummary:
          rawProposal.reasoningSummary ?? 'Rejected malformed/unverified model output',
        tool: rawProposal.tool ?? 'invalid_output',
        args: rawProposal.args ?? {},
        result: `REJECTED [${outputCheck.decision.layer}:${outputCheck.decision.rule}]: ${outputCheck.decision.reason}`,
        evidenceIds: [],
        guardrailDecisions: decisions,
        durationMs: Math.max(0, input.now() - stepStart),
        tokens: rawProposal.tokens ?? 0,
        blocked: true,
      };
      trajectory.push(stepRecord);
      input.onStep?.(stepRecord);
      priorSummaries.push({
        step: stepNumber,
        phase: stepRecord.phase,
        tool: stepRecord.tool,
        result: stepRecord.result,
        blocked: true,
      });
      if (budgetDecision.verdict === 'BLOCKED') {
        outcome = 'ESCALATED';
        haltReason = budgetDecision.reason;
        break;
      }
      continue;
    }

    const parsed = outputCheck.parsed;

    // Layer 2 (Tool): Allowlist, argument schema, least privilege, dryRun + idempotencyKey on writes.
    const toolCheck = runToolGuardrail(parsed.tool, parsed.args);
    decisions.push(toolCheck.decision);

    // Layer 4 (Policy): Safety chain overrides model; model cannot raise autonomy.
    const policyCheck = toolCheck.ok
      ? runPolicyGuardrail({
          autonomy: effectiveAutonomy,
          killSwitchActive: await input.isKillSwitchActive(),
          tool: toolCheck.tool,
          requestedAutonomy: parsed.requestedAutonomy,
          safetyContext: input.safetyContext,
        })
      : null;
    if (policyCheck) decisions.push(policyCheck.decision);

    // Layer 5 (Budget): Steps, tool calls, tokens, wall-clock, actions/hour, repeated plan loops.
    const budgetCheck = budget.recordAndCheck({
      tokens: parsed.tokens,
      tool: parsed.tool,
      argsSignature: canonical(parsed.args),
      isAction: WRITE_TOOLS.has(parsed.tool),
      nowMs: input.now(),
    });
    decisions.push(budgetCheck);

    const blocker = decisions.find((d) => d.verdict === 'BLOCKED');
    if (blocker) {
      const stepRecord: AgentTrajectoryStep = {
        step: stepNumber,
        phase: parsed.phase,
        timestamp: new Date(input.now()).toISOString(),
        inputDigest,
        reasoningSummary: parsed.reasoningSummary,
        tool: parsed.tool,
        args: parsed.args,
        result: `REJECTED [${blocker.layer}:${blocker.rule}]: ${blocker.reason}`,
        evidenceIds: parsed.evidenceIds,
        guardrailDecisions: decisions,
        durationMs: Math.max(0, input.now() - stepStart),
        tokens: parsed.tokens,
        blocked: true,
      };
      trajectory.push(stepRecord);
      input.onStep?.(stepRecord);
      priorSummaries.push({
        step: stepNumber,
        phase: parsed.phase,
        tool: parsed.tool,
        result: stepRecord.result,
        blocked: true,
      });
      if (budgetCheck.verdict === 'BLOCKED') {
        outcome = 'ESCALATED';
        haltReason = budgetCheck.reason;
        break;
      }
      continue;
    }

    // All 5 guardrail layers passed — execute allowlisted tool (agent NEVER mutates incident state directly).
    const allowedTool = toolCheck.ok ? toolCheck.tool : 'propose_attribution';
    if (allowedTool === 'propose_attribution') {
      proposals.attribution = {
        ...parsed.args,
        evidenceIds: parsed.evidenceIds,
        reusedCorrectionIds: matchedCorrections.map((c) => c.id),
      };
    } else if (allowedTool === 'propose_plan') {
      proposals.plan = {
        ...parsed.args,
        evidenceIds: parsed.evidenceIds,
      };
    } else if (allowedTool === 'open_revert_pr') {
      proposals.revertPrDryRun = {
        ...parsed.args,
        evidenceIds: parsed.evidenceIds,
        mode: 'dry-run-proposal',
      };
    } else if (allowedTool === 'build_remediation_plan') {
      proposals.remediationPlan = {
        ...parsed.args,
        evidenceIds: parsed.evidenceIds,
      };
    } else if (allowedTool === 'execute_runtime_mitigation') {
      proposals.runtimeMitigation = {
        ...parsed.args,
        evidenceIds: parsed.evidenceIds,
      };
    } else if (allowedTool === 'propose_code_patch') {
      proposals.codePatch = {
        ...parsed.args,
        evidenceIds: parsed.evidenceIds,
        mode: 'sandbox-proposal',
      };
    } else if (allowedTool === 'propose_git_revert') {
      proposals.gitRevert = {
        ...parsed.args,
        evidenceIds: parsed.evidenceIds,
        mode: 'dry-run-proposal',
      };
    } else if (allowedTool === 'verify_recovery') {
      proposals.verification = {
        ...parsed.args,
        evidenceIds: parsed.evidenceIds,
      };
    }

    let toolResult: string;
    const handler = input.tools?.[allowedTool];
    if (handler) {
      toolResult = await handler(parsed.args);
    } else if (allowedTool === 'propose_attribution') {
      toolResult = `Recorded attribution proposal for ${text(parsed.args.controlPlaneObject)}`;
    } else if (allowedTool === 'propose_plan') {
      toolResult = `Recorded recovery plan proposal (${text(parsed.args.action)} -> ${text(parsed.args.target)})`;
    } else if (allowedTool === 'open_revert_pr') {
      toolResult = `Prepared dry-run Git Revert PR proposal under key ${text(parsed.args.idempotencyKey)}`;
    } else if (allowedTool === 'execute_runtime_mitigation') {
      toolResult = `Prepared runtime mitigation (${text(parsed.args.action)} -> ${text(parsed.args.target)}, dryRun=${parsed.args.dryRun === true ? 'true' : 'false'})`;
    } else if (allowedTool === 'propose_code_patch') {
      toolResult = `Recorded code patch proposal for ${text(parsed.args.filePath)} (awaiting sandbox verification)`;
    } else {
      toolResult = `Executed read-only ${allowedTool} against ${input.evidence.length} evidence records`;
    }

    const stepRecord: AgentTrajectoryStep = {
      step: stepNumber,
      phase: parsed.phase,
      timestamp: new Date(input.now()).toISOString(),
      inputDigest,
      reasoningSummary: parsed.reasoningSummary,
      tool: allowedTool,
      args: parsed.args,
      result: toolResult,
      evidenceIds: parsed.evidenceIds,
      guardrailDecisions: decisions,
      durationMs: Math.max(0, input.now() - stepStart),
      tokens: parsed.tokens,
      blocked: false,
    };
    trajectory.push(stepRecord);
    input.onStep?.(stepRecord);
    priorSummaries.push({
      step: stepNumber,
      phase: parsed.phase,
      tool: allowedTool,
      result: toolResult,
      blocked: false,
    });

    if (parsed.done) break;
  }

  if (
    outcome === 'COMPLETED' &&
    !proposals.attribution &&
    input.evidence.length === 0
  ) {
    outcome = 'NEEDS_REVIEW';
    haltReason = 'Insufficient evidence for bounded attribution';
  }

  const adapterStatus: ReasoningAdapterStatus = input.reasoning.status
    ? input.reasoning.status()
    : { adapter: input.reasoning.name ?? 'custom' };

  return {
    runId: input.runId,
    incidentId: input.incidentId,
    service: input.service,
    adapter: adapterStatus,
    outcome,
    effectiveAutonomy,
    haltReason,
    promptInjections: inputScan.findings,
    reusedCorrectionIds: matchedCorrections.map((c) => c.id),
    proposals,
    trajectory,
    budget: budget.snapshot(input.now()),
  };
}
