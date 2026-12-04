# Handoff for the next agent

Last updated: 2026-12-04. Phases 1–6 and the core of Phase 7 are implemented on `main`. The work branch is `munna`. Continue on **your own branch**, then merge to `main`.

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
npm test            # 152 tests
npm run build
npm run sample:scenarios
# with a local Postgres:
npm run phase1 -- migrate
npm run seed
PORT=3000 npm run start:prod &
npm run worker &
API_URL=http://127.0.0.1:3000 npm run demo   # 43/43 checks (rules); with REASONING_ADAPTER=fault, 42/42 including Scenario R
```

Frontend: `cd frontend && npm ci && npm run lint && npm run build`. Run it with `BACKEND_URL=http://127.0.0.1:3000 npm run dev`. The top panel, "LIVE · Phase 5 incident lifecycle & safety chain", drives the real API.

## Where things are

| Phase | Code | Tests |
| --- | --- | --- |
| 2 SLO | `src/domain/slo` | `test/unit/slo*` |
| 3 Correlate | `src/domain/correlation`, live adapters | `test/unit/correlation*` |
| 4 Attribution | `src/domain/attribution` | `test/unit/attribution` |
| 5 Ladder, safety chain, lifecycle | `src/domain/{state-machine,safety-chain,incident}`, `use-cases/incidents.ts`, `IncidentsController` | `test/unit/incident/phase5.spec.ts` |
| 7 Agent, guardrails | `src/domain/agent/{guardrails,tools,loop}.ts`, `use-cases/agent.ts`, `adapters/driven/reasoning/*`, `AgentController`, `config/agent.config.yaml`, `fixtures/agentic/llm-faults.json` | `test/unit/agent/phase7.spec.ts` |
| 6 Saga, verify | `src/domain/saga`, `incident/verify.ts`, `use-cases/remediation.ts`, `adapters/driven/remediation`, `worker/remediation.worker.ts` | `test/unit/incident/phase6.spec.ts` |

Docs: `backend/README.md`, `backend/docs/phase-map.md`, ADRs 001–009, `backend/docs/judge-demo.md`. The spec is the blueprint PDF (R1–R17, Scenarios A–R).

## Phase 7: done vs. remaining

Done (see README "Phase 7" and ADR 009):

- **Agent loop.** `POST /incidents/:id/agent` runs a bounded loop that observes and proposes and never changes state; a budget stop escalates. It uses 7 allowlisted tools. Runs are idempotent per key.
- **Trajectories.** Each step is stored as `agent.step` events and projected to `view.agent`. The live UI panel shows the last run.
- **Five guardrail layers** run in code, and each rejection is named `layer/guard`.
- **Scenario Q** (injection flagged, not followed, real cause still attributed) and **Scenario R** (fault replay, each fault rejected by name, the repeated plan stopped by the budget, then escalation) both pass.
- **Kill switch.** `POST /agent/kill-switch` writes to the `agent/control` stream, which is audited. The agent halts before its next step.
- **Adapter swap by config only.** `REASONING_ADAPTER` takes `rules`, `llm` or `fault`. `llm` is Claude via `@anthropic-ai/sdk`, with model `claude-opus-5-5` (override with `REASONING_MODEL`) and `ANTHROPIC_API_KEY`. If it fails, it falls back to rules, and the fallback is recorded.

Remaining:

1. The kill switch should also **drop every open incident to L0**. Today it only halts the agent. Append `decision.recorded autonomy L0` to each open incident, or have the safety chain read the switch.
2. **Approval timeout.** It should escalate and never auto-approve. This is not implemented; a worker could do it.
3. **Learn:**
   - calibration metrics (proposal vs. human confirm/correct);
   - a post-incident review document;
   - reuse of operator corrections. They are passed to the reasoner as `corrections` today, but the rules strategy ignores them and the UI does not show them.
4. **Plan "edit" checkpoint.** The blueprint says approve/edit/reject; only approve and reject exist.
5. The Claude adapter is not exercised in CI because it needs a key. Test it manually with `REASONING_ADAPTER=llm`.
6. The static `TrajectoryAuditPanel` in the frontend is still mock data. The live panel shows real trajectories.

## Then: Phase 8 (R13, R17)

- Compose already runs 2 API replicas behind Nginx plus a worker. Still to do: kill a replica mid-incident and show that a replayed action still executes once; kill the worker and show queued work resumes.
- Add OTel self-telemetry for every stage and tool call.
- Add the platform SLO, a dead-man's switch and three alerts: page burn, worker stall or queue age, and controller reverting a platform action.

## Known limits

- The Git host and controller are simulated (`SimulatedGitOps`, outcomes from fixture `remediation_sim`). A real GitHub/Argo adapter must implement `RemediationGateway`.
- Verification takes post-action telemetry as a second fixture stream. Live-telemetry verification is not wired yet.
- The official fixture pack has not been run. Place it under `backend/fixtures/` and run the scenarios.
- The dependabot branch (`origin/dependabot/...`) is unmerged.
