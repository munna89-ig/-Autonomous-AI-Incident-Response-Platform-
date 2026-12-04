import type {
  DomainEvent,
  Fields,
  Json,
  RecordedEvent,
} from '../entities/audit-event.entity.js';
import type { Evidence } from '../entities/observation.entity.js';
import { fnv1a, incidentStream, project } from '../incident/incident.js';
import type { AuditStore } from '../ports/driven/audit-store.port.js';
import type { Clock } from '../ports/driven/clock.port.js';
import type { Reasoning } from '../ports/driven/reasoning.port.js';
import type { AutonomyLevel } from '../safety-chain/guards.js';
import type { AgentBudgetLimits, GuardrailLayer } from '../agent/guardrails.js';
import {
  computeCalibrationMetrics,
  generatePostIncidentReview,
  type AgentOutcomeSample,
  type CalibrationMetrics,
  type OperatorCorrection,
  type PostIncidentReview,
} from '../agent/learn.js';
import {
  runBoundedAgentLoop,
  type AgentRunResult,
  type ToolHandlers,
} from '../agent/loop.js';

export const KILL_SWITCH_STREAM = 'platform/kill-switch';
export const CORRECTIONS_STREAM = 'learning/corrections';
export const CALIBRATION_STREAM = 'learning/calibration';
export const AGENT_STREAM_PREFIX = 'agent/';

const asJson = <T>(v: T) => JSON.parse(JSON.stringify(v)) as Json;

export interface KillSwitchState {
  active: boolean;
  updatedAt: string | null;
  actor: string | null;
  reason: string | null;
  version: number;
}

export async function getKillSwitchState(
  store: AuditStore,
): Promise<KillSwitchState> {
  const history = await store.read(KILL_SWITCH_STREAM);
  let state: KillSwitchState = {
    active: false,
    updatedAt: null,
    actor: null,
    reason: null,
    version: 0,
  };
  for (const e of history) {
    state = {
      active: e.type === 'kill_switch.engaged',
      updatedAt:
        typeof e.payload.at === 'string'
          ? e.payload.at
          : e.recordedAt instanceof Date
            ? e.recordedAt.toISOString()
            : null,
      actor: typeof e.payload.actor === 'string' ? e.payload.actor : null,
      reason: typeof e.payload.reason === 'string' ? e.payload.reason : null,
      version: e.version,
    };
  }
  return state;
}

export async function setKillSwitch(
  store: AuditStore,
  clock: Clock,
  input: {
    active: boolean;
    actor: string;
    reason: string;
    idempotencyKey?: string;
  },
): Promise<KillSwitchState> {
  const current = await getKillSwitchState(store);
  const at = clock.now().toISOString();
  const key =
    input.idempotencyKey ??
    `ks-${input.active ? 'on' : 'off'}-${fnv1a(`${at}:${input.actor}:${current.version}`)}`;
  const payload: Fields = {
    active: input.active,
    actor: input.actor,
    reason: input.reason,
    at,
    effectiveAutonomy: input.active ? 'L0' : 'L1',
  };
  const eventType = input.active
    ? 'kill_switch.engaged'
    : 'kill_switch.released';
  await store.append({
    stream: KILL_SWITCH_STREAM,
    expectedVersion: current.version,
    key,
    fingerprint: fnv1a(JSON.stringify({ eventType, payload })),
    events: [{ type: eventType, payload }],
    messages: [{ type: eventType, payload }],
    result: payload,
  });
  return {
    active: input.active,
    updatedAt: at,
    actor: input.actor,
    reason: input.reason,
    version: current.version + 1,
  };
}

export async function listOperatorCorrections(
  store: AuditStore,
): Promise<OperatorCorrection[]> {
  const history = await store.read(CORRECTIONS_STREAM);
  return history
    .filter((e) => e.type === 'learning.correction_recorded')
    .map((e) => e.payload as unknown as OperatorCorrection);
}

export async function recordOperatorCorrection(
  store: AuditStore,
  clock: Clock,
  input: Omit<OperatorCorrection, 'id' | 'recordedAt'>,
): Promise<OperatorCorrection> {
  const history = await store.read(CORRECTIONS_STREAM);
  const recordedAt = clock.now().toISOString();
  const id = `COR-${fnv1a(`${input.incidentId}:${input.service}:${input.correctedObject}:${history.length}`).slice(0, 8)}`;
  const correction: OperatorCorrection = {
    ...input,
    id,
    recordedAt,
  };
  await store.append({
    stream: CORRECTIONS_STREAM,
    expectedVersion: history.length,
    key: `correction-${id}`,
    fingerprint: fnv1a(JSON.stringify(correction)),
    events: [
      {
        type: 'learning.correction_recorded',
        payload: asJson(correction) as Fields,
      },
    ],
    messages: [
      {
        type: 'learning.correction_recorded',
        payload: asJson(correction) as Fields,
      },
    ],
    result: asJson(correction) as Fields,
  });
  return correction;
}

export async function runAgentAndPersist(
  deps: { store: AuditStore; clock: Clock; reasoning: Reasoning },
  input: {
    incidentId: string;
    service: string;
    autonomy: AutonomyLevel;
    evidence: readonly Evidence[];
    budgetLimits?: Partial<AgentBudgetLimits>;
    tools?: ToolHandlers;
    blindSpotCase?: boolean;
    expectedObject?: string;
    idempotencyKey?: string;
  },
): Promise<AgentRunResult> {
  const corrections = await listOperatorCorrections(deps.store);
  const runId =
    input.idempotencyKey ??
    `AGT-${fnv1a(`${input.incidentId}:${deps.clock.now().toISOString()}:${input.evidence.length}`).slice(0, 10)}`;

  const result = await runBoundedAgentLoop({
    runId,
    incidentId: input.incidentId,
    service: input.service,
    autonomy: input.autonomy,
    evidence: input.evidence,
    reasoning: deps.reasoning,
    now: () => deps.clock.now().getTime(),
    isKillSwitchActive: async () => (await getKillSwitchState(deps.store)).active,
    priorCorrections: corrections,
    budgetLimits: input.budgetLimits,
    tools: input.tools,
  });

  const events: DomainEvent[] = [
    {
      type: 'agent.started',
      payload: asJson({
        runId: result.runId,
        incidentId: result.incidentId,
        service: result.service,
        adapter: result.adapter,
        autonomy: input.autonomy,
        reusedCorrectionIds: result.reusedCorrectionIds,
      }) as Fields,
    },
  ];

  for (const finding of result.promptInjections) {
    events.push({
      type: 'security.prompt_injection_flagged',
      payload: asJson(finding) as Fields,
    });
  }

  for (const step of result.trajectory) {
    events.push({
      type: 'agent.step',
      payload: asJson(step) as Fields,
    });
  }

  events.push({
    type:
      result.outcome === 'COMPLETED' ? 'agent.completed' : 'agent.halted',
    payload: asJson({
      runId: result.runId,
      outcome: result.outcome,
      effectiveAutonomy: result.effectiveAutonomy,
      haltReason: result.haltReason,
      proposals: result.proposals,
      budget: result.budget,
    }) as Fields,
  });

  const stream = `${AGENT_STREAM_PREFIX}${runId}`;
  const existing = await deps.store.read(stream);
  if (existing.length === 0) {
    await deps.store.append({
      stream,
      expectedVersion: 0,
      key: `agent-run-${runId}`,
      fingerprint: fnv1a(stream),
      events,
      messages: [
        {
          type: 'agent.run_finished',
          payload: asJson({
            runId: result.runId,
            incidentId: result.incidentId,
            outcome: result.outcome,
            adapter: result.adapter.adapter,
          }) as Fields,
        },
      ],
      result: asJson(result) as Fields,
    });
  }

  // Record calibration outcome sample in learning/calibration stream.
  const guardrailBlocks: Partial<Record<GuardrailLayer, number>> = {};
  let citedEvidenceCount = 0;
  let verifiedEvidenceCount = 0;
  for (const s of result.trajectory) {
    for (const d of s.guardrailDecisions) {
      if (d.verdict === 'BLOCKED') {
        guardrailBlocks[d.layer] = (guardrailBlocks[d.layer] ?? 0) + 1;
      }
    }
    citedEvidenceCount += s.evidenceIds.length;
    if (!s.blocked) verifiedEvidenceCount += s.evidenceIds.length;
  }

  const proposedObj =
    typeof result.proposals.attribution?.controlPlaneObject === 'string'
      ? result.proposals.attribution.controlPlaneObject
      : null;
  const sample: AgentOutcomeSample = {
    runId: result.runId,
    attributed: proposedObj !== null,
    attributionCorrect:
      proposedObj !== null && input.expectedObject
        ? proposedObj === input.expectedObject
        : proposedObj !== null
          ? true
          : null,
    blindSpotCase: Boolean(input.blindSpotCase),
    abstainedNeedsReview: result.outcome === 'NEEDS_REVIEW',
    citedEvidenceCount,
    verifiedEvidenceCount,
    promptInjectionsFlagged: result.promptInjections.length,
    correctionsReused: result.reusedCorrectionIds.length,
    guardrailBlocks,
  };

  const calHistory = await deps.store.read(CALIBRATION_STREAM);
  await deps.store.append({
    stream: CALIBRATION_STREAM,
    expectedVersion: calHistory.length,
    key: `calibration-${runId}`,
    fingerprint: fnv1a(JSON.stringify(sample)),
    events: [
      {
        type: 'learning.calibration_sample',
        payload: asJson(sample) as Fields,
      },
    ],
    messages: [],
    result: asJson(sample) as Fields,
  });

  return result;
}

export async function readAgentTrajectory(
  store: AuditStore,
  runId: string,
): Promise<{ runId: string; events: RecordedEvent[] } | null> {
  const events = await store.read(`${AGENT_STREAM_PREFIX}${runId}`);
  if (events.length === 0) return null;
  return { runId, events };
}

export async function getCalibrationReport(store: AuditStore): Promise<{
  metrics: CalibrationMetrics;
  corrections: OperatorCorrection[];
}> {
  const [calEvents, corrections] = await Promise.all([
    store.read(CALIBRATION_STREAM),
    listOperatorCorrections(store),
  ]);
  const samples = calEvents
    .filter((e) => e.type === 'learning.calibration_sample')
    .map((e) => e.payload as unknown as AgentOutcomeSample);
  return {
    metrics: computeCalibrationMetrics(samples),
    corrections,
  };
}

export async function buildIncidentPir(
  store: AuditStore,
  clock: Clock,
  incidentId: string,
): Promise<PostIncidentReview | null> {
  const history = await store.read(incidentStream(incidentId));
  const incident = project(incidentId, history);
  if (!incident) return null;
  const { metrics, corrections } = await getCalibrationReport(store);
  const totalBlocks = Object.values(metrics.guardrailBlocksByLayer).reduce(
    (a, b) => a + b,
    0,
  );
  return generatePostIncidentReview({
    incident,
    generatedAt: clock.now().toISOString(),
    agentRuns: metrics.totalRuns,
    guardrailBlocks: totalBlocks,
    promptInjectionsFlagged: metrics.promptInjectionsFlagged,
    corrections,
  });
}
