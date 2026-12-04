# Handoff for the next agent

Last updated: 2026-12-04. Phases 1–6 are implemented on `main`. The work branch is `munna`. Continue on **your own branch**, then merge to `main`.

## Rules

- **No AI attribution in commits or PRs.** No `Co-Authored-By: Claude`, no "Generated with ..." lines.
- **Never write test data to the shared Supabase DB** in `backend/.env`. Use a local PostgreSQL: `DATABASE_URL=postgres://...@127.0.0.1/...`, `DATABASE_SSL=disable`.
- **Hexagonal architecture.** `backend/src/domain` imports only from `src/domain`, with no `node:` builtins. `test/architecture` enforces this in prebuild.
- **Formatting.** Use LF line endings. Run `npx prettier --write src test` before committing.
- **Lint.** `npm run lint` must report 0 warnings.
- **Evidence labels.** Simulated scenarios are labelled **simulated**, not the official pack.

## Verify everything (backend)

```sh
cd backend
npm ci
npx tsc --noEmit -p tsconfig.json
npm run lint
npm test            # 137 tests
npm run build
npm run sample:scenarios
# with a local Postgres:
npm run phase1 -- migrate
npm run seed
PORT=3000 npm run start:prod &
npm run worker &
API_URL=http://127.0.0.1:3000 npm run demo   # 34/34 checks
```

Frontend: `cd frontend && npm ci && npm run lint && npm run build`. Run it with `BACKEND_URL=http://127.0.0.1:3000 npm run dev`. The top panel, "LIVE · Phase 5 incident lifecycle & safety chain", drives the real API.

## Where things are

| Phase | Code | Tests |
| --- | --- | --- |
| 2 SLO | `src/domain/slo` | `test/unit/slo*` |
| 3 Correlate | `src/domain/correlation`, live adapters | `test/unit/correlation*` |
| 4 Attribution | `src/domain/attribution` | `test/unit/attribution` |
| 5 Ladder, safety chain, lifecycle | `src/domain/{state-machine,safety-chain,incident}`, `use-cases/incidents.ts`, `IncidentsController` | `test/unit/incident/phase5.spec.ts` |
| 6 Saga, verify | `src/domain/saga`, `incident/verify.ts`, `use-cases/remediation.ts`, `adapters/driven/remediation`, `worker/remediation.worker.ts` | `test/unit/incident/phase6.spec.ts` |

Docs: `backend/README.md`, `backend/docs/phase-map.md`, ADRs 001–008, `backend/docs/judge-demo.md`. The spec is the blueprint PDF (R1–R17, Scenarios A–R).

## Next: Phase 7 (R14, R15, R16)

1. **Bounded agent loop** (Observe → Plan → Act → Reflect), with typed allowlisted tools: `query_metrics`, `query_logs`, `get_trace`, `list_changes`, `propose_attribution`, `propose_plan`, `open_revert_pr`.
   - The agent never mutates incident state directly. It proposes through the existing use cases: `openIncident`, the `handleCommand` commands and `executeAction`.
   - Start in `src/domain/agent` (exists, empty) and `src/adapters/driven/reasoning` (Gemini, deterministic and fault strategies; `config` has reasoning bindings).
2. **Trajectories.** Store each step as events (input digest, reasoning summary, tool, args, result, guardrail decisions, duration, tokens). Show them in the UI's TrajectoryAuditPanel, which is static today.
3. **Five guardrail layers outside the LLM:**
   1. Input: logs, commits and spans are untrusted. Injection is flagged as evidence (Scenario Q).
   2. Tool: allowlist, schema validation, dry-run and an idempotency key on writes.
   3. Output: strict JSON. Every cited evidence ID must exist (use `findEvidence` in `attribution/lookup.ts`). No invented probabilities.
   4. Policy: the safety chain overrides the model. The model can never raise autonomy.
   5. Budget: steps, tool calls, tokens, wall-clock time, actions per hour, and repeated-plan detection (Scenario R).
4. **Autonomy and kill switch.** The kill switch drops all incidents to L0 within one step. An approval timeout escalates and never auto-approves. Autonomy is already an incident command (`POST /incidents/:id/autonomy`); add a global kill switch.
5. **Learn.** Track calibration metrics. Produce a post-incident review. Store operator corrections and reuse them visibly.

## Then: Phase 8 (R13, R17)

- Compose already runs 2 API replicas behind Nginx plus a worker. Still to do: kill a replica mid-incident and show that a replayed action still executes once; kill the worker and show queued work resumes.
- Add OTel self-telemetry for every stage and tool call.
- Add the platform SLO, a dead-man's switch and three alerts: page burn, worker stall or queue age, and controller reverting a platform action.

## Known limits

- The Git host and controller are simulated (`SimulatedGitOps`, outcomes from fixture `remediation_sim`). A real GitHub/Argo adapter must implement `RemediationGateway`.
- Verification takes post-action telemetry as a second fixture stream. Live-telemetry verification is not wired yet.
- The official fixture pack has not been run. Place it under `backend/fixtures/` and run the scenarios.
- The dependabot branch (`origin/dependabot/...`) is unmerged.
