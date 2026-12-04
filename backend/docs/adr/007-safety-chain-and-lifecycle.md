# 007. Safety chain of responsibility and a strict incident lifecycle

## Context

Phase 5 must never act on a change a human just made, fight a GitOps controller, or skip lifecycle states. Approval and processing state must stay separate, and every refusal must name what stopped it.

## Decision

- **Lifecycle.** `domain/state-machine/lifecycle.ts` holds one transition table. It is typed, so an illegal transition fails to compile where both states are literals, and checked at runtime. Replaying an incident stream re-validates every transition. Human decisions (attribution, plan, closure) are recorded beside the status, not as statuses.

  Exits from the human-owned states, per Section 9:
  - RESOLVED is reached only from VERIFYING.
  - A rejection moves AWAITING_APPROVAL → NEEDS_REVIEW.
  - `resume` moves ESCALATED → PLANNING and records the owner. The incident then waits for approval of every step.
  - `reopen` moves RESOLVED → ATTRIBUTING (→ NEEDS_REVIEW) and requires a reason.

  Each of these starts a new decision round. The previous round's decisions, verification and budget are archived in the projection, and the events are never rewritten.
- **Recovery ladder.** Retry → refresh → circuit-break → fall-back → roll-back → quarantine → escalate. Every rung is listed with a skip reason where it does not fit, and restart is never proposed. Each action carries an idempotency class, reversibility, blast radius and an idempotency key. Rollback of a controller-owned object goes through a Git revert PR. The out-of-band patch is listed only so the plan can show why it is refused.
- **Safety chain.** Eight guards run in a fixed order: human recency, emergency or change record, GitOps self-heal and contention, sync window, idempotency, blast radius, autonomy level, human approval. A block or escalate stops the chain, and the remaining guards are recorded as skipped. Guards that need approval keep the chain going, so the audit shows every reason at once. Guards 1–6 emit `safety.refused` events with principal, age and evidence.
- **Commands.** Every command is validated in the same order: fields (400/422), identifier (404), idempotency replay (200), authorization and approval (403/409 `APPROVAL_CONFLICT`), then state (409 `STATE_CONFLICT`). A reused key with a different body is 409 `IDEMPOTENCY_CONFLICT`. Events, the receipt and outbox messages commit in one transaction with optimistic stream versioning.

## Consequences

The platform can explain every non-action. Execution itself (the revert PR saga and recovery verification) is Phase 6. Until then `EXECUTING` records a dispatched action in the outbox, and closure stays refused because no `recovery_verified` record exists.
