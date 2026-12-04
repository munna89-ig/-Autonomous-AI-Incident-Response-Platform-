import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type {
  BurnTier,
  ExclusionKey,
  HistoryAssumption,
  SloPolicy,
} from '../domain/slo/policy.js';

function document(path: string) {
  const value = parse(readFileSync(path, 'utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a configuration mapping in ' + path);
  return value;
}

// Read on use. Operators can atomically replace mounted YAML files on either replica.
export function adapterConfig() {
  const v = document(
    process.env.ADAPTER_CONFIG_PATH ?? 'config/adapters.config.yaml',
  );
  const telemetry = process.env.TELEMETRY_ADAPTER ?? v.telemetry;
  const changes = process.env.CHANGE_EVENTS_ADAPTER ?? v.changeEvents;
  if (
    !['fixture', 'live'].includes(telemetry) ||
    !['fixture', 'git'].includes(changes) ||
    v.persistence !== 'typeorm' ||
    v.notifications !== 'in-app'
  )
    throw new Error(
      'Expected fixture or live telemetry, fixture or git change events, TypeORM and in-app notifications',
    );
  const fixtureDirectory = process.env.FIXTURE_DIRECTORY ?? v.fixtureDirectory;
  if (typeof fixtureDirectory !== 'string' || !fixtureDirectory.trim())
    throw new Error('Missing fixtureDirectory');
  const reasoning = process.env.REASONING_ADAPTER ?? v.reasoning ?? 'rules';
  if (!['rules', 'llm', 'fault'].includes(reasoning))
    throw new Error('Expected rules, llm or fault reasoning adapter');
  return {
    fixtureDirectory,
    telemetry: telemetry as 'fixture' | 'live',
    persistence: v.persistence,
    notifications: v.notifications,
    reasoning: reasoning as 'rules' | 'llm' | 'fault',
    changeEvents: (process.env.CHANGE_EVENTS_ADAPTER ?? v.changeEvents) as
      'fixture' | 'git',
    remediation: v.remediation,
  };
}

export function agentConfig() {
  const v = document(
    process.env.ADAPTER_CONFIG_PATH ?? 'config/adapters.config.yaml',
  );
  const a = v.agent ?? {};
  const b = a.budget ?? {};
  const num = (x: unknown, d: number) =>
    typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : d;
  return {
    reasoning: adapterConfig().reasoning,
    faultFixture:
      process.env.AGENT_FAULT_FIXTURE ??
      (typeof a.faultFixture === 'string'
        ? a.faultFixture
        : 'fixtures/agentic/llm-faults.json'),
    llmModel:
      process.env.GEMINI_MODEL ??
      (typeof a.llmModel === 'string' ? a.llmModel : 'gemini-2.5-flash'),
    llmApiKey: process.env.GEMINI_API_KEY?.trim() || undefined,
    llmTimeoutMs: num(a.llmTimeoutMs, 4000),
    llmBreakerFailures: num(a.llmBreakerFailures, 2),
    llmBreakerCooldownMs: num(a.llmBreakerCooldownMs, 30_000),
    llmMaxConcurrent: num(a.llmMaxConcurrent, 2),
    llmRetryBudget:
      typeof a.llmRetryBudget === 'number' && a.llmRetryBudget >= 0
        ? a.llmRetryBudget
        : 1,
    budget: {
      maxSteps: num(b.maxSteps, 10),
      maxToolCalls: num(b.maxToolCalls, 8),
      maxTokens: num(b.maxTokens, 12_000),
      maxWallClockMs: num(b.maxWallClockMs, 30_000),
      maxActionsPerHour: num(b.maxActionsPerHour, 5),
      maxRepeatedPlans: num(b.maxRepeatedPlans, 3),
    },
  };
}

const ENDPOINT_ENV: Record<string, string> = {
  prometheus: 'PROMETHEUS_URL',
  collectorExport: 'COLLECTOR_EXPORT_URL',
  collectorHealth: 'COLLECTOR_HEALTH_URL',
  loki: 'LOKI_URL',
  tempo: 'TEMPO_URL',
};

export function liveTelemetryConfig() {
  const v = document(
    process.env.ADAPTER_CONFIG_PATH ?? 'config/adapters.config.yaml',
  );
  const endpoints: Record<string, string> = {};
  for (const [key, env] of Object.entries(ENDPOINT_ENV)) {
    const url = process.env[env] ?? v.endpoints?.[key];
    if (typeof url !== 'string' || !URL.canParse(url))
      throw new Error(`Invalid telemetry endpoint ${key}`);
    endpoints[key] = url;
  }
  const q = v.liveQuery ?? {};
  const num = (x: unknown, d: number) =>
    typeof x === 'number' && x > 0 ? x : d;
  const probeInterval = Number(process.env.TELEMETRY_PROBE_INTERVAL_MS);
  return {
    endpoints,
    publicLinks: {
      prometheus:
        process.env.PROMETHEUS_PUBLIC_URL ??
        v.publicLinks?.prometheus ??
        endpoints.prometheus,
      loki:
        process.env.LOKI_PUBLIC_URL ?? v.publicLinks?.loki ?? endpoints.loki,
      tempo:
        process.env.TEMPO_PUBLIC_URL ?? v.publicLinks?.tempo ?? endpoints.tempo,
    } as { prometheus: string; loki: string; tempo: string },
    http: {
      maxConcurrent: num(q.maxConcurrent, 4),
      minIntervalMs: num(q.minIntervalMs, 100),
      timeoutMs: num(q.timeoutMs, 3000),
      maxBytes: num(q.maxBytes, 5 * 1024 * 1024),
      breakerFailures: num(q.breakerFailures, 3),
      breakerCooldownMs: num(q.breakerCooldownMs, 15000),
      maxQueue: num(q.maxQueue, 32),
    },
    probe: {
      intervalMs:
        probeInterval > 0 ? probeInterval : num(v.probe?.intervalMs, 15000),
      failuresToOpen: num(v.probe?.failuresToOpen, 2),
    },
  };
}

export function sloConfig() {
  const v = document(process.env.SLO_CONFIG_PATH ?? 'config/slo.config.yaml');
  if (
    !Number.isInteger(v.windowDays) ||
    v.windowDays < 1 ||
    typeof v.measurementPoint !== 'string' ||
    !v.services ||
    typeof v.services !== 'object' ||
    Array.isArray(v.services) ||
    !Object.values(v.services).every(
      (n) => typeof n === 'number' && n > 0 && n <= 1,
    ) ||
    !v.exclusions ||
    !['activeCanary', 'localRateLimit', 'retries'].every(
      (k) => typeof v.exclusions[k] === 'boolean',
    ) ||
    !Array.isArray(v.tiers) ||
    !v.tiers.length ||
    !v.tiers.every(
      (t: Record<string, number>) =>
        t &&
        t.longMinutes >= t.shortMinutes &&
        t.shortMinutes > 0 &&
        t.threshold > 0,
    )
  )
    throw new Error('Invalid SLO configuration');
  const history = v.history ?? 'assume-clean';
  const latency = v.latency ?? {};
  const counters = v.counters ?? {};
  const positive = (n: unknown) => typeof n === 'number' && n > 0;
  if (
    !['assume-clean', 'observed-only'].includes(history) ||
    !(
      v.lowTrafficMinRequests === undefined ||
      Number.isInteger(v.lowTrafficMinRequests)
    ) ||
    !(latency.thresholdMs === undefined || positive(latency.thresholdMs)) ||
    !(
      latency.objective === undefined ||
      (positive(latency.objective) && latency.objective < 1)
    ) ||
    !(
      counters.intervalSeconds === undefined ||
      positive(counters.intervalSeconds)
    ) ||
    !(
      counters.gapToleranceIntervals === undefined ||
      Number.isInteger(counters.gapToleranceIntervals)
    ) ||
    !(v.segmentField === undefined || typeof v.segmentField === 'string')
  )
    throw new Error('Invalid SLO configuration');
  return {
    services: v.services as Record<string, number>,
    windowDays: v.windowDays as number,
    measurementPoint: v.measurementPoint as string,
    exclusions: v.exclusions as Record<ExclusionKey, boolean>,
    tiers: v.tiers as BurnTier[],
    history: history as HistoryAssumption,
    lowTrafficMinRequests: (v.lowTrafficMinRequests ?? 50) as number,
    latency: {
      thresholdMs: (latency.thresholdMs ?? 300) as number,
      objective: (latency.objective ?? 0.99) as number,
    },
    segmentField: (v.segmentField ?? 'merchant') as string,
    counters: {
      intervalSeconds: (counters.intervalSeconds ?? 60) as number,
      gapToleranceIntervals: (counters.gapToleranceIntervals ?? 2) as number,
    },
  };
}

/**
 * Builds the evaluation policy for one service. The objective is resolved by the
 * caller (database override > YAML > seeded default) so a config change applies to
 * stored data on the next evaluation without re-ingesting.
 */
export function sloPolicy(
  service: string,
  objective: number,
  userVisible: boolean,
): SloPolicy {
  const { services: _services, ...policy } = sloConfig();
  return { ...policy, service, objective, userVisible };
}

export function recoveryConfig() {
  const v = document(
    process.env.RECOVERY_CONFIG_PATH ?? 'config/recovery-ladder.yaml',
  );
  const ladder = [
    'retry',
    'refresh',
    'circuit-break',
    'fall-back',
    'roll-back',
    'quarantine',
    'escalate',
  ];
  const levels: unknown = v.levels;
  if (
    !Array.isArray(levels) ||
    levels.at(-1) !== 'escalate' ||
    !levels.every((l) => typeof l === 'string' && ladder.includes(l)) ||
    levels.some(
      (l: string, i) =>
        i > 0 && ladder.indexOf(l) < ladder.indexOf(levels[i - 1] as string),
    ) ||
    typeof v.emergencyCommitPattern !== 'string' ||
    typeof v.humanRecencyMinutes !== 'number' ||
    !['low', 'medium', 'high'].includes(v.maxAutoBlastRadius) ||
    !['L0', 'L1', 'L2', 'L3'].includes(v.defaultAutonomy)
  )
    throw new Error('Invalid recovery ladder');
  const ver: Record<string, unknown> =
    v.verification && typeof v.verification === 'object' ? v.verification : {};
  const n = (key: string, fallback: number) =>
    typeof ver[key] === 'number' && (ver[key] as number) > 0
      ? (ver[key] as number)
      : fallback;
  return {
    verification: {
      holdMinutes: n('holdMinutes', 5),
      retryStormAmplification: n('retryStormAmplification', 1.5),
      outageErrorRate: n('outageErrorRate', 0.95),
    },
    levels: levels as string[],
    defaultAutonomy: v.defaultAutonomy as 'L0' | 'L1' | 'L2' | 'L3',
    safety: {
      humanRecencyMinutes: v.humanRecencyMinutes as number,
      emergencyPattern: new RegExp(v.emergencyCommitPattern),
      changeRecordPattern: new RegExp(
        typeof v.changeRecordPattern === 'string'
          ? v.changeRecordPattern
          : String.raw`\b(?:CHG|CR)-\d+\b`,
      ),
      maxAutoBlastRadius: v.maxAutoBlastRadius as 'low' | 'medium' | 'high',
      contentionWindowMinutes:
        typeof v.contentionWindowMinutes === 'number'
          ? v.contentionWindowMinutes
          : 10,
    },
  };
}

export function gitChangesConfig() {
  const v = document(
    process.env.ADAPTER_CONFIG_PATH ?? 'config/adapters.config.yaml',
  );
  const repo = process.env.CHANGE_GIT_REPO ?? v.gitChanges?.repo;
  const paths: unknown = v.gitChanges?.paths;
  if (
    typeof repo !== 'string' ||
    !repo.trim() ||
    !Array.isArray(paths) ||
    !paths.every((p) => typeof p === 'string' && p && !p.startsWith('-'))
  )
    throw new Error('Expected gitChanges.repo and gitChanges.paths');
  return { repo, paths: paths as string[] };
}

export function attributionConfig() {
  const v = document(
    process.env.ATTRIBUTION_CONFIG_PATH ?? 'config/attribution.config.yaml',
  );
  const n = (x: unknown, name: string) => {
    if (typeof x !== 'number' || !Number.isFinite(x) || x < 0)
      throw new Error(`Expected a non-negative number for ${name}`);
    return x;
  };
  const journeys: Record<string, string> = {};
  for (const [route, journey] of Object.entries(v.journeys ?? {}))
    if (typeof journey === 'string') journeys[route] = journey;
  const share = n(v.minExplainedShare, 'minExplainedShare');
  if (share > 1) throw new Error('minExplainedShare must be at most 1');
  return {
    lookbackHours: n(v.lookbackHours, 'lookbackHours'),
    effectiveGraceSeconds: n(v.effectiveGraceSeconds, 'effectiveGraceSeconds'),
    minExplainedShare: share,
    sev1Burn: n(v.severity?.sev1Burn, 'severity.sev1Burn'),
    sev2Burn: n(v.severity?.sev2Burn, 'severity.sev2Burn'),
    alertWindowSeconds: n(
      v.alertStorm?.windowSeconds,
      'alertStorm.windowSeconds',
    ),
    journeys,
  };
}

/** Phase 7: agent budget, limits and injection patterns. */
export function agentConfig() {
  const v = document(
    process.env.AGENT_CONFIG_PATH ?? 'config/agent.config.yaml',
  );
  const nums = [
    'maxSteps',
    'maxToolCalls',
    'maxTokens',
    'maxWallMs',
    'maxWritesPerHour',
    'repeatLimit',
    'maxRejections',
  ] as const;
  for (const k of nums)
    if (typeof v[k] !== 'number' || !(v[k] > 0))
      throw new Error(`agent config: ${k} must be a positive number`);
  if (
    !Array.isArray(v.injectionPatterns) ||
    !v.injectionPatterns.every((p: unknown) => typeof p === 'string')
  )
    throw new Error(
      'agent config: injectionPatterns must be a list of strings',
    );
  return {
    maxSteps: v.maxSteps as number,
    maxToolCalls: v.maxToolCalls as number,
    maxTokens: v.maxTokens as number,
    maxWallMs: v.maxWallMs as number,
    maxWritesPerHour: v.maxWritesPerHour as number,
    repeatLimit: v.repeatLimit as number,
    maxRejections: v.maxRejections as number,
    injectionPatterns: (v.injectionPatterns as string[]).map(
      (p) => new RegExp(p, 'i'),
    ),
  };
}
