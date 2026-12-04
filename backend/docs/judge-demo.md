# Judge demo (Phases 4, 5 and 6)

The demo drives a running API through attribution, the recovery ladder, the 8-guard safety chain, the incident lifecycle and the command API's validation order. It also covers the Phase 6 GitOps saga, verification and closure. It ends with a PASS/FAIL checklist (34 checks) and exits non-zero if any check fails.

The scenarios are **simulated** from the blueprint descriptions, not the official fixture pack.

## 1. Generate the demo fixtures

```sh
cd backend
npm ci
npm run sample:scenarios      # writes fixtures/simulated/demo-*.json (incidents A,E,F,G,H,J,L,M,P + post-action telemetry)
```

## 2. Start the backend

With Docker Compose (API behind Nginx on port 8080):

```sh
docker compose up --build -d
curl http://localhost:8080/readyz
```

Or directly with a local PostgreSQL (do not use a shared database):

```sh
export DATABASE_URL=postgres://postgres:<password>@127.0.0.1:5432/cha_bagan DATABASE_SSL=disable
npm run build
npm run phase1 -- migrate
npm run seed
npm run start:prod            # port 3000
```

## 3. Run the scripted demo

```sh
API_URL=http://localhost:8080 npm run demo     # Compose
API_URL=http://127.0.0.1:3000 npm run demo     # direct
```

What it shows:

| Scenario | Expected outcome |
| --- | --- |
| A: Git pool cut rolled out by Argo CD | ATTRIBUTED to the commit; ladder recommends a Git revert PR; retry skipped because the upstream is overloaded; never a restart |
| E: one crashing pod | Pod quarantined (low blast radius), executed at L3 |
| F: human emergency edit 22 min ago | Rollback proposed but **not executed** (AWAITING_APPROVAL). The audit's `safety.refused` events name guard 1 (`human-recency`, principal `tanvir.ahmed`, age 22 min) and guard 2 (`emergency-record`, `EMERGENCY-2291`) |
| G: Argo CD self-heal vs a mesh auto-tuner | ESCALATED by guard 3 (`gitops-self-heal`) with the six contending audit records as evidence; the out-of-band `kubectl patch` alternative is refused |
| P: ambiguous evidence | NEEDS_REVIEW; nothing runs until a human confirms |

Then, on incident F, the validation order:

1. missing `Idempotency-Key` → 400 `VALIDATION_FAILED`; bad value → 422 `UNPROCESSABLE`
2. unknown incident → 404 `NOT_FOUND`
3. same key and body → 200 replay (`replayed: true`), one effect only
4. Manager approving → 403 `FORBIDDEN`; second approval → 409 `APPROVAL_CONFLICT`; same key, different body → 409 `IDEMPOTENCY_CONFLICT`
5. closing without `recovery_verified`, or an invalid transition → 409 `STATE_CONFLICT` with the allowed transitions

Phase 6 (after the table above):

| Step | Expected outcome |
| --- | --- |
| A: approve → execute twice with the same key | Saga: revert PR → CI + approval → sync. **One effect, two audit records** (`action.applied` + `action.replayed`), original 200 returned |
| A: close before verifying | 409 `STATE_CONFLICT`, `precondition: recovery_verified` |
| A: verify with `demo-A-after` | `cause_removed=true`, `symptom_resolved=true`, hold satisfied → human closes → RESOLVED with total error budget consumed |
| H: verify with `demo-H-after` (edge fully down) | Previous revision re-applied (compensation), ESCALATED with evidence; re-executing only replays |
| M: verify with `demo-M-after` (retry storm) | `cause_removed=true`, `symptom_resolved=false`, retry storm detected → **held** load-shed step awaiting approval, no loop |

The worker (`npm run worker`, or in Compose) may execute a dispatched action before the demo does; the checks accept that, since there is still exactly one effect.

## 4. Operator UI

```sh
cd ../frontend
npm ci
BACKEND_URL=http://127.0.0.1:3000 npm run dev   # or http://localhost:8080 with Compose
```

Open http://localhost:3000 (Next picks another port if 3000 is taken). The top panel, **LIVE · Phase 5 incident lifecycle & safety chain**, talks to the real API:

1. Pick a scenario (F is a good start) and press **Open incident**.
2. See the lifecycle state, the cause with evidence links, the ladder with each action's idempotency class, reversibility and blast radius, and the eight guards with their verdicts and reasons.
3. Press **Close incident**: 409 `STATE_CONFLICT`.
4. Switch the role in the top bar to **Manager** and press **Approve plan**: 403. Switch back to **SRE** and approve: EXECUTING.
5. Press **Replay approval**: 200 with `replayed: true`, and the timeline gains no new events.
6. Phase 6 box: pick scenario A, approve, then press **Execute**. The saga steps appear. **Replay execute** shows `action_replayed`. Choose *after: healthy* and press **Verify**: both checks turn green. **Close incident** now gives RESOLVED and the error budget consumed.
7. Try H with *after: outage (H)*: compensation, then ESCALATED. Try M with *after: retry storm (M)*: a held load-shed step that needs approval.

Every response is shown verbatim, and the audit timeline is read from the event store. The panels below it keep the static scenario walkthrough for offline use.

## 5. Automated tests

```sh
npm test    # includes test/unit/incident/phase5.spec.ts
```
