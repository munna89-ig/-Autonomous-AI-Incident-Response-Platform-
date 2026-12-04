import type {
  DomainEvent,
  Fields,
  Json,
  RecordedEvent,
} from '../entities/audit-event.entity.js';
import type { Evidence } from '../entities/observation.entity.js';
import {
  ev,
  fnv1a,
  incidentStream,
  project,
  type Actor,
} from '../incident/incident.js';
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
  type AgentTrajectoryStep,
  type ToolHandlers,
} from '../agent/loop.js';

export const KILL_SWITCH_STREAM = 'platform/kill-switch';
export const TAKEOVER_STREAM_PREFIX = 'agent/takeover/';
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
  droppedIncidentIds?: string[];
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
    actorUserId?: string;
    actorRole?: string;
    reason: string;
    idempotencyKey?: string;
    openIncidentIds?: readonly string[];
  },
): Promise<KillSwitchState> {
  const current = await getKillSwitchState(store);
  const at = clock.now().toISOString();
  const key =
    input.idempotencyKey ??
    `ks-${input.active ? 'on' : 'off'}-${fnv1a(`${at}:${input.actor}:${current.version}`)}`;
  const droppedIncidentIds: string[] = [];

  // When Kill Switch engages, drop every open (non-RESOLVED) incident to L0 immediately.
  if (input.active && input.openIncidentIds?.length) {
    for (const incidentId of input.openIncidentIds) {
      const stream = incidentStream(incidentId);
      const history = await store.read(stream);
      const view = project(incidentId, history);
      if (!view || view.status === 'RESOLVED' || view.autonomy === 'L0') {
        continue;
      }
      const dropEvent = ev.decision('autonomy', {
        value: 'L0',
        actor: input.actor,
        ...(input.actorUserId ? { actorUserId: input.actorUserId } : {}),
        role: 'platform',
        at,
        note: `Kill Switch engaged: ${input.reason}`,
      });
      await store.append({
        stream,
        expectedVersion: view.version,
        key: `ks-drop-${key}-${incidentId}`,
        fingerprint: fnv1a(`ks-drop:${incidentId}:${at}`),
        events: [dropEvent],
        messages: [
          {
            type: 'incident.autonomy_dropped_l0',
            payload: { incidentId, reason: input.reason, actor: input.actor },
          },
        ],
        result: { incidentId, autonomy: 'L0' },
      });
      droppedIncidentIds.push(incidentId);
    }
  }

  const payload: Fields = {
    active: input.active,
    actor: input.actor,
    ...(input.actorUserId ? { actorUserId: input.actorUserId } : {}),
    ...(input.actorRole ? { actorRole: input.actorRole } : {}),
    reason: input.reason,
    at,
    effectiveAutonomy: input.active ? 'L0' : 'L1',
    droppedIncidentIds,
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
    droppedIncidentIds,
  };
}

/** Approval timeout: escalates an incident waiting too long in AWAITING_APPROVAL; NEVER auto-approves. */
export async function enforceApprovalTimeout(
  store: AuditStore,
  clock: Clock,
  input: { incidentId: string; timeoutMinutes: number },
): Promise<{
  incidentId: string;
  timedOut: boolean;
  status: string;
  waitedMinutes: number;
}> {
  const stream = incidentStream(input.incidentId);
  const history = await store.read(stream);
  const view = project(input.incidentId, history);
  if (!view) {
    throw new Error(`Incident ${input.incidentId} not found`);
  }
  if (view.status !== 'AWAITING_APPROVAL') {
    return {
      incidentId: input.incidentId,
      timedOut: false,
      status: view.status,
      waitedMinutes: 0,
    };
  }
  const entered = [...history]
    .reverse()
    .find(
      (e) =>
        e.type === 'incident.transitioned' &&
        e.payload.to === 'AWAITING_APPROVAL',
    );
  const enteredMs =
    entered?.recordedAt instanceof Date
      ? entered.recordedAt.getTime()
      : view.incidentClock;
  const nowMs = clock.now().getTime();
  const waitedMinutes = Math.max(0, (nowMs - enteredMs) / 60_000);
  if (waitedMinutes < input.timeoutMinutes) {
    return {
      incidentId: input.incidentId,
      timedOut: false,
      status: view.status,
      waitedMinutes: Number(waitedMinutes.toFixed(2)),
    };
  }
  const reason = `Approval timeout exceeded (${Math.floor(waitedMinutes)}m >= ${input.timeoutMinutes}m); escalated without auto-approval`;
  const platform: Actor = { name: 'cha-bagan-ops', role: 'platform' };
  await store.append({
    stream,
    expectedVersion: view.version,
    key: `approval-timeout-${input.incidentId}-${view.version}`,
    fingerprint: fnv1a(`timeout:${input.incidentId}:${view.version}`),
    events: [
      ev.escalated(reason, [], 'human-approval-timeout'),
      ev.transitioned('AWAITING_APPROVAL', 'ESCALATED', reason, platform),
    ],
    messages: [
      {
        type: 'incident.approval_timeout_escalated',
        payload: { incidentId: input.incidentId, reason },
      },
    ],
    result: { incidentId: input.incidentId, status: 'ESCALATED', reason },
  });
  return {
    incidentId: input.incidentId,
    timedOut: true,
    status: 'ESCALATED',
    waitedMinutes: Number(waitedMinutes.toFixed(2)),
  };
}

/** Human checkpoint: edit a proposed recovery plan step and require fresh human approval. */
export async function editIncidentPlan(
  store: AuditStore,
  clock: Clock,
  input: {
    incidentId: string;
    step: number;
    title?: string;
    target?: string;
    actor: string;
    actorUserId?: string;
    role: string;
  },
): Promise<{
  incidentId: string;
  editedStep: number;
  planCount: number;
  correctionId: string;
}> {
  const stream = incidentStream(input.incidentId);
  const history = await store.read(stream);
  const view = project(input.incidentId, history);
  if (!view || !view.facts) {
    throw new Error(`Incident ${input.incidentId} not found or has no plan`);
  }
  if (
    view.status !== 'AWAITING_APPROVAL' &&
    view.status !== 'PLANNING' &&
    view.status !== 'NEEDS_REVIEW'
  ) {
    throw new Error(
      `Cannot edit plan while incident is in status ${view.status}`,
    );
  }
  const targetIdx = view.plan.findIndex((p) => p.step === input.step);
  if (targetIdx === -1) {
    throw new Error(`Plan step ${input.step} not found`);
  }
  const updatedPlan = view.plan.map((p, idx) =>
    idx === targetIdx
      ? {
          ...p,
          ...(input.title ? { title: input.title } : {}),
          ...(input.target ? { target: input.target } : {}),
        }
      : p,
  );
  const originalStep = view.plan[targetIdx];
  const at = clock.now().toISOString();
  await store.append({
    stream,
    expectedVersion: view.version,
    key: `plan-edit-${input.incidentId}-${view.version}-${input.step}`,
    fingerprint: fnv1a(JSON.stringify({ step: input.step, title: input.title, target: input.target })),
    events: [
      ev.plan(updatedPlan, view.facts),
      ev.decision('plan', {
        value: 'edited',
        actor: input.actor,
        ...(input.actorUserId ? { actorUserId: input.actorUserId } : {}),
        role: input.role,
        at,
        note: `Edited step ${input.step}`,
      }),
    ],
    messages: [
      {
        type: 'plan.edited',
        payload: {
          incidentId: input.incidentId,
          step: input.step,
          actor: input.actor,
        },
      },
    ],
    result: {
      incidentId: input.incidentId,
      editedStep: input.step,
      planCount: updatedPlan.length,
    },
  });
  // Blueprint R15/R14: every human plan edit is also stored as a reusable operator correction.
  const correction = await recordOperatorCorrection(store, clock, {
    incidentId: input.incidentId,
    service: view.service,
    wrongCause: originalStep.target,
    correctedObject: input.target ?? originalStep.target,
    correctedField: `plan.step[${input.step}]`,
    note: `Human edited plan step ${input.step}: ${input.title ?? originalStep.title}`,
    actor: input.actor,
    role: input.role,
  });
  return {
    incidentId: input.incidentId,
    editedStep: input.step,
    planCount: updatedPlan.length,
    correctionId: correction.id,
  };
}

/** Human checkpoint: take over (or release) a running agent on one incident at any step. */
export async function isIncidentTakenOver(
  store: AuditStore,
  incidentId: string,
): Promise<boolean> {
  const history = await store.read(`${TAKEOVER_STREAM_PREFIX}${incidentId}`);
  const last = history.at(-1);
  return last?.type === 'agent.taken_over';
}

export async function takeOverIncidentAgent(
  store: AuditStore,
  clock: Clock,
  input: {
    incidentId: string;
    takenOver: boolean;
    actor: string;
    role: string;
    reason: string;
  },
): Promise<{
  incidentId: string;
  takenOver: boolean;
  autonomy: AutonomyLevel;
  at: string;
}> {
  const at = clock.now().toISOString();
  const tStream = `${TAKEOVER_STREAM_PREFIX}${input.incidentId}`;
  const tHistory = await store.read(tStream);
  const type = input.takenOver ? 'agent.taken_over' : 'agent.released';
  const payload: Fields = {
    incidentId: input.incidentId,
    takenOver: input.takenOver,
    actor: input.actor,
    role: input.role,
    reason: input.reason,
    at,
  };
  await store.append({
    stream: tStream,
    expectedVersion: tHistory.length,
    key: `takeover-${input.incidentId}-${tHistory.length}-${input.takenOver ? 'on' : 'off'}`,
    fingerprint: fnv1a(JSON.stringify(payload)),
    events: [{ type, payload }],
    messages: [{ type, payload }],
    result: payload,
  });

  // Also drop the incident's autonomy to L0 when a human takes over.
  const incStream = incidentStream(input.incidentId);
  const incHistory = await store.read(incStream);
  const view = project(input.incidentId, incHistory);
  if (input.takenOver && view && view.status !== 'RESOLVED' && view.autonomy !== 'L0') {
    await store.append({
      stream: incStream,
      expectedVersion: view.version,
      key: `takeover-l0-${input.incidentId}-${view.version}`,
      fingerprint: fnv1a(`takeover-l0:${input.incidentId}:${at}`),
      events: [
        ev.decision('autonomy', {
          value: 'L0',
          actor: input.actor,
          role: input.role,
          at,
          note: `Human takeover: ${input.reason}`,
        }),
      ],
      messages: [],
      result: { incidentId: input.incidentId, autonomy: 'L0' },
    });
  }
  return {
    incidentId: input.incidentId,
    takenOver: input.takenOver,
    autonomy: input.takenOver ? 'L0' : (view?.autonomy ?? 'L1'),
    at,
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
    onStep?: (step: AgentTrajectoryStep) => void;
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
    isKillSwitchActive: async () =>
      (await getKillSwitchState(deps.store)).active ||
      (await isIncidentTakenOver(deps.store, input.incidentId)),
    priorCorrections: corrections,
    budgetLimits: input.budgetLimits,
    tools: input.tools,
    onStep: input.onStep,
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

  const calKey = `calibration-${runId}`;
  const calFingerprint = fnv1a(`calibration:${runId}`);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const calHistory = await deps.store.read(CALIBRATION_STREAM);
    try {
      await deps.store.append({
        stream: CALIBRATION_STREAM,
        expectedVersion: calHistory.length,
        key: calKey,
        fingerprint: calFingerprint,
        events: [
          {
            type: 'learning.calibration_sample',
            payload: asJson(sample) as Fields,
          },
        ],
        messages: [],
        result: asJson(sample) as Fields,
      });
      break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('Stream version conflict') && attempt < 7) continue;
      throw err;
    }
  }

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
