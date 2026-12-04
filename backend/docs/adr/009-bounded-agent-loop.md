# 009. Bounded agent loop with code-enforced guardrails

## Context

R12 asks for an agent that reasons over evidence. That agent must not be able to resolve incidents, invent evidence or act outside policy, even when a prompt injection or a faulty model tells it to. ADR 003 fixed the principle: limits are enforced outside the model.

## Decision

- **The loop proposes and never decides.** `runAgentLoop` runs Observe → Plan → Act (one allowlisted tool call) → Reflect. It returns a proposal, which a human confirms through the normal commands. Its only state effect is to escalate when the budget stops it.
- **Five layers check every turn:**
  - input: untrusted text is wrapped as data, and instruction-like text is flagged as evidence;
  - tool: allowlist, exact schema, least privilege, dry-run plus an idempotency key for writes;
  - output: strict JSON, cited IDs resolved through the evidence store, no probabilities;
  - policy: the safety chain overrides the model, and the model has no autonomy control;
  - budget: steps, calls, tokens, wall clock, rejections, writes per hour, repeated plans.

  Each rejection names its layer and guard, and the rejection is fed back to the next turn.
- **Trajectory.** Each step is an `agent.step` event: input digest, model, summary, tool, args, result, guardrail decisions, reflection, duration and tokens. Runs are idempotent per request key.
- **Kill switch.** It is an event in the `agent/control` stream, read at the top of every step, so it halts the agent within one step and is audited.
- **Strategy pattern behind the Reasoning port:**
  - `rules`, which is deterministic;
  - `llm`, which is Claude via the Anthropic SDK;
  - `fault`, which replays `fixtures/agentic/llm-faults.json`.

  Switching is a config value only. When the LLM fails, the loop falls back to `rules` and records the fallback.

## Consequences

- Scenarios Q and R are deterministic tests. The same incident can be re-run with another adapter by changing only `REASONING_ADAPTER`.
- The agent can never apply a change. `open_revert_pr` is a dry-run preview, and execution stays with the safety chain, the saga and a human.
- Budget limits live in `config/agent.config.yaml`. They are tuned so that Scenario R's five repeated plans hit the repeat limit before the rejection limit.
