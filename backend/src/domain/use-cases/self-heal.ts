import type {
  DomainEvent,
  Fields,
  Json,
  RecordedEvent,
} from '../entities/audit-event.entity.js';
import {
  ev,
  fnv1a,
  incidentStream,
  project,
  text,
  type Actor,
} from '../incident/incident.js';
import type { AuditStore } from '../ports/driven/audit-store.port.js';
import type { Clock } from '../ports/driven/clock.port.js';
import type { Reasoning } from '../ports/driven/reasoning.port.js';
import {
  RUNTIME_MITIGATION_ACTIONS,
  type AppliedSourcePatch,
  type CodePatchProposal,
  type GitRevertProposal,
  type PatchSandboxPort,
  type PatchVerificationResult,
  type RuntimeHealthSnapshot,
  type RuntimeMitigationAction,
  type RuntimeMitigationResult,
  type RuntimeMitigatorPort,
  type SourceInspectorPort,
  type SourceSnippet,
  type StructuredRemediationPlan,
} from '../ports/driven/self-heal.port.js';
import type { AutonomyLevel } from '../safety-chain/guards.js';
import type { AgentBudgetLimits } from '../agent/guardrails.js';
import type {
  AgentRunResult,
  AgentTrajectoryStep,
  ToolHandlers,
} from '../agent/loop.js';
import type { IncidentStatus } from '../state-machine/incident-status.enum.js';
import {
  buildSelfHealEvidence,
  classifyBackendError,
  normalizeBackendError,
  type BackendErrorCategory,
  type CapturedBackendError,
  type ErrorClassification,
  type NormalizedBackendError,
} from '../self-heal/error-classifier.js';
import { getKillSwitchState, runAgentAndPersist } from './agent.js';

export const SELF_HEAL_INDEX_STREAM = 'self-heal/index';
export const SELF_HEAL_CASE_PREFIX = 'self-heal/case/';

const asJson = <T>(v: T) => JSON.parse(JSON.stringify(v)) as Json;
const PLATFORM_ACTOR: Actor = { name: 'cha-bagan-self-heal', role: 'platform' };

export type SelfHealCaseStatus =
  | 'INVESTIGATING'
  | 'RESOLVED_AUTO'
  | 'AWAITING_APPROVAL'
  | 'PATCH_VERIFIED_AWAITING_APPROVAL'
  | 'APPROVED_AND_APPLIED'
  | 'NEEDS_REVIEW'
  | 'ESCALATED'
  | 'HALTED_KILL_SWITCH';

export type SelfHealProgressStage =
  | 'INGEST'
  | 'INCIDENT_CREATED'
  | 'GUARDRAIL'
  | 'AGENT_STEP'
  | 'PLAN_READY'
  | 'SANDBOX_START'
  | 'SANDBOX_RESULT'
  | 'MITIGATION_APPLIED'
  | 'VERIFICATION'
  | 'COMPLETE';

export interface SelfHealProgressEvent {
  caseId: string;
  linkedIncidentId: string;
  stage: SelfHealProgressStage;
  timestamp: string;
  title: string;
  detail: string;
  category?: BackendErrorCategory;
  status?: SelfHealCaseStatus;
  step?: AgentTrajectoryStep;
  plan?: StructuredRemediationPlan;
  patchVerification?: PatchVerificationResult;
  mitigation?: RuntimeMitigationResult;
  verification?: SelfHealCaseView['verification'];
  case?: SelfHealCaseView;
}

export interface SelfHealCaseView {
  caseId: string;
  linkedIncidentId: string;
  fingerprint: string;
  status: SelfHealCaseStatus;
  category: BackendErrorCategory;
  severity: 'SEV-1' | 'SEV-2' | 'SEV-3';
  autonomy: AutonomyLevel;
  firstSeenAt: string;
  lastSeenAt: string;
  occurrences: number;
  error: NormalizedBackendError;
  classification: ErrorClassification;
  healthSnapshot: RuntimeHealthSnapshot | null;
  sourceSnippet: SourceSnippet | null;
  agentRunId: string | null;
  agentOutcome: AgentRunResult['outcome'] | null;
  adapter: AgentRunResult['adapter'] | null;
  promptInjectionsFlagged: number;
  remediationPlan: StructuredRemediationPlan | null;
  mitigation: RuntimeMitigationResult | null;
  gitRevertProposal: GitRevertProposal | null;
  verification: {
    causeRemoved: boolean;
    symptomResolved: boolean;
    detail: string;
  } | null;
  patchProposal: CodePatchProposal | null;
  patchVerification: PatchVerificationResult | null;
  appliedSourcePatch: AppliedSourcePatch | null;
  approval: {
    actor: string;
    role: string;
    at: string;
    reason: string;
    prBranch?: string;
    commitSha?: string;
  } | null;
  version: number;
}

export interface SelfHealDeps {
  store: AuditStore;
  clock: Clock;
  reasoning: Reasoning;
  sourceInspector: SourceInspectorPort;
  runtimeMitigator: RuntimeMitigatorPort;
  patchSandbox: PatchSandboxPort;
}

async function appendWithRetry(
  store: AuditStore,
  stream: string,
  key: string,
  fingerprint: string,
  events: readonly DomainEvent[],
  messages: readonly DomainEvent[] = [],
  result: Fields = {},
): Promise<void> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const history = await store.read(stream);
    try {
      await store.append({
        stream,
        expectedVersion: history.length,
        key,
        fingerprint,
        events: [...events],
        messages: [...messages],
        result,
      });
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('Stream version conflict') && attempt < 7) continue;
      throw err;
    }
  }
}

async function syncLinkedIncident(
  store: AuditStore,
  clock: Clock,
  input: {
    incidentId: string;
    caseId: string;
    service: string;
    severity: string;
    autonomy: AutonomyLevel;
    summary: string;
    category: BackendErrorCategory;
    targetStatus: IncidentStatus;
    planSteps?: string[];
  },
): Promise<void> {
  const stream = incidentStream(input.incidentId);
  const existingHistory = await store.read(stream);
  const existing = project(input.incidentId, existingHistory);
  const nowIso = clock.now().toISOString();

  if (!existing) {
    const events: DomainEvent[] = [
      ev.detected({
        incidentId: input.incidentId,
        fixtureStream: `${SELF_HEAL_CASE_PREFIX}${input.caseId}`,
        service: input.service,
        severity: input.severity,
        autonomy: input.autonomy,
        detectedAt: nowIso,
        incidentClock: clock.now().getTime(),
        actor: PLATFORM_ACTOR,
      }),
      ev.transitioned(
        'DETECTED',
        'ATTRIBUTING',
        `Auto-opened from universal self-heal case ${input.caseId} (${input.category})`,
        PLATFORM_ACTOR,
      ),
    ];
    await appendWithRetry(
      store,
      stream,
      `inc-sh-open-${input.incidentId}`,
      fnv1a(`inc-open:${input.incidentId}`),
      events,
    );
    return;
  }

  if (existing.status === input.targetStatus || existing.status === 'RESOLVED') {
    return;
  }

  const transitions: DomainEvent[] = [];
  let cur: IncidentStatus = existing.status;
  const stepTo = (next: IncidentStatus, reason: string) => {
    if (cur === next) return;
    transitions.push(ev.transitioned(cur, next, reason, PLATFORM_ACTOR));
    cur = next;
  };

  if (cur === 'ATTRIBUTING') {
    transitions.push(
      ev.attribution(
        asJson({
          status: 'ATTRIBUTED',
          category: input.category,
          caseId: input.caseId,
          cause: { summary: input.summary },
        }),
        asJson({
          origin: input.service,
          scope: input.category,
        }),
      ),
    );
    stepTo('ATTRIBUTED', input.summary);
  }

  if (cur === 'ATTRIBUTED') {
    if (input.targetStatus === 'NEEDS_REVIEW') {
      stepTo('NEEDS_REVIEW', input.summary);
    } else if (input.targetStatus === 'ESCALATED') {
      stepTo('ESCALATED', input.summary);
    } else {
      stepTo('PLANNING', 'Self-heal agent built bounded remediation plan');
    }
  }

  if (cur === 'PLANNING') {
    if (input.targetStatus === 'AWAITING_APPROVAL') {
      stepTo('AWAITING_APPROVAL', input.summary);
    } else if (input.targetStatus === 'NEEDS_REVIEW') {
      stepTo('NEEDS_REVIEW', input.summary);
    } else if (input.targetStatus === 'ESCALATED') {
      stepTo('ESCALATED', input.summary);
    } else if (input.targetStatus === 'RESOLVED') {
      stepTo('EXECUTING', 'Executing bounded L3 runtime mitigation');
      stepTo('VERIFYING', 'Verifying causeRemoved and symptomResolved');
      stepTo('RESOLVED', input.summary);
    }
  } else if (cur === 'AWAITING_APPROVAL' && input.targetStatus === 'RESOLVED') {
    stepTo('EXECUTING', 'Operator approved self-heal resolution');
    stepTo('VERIFYING', 'Verified recovery / sandbox proof');
    stepTo('RESOLVED', input.summary);
  }

  if (transitions.length > 0) {
    await appendWithRetry(
      store,
      stream,
      `inc-sh-sync-${input.incidentId}-${existing.version}-${input.targetStatus}`,
      fnv1a(`inc-sync:${input.incidentId}:${existing.version}:${input.targetStatus}`),
      transitions,
    );
  }
}

export function projectSelfHealCase(
  caseId: string,
  history: readonly RecordedEvent[],
): SelfHealCaseView | null {
  if (history.length === 0) return null;
  let view: SelfHealCaseView | null = null;
  for (const e of history) {
    const p = e.payload;
    if (e.type === 'self_heal.opened') {
      view = {
        caseId,
        linkedIncidentId:
          typeof p.linkedIncidentId === 'string'
            ? p.linkedIncidentId
            : `INC-${text(p.fingerprint).slice(0, 12)}`,
        fingerprint: text(p.fingerprint),
        status: 'INVESTIGATING',
        category: (p.category as BackendErrorCategory) ?? 'UNKNOWN',
        severity: (p.severity as 'SEV-1' | 'SEV-2' | 'SEV-3') ?? 'SEV-2',
        autonomy: (p.autonomy as AutonomyLevel) ?? 'L2',
        firstSeenAt: text(p.occurredAt),
        lastSeenAt: text(p.occurredAt),
        occurrences: 1,
        error: p.error as unknown as NormalizedBackendError,
        classification: p.classification as unknown as ErrorClassification,
        healthSnapshot:
          (p.healthSnapshot as unknown as RuntimeHealthSnapshot | null) ?? null,
        sourceSnippet:
          (p.sourceSnippet as unknown as SourceSnippet | null) ?? null,
        agentRunId: null,
        agentOutcome: null,
        adapter: null,
        promptInjectionsFlagged: 0,
        remediationPlan: null,
        mitigation: null,
        gitRevertProposal: null,
        verification: null,
        patchProposal: null,
        patchVerification: null,
        appliedSourcePatch: null,
        approval: null,
        version: e.version,
      };
      continue;
    }
    if (!view) continue;
    const current: SelfHealCaseView = view;
    if (e.type === 'self_heal.deduplicated') {
      view = {
        ...current,
        occurrences: current.occurrences + 1,
        lastSeenAt:
          typeof p.occurredAt === 'string' ? p.occurredAt : current.lastSeenAt,
        version: e.version,
      };
    } else if (e.type === 'self_heal.diagnosed') {
      view = {
        ...current,
        status: (p.status as SelfHealCaseStatus) ?? current.status,
        category: (p.category as BackendErrorCategory) ?? current.category,
        agentRunId:
          typeof p.agentRunId === 'string' ? p.agentRunId : current.agentRunId,
        agentOutcome:
          (p.agentOutcome as AgentRunResult['outcome'] | null) ??
          current.agentOutcome,
        adapter:
          (p.adapter as unknown as AgentRunResult['adapter'] | null) ??
          current.adapter,
        promptInjectionsFlagged:
          typeof p.promptInjectionsFlagged === 'number'
            ? p.promptInjectionsFlagged
            : current.promptInjectionsFlagged,
        remediationPlan:
          (p.remediationPlan as unknown as StructuredRemediationPlan | null) ??
          current.remediationPlan,
        mitigation:
          (p.mitigation as unknown as RuntimeMitigationResult | null) ??
          current.mitigation,
        gitRevertProposal:
          (p.gitRevertProposal as unknown as GitRevertProposal | null) ??
          current.gitRevertProposal,
        verification:
          (p.verification as unknown as SelfHealCaseView['verification']) ??
          current.verification,
        patchProposal:
          (p.patchProposal as unknown as CodePatchProposal | null) ??
          current.patchProposal,
        patchVerification:
          (p.patchVerification as unknown as PatchVerificationResult | null) ??
          current.patchVerification,
        appliedSourcePatch:
          (p.appliedSourcePatch as unknown as AppliedSourcePatch | null) ??
          current.appliedSourcePatch,
        version: e.version,
      };
    } else if (e.type === 'self_heal.approved') {
      view = {
        ...current,
        status: (p.status as SelfHealCaseStatus) ?? 'APPROVED_AND_APPLIED',
        mitigation:
          (p.mitigation as unknown as RuntimeMitigationResult | null) ??
          current.mitigation,
        verification:
          (p.verification as unknown as SelfHealCaseView['verification']) ??
          current.verification,
        appliedSourcePatch:
          (p.appliedSourcePatch as unknown as AppliedSourcePatch | null) ??
          current.appliedSourcePatch,
        approval: {
          actor: text(p.actor),
          role: text(p.role),
          at: text(p.at),
          reason: text(p.reason),
          ...(typeof p.prBranch === 'string' ? { prBranch: p.prBranch } : {}),
          ...(typeof p.commitSha === 'string' ? { commitSha: p.commitSha } : {}),
        },
        version: e.version,
      };
    } else if (e.type === 'self_heal.rolled_back') {
      view = {
        ...current,
        status: 'PATCH_VERIFIED_AWAITING_APPROVAL',
        appliedSourcePatch: current.appliedSourcePatch
          ? {
              ...current.appliedSourcePatch,
              appliedToLiveSource: false,
              rolledBackAt: text(p.at),
              rollbackDetail: text(p.detail),
            }
          : null,
        verification: {
          causeRemoved: false,
          symptomResolved: false,
          detail: text(p.detail),
        },
        version: e.version,
      };
    }
  }
  return view;
}

export async function getSelfHealCase(
  store: AuditStore,
  caseId: string,
): Promise<{
  case: SelfHealCaseView;
  agentTrajectory: RecordedEvent[];
} | null> {
  const history = await store.read(`${SELF_HEAL_CASE_PREFIX}${caseId}`);
  const view = projectSelfHealCase(caseId, history);
  if (!view) return null;
  const agentTrajectory = view.agentRunId
    ? await store.read(`agent/${view.agentRunId}`)
    : [];
  return { case: view, agentTrajectory };
}

export async function listSelfHealCases(
  store: AuditStore,
  limit = 50,
): Promise<SelfHealCaseView[]> {
  const index = await store.read(SELF_HEAL_INDEX_STREAM);
  const seen = new Set<string>();
  const caseIds: string[] = [];
  for (let i = index.length - 1; i >= 0; i -= 1) {
    const cid = index[i]?.payload?.caseId;
    if (typeof cid === 'string' && !seen.has(cid)) {
      seen.add(cid);
      caseIds.push(cid);
      if (caseIds.length >= limit) break;
    }
  }
  const views = await Promise.all(
    caseIds.map(async (cid) => {
      const history = await store.read(`${SELF_HEAL_CASE_PREFIX}${cid}`);
      return projectSelfHealCase(cid, history);
    }),
  );
  return views.filter((v): v is SelfHealCaseView => v !== null);
}

export async function handleBackendError(
  deps: SelfHealDeps,
  input: {
    error: CapturedBackendError;
    autonomy?: AutonomyLevel;
    autoApplyVerifiedPatch?: boolean;
    forceRerun?: boolean;
    budgetLimits?: Partial<AgentBudgetLimits>;
    onProgress?: (event: SelfHealProgressEvent) => void;
  },
): Promise<{
  case: SelfHealCaseView;
  deduplicated: boolean;
  agentResult: AgentRunResult | null;
}> {
  const normalized = normalizeBackendError(input.error);
  const classification = classifyBackendError(normalized);
  const autonomy: AutonomyLevel = input.autonomy ?? 'L3';
  const stream = `${SELF_HEAL_CASE_PREFIX}${normalized.caseId}`;
  const emit = (
    stage: SelfHealProgressStage,
    title: string,
    detail: string,
    extra: Partial<SelfHealProgressEvent> = {},
  ) => {
    input.onProgress?.({
      caseId: normalized.caseId,
      linkedIncidentId: normalized.linkedIncidentId,
      stage,
      timestamp: deps.clock.now().toISOString(),
      title,
      detail,
      category: classification.category,
      ...extra,
    });
  };

  emit(
    'INGEST',
    `Captured ${normalized.sourceType} signal`,
    `${normalized.errorName} on ${normalized.route} (${classification.category})`,
  );

  const existingHistory = await deps.store.read(stream);
  const existing = projectSelfHealCase(normalized.caseId, existingHistory);

  if (existing && !input.forceRerun) {
    const dedupKey = `sh-dedup-${normalized.caseId}-${existing.version}-${fnv1a(normalized.occurredAt).slice(0, 6)}`;
    await appendWithRetry(
      deps.store,
      stream,
      dedupKey,
      fnv1a(`dedup:${normalized.caseId}:${normalized.occurredAt}`),
      [
        {
          type: 'self_heal.deduplicated',
          payload: asJson({
            caseId: normalized.caseId,
            fingerprint: normalized.fingerprint,
            occurredAt: normalized.occurredAt,
            route: normalized.route,
          }) as Fields,
        },
      ],
    );
    const updated = projectSelfHealCase(
      normalized.caseId,
      await deps.store.read(stream),
    )!;
    emit(
      'COMPLETE',
      `Deduplicated (${updated.occurrences}×)`,
      `Matched existing case ${updated.caseId}`,
      { status: updated.status, case: updated },
    );
    return { case: updated, deduplicated: true, agentResult: null };
  }

  // Gather bounded read-only runtime context, source snippet, and recent commits.
  const [healthSnapshot, sourceSnippet, recentCommits] = await Promise.all([
    deps.runtimeMitigator.snapshotHealth().catch(() => null),
    normalized.sourceFile && normalized.sourceLine
      ? deps.sourceInspector
          .readSnippet(normalized.sourceFile, normalized.sourceLine, 12)
          .catch(() => null)
      : Promise.resolve(null),
    deps.sourceInspector.inspectGitCommits
      ? deps.sourceInspector
          .inspectGitCommits({ sha: normalized.commitSha, limit: 4 })
          .catch(() => [])
      : Promise.resolve([]),
  ]);

  if (!existing) {
    await appendWithRetry(
      deps.store,
      stream,
      `sh-open-${normalized.caseId}`,
      fnv1a(`open:${normalized.caseId}`),
      [
        {
          type: 'self_heal.opened',
          payload: asJson({
            caseId: normalized.caseId,
            linkedIncidentId: normalized.linkedIncidentId,
            fingerprint: normalized.fingerprint,
            category: classification.category,
            severity: classification.severity,
            autonomy,
            occurredAt: normalized.occurredAt,
            error: normalized,
            classification,
            healthSnapshot,
            sourceSnippet,
          }) as Fields,
        },
      ],
      [
        {
          type: 'self_heal.opened',
          payload: asJson({
            caseId: normalized.caseId,
            linkedIncidentId: normalized.linkedIncidentId,
            category: classification.category,
            route: normalized.route,
            errorName: normalized.errorName,
          }) as Fields,
        },
      ],
    );
    await appendWithRetry(
      deps.store,
      SELF_HEAL_INDEX_STREAM,
      `sh-idx-${normalized.caseId}`,
      fnv1a(`idx:${normalized.caseId}`),
      [
        {
          type: 'self_heal.indexed',
          payload: asJson({
            caseId: normalized.caseId,
            linkedIncidentId: normalized.linkedIncidentId,
            fingerprint: normalized.fingerprint,
            category: classification.category,
            route: normalized.route,
            at: normalized.occurredAt,
          }) as Fields,
        },
      ],
    );
  }

  // Open linked first-class Platform Incident (visible on /incidents and /audit).
  await syncLinkedIncident(deps.store, deps.clock, {
    incidentId: normalized.linkedIncidentId,
    caseId: normalized.caseId,
    service: normalized.service,
    severity: classification.severity,
    autonomy,
    summary: normalized.message,
    category: classification.category,
    targetStatus: 'ATTRIBUTING',
  }).catch(() => undefined);

  emit(
    'INCIDENT_CREATED',
    `Incident ${normalized.linkedIncidentId} opened`,
    `Linked immutable audit stream & classified initial hint: ${classification.category}`,
  );

  const evidence = buildSelfHealEvidence({
    error: normalized,
    classification,
    health: healthSnapshot,
    snippet: sourceSnippet,
    recentCommits,
  });

  emit(
    'GUARDRAIL',
    'Layer 1 Sanitization Complete',
    `Redacted secrets and prepared ${evidence.length} verified evidence records for bounded LLM loop`,
  );

  const toolState: {
    patchProposal: CodePatchProposal | null;
    patchVerification: PatchVerificationResult | null;
    plan: StructuredRemediationPlan | null;
    gitRevert: GitRevertProposal | null;
  } = {
    patchProposal: null,
    patchVerification: null,
    plan: null,
    gitRevert: null,
  };

  const tools: ToolHandlers = {
    read_error_stack: () =>
      JSON.stringify({
        sourceType: normalized.sourceType,
        errorName: normalized.errorName,
        message: normalized.message,
        route: normalized.route,
        category: classification.category,
        sourceFile: normalized.sourceFile ?? null,
        sourceLine: normalized.sourceLine ?? null,
        commitSha: normalized.commitSha ?? null,
        commitMessage: normalized.commitMessage ?? null,
        rawPayload: (normalized.rawPayload ?? '').slice(0, 1200),
        diff: (normalized.diff ?? '').slice(0, 1200),
        stackTop: normalized.stack.split('\n').slice(0, 8).join('\n'),
      }),
    search_codebase: async (args) => {
      if (!deps.sourceInspector.searchCodebase) {
        return 'Codebase search adapter unavailable';
      }
      const matches = await deps.sourceInspector.searchCodebase(
        text(args.query),
        typeof args.limit === 'number' ? args.limit : 12,
      );
      return matches.length > 0
        ? JSON.stringify(matches)
        : `No matches found for "${text(args.query)}" under src/ or config/`;
    },
    inspect_source_context: async (args) => {
      const fp =
        typeof args.filePath === 'string'
          ? args.filePath
          : (normalized.sourceFile ?? '');
      const line =
        typeof args.line === 'number' && args.line > 0
          ? args.line
          : (normalized.sourceLine ?? 1);
      const snippet = await deps.sourceInspector.readSnippet(fp, line, 15);
      if (!snippet) return `No readable source snippet found for ${fp}:${line}`;
      return JSON.stringify(snippet);
    },
    inspect_git_commits: async (args) => {
      if (!deps.sourceInspector.inspectGitCommits) {
        const list = await deps.sourceInspector.listRecentCommits(5);
        return JSON.stringify(list);
      }
      const commits = await deps.sourceInspector.inspectGitCommits({
        sha: typeof args.sha === 'string' ? args.sha : normalized.commitSha,
        limit: typeof args.limit === 'number' ? args.limit : 5,
      });
      return JSON.stringify(commits);
    },
    query_runtime_health: async () => {
      const snap = await deps.runtimeMitigator.snapshotHealth();
      return JSON.stringify(snap);
    },
    query_config_state: async (args) => {
      if (!deps.sourceInspector.readConfig) {
        return 'Config reader unavailable';
      }
      const cfg = await deps.sourceInspector.readConfig(
        typeof args.name === 'string' ? args.name : undefined,
      );
      return JSON.stringify(cfg);
    },
    build_remediation_plan: (args) => {
      const rawSteps = Array.isArray(args.steps)
        ? args.steps.map((s) => text(s)).filter(Boolean)
        : [];
      const br = text(args.blastRadius);
      const blastRadius: 'low' | 'medium' | 'high' =
        br === 'high' || br === 'medium' || br === 'low' ? br : 'medium';
      const strat = text(args.strategy);
      const strategy: StructuredRemediationPlan['strategy'] =
        strat === 'runtime_mitigation' ||
        strat === 'code_patch' ||
        strat === 'config_patch' ||
        strat === 'git_revert'
          ? strat
          : 'escalate';
      toolState.plan = {
        rootCause: text(args.rootCause),
        category: text(args.category) || classification.category,
        blastRadius,
        strategy,
        steps: rawSteps.length > 0 ? rawSteps : [text(args.rootCause)],
        rollbackPlan:
          text(args.rollbackPlan) || 'Revert mitigation or GitOps PR branch',
        verificationCheck:
          text(args.verificationCheck) ||
          'Verify health probe + compiler/tests pass',
      };
      emit(
        'PLAN_READY',
        `Plan Ready (${toolState.plan.strategy})`,
        toolState.plan.rootCause,
        { plan: toolState.plan },
      );
      return JSON.stringify({ recorded: true, plan: toolState.plan });
    },
    execute_runtime_mitigation: async (args) => {
      const action = text(args.action) as RuntimeMitigationAction;
      const target = text(args.target);
      const idempotencyKey = text(args.idempotencyKey);
      const preview = await deps.runtimeMitigator.execute({
        action,
        target,
        dryRun: true,
        idempotencyKey,
        reason: `Agent preview for ${normalized.caseId}`,
      });
      return JSON.stringify(preview);
    },
    propose_code_patch: async (args) => {
      const proposal: CodePatchProposal = {
        filePath: text(args.filePath),
        originalSnippet: text(args.originalSnippet),
        patchedSnippet: text(args.patchedSnippet),
        explanation: text(args.explanation),
        regressionTestHint:
          typeof args.regressionTestHint === 'string'
            ? args.regressionTestHint
            : undefined,
      };
      toolState.patchProposal = proposal;
      emit(
        'SANDBOX_START',
        `Verifying patch in isolated sandbox`,
        `Compiling & testing ${proposal.filePath}`,
      );
      const verification = await deps.patchSandbox.verifyPatch(proposal, {
        rawDiff: normalized.diff,
        rawPayload: normalized.rawPayload,
      });
      toolState.patchVerification = verification;
      emit(
        'SANDBOX_RESULT',
        verification.verified
          ? 'Sandbox Verification PASSED'
          : 'Sandbox Verification REJECTED',
        verification.verified
          ? `tsc --noEmit + regression passed for ${proposal.filePath}`
          : (verification.rejectedReason ?? 'Compile or test failure'),
        { patchVerification: verification },
      );
      return JSON.stringify({
        verified: verification.verified,
        compileOk: verification.compileOk,
        testsOk: verification.testsOk,
        rejectedReason: verification.rejectedReason ?? null,
        commandOutput: verification.commandOutput.slice(0, 600),
        diffPreview: verification.diff.slice(0, 600),
      });
    },
    propose_git_revert: (args) => {
      const targetFiles = Array.isArray(args.targetFiles)
        ? args.targetFiles.map((x) => text(x)).filter(Boolean)
        : normalized.changedFiles ?? [];
      toolState.gitRevert = {
        commitSha: text(args.commitSha),
        reason: text(args.reason),
        targetFiles,
        idempotencyKey: text(args.idempotencyKey),
      };
      return JSON.stringify({
        mode: 'dry-run-revert-proposal',
        revert: toolState.gitRevert,
      });
    },
    verify_recovery: async (args) => {
      const check = await deps.runtimeMitigator.verifyHealth({
        route: normalized.route,
        target: typeof args.target === 'string' ? args.target : undefined,
        fault: normalized.faultTag,
      });
      return JSON.stringify({
        runtimeHealthy: check.healthy,
        sandboxPatchVerified: Boolean(toolState.patchVerification?.verified),
        detail: check.detail,
      });
    },
  };

  const runSuffix = input.forceRerun
    ? `-${fnv1a(deps.clock.now().toISOString()).slice(0, 6)}`
    : '';
  const agentResult = await runAgentAndPersist(
    { store: deps.store, clock: deps.clock, reasoning: deps.reasoning },
    {
      incidentId: normalized.caseId,
      service: normalized.service,
      autonomy,
      evidence,
      budgetLimits: input.budgetLimits,
      tools,
      onStep: (step) => {
        emit(
          'AGENT_STEP',
          `Step ${step.step} · ${step.phase} · ${step.tool}`,
          step.reasoningSummary,
          { step },
        );
      },
      idempotencyKey: `AGT-${normalized.caseId}${runSuffix}`,
    },
  );

  const killSwitch = await getKillSwitchState(deps.store);
  let status: SelfHealCaseStatus = 'NEEDS_REVIEW';
  let mitigation: RuntimeMitigationResult | null = null;
  let verification: SelfHealCaseView['verification'] = null;
  let appliedSourcePatch: AppliedSourcePatch | null = null;
  let effectiveCategory: BackendErrorCategory = classification.category;

  const hasVerifiedPatch = Boolean(toolState.patchVerification?.verified);
  const proposedMitigationActionRaw =
    agentResult.proposals.runtimeMitigation?.action;
  const llmProposedRuntimeAction =
    typeof proposedMitigationActionRaw === 'string' &&
    (RUNTIME_MITIGATION_ACTIONS as readonly string[]).includes(
      proposedMitigationActionRaw,
    )
      ? (proposedMitigationActionRaw as RuntimeMitigationAction)
      : null;

  if (agentResult.outcome === 'HALTED_KILL_SWITCH' || killSwitch.active) {
    status = 'HALTED_KILL_SWITCH';
  } else if (agentResult.outcome === 'ESCALATED') {
    status = 'ESCALATED';
  } else if (hasVerifiedPatch) {
    if (toolState.patchProposal?.filePath.startsWith('config/')) {
      effectiveCategory = 'CONFIG_ERROR';
    } else if (effectiveCategory === 'UNKNOWN') {
      effectiveCategory = 'CODE_BUG';
    }

    // L3 Guardrailed Auto-Fix: apply sandbox-verified patch to live source with snapshot + auto-rollback!
    if (
      autonomy === 'L3' &&
      input.autoApplyVerifiedPatch === true &&
      toolState.patchProposal &&
      toolState.patchVerification?.sandboxScope === 'live-repo-source' &&
      deps.patchSandbox.applyVerifiedPatch
    ) {
      appliedSourcePatch = await deps.patchSandbox.applyVerifiedPatch({
        caseId: normalized.caseId,
        proposal: toolState.patchProposal,
        actor: 'cha-bagan-self-heal(L3)',
        reason: `Autonomous L3 verified patch apply for ${normalized.caseId}`,
        rawDiff: normalized.diff,
      });
      if (appliedSourcePatch.appliedToLiveSource && appliedSourcePatch.postVerifyPassed) {
        status = 'RESOLVED_AUTO';
        verification = {
          causeRemoved: true,
          symptomResolved: true,
          detail: appliedSourcePatch.postVerifyDetail,
        };
        emit(
          'VERIFICATION',
          `Live Source Patched & Verified`,
          appliedSourcePatch.postVerifyDetail,
          { verification },
        );
      } else {
        status = 'NEEDS_REVIEW';
        verification = {
          causeRemoved: false,
          symptomResolved: false,
          detail: appliedSourcePatch.postVerifyDetail,
        };
      }
    } else {
      status = 'PATCH_VERIFIED_AWAITING_APPROVAL';
      verification = {
        causeRemoved: true,
        symptomResolved: Boolean(toolState.patchVerification?.testsOk),
        detail: `Isolated sandbox verified patch for ${toolState.patchProposal?.filePath ?? 'target'} (compileOk=true, testsOk=${String(toolState.patchVerification?.testsOk)})`,
      };
    }
  } else if (toolState.gitRevert) {
    effectiveCategory = 'GIT_COMMIT_REGRESSION';
    status = 'AWAITING_APPROVAL';
    verification = {
      causeRemoved: false,
      symptomResolved: false,
      detail: `Prepared GitOps revert proposal for commit ${toolState.gitRevert.commitSha}; awaiting operator approval`,
    };
  } else if (
    llmProposedRuntimeAction ||
    classification.category === 'TRANSIENT_INFRA' ||
    classification.category === 'DEPENDENCY_FAILURE'
  ) {
    const proposedAction: RuntimeMitigationAction =
      llmProposedRuntimeAction ??
      (classification.recommendedAction !== 'propose_code_patch' &&
      classification.recommendedAction !== 'propose_git_revert' &&
      classification.recommendedAction !== 'escalate'
        ? classification.recommendedAction
        : 'enable_degraded_fallback');
    const proposedTarget =
      typeof agentResult.proposals.runtimeMitigation?.target === 'string'
        ? agentResult.proposals.runtimeMitigation.target
        : classification.recommendedTarget;

    if (autonomy === 'L3') {
      mitigation = await deps.runtimeMitigator.execute({
        action: proposedAction,
        target: proposedTarget,
        dryRun: false,
        idempotencyKey: `sh-mitigate-${normalized.caseId}${runSuffix}`,
        reason: `Bounded L3 auto-mitigation for ${normalized.caseId} (${effectiveCategory})`,
      });
      emit(
        'MITIGATION_APPLIED',
        `Applied ${mitigation.action}`,
        mitigation.detail,
        { mitigation },
      );
      const check = await deps.runtimeMitigator.verifyHealth({
        route: normalized.route,
        target: proposedTarget,
        fault: normalized.faultTag,
      });
      verification = {
        causeRemoved: mitigation.applied,
        symptomResolved: check.healthy,
        detail: check.detail,
      };
      emit(
        'VERIFICATION',
        check.healthy ? 'Recovery Verified' : 'Recovery Needs Review',
        check.detail,
        { verification },
      );
      status =
        mitigation.applied && check.healthy ? 'RESOLVED_AUTO' : 'NEEDS_REVIEW';
    } else {
      mitigation = await deps.runtimeMitigator.execute({
        action: proposedAction,
        target: proposedTarget,
        dryRun: true,
        idempotencyKey: `sh-preview-${normalized.caseId}${runSuffix}`,
        reason: `Awaiting human approval under ${autonomy}`,
      });
      status = 'AWAITING_APPROVAL';
    }
  } else if (toolState.plan) {
    // Novel arbitrary problem where the LLM produced a structured multi-step diagnosis & plan
    status = 'AWAITING_APPROVAL';
    verification = {
      causeRemoved: false,
      symptomResolved: false,
      detail: `Agent formulated structured remediation plan (${toolState.plan.strategy}); awaiting human confirmation`,
    };
  } else {
    status = 'NEEDS_REVIEW';
  }

  const diagKey = `sh-diag-${normalized.caseId}-${existingHistory.length}-${agentResult.runId}`;
  await appendWithRetry(
    deps.store,
    stream,
    diagKey,
    fnv1a(`diag:${normalized.caseId}:${agentResult.runId}:${status}`),
    [
      {
        type: 'self_heal.diagnosed',
        payload: asJson({
          caseId: normalized.caseId,
          category: effectiveCategory,
          status,
          agentRunId: agentResult.runId,
          agentOutcome: agentResult.outcome,
          adapter: agentResult.adapter,
          promptInjectionsFlagged: agentResult.promptInjections.length,
          remediationPlan: toolState.plan,
          mitigation,
          gitRevertProposal: toolState.gitRevert,
          verification,
          patchProposal: toolState.patchProposal,
          patchVerification: toolState.patchVerification,
          appliedSourcePatch,
        }) as Fields,
      },
    ],
    [
      {
        type: 'self_heal.diagnosed',
        payload: asJson({
          caseId: normalized.caseId,
          linkedIncidentId: normalized.linkedIncidentId,
          status,
          category: effectiveCategory,
          patchVerified: Boolean(toolState.patchVerification?.verified),
          autoResolved: status === 'RESOLVED_AUTO',
        }) as Fields,
      },
    ],
  );

  const incidentTarget: IncidentStatus =
    status === 'RESOLVED_AUTO'
      ? 'RESOLVED'
      : status === 'AWAITING_APPROVAL' ||
          status === 'PATCH_VERIFIED_AWAITING_APPROVAL'
        ? 'AWAITING_APPROVAL'
        : status === 'ESCALATED' || status === 'HALTED_KILL_SWITCH'
          ? 'ESCALATED'
          : 'NEEDS_REVIEW';

  await syncLinkedIncident(deps.store, deps.clock, {
    incidentId: normalized.linkedIncidentId,
    caseId: normalized.caseId,
    service: normalized.service,
    severity: classification.severity,
    autonomy,
    summary:
      toolState.plan?.rootCause ??
      mitigation?.detail ??
      toolState.patchProposal?.explanation ??
      normalized.message,
    category: effectiveCategory,
    targetStatus: incidentTarget,
    planSteps: toolState.plan?.steps,
  }).catch(() => undefined);

  const finalView = projectSelfHealCase(
    normalized.caseId,
    await deps.store.read(stream),
  )!;

  emit(
    'COMPLETE',
    `Completed · ${finalView.status}`,
    finalView.verification?.detail ??
      finalView.remediationPlan?.rootCause ??
      finalView.classification.rationale,
    { status: finalView.status, case: finalView },
  );

  return { case: finalView, deduplicated: false, agentResult };
}

export async function approveSelfHealResolution(
  deps: Pick<SelfHealDeps, 'store' | 'clock' | 'runtimeMitigator'> & {
    patchSandbox?: PatchSandboxPort;
  },
  input: {
    caseId: string;
    actor: string;
    role: string;
    reason: string;
  },
): Promise<SelfHealCaseView> {
  const stream = `${SELF_HEAL_CASE_PREFIX}${input.caseId}`;
  const history = await deps.store.read(stream);
  const view = projectSelfHealCase(input.caseId, history);
  if (!view) {
    throw new Error(`Self-heal case ${input.caseId} not found`);
  }
  const killSwitch = await getKillSwitchState(deps.store);
  if (killSwitch.active) {
    throw new Error('Cannot apply resolution while Kill Switch is engaged');
  }
  if (
    view.status !== 'AWAITING_APPROVAL' &&
    view.status !== 'PATCH_VERIFIED_AWAITING_APPROVAL'
  ) {
    throw new Error(
      `Self-heal case ${input.caseId} is in status ${view.status}, not awaiting approval`,
    );
  }

  const at = deps.clock.now().toISOString();
  let mitigation = view.mitigation;
  let verification = view.verification;
  let appliedSourcePatch = view.appliedSourcePatch;
  let prBranch: string | undefined;
  let commitSha: string | undefined;

  if (view.status === 'AWAITING_APPROVAL' && view.mitigation) {
    mitigation = await deps.runtimeMitigator.execute({
      action: view.mitigation.action,
      target: view.mitigation.target,
      dryRun: false,
      idempotencyKey: `sh-approved-${input.caseId}-${view.version}`,
      reason: `Approved by ${input.actor} (${input.role}): ${input.reason}`,
    });
    const check = await deps.runtimeMitigator.verifyHealth({
      route: view.error.route,
      target: view.mitigation.target,
      fault: view.error.faultTag,
    });
    verification = {
      causeRemoved: mitigation.applied,
      symptomResolved: check.healthy,
      detail: check.detail,
    };
  } else if (
    view.status === 'PATCH_VERIFIED_AWAITING_APPROVAL' &&
    view.patchProposal
  ) {
    prBranch = `self-heal/${input.caseId.toLowerCase()}`;
    if (deps.patchSandbox?.applyVerifiedPatch) {
      appliedSourcePatch = await deps.patchSandbox.applyVerifiedPatch({
        caseId: input.caseId,
        proposal: view.patchProposal,
        actor: input.actor,
        reason: input.reason,
        rawDiff: view.error.diff,
      });
      prBranch = appliedSourcePatch.prBranch ?? prBranch;
      commitSha = appliedSourcePatch.commitSha;
      verification = {
        causeRemoved: appliedSourcePatch.postVerifyPassed,
        symptomResolved: appliedSourcePatch.postVerifyPassed,
        detail: appliedSourcePatch.postVerifyDetail,
      };
    } else if (deps.patchSandbox?.createApprovedPatchBranch) {
      const branchRes = await deps.patchSandbox.createApprovedPatchBranch({
        caseId: input.caseId,
        proposal: view.patchProposal,
        actor: input.actor,
        reason: input.reason,
      });
      prBranch = branchRes.branch;
      commitSha = branchRes.commitSha || undefined;
      verification = {
        causeRemoved: Boolean(view.patchVerification?.verified),
        symptomResolved: Boolean(view.patchVerification?.testsOk),
        detail: branchRes.detail,
      };
    } else {
      verification = {
        causeRemoved: Boolean(view.patchVerification?.verified),
        symptomResolved: Boolean(view.patchVerification?.testsOk),
        detail: `Sandbox-verified patch approved for GitOps PR branch ${prBranch}`,
      };
    }
  } else if (view.gitRevertProposal) {
    prBranch = `revert/${view.gitRevertProposal.commitSha.slice(0, 8)}`;
    verification = {
      causeRemoved: true,
      symptomResolved: true,
      detail: `GitOps revert PR approved for commit ${view.gitRevertProposal.commitSha} on branch ${prBranch}`,
    };
  } else {
    verification = {
      causeRemoved: true,
      symptomResolved: true,
      detail: `Operator approved remediation plan (${view.remediationPlan?.strategy ?? 'manual'})`,
    };
  }

  await appendWithRetry(
    deps.store,
    stream,
    `sh-approve-${input.caseId}-${view.version}`,
    fnv1a(`approve:${input.caseId}:${input.actor}:${at}`),
    [
      {
        type: 'self_heal.approved',
        payload: asJson({
          caseId: input.caseId,
          status: 'APPROVED_AND_APPLIED',
          actor: input.actor,
          role: input.role,
          at,
          reason: input.reason,
          prBranch,
          commitSha,
          mitigation,
          verification,
          appliedSourcePatch,
        }) as Fields,
      },
    ],
    [
      {
        type: 'self_heal.approved',
        payload: asJson({
          caseId: input.caseId,
          actor: input.actor,
          prBranch: prBranch ?? null,
          commitSha: commitSha ?? null,
          appliedToLiveSource: Boolean(appliedSourcePatch?.appliedToLiveSource),
        }) as Fields,
      },
    ],
  );

  await syncLinkedIncident(deps.store, deps.clock, {
    incidentId: view.linkedIncidentId,
    caseId: input.caseId,
    service: view.error.service,
    severity: view.severity,
    autonomy: view.autonomy,
    summary: verification?.detail ?? `Approved by ${input.actor}`,
    category: view.category,
    targetStatus: 'RESOLVED',
  }).catch(() => undefined);

  return projectSelfHealCase(input.caseId, await deps.store.read(stream))!;
}

export async function rollbackSelfHealPatch(
  deps: Pick<SelfHealDeps, 'store' | 'clock' | 'patchSandbox'>,
  input: {
    caseId: string;
    actor: string;
    role: string;
    reason: string;
  },
): Promise<SelfHealCaseView> {
  const stream = `${SELF_HEAL_CASE_PREFIX}${input.caseId}`;
  const history = await deps.store.read(stream);
  const view = projectSelfHealCase(input.caseId, history);
  if (!view) {
    throw new Error(`Self-heal case ${input.caseId} not found`);
  }
  const snapId = view.appliedSourcePatch?.snapshotId;
  if (!snapId || !view.appliedSourcePatch?.appliedToLiveSource) {
    throw new Error(
      `Case ${input.caseId} has no live applied source patch to roll back`,
    );
  }
  if (!deps.patchSandbox.rollbackAppliedPatch) {
    throw new Error('Patch sandbox adapter does not support rollback');
  }

  const rolled = await deps.patchSandbox.rollbackAppliedPatch({
    caseId: input.caseId,
    snapshotId: snapId,
    actor: input.actor,
    reason: input.reason,
  });
  const at = deps.clock.now().toISOString();

  await appendWithRetry(
    deps.store,
    stream,
    `sh-rollback-${input.caseId}-${view.version}`,
    fnv1a(`rollback:${input.caseId}:${snapId}:${at}`),
    [
      {
        type: 'self_heal.rolled_back',
        payload: asJson({
          caseId: input.caseId,
          snapshotId: snapId,
          filePath: rolled.filePath,
          actor: input.actor,
          role: input.role,
          at,
          reason: input.reason,
          detail: rolled.detail,
        }) as Fields,
      },
    ],
  );

  return projectSelfHealCase(input.caseId, await deps.store.read(stream))!;
}
