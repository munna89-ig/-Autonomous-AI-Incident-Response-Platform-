import type { Fields } from '../entities/audit-event.entity.js';
import type {
  PlatformLogRecord,
  PlatformSpan,
} from '../ports/driven/observability.port.js';

export type AlertState = 'FIRING' | 'RESOLVED';

export interface PlatformAlert {
  id:
    | 'IndicatorPageBurnThreshold'
    | 'WorkerStallOrQueueAgeExceeded'
    | 'SelfHealingControllerRevertedPlatformAction';
  severity: 'page' | 'warning';
  state: AlertState;
  condition: string;
  window: string;
  recoveryCondition: string;
  evidence: string;
  lastTransitionAt: string;
  transitions: { state: AlertState; at: string; evidence: string }[];
}

export interface DeadMansSwitchStatus {
  name: 'WatchdogDeadMansSwitch';
  state: 'ALIVE' | 'FIRING';
  expectedIntervalMs: number;
  ageMs: number;
  lastHeartbeatAt: string;
  source: string;
}

export interface PlatformSloStatus {
  objectiveAvailability: number;
  objectiveP95Ms: number;
  requestsTotal: number;
  errorsTotal: number;
  availabilitySli: number;
  burnRate: number;
  budgetRemainingPct: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  status: 'HEALTHY' | 'DEGRADED' | 'BURNING';
  degradedReasons: string[];
}

export interface MetaSignalInput {
  nowMs: number;
  workerHeartbeatAgeMs: number | null;
  queueDepth: number;
  oldestQueueAgeMs: number;
  llmFallbackActive: boolean;
  telemetryDegraded: boolean;
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return Number(sorted[idx].toFixed(2));
}

export function evaluatePlatformSlo(input: {
  requestsTotal: number;
  errorsTotal: number;
  latenciesMs: readonly number[];
  llmFallbackActive: boolean;
  telemetryDegraded: boolean;
  workerStalled: boolean;
}): PlatformSloStatus {
  const objectiveAvailability = 0.999;
  const objectiveP95Ms = 500;
  const errorBudget = 1 - objectiveAvailability;
  const errorRate =
    input.requestsTotal > 0 ? input.errorsTotal / input.requestsTotal : 0;
  const availabilitySli = Number((1 - errorRate).toFixed(6));
  const burnRate = Number((errorRate / errorBudget).toFixed(2));
  const budgetRemainingPct = Number(
    Math.max(0, Math.min(100, 100 - (errorRate / errorBudget) * 10)).toFixed(2),
  );
  const p50Ms = percentile(input.latenciesMs, 50);
  const p95Ms = percentile(input.latenciesMs, 95);
  const p99Ms = percentile(input.latenciesMs, 99);

  const degradedReasons: string[] = [];
  if (input.llmFallbackActive) {
    degradedReasons.push('LLM adapter degraded: using deterministic rules fallback');
  }
  if (input.telemetryDegraded) {
    degradedReasons.push('Telemetry backend degraded: operating in read-only degraded mode');
  }
  if (input.workerStalled) {
    degradedReasons.push('Worker heartbeat stale or outbox queue stalled');
  }

  let status: PlatformSloStatus['status'] = 'HEALTHY';
  if (burnRate >= 14.4 || p95Ms > objectiveP95Ms * 2) {
    status = 'BURNING';
  } else if (degradedReasons.length > 0 || burnRate > 1 || p95Ms > objectiveP95Ms) {
    status = 'DEGRADED';
  }

  return {
    objectiveAvailability,
    objectiveP95Ms,
    requestsTotal: input.requestsTotal,
    errorsTotal: input.errorsTotal,
    availabilitySli,
    burnRate,
    budgetRemainingPct,
    p50Ms,
    p95Ms,
    p99Ms,
    status,
    degradedReasons,
  };
}

/** Pure in-core Meta-Observability aggregator (R13, Section 14B). */
export class MetaObservabilityCore {
  private readonly spans: PlatformSpan[] = [];
  private readonly logs: PlatformLogRecord[] = [];
  private readonly latenciesMs: number[] = [];

  private requestsTotal = 0;
  private errorsTotal = 0;
  private actionsSucceeded = 0;
  private actionsFailed = 0;
  private llmCallsTotal = 0;
  private llmFallbacksTotal = 0;
  private llmTokensTotal = 0;
  private readonly stageCounts: Record<string, number> = {};
  private readonly toolCounts: Record<string, number> = {};

  private deadManLastMs: number;
  private deadManSource = 'platform.startup';
  private readonly deadManExpectedMs = 15_000;

  private observedBurnRate = 0;
  private observedBurnDetail = 'No active page burn breach';
  private controllerRevertActive = false;
  private controllerRevertDetail = 'No self-healing controller conflict detected';

  private readonly alertState: Record<PlatformAlert['id'], PlatformAlert>;

  constructor(startedMs: number) {
    this.deadManLastMs = startedMs;
    const at = new Date(startedMs).toISOString();
    this.alertState = {
      IndicatorPageBurnThreshold: {
        id: 'IndicatorPageBurnThreshold',
        severity: 'page',
        state: 'RESOLVED',
        condition: 'user_visible_burn_rate >= 14.4x over 1h AND 5m windows',
        window: '1h / 5m',
        recoveryCondition: 'user_visible_burn_rate < 14.4x for 5m hold window',
        evidence: this.observedBurnDetail,
        lastTransitionAt: at,
        transitions: [{ state: 'RESOLVED', at, evidence: 'Initialized clean' }],
      },
      WorkerStallOrQueueAgeExceeded: {
        id: 'WorkerStallOrQueueAgeExceeded',
        severity: 'page',
        state: 'RESOLVED',
        condition:
          'worker_heartbeat_age_ms > 15000 OR outbox_oldest_pending_ms > 30000',
        window: '15s heartbeat / 30s queue',
        recoveryCondition:
          'worker_heartbeat_age_ms <= 15000 AND outbox_oldest_pending_ms <= 30000',
        evidence: 'Worker heartbeat and queue healthy',
        lastTransitionAt: at,
        transitions: [{ state: 'RESOLVED', at, evidence: 'Initialized clean' }],
      },
      SelfHealingControllerRevertedPlatformAction: {
        id: 'SelfHealingControllerRevertedPlatformAction',
        severity: 'page',
        state: 'RESOLVED',
        condition:
          'gitops_self_heal_reverts_platform_action == true (Argo CD / Flux contention)',
        window: '10m contention window',
        recoveryCondition:
          'ownership settled by human OR Git Revert PR synced cleanly',
        evidence: this.controllerRevertDetail,
        lastTransitionAt: at,
        transitions: [{ state: 'RESOLVED', at, evidence: 'Initialized clean' }],
      },
    };
  }

  recordSpan(span: PlatformSpan) {
    this.spans.push(span);
    if (this.spans.length > 200) this.spans.shift();

    if (span.kind === 'http') {
      this.requestsTotal += 1;
      if (span.status === 'ERROR') this.errorsTotal += 1;
      this.latenciesMs.push(span.durationMs);
      if (this.latenciesMs.length > 500) this.latenciesMs.shift();
    } else if (span.kind === 'stage') {
      this.stageCounts[span.name] = (this.stageCounts[span.name] ?? 0) + 1;
    } else if (span.kind === 'tool') {
      this.toolCounts[span.name] = (this.toolCounts[span.name] ?? 0) + 1;
    }
  }

  recordLog(log: PlatformLogRecord) {
    this.logs.push(log);
    if (this.logs.length > 200) this.logs.shift();
  }

  recordActionOutcome(ok: boolean) {
    if (ok) this.actionsSucceeded += 1;
    else this.actionsFailed += 1;
  }

  recordLlmCall(input: {
    durationMs: number;
    tokens: number;
    fallback: boolean;
    ok: boolean;
  }) {
    this.llmCallsTotal += 1;
    this.llmTokensTotal += Math.max(0, input.tokens);
    if (input.fallback) this.llmFallbacksTotal += 1;
  }

  recordObservedBurn(burnRate: number, detail: string) {
    this.observedBurnRate = burnRate;
    this.observedBurnDetail = detail;
  }

  recordControllerRevert(detail: string) {
    this.controllerRevertActive = true;
    this.controllerRevertDetail = detail;
  }

  clearControllerRevert(detail: string) {
    this.controllerRevertActive = false;
    this.controllerRevertDetail = detail;
  }

  touchDeadMansSwitch(nowMs: number, source: string) {
    this.deadManLastMs = nowMs;
    this.deadManSource = source;
  }

  private syncAlert(
    id: PlatformAlert['id'],
    firing: boolean,
    evidence: string,
    nowMs: number,
  ): PlatformAlert {
    const alert = this.alertState[id];
    const nextState: AlertState = firing ? 'FIRING' : 'RESOLVED';
    const at = new Date(nowMs).toISOString();
    alert.evidence = evidence;
    if (alert.state !== nextState) {
      alert.state = nextState;
      alert.lastTransitionAt = at;
      alert.transitions.push({ state: nextState, at, evidence });
      if (alert.transitions.length > 20) alert.transitions.shift();
    }
    return { ...alert, transitions: [...alert.transitions] };
  }

  evaluate(signal: MetaSignalInput): {
    platformSlo: PlatformSloStatus;
    deadMansSwitch: DeadMansSwitchStatus;
    alerts: PlatformAlert[];
    worker: {
      heartbeatAgeMs: number | null;
      queueDepth: number;
      oldestQueueAgeMs: number;
      stalled: boolean;
    };
    counters: {
      actionsSucceeded: number;
      actionsFailed: number;
      llmCallsTotal: number;
      llmFallbacksTotal: number;
      llmTokensTotal: number;
      stageCounts: Record<string, number>;
      toolCounts: Record<string, number>;
    };
    recentSpans: PlatformSpan[];
    recentLogs: PlatformLogRecord[];
  } {
    const deadManAgeMs = Math.max(0, signal.nowMs - this.deadManLastMs);
    const deadMansSwitch: DeadMansSwitchStatus = {
      name: 'WatchdogDeadMansSwitch',
      state: deadManAgeMs > this.deadManExpectedMs * 2 ? 'FIRING' : 'ALIVE',
      expectedIntervalMs: this.deadManExpectedMs,
      ageMs: deadManAgeMs,
      lastHeartbeatAt: new Date(this.deadManLastMs).toISOString(),
      source: this.deadManSource,
    };

    const workerStalled =
      (signal.workerHeartbeatAgeMs !== null &&
        signal.workerHeartbeatAgeMs > 15_000) ||
      signal.oldestQueueAgeMs > 30_000;

    const alerts: PlatformAlert[] = [
      this.syncAlert(
        'IndicatorPageBurnThreshold',
        this.observedBurnRate >= 14.4,
        `${this.observedBurnDetail} (burn=${this.observedBurnRate.toFixed(2)}x, threshold=14.4x)`,
        signal.nowMs,
      ),
      this.syncAlert(
        'WorkerStallOrQueueAgeExceeded',
        workerStalled,
        `workerHeartbeatAgeMs=${signal.workerHeartbeatAgeMs ?? 'none'}, queueDepth=${signal.queueDepth}, oldestQueueAgeMs=${signal.oldestQueueAgeMs}`,
        signal.nowMs,
      ),
      this.syncAlert(
        'SelfHealingControllerRevertedPlatformAction',
        this.controllerRevertActive,
        this.controllerRevertDetail,
        signal.nowMs,
      ),
    ];

    const platformSlo = evaluatePlatformSlo({
      requestsTotal: this.requestsTotal,
      errorsTotal: this.errorsTotal,
      latenciesMs: this.latenciesMs,
      llmFallbackActive: signal.llmFallbackActive,
      telemetryDegraded: signal.telemetryDegraded,
      workerStalled,
    });

    return {
      platformSlo,
      deadMansSwitch,
      alerts,
      worker: {
        heartbeatAgeMs: signal.workerHeartbeatAgeMs,
        queueDepth: signal.queueDepth,
        oldestQueueAgeMs: signal.oldestQueueAgeMs,
        stalled: workerStalled,
      },
      counters: {
        actionsSucceeded: this.actionsSucceeded,
        actionsFailed: this.actionsFailed,
        llmCallsTotal: this.llmCallsTotal,
        llmFallbacksTotal: this.llmFallbacksTotal,
        llmTokensTotal: this.llmTokensTotal,
        stageCounts: { ...this.stageCounts },
        toolCounts: { ...this.toolCounts },
      },
      recentSpans: this.spans.slice(-25),
      recentLogs: this.logs.slice(-25),
    };
  }

  toSnapshotFields(signal: MetaSignalInput): Fields {
    return JSON.parse(JSON.stringify(this.evaluate(signal))) as Fields;
  }

  formatPrometheus(signal: MetaSignalInput): string {
    const data = this.evaluate(signal);
    const lines: string[] = [
      '# HELP cha_bagan_platform_requests_total Total HTTP requests handled by CHA-BAGAN OPS AI',
      '# TYPE cha_bagan_platform_requests_total counter',
      `cha_bagan_platform_requests_total ${data.platformSlo.requestsTotal}`,
      '# HELP cha_bagan_platform_errors_total Total HTTP 5xx errors in CHA-BAGAN OPS AI',
      '# TYPE cha_bagan_platform_errors_total counter',
      `cha_bagan_platform_errors_total ${data.platformSlo.errorsTotal}`,
      '# HELP cha_bagan_platform_sli Availability SLI of CHA-BAGAN OPS AI',
      '# TYPE cha_bagan_platform_sli gauge',
      `cha_bagan_platform_sli ${data.platformSlo.availabilitySli}`,
      '# HELP cha_bagan_platform_latency_p95_ms Platform p95 latency in milliseconds',
      '# TYPE cha_bagan_platform_latency_p95_ms gauge',
      `cha_bagan_platform_latency_p95_ms ${data.platformSlo.p95Ms}`,
      '# HELP cha_bagan_platform_deadmans_switch_alive 1 when dead-mans switch heartbeat is alive, 0 when firing',
      '# TYPE cha_bagan_platform_deadmans_switch_alive gauge',
      `cha_bagan_platform_deadmans_switch_alive ${data.deadMansSwitch.state === 'ALIVE' ? 1 : 0}`,
      '# HELP cha_bagan_platform_worker_queue_depth Pending transactional outbox messages',
      '# TYPE cha_bagan_platform_worker_queue_depth gauge',
      `cha_bagan_platform_worker_queue_depth ${data.worker.queueDepth}`,
      '# HELP cha_bagan_platform_worker_heartbeat_age_ms Age of worker heartbeat in milliseconds',
      '# TYPE cha_bagan_platform_worker_heartbeat_age_ms gauge',
      `cha_bagan_platform_worker_heartbeat_age_ms ${data.worker.heartbeatAgeMs ?? -1}`,
      '# HELP cha_bagan_platform_llm_calls_total Total LLM adapter calls',
      '# TYPE cha_bagan_platform_llm_calls_total counter',
      `cha_bagan_platform_llm_calls_total ${data.counters.llmCallsTotal}`,
      '# HELP cha_bagan_platform_llm_fallbacks_total Total LLM fallbacks to rules',
      '# TYPE cha_bagan_platform_llm_fallbacks_total counter',
      `cha_bagan_platform_llm_fallbacks_total ${data.counters.llmFallbacksTotal}`,
      '# HELP cha_bagan_platform_actions_total Remediation actions by outcome',
      '# TYPE cha_bagan_platform_actions_total counter',
      `cha_bagan_platform_actions_total{outcome="success"} ${data.counters.actionsSucceeded}`,
      `cha_bagan_platform_actions_total{outcome="failure"} ${data.counters.actionsFailed}`,
      '# HELP cha_bagan_platform_alert_firing 1 when a mandatory 14B/R13 platform alert is firing',
      '# TYPE cha_bagan_platform_alert_firing gauge',
      ...data.alerts.map(
        (a) =>
          `cha_bagan_platform_alert_firing{alert="${a.id}",severity="${a.severity}"} ${a.state === 'FIRING' ? 1 : 0}`,
      ),
    ];
    return lines.join('\n') + '\n';
  }
}
