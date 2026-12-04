# 009. Bounded Agentic AI Loop, 5 Code-Enforced Guardrails & Gemini Circuit-Breaker Adapter

## Decision
Implement Phase 7 inside the pure hexagonal core (`src/domain/agent/{guardrails,loop,learn}.ts` and `src/domain/use-cases/agent.ts`) with zero imports of web frameworks, HTTP clients, or LLM SDKs.

1. **Bounded Loop & Allowlisted Tools**: The agent runs `Observe → Plan → Act → Reflect` strictly through 7 allowlisted tools (`query_metrics`, `query_logs`, `get_trace`, `list_changes`, `propose_attribution`, `propose_plan`, `open_revert_pr` dry-run). It never mutates incident state directly. Every step is persisted to `AuditStore` (`agent/<runId>`) with input digest, reasoning summary, tool, args, result, guardrail decisions, duration, and token count for full step-by-step replay.
2. **5 Code-Enforced Guardrail Layers (outside the LLM)**:
   - *Input*: treats logs, commits, PR text, and span attributes as untrusted data; detects and quarantines prompt injection as audit evidence (Scenario Q).
   - *Tool*: strict allowlist, argument schema validation, no shell/raw cluster writes, `dryRun: true` + `idempotencyKey` on writes.
   - *Output*: strict JSON schema parsing (ACL), verifies every cited evidence ID exists in store, forbids invented probabilities.
   - *Policy*: Safety Chain overrides the model; model can never raise autonomy level or act under Kill Switch / `L0`.
   - *Budget*: caps steps, tool calls, tokens, wall-clock time, actions/hour, and stops repeated identical plan loops (Scenario R).
3. **Config-Swappable Reasoning Port**: `src/reasoning.module.ts` resolves `TOKENS.reasoning` purely from `config/adapters.config.yaml` (`reasoning: rules | llm | fault`, overridden by `REASONING_ADAPTER`):
   - `llm`: Gemini REST adapter (`gemini-flash-lite-latest` via `GEMINI_API_KEY`) wrapped in **Circuit Breaker, Bulkhead, Retry Budget, and Timeout**, falling back cleanly to Deterministic Rules on outage/missing key without blocking other adapters.
   - `rules`: Deterministic zero-LLM rules adapter that also visibly reuses prior operator corrections.
   - `fault`: Replays `fixtures/agentic/llm-faults.json` (Scenario R).
4. **Human Checkpoints & Learning (R14)**:
   - Global **Kill Switch** (`POST /agent/kill-switch`) halts any running agent within 1 step and drops all open incidents to `L0`.
   - **Approval Timeout** (`POST /agent/approval-timeout/:incidentId`) escalates expired approvals and never auto-approves.
   - **Plan Edit** (`POST /agent/plan-edit/:incidentId`) updates a proposed step and requires fresh human approval.
   - **Learn**: persists calibration metrics (attribution precision, correct-abstention rate, evidence-path validity), Post-Incident Reviews (`GET /agent/learn/pir/:incidentId`), and operator corrections (`POST /agent/learn/corrections`) reused visibly in later runs.
