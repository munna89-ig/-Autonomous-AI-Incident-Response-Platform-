# 002. Route controller-owned changes through Git

The planned remediation adapter records the manifest repository and sync controller before planning a change. A self-healing controller can restore a live patch on its next reconciliation. For controller-owned fields the planner must request a revert PR with evidence, wait for approval and CI, confirm the synced revision and verify recovery. A conflicting change or emergency owner produces a recorded escalation. Implementation belongs to the safety and remediation phases.
