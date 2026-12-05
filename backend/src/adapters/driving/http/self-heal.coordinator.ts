import { Inject, Injectable, Optional } from '@nestjs/common';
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
  approveAndPushGitCommit,
  handleBackendError,
  rejectGitCommit,
  stageGitCommitForApproval,
  type SelfHealCaseView,
} from '../../../domain/use-cases/self-heal.js';
import { buildReasoningAdapter } from '../../../reasoning.module.js';
import { CriticalAlertDispatcher } from './critical-alert-dispatcher.service.js';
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
    @Optional() private readonly alerts?: CriticalAlertDispatcher,
  ) {}

  private dispatchCaseEmailAlerts(c: SelfHealCaseView): void {
    if (!this.alerts) return;
    const stream = `self-heal/${c.caseId}`;
    const basePayload = {
      caseId: c.caseId,
      linkedIncidentId: c.linkedIncidentId,
      status: c.status,
      category: c.category,
      severity: c.severity,
      autonomy: c.autonomy,
      route: c.error.route,
      summary: c.error.message.slice(0, 260),
      ...(c.patchProposal?.filePath ? { filePath: c.patchProposal.filePath } : {}),
    };

    if (c.promptInjectionsFlagged > 0) {
      this.alerts.notifyEvent({
        stream,
        type: 'self_heal.prompt_injection_blocked',
        payload: {
          ...basePayload,
          promptInjectionsFlagged: c.promptInjectionsFlagged,
        },
      });
    }

    if (c.status === 'COMMIT_AWAITING_APPROVAL') {
      this.alerts.notifyEvent({
        stream,
        type: 'self_heal.commit_staged',
        payload: basePayload,
      });
      return;
    }

    if (c.status === 'PATCH_VERIFIED_AWAITING_APPROVAL') {
      this.alerts.notifyEvent({
        stream,
        type: 'self_heal.patch_awaiting_approval',
        payload: basePayload,
      });
      return;
    }

    if (c.status === 'AWAITING_APPROVAL') {
      this.alerts.notifyEvent({
        stream,
        type: 'self_heal.awaiting_approval',
        payload: basePayload,
      });
      return;
    }

    if (c.status === 'ESCALATED') {
      this.alerts.notifyEvent({
        stream,
        type: 'self_heal.escalated',
        payload: basePayload,
      });
      return;
    }

    if (c.appliedSourcePatch?.autoRolledBack) {
      this.alerts.notifyEvent({
        stream,
        type: 'self_heal.auto_rolled_back',
        payload: {
          ...basePayload,
          detail: c.appliedSourcePatch.postVerifyDetail,
        },
      });
      return;
    }

    if (c.appliedSourcePatch?.appliedToLiveSource) {
      this.alerts.notifyEvent({
        stream,
        type: 'self_heal.source_patched',
        payload: {
          ...basePayload,
          beforeHash: c.appliedSourcePatch.beforeHash,
          afterHash: c.appliedSourcePatch.afterHash,
        },
      });
      return;
    }

    if (c.status === 'RESOLVED_AUTO') {
      this.alerts.notifyEvent({
        stream,
        type: 'self_heal.resolved_auto',
        payload: basePayload,
      });
    }
  }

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
    if (!res.deduplicated) {
      this.dispatchCaseEmailAlerts(res.case);
    }
    return { case: res.case, deduplicated: res.deduplicated };
  }

  async stageCommit(input: {
    error: CapturedBackendError;
    autonomy?: AutonomyLevel;
  }): Promise<{ case: SelfHealCaseView }> {
    const staged = await stageGitCommitForApproval(
      {
        store: this.store,
        clock: this.clock,
        sourceInspector: this.sourceInspector,
        runtimeMitigator: this.runtimeMitigator,
      },
      {
        error: input.error,
        autonomy: input.autonomy ?? 'L3',
        onProgress: (event) => this.bus.publish(event),
      },
    );
    this.dispatchCaseEmailAlerts(staged.case);
    return staged;
  }

  async approveCommit(input: {
    caseId: string;
    actor: string;
    role: string;
    reason: string;
    adapterOverride?: 'llm' | 'rules' | 'fault';
    budgetLimits?: Partial<AgentBudgetLimits>;
  }): Promise<{
    case: SelfHealCaseView;
    postPushErrorDetected: boolean;
    autoHealed: boolean;
  }> {
    const reasoning = input.adapterOverride
      ? buildReasoningAdapter(input.adapterOverride)
      : this.reasoning;
    const out = await approveAndPushGitCommit(
      {
        store: this.store,
        clock: this.clock,
        reasoning,
        sourceInspector: this.sourceInspector,
        runtimeMitigator: this.runtimeMitigator,
        patchSandbox: this.patchSandbox,
      },
      {
        caseId: input.caseId,
        actor: input.actor,
        role: input.role,
        reason: input.reason,
        budgetLimits: input.budgetLimits,
        onProgress: (event) => this.bus.publish(event),
      },
    );
    if (out.postPushErrorDetected && this.alerts) {
      this.alerts.notifyEvent({
        stream: `self-heal/${out.case.caseId}`,
        type: 'self_heal.post_push_error_auto_healed',
        payload: {
          caseId: out.case.caseId,
          linkedIncidentId: out.case.linkedIncidentId,
          actor: input.actor,
          status: out.case.status,
          autoHealed: out.autoHealed,
          postPushError:
            out.case.commitGate?.postPushErrorSummary ?? 'Post-push error detected',
        },
      });
    } else if (out.case.status !== 'COMMIT_APPROVED_HEALTHY') {
      this.dispatchCaseEmailAlerts(out.case);
    }
    return out;
  }

  async rejectCommit(input: {
    caseId: string;
    actor: string;
    role: string;
    reason: string;
  }): Promise<{ case: SelfHealCaseView }> {
    const updated = await rejectGitCommit(
      { store: this.store, clock: this.clock },
      input,
    );
    this.bus.publish({
      caseId: updated.caseId,
      linkedIncidentId: updated.linkedIncidentId,
      stage: 'COMPLETE',
      timestamp: this.clock.now().toISOString(),
      title: `Commit Rejected`,
      detail: updated.verification?.detail ?? 'Rejected before push',
      status: updated.status,
      case: updated,
    });
    return { case: updated };
  }
}
