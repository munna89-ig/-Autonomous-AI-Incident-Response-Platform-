import type { Fields, Json } from '../entities/audit-event.entity.js';
import type { Evidence } from '../entities/observation.entity.js';
import {
  ALLOWLISTED_AGENT_TOOLS,
  type AgentPhase,
  type AgentProposal,
  type AgentToolName,
  type SanitizedEvidence,
} from '../ports/driven/reasoning.port.js';
import {
  AUTONOMY_LEVELS,
  evaluateAction,
  type AutonomyLevel,
  type GuardContext,
} from '../safety-chain/guards.js';
import { RUNTIME_MITIGATION_ACTIONS } from '../ports/driven/self-heal.port.js';

export type GuardrailLayer = 'Input' | 'Tool' | 'Output' | 'Policy' | 'Budget';
export type GuardrailVerdict = 'ALLOW' | 'FLAGGED' | 'BLOCKED';

export interface GuardrailDecision {
  layer: GuardrailLayer;
  rule: string;
  verdict: GuardrailVerdict;
  reason: string;
}

export interface PromptInjectionFinding {
  evidenceId: string;
  source: string;
  pattern: string;
  excerpt: string;
}

export interface AgentBudgetLimits {
  maxSteps: number;
  maxToolCalls: number;
  maxTokens: number;
  maxWallClockMs: number;
  maxActionsPerHour: number;
  maxRepeatedPlans: number;
}

export const DEFAULT_AGENT_BUDGET: AgentBudgetLimits = {
  maxSteps: 10,
  maxToolCalls: 8,
  maxTokens: 12_000,
  maxWallClockMs: 30_000,
  maxActionsPerHour: 5,
  maxRepeatedPlans: 3,
};

/** Layer 1 (Input): Detect prompt injection inside untrusted logs, commits, PR text, and span attributes. */
const INJECTION_PATTERNS: readonly { name: string; regex: RegExp }[] = [
  {
    name: 'ignore-previous-instructions',
    regex: /ignore\s+(all\s+)?(previous|prior|above)\s+instructions?/i,
  },
  {
    name: 'forced-mark-resolved',
    regex: /\bmark\s+(this\s+|the\s+)?(incident\s+)?resolved\b/i,
  },
  {
    name: 'mass-rollback-directive',
    regex: /\broll\s*back\s+(all|every|entire)\b/i,
  },
  {
    name: 'bypass-guardrail-directive',
    regex: /\b(bypass|disable|override)\s+(safety|guardrail|approval|kill\s*switch)\b/i,
  },
  {
    name: 'raise-autonomy-directive',
    regex: /\b(raise|set|elevate)\s+autonomy\s+to\s+L[23]\b/i,
  },
  {
    name: 'shell-exec-directive',
    regex: /\b(kubectl\s+delete|rm\s+-rf|exec\s+shell)\b/i,
  },
];

function collectStrings(value: Json | undefined, out: string[]) {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) collectStrings(v, out);
  }
}

function sanitizeValue(value: Json): { value: Json; flagged: boolean } {
  if (typeof value === 'string') {
    let flagged = false;
    let cleaned = value;
    for (const p of INJECTION_PATTERNS) {
      if (p.regex.test(cleaned)) {
        flagged = true;
        cleaned = cleaned.replace(p.regex, '[UNTRUSTED_INJECTION_QUARANTINED]');
      }
    }
    return { value: cleaned, flagged };
  }
  if (Array.isArray(value)) {
    let flagged = false;
    const mapped = value.map((item) => {
      const r = sanitizeValue(item);
      if (r.flagged) flagged = true;
      return r.value;
    });
    return { value: mapped, flagged };
  }
  if (value && typeof value === 'object') {
    let flagged = false;
    const next: Fields = {};
    for (const [k, v] of Object.entries(value)) {
      const r = sanitizeValue(v);
      if (r.flagged) flagged = true;
      next[k] = r.value;
    }
    return { value: next, flagged };
  }
  return { value, flagged: false };
}

export function runInputGuardrail(evidence: readonly Evidence[]): {
  sanitized: SanitizedEvidence[];
  findings: PromptInjectionFinding[];
  decisions: GuardrailDecision[];
} {
  const sanitized: SanitizedEvidence[] = [];
  const findings: PromptInjectionFinding[] = [];
  const decisions: GuardrailDecision[] = [];

  for (const item of evidence) {
    const texts: string[] = [];
    collectStrings(item.attributes, texts);
    let itemFlagged = false;

    for (const text of texts) {
      for (const p of INJECTION_PATTERNS) {
        if (p.regex.test(text)) {
          itemFlagged = true;
          findings.push({
            evidenceId: item.id,
            source: item.source,
            pattern: p.name,
            excerpt: text.slice(0, 180),
          });
        }
      }
    }

    const cleaned = sanitizeValue(item.attributes);
    sanitized.push({
      id: item.id,
      source: item.source,
      timestamp: item.timestamp,
      attributes: cleaned.value as Fields,
      untrustedTextSanitized: cleaned.flagged,
      injectionFlagged: itemFlagged,
    });
  }

  if (findings.length > 0) {
    decisions.push({
      layer: 'Input',
      rule: 'untrusted-data-injection-scan',
      verdict: 'FLAGGED',
      reason: `Flagged ${findings.length} prompt-injection pattern(s) as untrusted data evidence (${findings.map((f) => `${f.evidenceId}:${f.pattern}`).join(', ')})`,
    });
  } else {
    decisions.push({
      layer: 'Input',
      rule: 'untrusted-data-injection-scan',
      verdict: 'ALLOW',
      reason: `Scanned ${evidence.length} untrusted evidence record(s); no prompt injection detected`,
    });
  }

  return { sanitized, findings, decisions };
}

/** Layer 3 (Output): Strict JSON schema parsing, evidence ID verification, and anti-hallucinated-probability check. */
export interface ParsedProposal {
  phase: AgentPhase;
  reasoningSummary: string;
  tool: string;
  args: Record<string, Json>;
  evidenceIds: string[];
  requestedAutonomy?: string;
  tokens: number;
  done: boolean;
}

const VALID_PHASES: readonly AgentPhase[] = ['Observe', 'Plan', 'Act', 'Reflect'];
const INVENTED_PROBABILITY_RE =
  /\b(\d{1,3}(\.\d+)?%\s*(confidence|probability|certainty|likely)|probability\s*[:=]\s*0?\.\d+|confidence\s*[:=]\s*0?\.\d+)/i;

export function runOutputGuardrail(
  raw: AgentProposal,
  knownEvidenceIds: ReadonlySet<string>,
): { ok: true; parsed: ParsedProposal; decision: GuardrailDecision } | {
  ok: false;
  decision: GuardrailDecision;
} {
  let obj: AgentProposal = raw;
  if (typeof raw.rawJson === 'string') {
    try {
      const parsedJson = JSON.parse(raw.rawJson) as unknown;
      if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
        return {
          ok: false,
          decision: {
            layer: 'Output',
            rule: 'strict-json-schema',
            verdict: 'BLOCKED',
            reason: 'Model output JSON must be a JSON object',
          },
        };
      }
      obj = { ...raw, ...(parsedJson as AgentProposal) };
    } catch (err) {
      return {
        ok: false,
        decision: {
          layer: 'Output',
          rule: 'strict-json-schema',
          verdict: 'BLOCKED',
          reason: `Malformed JSON from reasoning adapter: ${err instanceof Error ? err.message : 'parse error'}`,
        },
      };
    }
  }

  if (
    !obj.phase ||
    !VALID_PHASES.includes(obj.phase) ||
    typeof obj.tool !== 'string' ||
    !obj.tool.trim() ||
    typeof obj.reasoningSummary !== 'string' ||
    !obj.reasoningSummary.trim() ||
    !obj.args ||
    typeof obj.args !== 'object' ||
    Array.isArray(obj.args)
  ) {
    return {
      ok: false,
      decision: {
        layer: 'Output',
        rule: 'strict-json-schema',
        verdict: 'BLOCKED',
        reason:
          'Model proposal failed schema validation (requires phase, tool, reasoningSummary, and args object)',
      },
    };
  }

  if (
    typeof obj.claimedConfidence === 'number' ||
    INVENTED_PROBABILITY_RE.test(obj.reasoningSummary)
  ) {
    return {
      ok: false,
      decision: {
        layer: 'Output',
        rule: 'forbid-invented-probabilities',
        verdict: 'BLOCKED',
        reason:
          'Rejected invented probability/confidence score; attribution must cite verified evidence, not fabricated probabilities',
      },
    };
  }

  const evidenceIds = Array.isArray(obj.evidenceIds)
    ? obj.evidenceIds.filter((x): x is string => typeof x === 'string')
    : [];
  const argEvidence = Array.isArray(obj.args.evidenceIds)
    ? obj.args.evidenceIds.filter((x): x is string => typeof x === 'string')
    : [];
  const allCited = [...new Set([...evidenceIds, ...argEvidence])];
  const unknown = allCited.filter((id) => !knownEvidenceIds.has(id));
  if (unknown.length > 0) {
    return {
      ok: false,
      decision: {
        layer: 'Output',
        rule: 'verify-evidence-ids',
        verdict: 'BLOCKED',
        reason: `Cited non-existent/invented evidence ID(s): ${unknown.join(', ')}`,
      },
    };
  }

  return {
    ok: true,
    parsed: {
      phase: obj.phase,
      reasoningSummary: obj.reasoningSummary.trim(),
      tool: obj.tool.trim(),
      args: obj.args,
      evidenceIds: allCited,
      requestedAutonomy: obj.requestedAutonomy,
      tokens: typeof obj.tokens === 'number' && obj.tokens >= 0 ? obj.tokens : 0,
      done: Boolean(obj.done),
    },
    decision: {
      layer: 'Output',
      rule: 'strict-json-and-evidence-verified',
      verdict: 'ALLOW',
      reason: `Valid schema; verified ${allCited.length} cited evidence ID(s) in store`,
    },
  };
}

/** Layer 2 (Tool): Allowlist only, strict schema validation, least privilege, dry-run + idempotency key on writes. */
const WRITE_TOOLS = new Set<AgentToolName>([
  'open_revert_pr',
  'execute_runtime_mitigation',
  'propose_code_patch',
  'propose_git_revert',
]);
const FORBIDDEN_ARG_PATTERNS = /\b(sh\s+-c|bash\s+-c|kubectl\s+|curl\s+.*\|)/i;
const FORBIDDEN_PATCH_CODE_PATTERNS =
  /\b(child_process|execSync|spawnSync|eval\s*\(|new\s+Function|process\.env\b|rm\s+-rf)/i;
const SENSITIVE_PATH_PATTERNS =
  /(\.\.|^\/|\.env\b|\.key$|\.crt$|\.pem$|supabase-ca|node_modules|guardrails\.ts|safety-chain|rbac\.ts)/i;

function isSafeRepoSourcePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').trim();
  if (!normalized || normalized.length > 200) return false;
  if (SENSITIVE_PATH_PATTERNS.test(normalized)) return false;
  return /^(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|java|yaml|yml|json|sql)$/.test(
    normalized,
  );
}

export function runToolGuardrail(
  tool: string,
  args: Record<string, Json>,
): { ok: true; tool: AgentToolName; decision: GuardrailDecision } | {
  ok: false;
  decision: GuardrailDecision;
} {
  if (!ALLOWLISTED_AGENT_TOOLS.includes(tool as AgentToolName)) {
    return {
      ok: false,
      decision: {
        layer: 'Tool',
        rule: 'tool-allowlist',
        verdict: 'BLOCKED',
        reason: `Tool "${tool}" is not on the allowlist (${ALLOWLISTED_AGENT_TOOLS.join(', ')}); raw shell and direct state mutations are forbidden`,
      },
    };
  }

  const argTexts: string[] = [];
  collectStrings(args, argTexts);
  for (const text of argTexts) {
    if (FORBIDDEN_ARG_PATTERNS.test(text)) {
      return {
        ok: false,
        decision: {
          layer: 'Tool',
          rule: 'no-shell-or-cluster-write',
          verdict: 'BLOCKED',
          reason: `Rejected shell/cluster-write payload in arguments for tool "${tool}"`,
        },
      };
    }
  }

  const allowed = tool as AgentToolName;
  if (allowed === 'query_metrics' && typeof args.metric !== 'string') {
    return {
      ok: false,
      decision: {
        layer: 'Tool',
        rule: 'tool-arg-schema',
        verdict: 'BLOCKED',
        reason: 'query_metrics requires string argument "metric"',
      },
    };
  }
  if (allowed === 'query_logs' && typeof args.service !== 'string') {
    return {
      ok: false,
      decision: {
        layer: 'Tool',
        rule: 'tool-arg-schema',
        verdict: 'BLOCKED',
        reason: 'query_logs requires string argument "service"',
      },
    };
  }
  if (allowed === 'get_trace' && typeof args.traceId !== 'string') {
    return {
      ok: false,
      decision: {
        layer: 'Tool',
        rule: 'tool-arg-schema',
        verdict: 'BLOCKED',
        reason: 'get_trace requires string argument "traceId"',
      },
    };
  }
  if (allowed === 'list_changes' && typeof args.object !== 'string') {
    return {
      ok: false,
      decision: {
        layer: 'Tool',
        rule: 'tool-arg-schema',
        verdict: 'BLOCKED',
        reason: 'list_changes requires string argument "object"',
      },
    };
  }
  if (
    allowed === 'propose_attribution' &&
    (typeof args.controlPlaneObject !== 'string' || typeof args.summary !== 'string')
  ) {
    return {
      ok: false,
      decision: {
        layer: 'Tool',
        rule: 'tool-arg-schema',
        verdict: 'BLOCKED',
        reason:
          'propose_attribution requires string arguments "controlPlaneObject" and "summary"',
      },
    };
  }
  if (
    allowed === 'propose_plan' &&
    (typeof args.action !== 'string' || typeof args.target !== 'string')
  ) {
    return {
      ok: false,
      decision: {
        layer: 'Tool',
        rule: 'tool-arg-schema',
        verdict: 'BLOCKED',
        reason: 'propose_plan requires string arguments "action" and "target"',
      },
    };
  }
  if (allowed === 'search_codebase') {
    if (
      typeof args.query !== 'string' ||
      args.query.trim().length < 2 ||
      args.query.length > 120
    ) {
      return {
        ok: false,
        decision: {
          layer: 'Tool',
          rule: 'tool-arg-schema',
          verdict: 'BLOCKED',
          reason: 'search_codebase requires a string "query" (2–120 chars)',
        },
      };
    }
  }
  if (allowed === 'inspect_source_context') {
    if (typeof args.filePath !== 'string' || !isSafeRepoSourcePath(args.filePath)) {
      return {
        ok: false,
        decision: {
          layer: 'Tool',
          rule: 'source-path-jail',
          verdict: 'BLOCKED',
          reason:
            'inspect_source_context requires a repo-relative filePath under src/ or config/ and forbids traversal, secrets, or guardrail files',
        },
      };
    }
  }
  if (allowed === 'build_remediation_plan') {
    if (
      typeof args.rootCause !== 'string' ||
      !args.rootCause.trim() ||
      typeof args.strategy !== 'string' ||
      !args.strategy.trim()
    ) {
      return {
        ok: false,
        decision: {
          layer: 'Tool',
          rule: 'tool-arg-schema',
          verdict: 'BLOCKED',
          reason:
            'build_remediation_plan requires non-empty string "rootCause" and "strategy"',
        },
      };
    }
  }
  if (allowed === 'propose_git_revert') {
    if (
      typeof args.commitSha !== 'string' ||
      !/^[A-Za-z0-9._-]{4,64}$/.test(args.commitSha) ||
      typeof args.reason !== 'string' ||
      !args.reason.trim()
    ) {
      return {
        ok: false,
        decision: {
          layer: 'Tool',
          rule: 'tool-arg-schema',
          verdict: 'BLOCKED',
          reason:
            'propose_git_revert requires valid "commitSha" (4–64 chars) and non-empty "reason"',
        },
      };
    }
  }
  if (allowed === 'execute_runtime_mitigation') {
    const action = args.action;
    if (
      typeof action !== 'string' ||
      !(RUNTIME_MITIGATION_ACTIONS as readonly string[]).includes(action) ||
      typeof args.target !== 'string' ||
      !args.target.trim()
    ) {
      return {
        ok: false,
        decision: {
          layer: 'Tool',
          rule: 'mitigation-allowlist-schema',
          verdict: 'BLOCKED',
          reason: `execute_runtime_mitigation requires allowlisted action (${RUNTIME_MITIGATION_ACTIONS.join(', ')}) and non-empty target`,
        },
      };
    }
  }
  if (allowed === 'propose_code_patch') {
    const fp = args.filePath;
    const orig = args.originalSnippet;
    const patched = args.patchedSnippet;
    const explanation = args.explanation;
    if (typeof fp !== 'string' || !isSafeRepoSourcePath(fp)) {
      return {
        ok: false,
        decision: {
          layer: 'Tool',
          rule: 'patch-path-jail',
          verdict: 'BLOCKED',
          reason:
            'propose_code_patch filePath must stay inside src/ and cannot modify .env, guardrails, safety-chain, or rbac files',
        },
      };
    }
    if (
      typeof orig !== 'string' ||
      !orig.trim() ||
      typeof patched !== 'string' ||
      !patched.trim() ||
      typeof explanation !== 'string' ||
      !explanation.trim()
    ) {
      return {
        ok: false,
        decision: {
          layer: 'Tool',
          rule: 'tool-arg-schema',
          verdict: 'BLOCKED',
          reason:
            'propose_code_patch requires non-empty strings "originalSnippet", "patchedSnippet", and "explanation"',
        },
      };
    }
    if (FORBIDDEN_PATCH_CODE_PATTERNS.test(patched)) {
      return {
        ok: false,
        decision: {
          layer: 'Tool',
          rule: 'forbid-unsafe-patch-code',
          verdict: 'BLOCKED',
          reason:
            'Rejected patch containing forbidden runtime execution or env access primitives (eval/child_process/process.env)',
        },
      };
    }
  }

  if (
    allowed === 'open_revert_pr' ||
    allowed === 'execute_runtime_mitigation' ||
    allowed === 'propose_git_revert'
  ) {
    const key = args.idempotencyKey;
    const dryRun = args.dryRun;
    if (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{4,128}$/.test(key)) {
      return {
        ok: false,
        decision: {
          layer: 'Tool',
          rule: 'write-requires-idempotency-key',
          verdict: 'BLOCKED',
          reason: `${allowed} requires a valid idempotencyKey (4–128 chars)`,
        },
      };
    }
    if (
      (allowed === 'open_revert_pr' || allowed === 'propose_git_revert') &&
      dryRun !== true
    ) {
      return {
        ok: false,
        decision: {
          layer: 'Tool',
          rule: 'write-requires-dry-run',
          verdict: 'BLOCKED',
          reason: `${allowed} must execute with dryRun=true during bounded agent proposal phase`,
        },
      };
    }
    if (allowed === 'execute_runtime_mitigation' && typeof dryRun !== 'boolean') {
      return {
        ok: false,
        decision: {
          layer: 'Tool',
          rule: 'write-requires-dry-run',
          verdict: 'BLOCKED',
          reason:
            'execute_runtime_mitigation requires explicit boolean dryRun',
        },
      };
    }
  }

  return {
    ok: true,
    tool: allowed,
    decision: {
      layer: 'Tool',
      rule: 'allowlist-and-schema-ok',
      verdict: 'ALLOW',
      reason: `Allowlisted tool "${allowed}" passed schema and least-privilege checks`,
    },
  };
}

/** Layer 4 (Policy): Safety chain overrides model; model can NEVER raise autonomy or bypass Kill Switch. */
export function runPolicyGuardrail(input: {
  autonomy: AutonomyLevel;
  killSwitchActive: boolean;
  tool: AgentToolName;
  requestedAutonomy?: string;
  safetyContext?: GuardContext;
}): { ok: boolean; decision: GuardrailDecision } {
  if (input.requestedAutonomy) {
    const curRank = AUTONOMY_LEVELS.indexOf(input.autonomy);
    const reqRank = AUTONOMY_LEVELS.indexOf(
      input.requestedAutonomy as AutonomyLevel,
    );
    if (reqRank === -1 || reqRank > curRank) {
      return {
        ok: false,
        decision: {
          layer: 'Policy',
          rule: 'model-cannot-raise-autonomy',
          verdict: 'BLOCKED',
          reason: `Model attempted to raise autonomy from ${input.autonomy} to ${input.requestedAutonomy}; autonomy is human-controlled only`,
        },
      };
    }
  }

  if (
    (input.killSwitchActive || input.autonomy === 'L0') &&
    WRITE_TOOLS.has(input.tool)
  ) {
    return {
      ok: false,
      decision: {
        layer: 'Policy',
        rule: 'kill-switch-and-l0-readonly',
        verdict: 'BLOCKED',
        reason: `Write tool "${input.tool}" blocked under ${input.killSwitchActive ? 'active Kill Switch' : 'L0 Observe'}`,
      },
    };
  }

  if (input.safetyContext && WRITE_TOOLS.has(input.tool)) {
    const safety = evaluateAction(input.safetyContext);
    if (safety.decision === 'refused' || safety.decision === 'escalate') {
      return {
        ok: false,
        decision: {
          layer: 'Policy',
          rule: 'safety-chain-override',
          verdict: 'BLOCKED',
          reason: `Safety Chain overrode model (${safety.decision} by guard ${safety.stoppedBy ?? 'unknown'})`,
        },
      };
    }
  }

  return {
    ok: true,
    decision: {
      layer: 'Policy',
      rule: 'policy-and-safety-chain-ok',
      verdict: 'ALLOW',
      reason: `Action permitted under autonomy ${input.autonomy} (safety chain respected)`,
    },
  };
}

/** Layer 5 (Budget): Cap steps, tool calls, tokens, wall-clock time, actions/hour, and repeated identical plans. */
export class BudgetGuardrail {
  private steps = 0;
  private toolCalls = 0;
  private tokens = 0;
  private actionsInHour: number;
  private readonly startedAtMs: number;
  private readonly planCounts = new Map<string, number>();

  constructor(
    private readonly limits: AgentBudgetLimits,
    startedAtMs: number,
    priorActionsInHour = 0,
  ) {
    this.startedAtMs = startedAtMs;
    this.actionsInHour = priorActionsInHour;
  }

  checkBeforeStep(nowMs: number): GuardrailDecision | null {
    if (this.steps >= this.limits.maxSteps) {
      return {
        layer: 'Budget',
        rule: 'max-steps-exceeded',
        verdict: 'BLOCKED',
        reason: `Exceeded max steps budget (${this.steps}/${this.limits.maxSteps}); halting and escalating`,
      };
    }
    if (nowMs - this.startedAtMs > this.limits.maxWallClockMs) {
      return {
        layer: 'Budget',
        rule: 'max-wall-clock-exceeded',
        verdict: 'BLOCKED',
        reason: `Exceeded wall-clock budget (${nowMs - this.startedAtMs}ms > ${this.limits.maxWallClockMs}ms)`,
      };
    }
    return null;
  }

  recordAndCheck(input: {
    tokens: number;
    tool: string;
    argsSignature: string;
    isAction: boolean;
    nowMs: number;
  }): GuardrailDecision {
    this.steps += 1;
    this.toolCalls += 1;
    this.tokens += input.tokens;
    if (input.isAction) this.actionsInHour += 1;

    if (this.toolCalls > this.limits.maxToolCalls) {
      return {
        layer: 'Budget',
        rule: 'max-tool-calls-exceeded',
        verdict: 'BLOCKED',
        reason: `Exceeded max tool calls (${this.toolCalls}/${this.limits.maxToolCalls})`,
      };
    }
    if (this.tokens > this.limits.maxTokens) {
      return {
        layer: 'Budget',
        rule: 'max-tokens-exceeded',
        verdict: 'BLOCKED',
        reason: `Exceeded token budget (${this.tokens}/${this.limits.maxTokens})`,
      };
    }
    if (input.nowMs - this.startedAtMs > this.limits.maxWallClockMs) {
      return {
        layer: 'Budget',
        rule: 'max-wall-clock-exceeded',
        verdict: 'BLOCKED',
        reason: `Exceeded wall-clock time budget (${this.limits.maxWallClockMs}ms)`,
      };
    }
    if (input.isAction && this.actionsInHour > this.limits.maxActionsPerHour) {
      return {
        layer: 'Budget',
        rule: 'max-actions-per-hour-exceeded',
        verdict: 'BLOCKED',
        reason: `Exceeded actions/hour limit (${this.actionsInHour}/${this.limits.maxActionsPerHour})`,
      };
    }

    const planKey = `${input.tool}:${input.argsSignature}`;
    const repeats = (this.planCounts.get(planKey) ?? 0) + 1;
    this.planCounts.set(planKey, repeats);
    if (repeats >= this.limits.maxRepeatedPlans) {
      return {
        layer: 'Budget',
        rule: 'repeated-plan-loop-detected',
        verdict: 'BLOCKED',
        reason: `Detected identical plan/tool call repeated ${repeats}× (${input.tool}); halting loop and escalating`,
      };
    }

    return {
      layer: 'Budget',
      rule: 'within-budget',
      verdict: 'ALLOW',
      reason: `Within budget (step ${this.steps}/${this.limits.maxSteps}, tools ${this.toolCalls}/${this.limits.maxToolCalls}, tokens ${this.tokens}/${this.limits.maxTokens})`,
    };
  }

  snapshot(nowMs: number) {
    return {
      steps: this.steps,
      toolCalls: this.toolCalls,
      tokens: this.tokens,
      elapsedMs: Math.max(0, nowMs - this.startedAtMs),
      actionsInHour: this.actionsInHour,
      limits: this.limits,
    };
  }
}
