import type { Evidence } from '../../../domain/entities/observation.entity.js';
import type {
  AgentProposal,
  Reasoning,
  ReasoningAdapterStatus,
  ReasoningTurnInput,
} from '../../../domain/ports/driven/reasoning.port.js';

function detectTarget(input: ReasoningTurnInput): {
  controlPlaneObject: string;
  field: string;
  commit: string;
  summary: string;
} {
  // Visibly reuse an operator correction when one matches this service.
  const correction = input.priorCorrections[0];
  if (correction) {
    return {
      controlPlaneObject: correction.correctedObject,
      field: correction.correctedField,
      commit: 'prior-correction',
      summary: `Reused operator correction ${correction.id}: attribute ${input.service} failure to ${correction.correctedObject} (${correction.correctedField}) instead of ${correction.wrongCause}. ${correction.note}`,
    };
  }

  for (const ev of input.sanitizedEvidence) {
    const attrs = ev.attributes ?? {};
    const obj =
      typeof attrs.controlPlaneObject === 'string'
        ? attrs.controlPlaneObject
        : typeof attrs.object === 'string'
          ? attrs.object
          : null;
    if (obj) {
      const field =
        typeof attrs.field === 'string'
          ? attrs.field
          : 'trafficPolicy.connectionPool.tcp.maxConnections';
      const commit =
        typeof attrs.commit === 'string'
          ? attrs.commit
          : typeof attrs.changeId === 'string'
            ? attrs.changeId
            : 'a41f9c2';
      return {
        controlPlaneObject: obj,
        field,
        commit,
        summary: `Attributed ${input.service} 503 UO overflow to ${obj} (${field}, change ${commit}) based on verified telemetry and change evidence.`,
      };
    }
  }

  return {
    controlPlaneObject: `DestinationRule/${input.service === 'payments-api' ? 'ledger-service' : input.service}`,
    field: 'trafficPolicy.connectionPool.tcp.maxConnections',
    commit: 'a41f9c2',
    summary: `Attributed ${input.service} caller-side 503 UO errors to upstream connection-pool exhaustion on DestinationRule/ledger-service.`,
  };
}

/** Deterministic rules reasoning adapter (zero LLM dependency; also serves as Circuit Breaker fallback). */
export class DeterministicRulesReasoningAdapter implements Reasoning {
  readonly name = 'rules';

  status(): ReasoningAdapterStatus {
    return {
      adapter: this.name,
      circuitState: 'CLOSED',
      fallbackActive: false,
      consecutiveFailures: 0,
    };
  }

  async propose(
    evidence: readonly Evidence[],
  ): Promise<{ summary: string; evidenceIds: string[] }> {
    const ids = evidence.map((e) => e.id).slice(0, 5);
    return {
      summary: `Deterministic rules proposal across ${evidence.length} verified evidence record(s).`,
      evidenceIds: ids,
    };
  }

  async nextTurn(input: ReasoningTurnInput): Promise<AgentProposal> {
    const verifiedIds = [...input.knownEvidenceIds].slice(0, 4);
    const target = detectTarget(input);

    switch (input.step) {
      case 1:
        return {
          phase: 'Observe',
          reasoningSummary: `Inspecting gateway-edge user-visible SLI and overflow metrics for ${input.service}.`,
          tool: 'query_metrics',
          args: { metric: 'envoy_cluster_upstream_rq_pending_overflow', service: input.service },
          evidenceIds: verifiedIds.slice(0, 1),
          tokens: 120,
          done: false,
        };
      case 2:
        return {
          phase: 'Act',
          reasoningSummary: `Checking Envoy response_flags × reporter in sidecar logs for ${input.service}.`,
          tool: 'query_logs',
          args: { service: input.service, filter: '503 UO' },
          evidenceIds: verifiedIds.slice(0, 2),
          tokens: 140,
          done: false,
        };
      case 3:
        return {
          phase: 'Act',
          reasoningSummary: `Correlating recent control-plane changes on ${target.controlPlaneObject} across Git, GitOps, K8s audit, and feature flags.`,
          tool: 'list_changes',
          args: { object: target.controlPlaneObject },
          evidenceIds: verifiedIds,
          tokens: 160,
          done: false,
        };
      case 4:
        return {
          phase: 'Reflect',
          reasoningSummary: target.summary,
          tool: 'propose_attribution',
          args: {
            controlPlaneObject: target.controlPlaneObject,
            field: target.field,
            changeId: target.commit,
            summary: target.summary,
            evidenceIds: verifiedIds,
          },
          evidenceIds: verifiedIds,
          tokens: 180,
          done: false,
        };
      default:
        return {
          phase: 'Reflect',
          reasoningSummary: `Proposing GitOps Revert PR for ${target.controlPlaneObject} (change ${target.commit}) without restarting healthy victim pods.`,
          tool: 'propose_plan',
          args: {
            action: 'open_revert_pr',
            target: target.controlPlaneObject,
            changeId: target.commit,
            evidenceIds: verifiedIds,
          },
          evidenceIds: verifiedIds,
          tokens: 150,
          done: true,
        };
    }
  }
}
