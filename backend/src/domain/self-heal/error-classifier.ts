import type { Fields } from '../entities/audit-event.entity.js';
import type { Evidence } from '../entities/observation.entity.js';
import { fnv1a } from '../incident/incident.js';
import type {
  GitCommitSummary,
  RuntimeHealthSnapshot,
  RuntimeMitigationAction,
  SourceSnippet,
} from '../ports/driven/self-heal.port.js';

export type BackendErrorCategory =
  | 'TRANSIENT_INFRA'
  | 'DEPENDENCY_FAILURE'
  | 'CODE_BUG'
  | 'CONFIG_ERROR'
  | 'GIT_COMMIT_REGRESSION'
  | 'UNKNOWN';

export type SignalSourceType =
  | 'http-error'
  | 'ui-freeform'
  | 'git-commit'
  | 'webhook'
  | 'config-change'
  | 'metric-alert'
  | 'fault-lab';

export interface CapturedBackendError {
  occurredAt: string;
  sourceType?: SignalSourceType;
  externalSource?: string;
  method: string;
  route: string;
  statusCode: number;
  errorName: string;
  message: string;
  stack: string;
  rawPayload?: string;
  commitSha?: string;
  commitAuthor?: string;
  commitMessage?: string;
  diff?: string;
  changedFiles?: string[];
  sourceFile?: string;
  sourceLine?: number;
  requestId?: string;
  faultTag?: string;
  metadata?: Record<string, string | number | boolean>;
}

export interface NormalizedBackendError extends CapturedBackendError {
  sourceType: SignalSourceType;
  fingerprint: string;
  caseId: string;
  linkedIncidentId: string;
  service: string;
}

export interface ErrorClassification {
  category: BackendErrorCategory;
  severity: 'SEV-1' | 'SEV-2' | 'SEV-3';
  autoMitigable: boolean;
  recommendedAction:
    | RuntimeMitigationAction
    | 'propose_code_patch'
    | 'propose_git_revert'
    | 'escalate';
  recommendedTarget: string;
  rationale: string;
}

const SECRET_PATTERNS: readonly { pattern: RegExp; replacement: string }[] = [
  {
    pattern: /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
    replacement: 'Bearer [REDACTED]',
  },
  {
    pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    pattern: /\bGOCSPX-[0-9A-Za-z_-]{10,}\b/g,
    replacement: '[REDACTED_OAUTH_SECRET]',
  },
  {
    pattern: /\b1\/\/[0-9A-Za-z_-]{20,}\b/g,
    replacement: '[REDACTED_REFRESH_TOKEN]',
  },
  {
    pattern: /(postgres(?:ql)?:\/\/[^:\s/]+:)([^@\s]+)(@)/gi,
    replacement: '$1[REDACTED]$3',
  },
  {
    pattern:
      /((?:password|passwd|secret|api[_-]?key|token)\s*[:=]\s*["']?)([^\s"',;}{]+)/gi,
    replacement: '$1[REDACTED]',
  },
];

export function redactSecrets(input: string): string {
  let out = input;
  for (const { pattern, replacement } of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function parseTopAppFrame(
  stack: string,
): { filePath: string; line: number } | null {
  const lines = stack.split('\n');
  for (const raw of lines) {
    const clean = raw.replace(/\\/g, '/');
    if (clean.includes('node_modules') || clean.includes('node:internal')) {
      continue;
    }
    const srcMatch = /(?:^|[\s(])(?:.*\/)?(src\/[A-Za-z0-9_./-]+\.ts):(\d+)/.exec(
      clean,
    );
    if (srcMatch) {
      return { filePath: srcMatch[1], line: Number(srcMatch[2]) };
    }
    const distMatch =
      /(?:^|[\s(])(?:.*\/)?dist\/([A-Za-z0-9_./-]+)\.js:(\d+)/.exec(clean);
    if (distMatch) {
      const mapped = distMatch[1].startsWith('src/')
        ? `${distMatch[1]}.ts`
        : `src/${distMatch[1]}.ts`;
      return {
        filePath: mapped,
        line: Number(distMatch[2]),
      };
    }
    const cfgMatch =
      /(?:^|[\s(])(?:.*\/)?(config\/[A-Za-z0-9_./-]+\.(?:ya?ml|json))(?::(\d+))?/.exec(
        clean,
      );
    if (cfgMatch) {
      return {
        filePath: cfgMatch[1],
        line: cfgMatch[2] ? Number(cfgMatch[2]) : 1,
      };
    }
  }
  return null;
}

export function normalizeRoutePattern(route: string): string {
  return route
    .split('?')[0]
    .replace(
      /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      '/:uuid',
    )
    .replace(/\/(INC|SH|AGT|COR)-[A-Za-z0-9_-]+/g, '/:id')
    .replace(/\/\d+(?=\/|$)/g, '/:num');
}

export function normalizeBackendError(
  raw: CapturedBackendError,
): NormalizedBackendError {
  const safeMessage = redactSecrets(
    raw.message || raw.commitMessage || raw.rawPayload || 'Unhandled backend event',
  ).slice(0, 1200);
  const safeStack = redactSecrets(raw.stack || '').slice(0, 4000);
  const safeRawPayload = raw.rawPayload
    ? redactSecrets(raw.rawPayload).slice(0, 4000)
    : undefined;
  const safeDiff = raw.diff ? redactSecrets(raw.diff).slice(0, 4000) : undefined;
  const safeCommitMsg = raw.commitMessage
    ? redactSecrets(raw.commitMessage).slice(0, 600)
    : undefined;

  const parsedFrame =
    raw.sourceFile && raw.sourceLine
      ? { filePath: raw.sourceFile, line: raw.sourceLine }
      : parseTopAppFrame(
          `${safeStack}\n${safeRawPayload ?? ''}\n${safeDiff ?? ''}`,
        );

  const normalizedRoute = normalizeRoutePattern(raw.route || '/');
  const sourceType: SignalSourceType =
    raw.sourceType ??
    (raw.commitSha || raw.diff
      ? 'git-commit'
      : raw.faultTag
        ? 'fault-lab'
        : 'http-error');

  const firstMsgClause = safeMessage.replace(/\b\d+\b/g, '#').slice(0, 120);
  const fingerprintInput = [
    sourceType,
    raw.errorName || 'Error',
    normalizedRoute,
    parsedFrame?.filePath ?? raw.changedFiles?.[0] ?? 'no-frame',
    parsedFrame?.line ?? 0,
    raw.commitSha ?? '',
    raw.faultTag ?? '',
    firstMsgClause,
  ].join('|');
  const fingerprint = fnv1a(fingerprintInput);
  const caseId = `SH-${fingerprint.slice(0, 10)}`;
  const linkedIncidentId = `INC-${fingerprint.slice(0, 12)}`;

  const safeMeta: Record<string, string | number | boolean> = {};
  if (raw.metadata) {
    for (const [k, v] of Object.entries(raw.metadata)) {
      safeMeta[k] = typeof v === 'string' ? redactSecrets(v).slice(0, 300) : v;
    }
  }

  return {
    occurredAt: raw.occurredAt,
    sourceType,
    externalSource: raw.externalSource,
    method: raw.method || 'POST',
    route: normalizedRoute,
    statusCode: raw.statusCode >= 400 ? raw.statusCode : 500,
    errorName: raw.errorName || (sourceType === 'git-commit' ? 'CommitRegression' : 'Error'),
    message: safeMessage,
    stack: safeStack,
    rawPayload: safeRawPayload,
    commitSha: raw.commitSha,
    commitAuthor: raw.commitAuthor,
    commitMessage: safeCommitMsg,
    diff: safeDiff,
    changedFiles: raw.changedFiles,
    sourceFile: parsedFrame?.filePath ?? raw.changedFiles?.[0],
    sourceLine: parsedFrame?.line,
    requestId: raw.requestId,
    faultTag: raw.faultTag,
    metadata: safeMeta,
    fingerprint,
    caseId,
    linkedIncidentId,
    service: 'cha-bagan-ops-backend',
  };
}

export function classifyBackendError(
  err: NormalizedBackendError,
): ErrorClassification {
  const combined = [
    err.errorName,
    err.message,
    err.faultTag ?? '',
    err.commitMessage ?? '',
    err.rawPayload?.slice(0, 600) ?? '',
    err.diff?.slice(0, 600) ?? '',
  ]
    .join(' ')
    .toLowerCase();

  if (
    err.sourceType === 'git-commit' ||
    (err.commitSha && /revert|regression|broke|bad commit|deploy|push/i.test(combined))
  ) {
    return {
      category: 'GIT_COMMIT_REGRESSION',
      severity: 'SEV-2',
      autoMitigable: false,
      recommendedAction: 'propose_git_revert',
      recommendedTarget: err.commitSha ?? err.sourceFile ?? 'HEAD',
      rationale:
        'Detected regression linked to a Git commit or external push; agent should inspect commit diff, check affected files, and propose a verified patch or GitOps revert PR.',
    };
  }

  if (/stale[_ -]?cache|cache[_ -]?corrupt|redis|etag mismatch/.test(combined)) {
    return {
      category: 'TRANSIENT_INFRA',
      severity: 'SEV-2',
      autoMitigable: true,
      recommendedAction: 'flush_cache',
      recommendedTarget: err.faultTag ?? 'fixture-cache',
      rationale:
        'Detected stale or corrupted cache fault; reversible flush_cache resolves the symptom.',
    };
  }

  if (
    /econnrefused|econnreset|etimedout|too many clients|connection pool|pool_exhausted|db_pool|connection terminated|deadlock|stream version conflict|statement timeout/.test(
      combined,
    )
  ) {
    return {
      category: 'TRANSIENT_INFRA',
      severity: 'SEV-1',
      autoMitigable: true,
      recommendedAction: 'recycle_db_pool',
      recommendedTarget: 'postgres-pool',
      rationale:
        'Detected database/connection-pool exhaustion or timeout; reversible pool recycle + live health probe applies.',
    };
  }

  if (/rate.?limit|ddos|traffic spike|load shed|retry storm|429|overload/.test(combined)) {
    return {
      category: 'TRANSIENT_INFRA',
      severity: 'SEV-1',
      autoMitigable: true,
      recommendedAction: 'rate_limit_shed_load',
      recommendedTarget: err.route || 'api-edge',
      rationale:
        'Detected load amplification or overload burst; enabling bounded load shedding protects healthy traffic.',
    };
  }

  if (
    /upstream|gemini http|502|503|504|fetch failed|eai_again|circuit|dependency|timeout.*upstream|upstream_timeout/.test(
      combined,
    )
  ) {
    return {
      category: 'DEPENDENCY_FAILURE',
      severity: 'SEV-2',
      autoMitigable: true,
      recommendedAction: 'enable_degraded_fallback',
      recommendedTarget: err.faultTag ?? 'upstream-dependency',
      rationale:
        'Detected upstream/external dependency failure; tripping dependency circuit and enabling degraded fallback protects callers.',
    };
  }

  if (
    /enoent|eacces|yaml|missing env|database_url|invalid config|certificate|ca file|invalid port|slo\.config|recovery-ladder|adapters\.config/.test(
      combined,
    )
  ) {
    return {
      category: 'CONFIG_ERROR',
      severity: 'SEV-2',
      autoMitigable: false,
      recommendedAction: 'propose_code_patch',
      recommendedTarget: err.sourceFile ?? 'config/slo.config.yaml',
      rationale:
        'Detected configuration/policy error; agent should inspect config files and propose a sandbox-verified config patch or escalation.',
    };
  }

  if (
    /typeerror|referenceerror|rangeerror|syntaxerror|cannot read properties|is not a function|null_deref|column .* does not exist|null value in column|undefined|exception|crash|bug|nan\b/.test(
      combined,
    )
  ) {
    return {
      category: 'CODE_BUG',
      severity: 'SEV-2',
      autoMitigable: false,
      recommendedAction: 'propose_code_patch',
      recommendedTarget: err.sourceFile ?? err.route,
      rationale:
        'Detected application code defect; agent should search/inspect source code, generate a minimal diff, and verify compilation & tests in isolated sandbox.',
    };
  }

  return {
    category: 'UNKNOWN',
    severity: 'SEV-2',
    autoMitigable: false,
    recommendedAction: 'escalate',
    recommendedTarget: err.route,
    rationale:
      'Novel/unclassified signal; LLM agent will inspect codebase, configs, commits, and runtime health to diagnose root cause and construct a bounded remediation plan.',
  };
}

export function buildSelfHealEvidence(input: {
  error: NormalizedBackendError;
  classification: ErrorClassification;
  health?: RuntimeHealthSnapshot | null;
  snippet?: SourceSnippet | null;
  recentCommits?: readonly GitCommitSummary[] | null;
}): Evidence[] {
  const { error, classification, health, snippet, recentCommits } = input;
  const evidence: Evidence[] = [
    {
      id: `err-${error.fingerprint.slice(0, 8)}`,
      source: 'backend-error',
      timestamp: error.occurredAt,
      attributes: {
        kind: 'universal-signal',
        sourceType: error.sourceType,
        externalSource: error.externalSource ?? '',
        caseId: error.caseId,
        linkedIncidentId: error.linkedIncidentId,
        fingerprint: error.fingerprint,
        method: error.method,
        route: error.route,
        statusCode: error.statusCode,
        errorName: error.errorName,
        message: error.message,
        stack: error.stack.slice(0, 1400),
        rawPayload: (error.rawPayload ?? '').slice(0, 1400),
        commitSha: error.commitSha ?? '',
        commitAuthor: error.commitAuthor ?? '',
        commitMessage: error.commitMessage ?? '',
        diff: (error.diff ?? '').slice(0, 1400),
        changedFiles: error.changedFiles ?? [],
        sourceFile: error.sourceFile ?? '',
        sourceLine: error.sourceLine ?? 0,
        faultTag: error.faultTag ?? '',
        category: classification.category,
        recommendedAction: classification.recommendedAction,
        recommendedTarget: classification.recommendedTarget,
        ...error.metadata,
      } as Fields,
    },
  ];

  if (health) {
    evidence.push({
      id: `health-${error.fingerprint.slice(0, 8)}`,
      source: 'runtime-health',
      timestamp: error.occurredAt,
      attributes: {
        dbConnected: health.dbConnected,
        dbLatencyMs: health.dbLatencyMs ?? -1,
        memoryRssMb: health.memoryRssMb,
        heapUsedMb: health.heapUsedMb,
        uptimeSec: health.uptimeSec,
        activeFaults: health.activeFaults,
        activeMitigations: health.activeMitigations,
        degradedModes: health.degradedModes,
      } as Fields,
    });
  }

  if (snippet) {
    evidence.push({
      id: `src-${error.fingerprint.slice(0, 8)}`,
      source: 'source-context',
      timestamp: error.occurredAt,
      attributes: {
        filePath: snippet.path,
        startLine: snippet.startLine,
        endLine: snippet.endLine,
        highlightedLine: snippet.highlightedLine ?? 0,
        code: snippet.lines.join('\n').slice(0, 2400),
      } as Fields,
    });
  }

  if (recentCommits && recentCommits.length > 0) {
    evidence.push({
      id: `git-${error.fingerprint.slice(0, 8)}`,
      source: 'git-history',
      timestamp: error.occurredAt,
      attributes: {
        commits: recentCommits.slice(0, 5).map((c) => ({
          sha: c.sha,
          author: c.author,
          date: c.date,
          subject: c.subject,
          files: c.files.slice(0, 8),
        })),
      } as Fields,
    });
  }

  return evidence;
}
