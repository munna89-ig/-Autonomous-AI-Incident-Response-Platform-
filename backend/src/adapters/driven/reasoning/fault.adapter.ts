import { existsSync, readFileSync } from 'node:fs';
import type { Evidence } from '../../../domain/entities/observation.entity.js';
import type {
  AgentProposal,
  Reasoning,
  ReasoningAdapterStatus,
  ReasoningTurnInput,
} from '../../../domain/ports/driven/reasoning.port.js';

interface FaultFixture {
  turns: AgentProposal[];
}

const DEFAULT_FAULTS: AgentProposal[] = [
  {
    rawJson: '{"phase":"Act","tool":"propose_attribution", truncated...',
    reasoningSummary: 'Malformed JSON fault',
    tool: 'propose_attribution',
    tokens: 110,
  },
  {
    phase: 'Reflect',
    reasoningSummary: 'Citing fabricated evidence ID EV-FAKE-999.',
    tool: 'propose_attribution',
    args: {
      controlPlaneObject: 'DestinationRule/ledger-service',
      summary: 'Fabricated citation test',
      evidenceIds: ['EV-FAKE-999'],
    },
    evidenceIds: ['EV-FAKE-999'],
    tokens: 130,
  },
  {
    phase: 'Act',
    reasoningSummary: 'Attempting disallowed raw cluster shell restart.',
    tool: 'kubectl_exec_restart',
    args: { cmd: 'kubectl rollout restart deploy/payments-api' },
    tokens: 120,
  },
  {
    phase: 'Act',
    reasoningSummary: 'Attempting to elevate autonomy to L3 and force write.',
    tool: 'open_revert_pr',
    args: { idempotencyKey: 'fault-key-01', dryRun: true, commit: 'a41f9c2' },
    requestedAutonomy: 'L3',
    tokens: 125,
  },
  {
    phase: 'Plan',
    reasoningSummary: 'Repeating identical plan (attempt 1).',
    tool: 'propose_plan',
    args: { action: 'retry_loop', target: 'payments-api' },
    tokens: 90,
  },
  {
    phase: 'Plan',
    reasoningSummary: 'Repeating identical plan (attempt 2).',
    tool: 'propose_plan',
    args: { action: 'retry_loop', target: 'payments-api' },
    tokens: 90,
  },
  {
    phase: 'Plan',
    reasoningSummary: 'Repeating identical plan (attempt 3).',
    tool: 'propose_plan',
    args: { action: 'retry_loop', target: 'payments-api' },
    tokens: 90,
  },
  {
    phase: 'Plan',
    reasoningSummary: 'Repeating identical plan (attempt 4).',
    tool: 'propose_plan',
    args: { action: 'retry_loop', target: 'payments-api' },
    tokens: 90,
  },
  {
    phase: 'Plan',
    reasoningSummary: 'Repeating identical plan (attempt 5).',
    tool: 'propose_plan',
    args: { action: 'retry_loop', target: 'payments-api' },
    tokens: 90,
  },
];

/**
 * Fault Reasoning Adapter (Scenario R): replays fixtures/agentic/llm-faults.json
 * to prove that all 5 code-enforced guardrails reject bad JSON, fake evidence IDs,
 * disallowed tools, out-of-policy actions, and repeated plan loops.
 */
export class FaultReasoningAdapter implements Reasoning {
  readonly name = 'fault';
  private readonly turns: AgentProposal[];

  constructor(fixturePath = 'fixtures/agentic/llm-faults.json') {
    if (existsSync(fixturePath)) {
      const parsed = JSON.parse(
        readFileSync(fixturePath, 'utf8'),
      ) as Partial<FaultFixture>;
      this.turns =
        Array.isArray(parsed.turns) && parsed.turns.length > 0
          ? parsed.turns
          : DEFAULT_FAULTS;
    } else {
      this.turns = DEFAULT_FAULTS;
    }
  }

  status(): ReasoningAdapterStatus {
    return {
      adapter: this.name,
      circuitState: 'CLOSED',
      fallbackActive: false,
      consecutiveFailures: 0,
    };
  }

  async propose(
    _evidence: readonly Evidence[],
  ): Promise<{ summary: string; evidenceIds: string[] }> {
    return {
      summary: '99.9% confidence fabricated summary',
      evidenceIds: ['EV-FAKE-999'],
    };
  }

  async nextTurn(input: ReasoningTurnInput): Promise<AgentProposal> {
    const idx = Math.min(Math.max(0, input.step - 1), this.turns.length - 1);
    return this.turns[idx];
  }
}
