# 008. GitOps revert saga, idempotent execution and two-part verification

## Context

R5, R6, R11 and R12 require that an action:

- takes effect once per idempotency key;
- changes controller-owned objects only through Git;
- is undone when a step fails;
- is never called a success just because the trigger was removed.

## Decision

- **Execution** (`use-cases/remediation.ts` `executeAction`) runs only an action the safety chain dispatched.
  - The effect is keyed by the action's idempotency key.
  - Any later submission returns the original outcome and appends `action.replayed`. One effect produces two audit records, so the audit shows that the repeat happened.
  - The remediation worker uses a key derived from the action key, so a restarted or duplicated worker can only replay.
- **Saga** (`domain/saga/gitops-saga.ts`) runs these steps in order:
  1. Open a revert PR with the evidence.
  2. Pass CI and a human approval. Guard 8 always requires approval for `git-revert-pr`.
  3. Suspend auto-sync.
  4. Merge and confirm the controller synced it.
  5. Resume auto-sync.

  The revert is computed field by field. A field that someone changed again after the cause is a conflict left to a human, and the remaining fields are still restored. A failure runs the completed steps' compensations in reverse: re-apply the previous revision, re-enable auto-sync, close the PR.
- **Regression prediction.** A controller with a reconcile interval of 5 minutes or more (Flux, 10 minutes) gets a `regression.predicted` record. Verification must then hold past that reconcile.
- **Verification** (`incident/verify.ts`) checks two things separately:
  - `cause_removed`: the attributed values are restored and no later write re-applied them.
  - `symptom_resolved`: the SLO evaluator (R8) measures telemetry taken after the action. Every minute of the hold must be within the objective.

  Telemetry that starts before the action took effect is refused. Verdicts:
  - `verified`: closable by a human.
  - `pending-hold`: the hold is not yet covered.
  - `metastable`: the cause is removed but a retry storm sustains the overload. A held load-shed step needs approval because its blast radius is high. It is proposed once; if the storm persists after shedding, the incident escalates.
  - `failed` (outage, regression, or symptom persisting): compensate and escalate, with no retry.
- **Closure** records the total error budget consumed (incident window plus verification window) as a `budget.recorded` event.

## Consequences

The Git host and controller sit behind the `RemediationGateway` port. The shipped adapter is simulated and deterministic (`remediation_sim` in the fixture), so it is labelled **simulated**. A real GitHub/Argo CD adapter can replace it without touching the domain. Verification needs post-action telemetry. With fixtures, a judge loads it as a second stream. With live telemetry it would come from the Phase 3 live adapters.
