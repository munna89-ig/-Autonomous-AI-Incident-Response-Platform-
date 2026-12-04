import { Inject, Injectable } from '@nestjs/common';
import type { AgentBudgetLimits } from '../../../domain/agent/guardrails.js';
import type { AuditStore } from '../../../domain/ports/driven/audit-store.port.js';
import type { Clock } from '../../../domain/ports/driven/clock.port.js';
import type { Reasoning } from '../../../domain/ports/driven/reasoning.port.js';
import type {
  PatchSandboxPort,
  RuntimeMitigatorPort,
  SourceInspectorPort,
} from '../../../domain/ports/driven/self-heal.port.js';
import { TOKENS } from '../../../domain/ports/tokens.js';
import type { AutonomyLevel } from '../../../domain/safety-chain/guards.js';
import {
  classifyBackendError,
  normalizeBackendError,
  type CapturedBackendError,
} from '../../../domain/self-heal/error-classifier.js';
import {
  handleBackendError,
  type SelfHealCaseView,
} from '../../../domain/use-cases/self-heal.js';
import { buildReasoningAdapter } from '../../../reasoning.module.js';
import { SelfHealEventBus } from './self-heal-bus.service.js';

@Injectable()
export class SelfHealCoordinator {
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly recentFingerprints = new Map<string, number>();

  constructor(
    @Inject(TOKENS.auditStore) private readonly store: AuditStore,
    @Inject(TOKENS.clock) private readonly clock: Clock,
    @Inject(TOKENS.reasoning) private readonly reasoning: Reasoning,
    @Inject(TOKENS.sourceInspector)
    private readonly sourceInspector: SourceInspectorPort,
    @Inject(TOKENS.runtimeMitigator)
    private readonly runtimeMitigator: RuntimeMitigatorPort,
    @Inject(TOKENS.patchSandbox)
    private readonly patchSandbox: PatchSandboxPort,
    private readonly bus: SelfHealEventBus,
  ) {}

  preview(error: CapturedBackendError) {
    const normalized = normalizeBackendError(error);
    const classification = classifyBackendError(normalized);
    return {
      caseId: normalized.caseId,
      linkedIncidentId: normalized.linkedIncidentId,
      fingerprint: normalized.fingerprint,
      category: classification.category,
      severity: classification.severity,
      message: normalized.message,
    };
  }

  /**
   * Non-blocking capture used by GlobalBackendSelfHealFilter and async external webhooks
   * so HTTP callers get fast responses while every agent step streams live via SSE.
   */
  captureAsync(
    error: CapturedBackendError,
    autonomy: AutonomyLevel = 'L3',
    opts?: {
      adapterOverride?: 'llm' | 'rules' | 'fault';
      autoApplyVerifiedPatch?: boolean;
      forceRerun?: boolean;
      budgetLimits?: Partial<AgentBudgetLimits>;
    },
  ): ReturnType<SelfHealCoordinator['preview']> {
    const info = this.preview(error);
    const now = Date.now();

    if (this.inFlight.has(info.fingerprint)) {
      return info;
    }

    this.recentFingerprints.set(info.fingerprint, now);

    const task = this.reportAndHeal({
      error,
      autonomy,
      adapterOverride: opts?.adapterOverride,
      autoApplyVerifiedPatch: opts?.autoApplyVerifiedPatch,
      forceRerun: opts?.forceRerun ?? false,
      budgetLimits: opts?.budgetLimits,
    })
      .catch(() => undefined)
      .finally(() => {
        this.inFlight.delete(info.fingerprint);
      });

    this.inFlight.set(info.fingerprint, task);
    return info;
  }

  async waitForIdle(): Promise<void> {
    if (this.inFlight.size === 0) return;
    await Promise.allSettled(this.inFlight.values());
  }

  async reportAndHeal(input: {
    error: CapturedBackendError;
    autonomy?: AutonomyLevel;
    adapterOverride?: 'llm' | 'rules' | 'fault';
    autoApplyVerifiedPatch?: boolean;
    forceRerun?: boolean;
    budgetLimits?: Partial<AgentBudgetLimits>;
  }): Promise<{
    case: SelfHealCaseView;
    deduplicated: boolean;
  }> {
    const reasoning = input.adapterOverride
      ? buildReasoningAdapter(input.adapterOverride)
      : this.reasoning;
    const res = await handleBackendError(
      {
        store: this.store,
        clock: this.clock,
        reasoning,
        sourceInspector: this.sourceInspector,
        runtimeMitigator: this.runtimeMitigator,
        patchSandbox: this.patchSandbox,
      },
      {
        error: input.error,
        autonomy: input.autonomy ?? 'L3',
        autoApplyVerifiedPatch: input.autoApplyVerifiedPatch,
        forceRerun: input.forceRerun,
        budgetLimits: input.budgetLimits,
        onProgress: (event) => this.bus.publish(event),
      },
    );
    return { case: res.case, deduplicated: res.deduplicated };
  }
}
