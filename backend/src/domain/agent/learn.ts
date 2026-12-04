import type { Fields } from '../entities/audit-event.entity.js';
import type { IncidentView } from '../incident/incident.js';
import type { OperatorCorrectionSummary } from '../ports/driven/reasoning.port.js';
import type { GuardrailLayer } from './guardrails.js';

export interface OperatorCorrection extends OperatorCorrectionSummary {
  incidentId: string;
  actor: string;
  role: string;
  recordedAt: string;
}

export interface AgentOutcomeSample {
  runId: string;
  attributed: boolean;
  attributionCorrect: boolean | null;
  blindSpotCase: boolean;
  abstainedNeedsReview: boolean;
  citedEvidenceCount: number;
  verifiedEvidenceCount: number;
  promptInjectionsFlagged: number;
  correctionsReused: number;
  guardrailBlocks: Partial<Record<GuardrailLayer, number>>;
}

export interface CalibrationMetrics {
  totalRuns: number;
  attributionPrecision: number | null;
  correctAbstentionRate: number | null;
  evidencePathValidity: number | null;
  promptInjectionsFlagged: number;
  correctionsReused: number;
  guardrailBlocksByLayer: Record<GuardrailLayer, number>;
}

export interface PostIncidentReview {
  incidentId: string;
  generatedAt: string;
  service: string;
  severity: string;
  status: string;
  recoveryVerified: boolean;
  executiveSummary: string;
  rootCause: string;
  blastRadius: Fields | null;
  errorBudgetConsumed: Fields | null;
  safetyAndGuardrailSummary: {
    escalations: number;
    replays: number;
    sagaSteps: number;
    agentRuns: number;
    guardrailBlocks: number;
    promptInjectionsFlagged: number;
  };
  timeline: { version: number; type: string; at: string; summary: string }[];
  appliedCorrections: OperatorCorrection[];
  followUpActions: string[];
}

export function matchRelevantCorrections(
  corrections: readonly OperatorCorrection[],
  service: string,
  candidateObjects: readonly string[] = [],
): OperatorCorrection[] {
  const lowerSvc = service.toLowerCase();
  const objSet = new Set(candidateObjects.map((o) => o.toLowerCase()));
  return corrections.filter((c) => {
    if (c.service.toLowerCase() === lowerSvc) return true;
    if (objSet.has(c.correctedObject.toLowerCase())) return true;
    if (objSet.has(c.wrongCause.toLowerCase())) return true;
    return false;
  });
}

export function computeCalibrationMetrics(
  samples: readonly AgentOutcomeSample[],
): CalibrationMetrics {
  let attrTotal = 0;
  let attrCorrect = 0;
  let blindTotal = 0;
  let blindAbstained = 0;
  let citedTotal = 0;
  let verifiedTotal = 0;
  let injections = 0;
  let reused = 0;
  const blocks: Record<GuardrailLayer, number> = {
    Input: 0,
    Tool: 0,
    Output: 0,
    Policy: 0,
    Budget: 0,
  };

  for (const s of samples) {
    if (s.attributed && s.attributionCorrect !== null) {
      attrTotal += 1;
      if (s.attributionCorrect) attrCorrect += 1;
    }
    if (s.blindSpotCase) {
      blindTotal += 1;
      if (s.abstainedNeedsReview) blindAbstained += 1;
    }
    citedTotal += s.citedEvidenceCount;
    verifiedTotal += s.verifiedEvidenceCount;
    injections += s.promptInjectionsFlagged;
    reused += s.correctionsReused;
    for (const layer of Object.keys(blocks) as GuardrailLayer[]) {
      blocks[layer] += s.guardrailBlocks[layer] ?? 0;
    }
  }

  const ratio = (num: number, den: number) =>
    den > 0 ? Number((num / den).toFixed(4)) : null;

  return {
    totalRuns: samples.length,
    attributionPrecision: ratio(attrCorrect, attrTotal),
    correctAbstentionRate: ratio(blindAbstained, blindTotal),
    evidencePathValidity: ratio(verifiedTotal, citedTotal),
    promptInjectionsFlagged: injections,
    correctionsReused: reused,
    guardrailBlocksByLayer: blocks,
  };
}

export function generatePostIncidentReview(input: {
  incident: IncidentView;
  generatedAt: string;
  agentRuns: number;
  guardrailBlocks: number;
  promptInjectionsFlagged: number;
  corrections: readonly OperatorCorrection[];
}): PostIncidentReview {
  const { incident } = input;
  const causeObj = (incident.attribution as Fields | null)?.cause as
    | Fields
    | undefined;
  const rootCause =
    typeof causeObj?.summary === 'string'
      ? causeObj.summary
      : incident.status === 'NEEDS_REVIEW'
        ? 'Unattributed — declined due to insufficient evidence (NEEDS_REVIEW)'
        : 'Pending root-cause confirmation';

  const applied = matchRelevantCorrections(
    input.corrections,
    incident.service,
  );

  const followUpActions: string[] = [];
  if (!incident.recoveryVerified) {
    followUpActions.push(
      'Complete post-remediation recovery verification (R12 hold window) before human closure.',
    );
  }
  if (incident.escalations.length > 0) {
    followUpActions.push(
      `Review ${incident.escalations.length} escalation(s) and confirm GitOps / human ownership boundaries.`,
    );
  }
  if (input.promptInjectionsFlagged > 0) {
    followUpActions.push(
      'Audit untrusted commit/log sources that triggered Layer 1 Input Guardrail prompt-injection alerts.',
    );
  }
  if (input.guardrailBlocks > 0) {
    followUpActions.push(
      'Review blocked reasoning proposals and tune deterministic fallback / model prompts.',
    );
  }
  if (followUpActions.length === 0) {
    followUpActions.push(
      'Add regression fixture covering this failure mechanism to the continuous verification suite.',
    );
  }

  return {
    incidentId: incident.id,
    generatedAt: input.generatedAt,
    service: incident.service,
    severity: incident.severity,
    status: incident.status,
    recoveryVerified: incident.recoveryVerified,
    executiveSummary: `Incident ${incident.id} on ${incident.service} (${incident.severity}) reached ${incident.status}. Root cause: ${rootCause}.`,
    rootCause,
    blastRadius: incident.blastRadius,
    errorBudgetConsumed: incident.budget,
    safetyAndGuardrailSummary: {
      escalations: incident.escalations.length,
      replays: incident.replays,
      sagaSteps: incident.saga.length,
      agentRuns: input.agentRuns,
      guardrailBlocks: input.guardrailBlocks,
      promptInjectionsFlagged: input.promptInjectionsFlagged,
    },
    timeline: incident.timeline,
    appliedCorrections: applied,
    followUpActions,
  };
}
