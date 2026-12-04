# CHA-BAGAN OPS AI

Autonomous Service Mesh & FinTech Incident Operations Platform built for **AI Builders Hackathon 2026** (Track: *Agentic AI & Autonomous Systems — FinTech*, Domain: *Kolapata Pay Ltd.*).

Implements the complete **8-stage agentic workflow** (`Collect → Observe → Correlate → Attribute → Decide → Remediate → Verify → Learn`) across **Part I (R1–R6, Scenarios A–H)** and **Part II (R7–R17, Scenarios I–R)** with strict **Hexagonal Architecture** and **code-enforced guardrails outside the LLM**.

---

## Architecture & Design Patterns

- **Hexagonal Architecture (Ports & Adapters)**: `backend/src/domain/` contains zero imports of web frameworks, database drivers, HTTP clients, LLM SDKs, telemetry clients, or Git libraries — enforced automatically on every build by [`backend/test/architecture/hexagonal-boundary.spec.ts`](backend/test/architecture/hexagonal-boundary.spec.ts).
- **10 Mandatory Design Patterns**: Pipes & Filters, Strategy + Specification, Chain of Responsibility (8-guard safety gate), 10-state Lifecycle State Machine, Command + GitOps Saga with reverse compensations, Transactional Outbox (`FOR UPDATE SKIP LOCKED`), Event Sourcing + CQRS, Anti-Corruption Layer (semconv & LLM JSON), Circuit Breaker / Bulkhead / Retry Budget, and Observer / Domain Events.
- **Documentation**:
  - [C4 Context & Container Diagrams](backend/docs/c4-architecture.md)
  - [9 Architecture Decision Records (ADRs 001–009)](backend/docs/adr/) (including GitOps self-heal contention in ADR 002, code-enforced guardrails in ADR 003, and bounded Gemini agent loop in ADR 009)
  - [Phase Delivery Map](backend/docs/phase-map.md) · [Judge Demo Script](backend/docs/judge-demo.md)

---

## Quickstart & Local Setup

### Prerequisites
- Node.js 24+ (or Node 22+ locally), npm, Docker Compose (optional for full HA + OTel stack), and PostgreSQL (local or Supabase session pooler).

### 1. Direct Mode (Backend API + Worker + Operator Web UI)

```bash
# 1. Configure local backend environment (never commit .env)
cd backend
cp .env.example .env
# Edit backend/.env with DATABASE_URL (and optional GEMINI_API_KEY + REASONING_ADAPTER=llm)

# 2. Install, build (runs AST hexagonal architecture test), migrate, seed, and generate simulated fixtures
npm ci
npm run build
npm run phase1 -- migrate
npm run seed
npm run sample:generate
```

Start the 3 processes in separate terminals:
```bash
# Terminal 1 — NestJS API (:3000)
cd backend && npm run start:prod

# Terminal 2 — Standalone Outbox, Heartbeat & Remediation Worker
cd backend && npm run worker

# Terminal 3 — Next.js Operator Web UI (:3001)
cd frontend && npm ci && npm run dev   # always :3001, so it never takes the API port
```

Open **`http://localhost:3001`** (Login & Single-Pane Operator Dashboard).

> **Supabase Schema Note**: All tables (`services`, `service_slos`, `control_plane_objects`, `events`, `idempotency_keys`, `outbox`, `notifications`, `worker_heartbeat`) and SQL views (`observations`, `incidents`) live in the dedicated **`cha_bagan_ops`** PostgreSQL schema (switch Supabase Table Editor from `public` → `cha_bagan_ops`).

### 2. Full HA + OpenTelemetry Stack (Docker Compose)

```bash
cd backend
docker compose up -d --build
curl -fsS http://localhost:8080/ready       # 200 OK via Nginx LB (api-1 + api-2 + worker)
curl -fsS http://localhost:8080/meta/status # Platform SLO, Dead-Man's Switch & 3 alerts
curl -fsS http://localhost:8080/metrics     # Prometheus scrape metrics
```

- **Nginx LB**: `http://localhost:8080` (`api-1` + `api-2`, `/health`, `/healthz`, `/ready`, `/readyz`)
- **OTel Collector**: OTLP gRPC `:4317`, OTLP HTTP `:4318`
- **Prometheus**: `http://localhost:9090` · **Loki**: `http://localhost:3100` · **Tempo**: `http://localhost:3200`

### 3. Seed & Reset

```bash
cd backend
npm run seed             # Idempotently seeds 8 services, 8 SLOs, 8 control-plane objects
npm run sample:generate  # Regenerates simulated Scenario A–D fixtures
npm run verify:restart   # Proves 30,000-request persistence & replay across process restart
```

---

## Demo Roles (`X-Operator-Role`)

| Role | Capabilities |
| --- | --- |
| **`SRE`** | Open incidents, confirm/correct attribution, approve/edit/reject plans, take over agent, toggle Kill Switch, close verified incidents |
| **`Platform`** | All SRE capabilities + GitOps / mesh policy ownership & Kill Switch control |
| **`Service Owner`** | Open incidents, confirm attribution, inspect service SLOs |
| **`Manager`** | Read-only oversight (`403 Forbidden` on opening incidents, approvals, executions, plan edits, takeover, agent triggers, corrections, and Kill Switch) |

---

## Live Adapter Swap (Config Only — Zero Code Changes)

Switch any driven port in [`backend/config/adapters.config.yaml`](backend/config/adapters.config.yaml) or via environment variable:

| Port | Config / Env Key | Supported Adapters |
| --- | --- | --- |
| **Reasoning** | `REASONING_ADAPTER` (`reasoning`) | `rules` (deterministic) · `llm` (Gemini + Circuit Breaker → Rules fallback) · `fault` (replays `fixtures/agentic/llm-faults.json`) |
| **Telemetry** | `TELEMETRY_ADAPTER` (`telemetry`) | `fixture` · `live` (Prometheus/Collector failover, Loki, Tempo) |
| **Change Events** | `CHANGE_EVENTS_ADAPTER` (`changeEvents`) | `fixture` · `git` (local Git history for `infra/mesh`, `infra/services`) |
| **Remediation** | `REMEDIATION_ADAPTER` (`remediation`) | `simulated` · `git-pr` (real local bare Git repo branch/commit/merge/compensation) |

---

## AI Model, Guardrails & Honest Limitations

- **Model**: Google Gemini (`gemini-flash-lite-latest`, `temperature: 0`, `responseMimeType: application/json`, key passed strictly via `x-goog-api-key` HTTP header, never in URLs or Git).
- **Resilience**: Wrapped in a **Circuit Breaker, Bulkhead, Retry Budget, and 15s Timeout** — any LLM outage or missing API key opens the breaker and falls back seamlessly to Deterministic Rules without blocking other adapters.
- **5 Code-Enforced Guardrail Layers** (in `backend/src/domain/agent/guardrails.ts`, outside the LLM):
  1. **Input**: Quarantines prompt injection inside logs/commits/PRs/spans as untrusted data evidence (Scenario Q).
  2. **Tool**: Strict 7-tool allowlist, schema validation, no shell/raw cluster writes, `dryRun: true` + `idempotencyKey` on writes.
  3. **Output**: Strict JSON schema parsing, verifies every cited evidence ID exists in the store, forbids invented probabilities.
  4. **Policy**: Safety Chain overrides model; model can never raise autonomy or act under Kill Switch / `L0`.
  5. **Budget**: Caps steps, tool calls, tokens, wall-clock time, actions/hour, and detects repeated identical plan loops (Scenario R).
- **Honest Limitations**:
  - Demo operator identity uses the `X-Operator-Role` header and local login gate rather than production OIDC/JWT SSO.
  - Live cluster/Argo CD mutations default to the deterministic `simulated` adapter unless pointed at a local bare Git repo (`REMEDIATION_ADAPTER=git-pr`).
  - Official organizer fixture JSON files (when distributed externally) must be placed under `backend/fixtures/` (`corrected/`, `advanced/`, `agentic/`); CI and local smoke tests verify against generated fixtures matching the Blueprint's Part II corrected readings.

---

## Section 14D — Rules of Evidence

| Capability / Result | Evidence Label | Verification Method |
| --- | --- | --- |
| Hexagonal core boundary (`src/domain/` zero external imports) | **`implemented`** · **`measured`** | `npm run test:architecture` (AST check in `prebuild` & CI) |
| Phase 1 Postgres Event Store, Outbox (`SKIP LOCKED`), Idempotency & Restart Replay | **`implemented`** · **`measured`** | `npm run test:db`, `npm run verify:restart` (30,000 reqs, 4,260 errors = 14.2% on Supabase & CI Postgres 18) |
| Phase 2 Multi-Window SLO Engine, Exclusions, R8 72h/p99/Merchant/OpenSLO (Scenarios B, C, D, N) | **`implemented`** · **`measured`** | `backend/test/unit/slo/*.spec.ts`, `GET /slo/evaluate`, `GET /slo/export` |
| Phase 3 OTel Collector Pipeline, Failover, Correlate & 90s Collector Outage (R7, R9) | **`implemented`** · **`measured`** | `backend/test/unit/correlation/*`, `test/contracts/live-telemetry.contract.spec.ts`, GitHub Actions Compose 90s outage check |
| Phase 4 Attribution by Mechanism, 4 Change Sources, Blast Radius & Severity (Scenarios A, E, I–L, O, P) | **`implemented`** · **`measured`** | `backend/test/unit/attribution/*.spec.ts`, `test/contracts/git-changes.contract.spec.ts` |
| Phase 5 Recovery Ladder, 8-Guard Safety Chain, 10-State Lifecycle, 5-Step API Validation (Scenarios F, G) | **`implemented`** · **`measured`** | `backend/test/unit/incident/phase5.spec.ts` |
| Phase 6 GitOps Revert Saga, Reverse Compensations, Verify & Metastable Storm (Scenarios H, M) | **`implemented`** · **`measured`** | `backend/test/unit/incident/phase6.spec.ts`, `test/contracts/remediation-git-pr.contract.spec.ts` |
| Phase 7 Bounded Agent Loop, 5 Guardrails, Kill Switch L0 Drop, Approval Timeout, Plan Edit, Learn/PIR (Scenarios Q, R) | **`implemented`** · **`measured`** | `backend/test/unit/agent/phase7-agent.spec.ts`, `test/contracts/reasoning-adapters.contract.spec.ts`, live Gemini `gemini-flash-lite-latest` smoke run |
| Phase 8 HA Serving (2 APIs + Nginx + Worker failover), Meta-Observability (R13: OTel self-telemetry, SLO, Dead-Man's Switch, 3 alerts), Operator UI | **`implemented`** · **`measured`** | `backend/test/unit/observability/phase8-meta.spec.ts`, `GET /meta/status`, `GET /metrics`, GitHub Actions HA failover check, `frontend` build & lint |
| Simulated Kubernetes / Argo CD cluster effects (without real K8s cluster) | **`simulated`** | `SimulatedGitOps` adapter + `fixtures/simulated/` scenarios |
| Offline QLoRA SFT/DPO fine-tuning on accumulated PostgreSQL trajectories | **`proposed`** | Future production evolution fed from `events` + `learning/corrections` streams |

---

## Automated Test Suite

```bash
cd backend
npm run build        # AST hexagonal boundary test + NestJS compile
npm test             # All 18 test suites (Phases 1–8 unit + contract tests)
npm run test:e2e     # HTTP E2E tests
npm run lint         # oxlint --type-aware (0 warnings, 0 errors)

cd ../frontend
npm run lint         # eslint (0 warnings, 0 errors)
npm run build        # Next.js 16 production build + TypeScript check
```
