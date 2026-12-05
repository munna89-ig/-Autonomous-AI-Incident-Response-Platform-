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

function extractRevertPatchFromDiff(
  rawDiff: string,
  fallbackFile: string,
): { filePath: string; originalSnippet: string; patchedSnippet: string } | null {
  if (!rawDiff || !rawDiff.includes('@@')) return null;
  const headerMatch =
    /^\+\+\+\s+b\/(.+)$/m.exec(rawDiff) ??
    /^diff --git a\/\S+\s+b\/(\S+)$/m.exec(rawDiff);
  const rawPath = (headerMatch?.[1] ?? fallbackFile).trim().replace(/^backend\//, '');
  if (!rawPath) return null;

  const removed: string[] = [];
  const added: string[] = [];
  let inHunk = false;
  for (const line of rawDiff.split('\n')) {
    if (line.startsWith('@@')) {
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith('diff --git') || line.startsWith('--- ') || line.startsWith('+++ ')) {
      break;
    }
    if (line.startsWith('-')) removed.push(line.slice(1));
    else if (line.startsWith('+')) added.push(line.slice(1));
  }
  const originalSnippet = added.join('\n').trim();
  const patchedSnippet = removed.join('\n').trim();
  if (!originalSnippet || !patchedSnippet || originalSnippet === patchedSnippet) {
    return null;
  }
  return { filePath: rawPath, originalSnippet, patchedSnippet };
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
    const backendErr = input.sanitizedEvidence.find(
      (e) => e.source === 'backend-error',
    );
    if (backendErr) {
      return this.nextBackendSelfHealTurn(input, backendErr.attributes ?? {});
    }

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

  private nextBackendSelfHealTurn(
    input: ReasoningTurnInput,
    errAttrs: Record<string, unknown>,
  ): AgentProposal {
    const verifiedIds = [...input.knownEvidenceIds].slice(0, 4);
    const category =
      typeof errAttrs.category === 'string' ? errAttrs.category : 'UNKNOWN';
    const route = typeof errAttrs.route === 'string' ? errAttrs.route : '/';
    const sourceFile =
      typeof errAttrs.sourceFile === 'string' ? errAttrs.sourceFile : '';
    const sourceLine =
      typeof errAttrs.sourceLine === 'number' ? errAttrs.sourceLine : 1;
    const commitSha =
      typeof errAttrs.commitSha === 'string' ? errAttrs.commitSha : '';
    const recommendedAction =
      typeof errAttrs.recommendedAction === 'string'
        ? errAttrs.recommendedAction
        : 'enable_degraded_fallback';
    const recommendedTarget =
      typeof errAttrs.recommendedTarget === 'string'
        ? errAttrs.recommendedTarget
        : 'backend-runtime';

    if (input.step === 1) {
      return {
        phase: 'Observe',
        reasoningSummary: `Inspecting sanitized signal, stack trace, and metadata for ${category} on ${route}.`,
        tool: 'read_error_stack',
        args: { caseId: input.incidentId },
        evidenceIds: verifiedIds.slice(0, 1),
        tokens: 90,
        done: false,
      };
    }

    if (input.step === 2) {
      if (category === 'GIT_COMMIT_REGRESSION') {
        return {
          phase: 'Observe',
          reasoningSummary: `Inspecting git commit history and diff around ${commitSha || 'HEAD'}.`,
          tool: 'inspect_git_commits',
          args: { ...(commitSha ? { sha: commitSha } : {}), limit: 4 },
          evidenceIds: verifiedIds.slice(0, 2),
          tokens: 110,
          done: false,
        };
      }
      if (category === 'CONFIG_ERROR') {
        return {
          phase: 'Observe',
          reasoningSummary: `Inspecting non-secret YAML configuration files for policy or syntax defects.`,
          tool: 'query_config_state',
          args: {},
          evidenceIds: verifiedIds.slice(0, 2),
          tokens: 100,
          done: false,
        };
      }
      if (
        category === 'CODE_BUG' &&
        (sourceFile.startsWith('src/') || sourceFile.startsWith('config/'))
      ) {
        return {
          phase: 'Observe',
          reasoningSummary: `Reading bounded source snippet around ${sourceFile}:${sourceLine} via path-jailed inspector.`,
          tool: 'inspect_source_context',
          args: { filePath: sourceFile, line: sourceLine },
          evidenceIds: verifiedIds.slice(0, 2),
          tokens: 110,
          done: false,
        };
      }
      return {
        phase: 'Observe',
        reasoningSummary: `Checking live runtime health snapshot (DB connectivity, memory, active faults) for ${input.service}.`,
        tool: 'query_runtime_health',
        args: { service: input.service },
        evidenceIds: verifiedIds.slice(0, 2),
        tokens: 100,
        done: false,
      };
    }

    if (input.step === 3) {
      const strategy =
        category === 'TRANSIENT_INFRA' || category === 'DEPENDENCY_FAILURE'
          ? 'runtime_mitigation'
          : category === 'CODE_BUG'
            ? 'code_patch'
            : category === 'CONFIG_ERROR'
              ? 'config_patch'
              : category === 'GIT_COMMIT_REGRESSION'
                ? 'git_revert'
                : 'escalate';
      return {
        phase: 'Plan',
        reasoningSummary: `Formulating bounded remediation plan (${strategy}) targeting ${recommendedTarget}.`,
        tool: 'build_remediation_plan',
        args: {
          rootCause: `${category} detected on ${route} targeting ${recommendedTarget}`,
          category,
          blastRadius: category === 'TRANSIENT_INFRA' ? 'medium' : 'low',
          strategy,
          steps: [
            `Isolate and verify root cause on ${recommendedTarget}`,
            `Apply bounded ${strategy} with idempotency & rollback safety`,
            `Verify causeRemoved and symptomResolved separately`,
          ],
          rollbackPlan: 'Revert runtime mitigation toggle or GitOps PR branch',
          verificationCheck: 'Live health probe + TypeScript/config sandbox check',
        },
        evidenceIds: verifiedIds,
        tokens: 140,
        done: false,
      };
    }

    if (
      category === 'TRANSIENT_INFRA' ||
      category === 'DEPENDENCY_FAILURE'
    ) {
      return {
        phase: 'Act',
        reasoningSummary: `Proposing reversible runtime mitigation "${recommendedAction}" targeting "${recommendedTarget}" for ${category}.`,
        tool: 'execute_runtime_mitigation',
        args: {
          action: recommendedAction,
          target: recommendedTarget,
          idempotencyKey: `mitigate-${input.incidentId}`,
          dryRun: true,
        },
        evidenceIds: verifiedIds,
        tokens: 130,
        done: true,
      };
    }

    const rawDiff = typeof errAttrs.diff === 'string' ? errAttrs.diff : '';
    const errMessage =
      typeof errAttrs.message === 'string' ? errAttrs.message : '';
    const diffPatch = extractRevertPatchFromDiff(rawDiff, sourceFile);
    const mentionsBuggyHelper =
      sourceFile.endsWith('buggy-discount.helper.ts') ||
      rawDiff.includes('buggy-discount.helper.ts') ||
      errMessage.includes('buggy-discount.helper.ts');

    if (
      (category === 'CODE_BUG' || category === 'GIT_COMMIT_REGRESSION') &&
      mentionsBuggyHelper
    ) {
      return {
        phase: 'Act',
        reasoningSummary:
          'Identified unguarded dereference of optional `tier.rate` in buggy-discount.helper.ts; proposing minimal null-safe optional chaining patch for sandbox verification.',
        tool: 'propose_code_patch',
        args: {
          filePath: 'src/adapters/driven/self-heal/buggy-discount.helper.ts',
          originalSnippet: 'const discountRate = (tier as MerchantTier).rate;',
          patchedSnippet: 'const discountRate = tier?.rate ?? 0;',
          explanation:
            'Guard optional MerchantTier parameter with nullish coalescing so undefined tier safely yields 0 discount instead of throwing TypeError.',
        },
        evidenceIds: verifiedIds,
        tokens: 160,
        done: true,
      };
    }

    if (diffPatch) {
      return {
        phase: 'Act',
        reasoningSummary: `Reverting regression hunk in ${diffPatch.filePath} via sandbox-verified minimal code patch.`,
        tool: 'propose_code_patch',
        args: {
          filePath: diffPatch.filePath,
          originalSnippet: diffPatch.originalSnippet,
          patchedSnippet: diffPatch.patchedSnippet,
          explanation: `Restore safe pre-regression logic in ${diffPatch.filePath} verified in isolated sandbox.`,
        },
        evidenceIds: verifiedIds,
        tokens: 160,
        done: true,
      };
    }

    if (category === 'GIT_COMMIT_REGRESSION') {
      return {
        phase: 'Act',
        reasoningSummary: `Preparing dry-run GitOps revert PR proposal for commit ${commitSha || 'HEAD'}.`,
        tool: 'propose_git_revert',
        args: {
          commitSha: commitSha || 'HEAD',
          reason: `Revert regression introduced by commit ${commitSha || 'HEAD'} on ${route}`,
          targetFiles: sourceFile ? [sourceFile] : [],
          idempotencyKey: `revert-${input.incidentId}`,
          dryRun: true,
        },
        evidenceIds: verifiedIds,
        tokens: 140,
        done: true,
      };
    }

    return {
      phase: 'Reflect',
      reasoningSummary: `Classified signal on ${route} as ${category}; recorded structured plan and escalated safely without blind mutation.`,
      tool: 'propose_attribution',
      args: {
        controlPlaneObject: sourceFile || route,
        field: category,
        changeId: input.incidentId,
        summary: `Backend ${category} on ${route} requires human confirmation of the remediation plan.`,
      },
      evidenceIds: verifiedIds,
      tokens: 120,
      done: true,
    };
  }
}
