# CHA-BAGAN OPS AI · GLITCH AGENT

Autonomous Service Mesh, FinTech Incident Operations & Universal Backend Self-Healing Platform built for **AI Builders Hackathon 2026** (Track: *Agentic AI & Autonomous Systems — FinTech*, Domain: *Kolapata Pay Ltd.*).

Implements the complete **8-stage agentic workflow** (`Collect → Observe → Correlate → Attribute → Decide → Remediate → Verify → Learn`) across **Part I (R1–R6, Scenarios A–H)**, **Part II (R7–R17, Scenarios I–R)**, and **GLITCH AGENT** (Universal Real-Time Autonomous Self-Healing Studio, Git Commit Approval Gate, Isolated Patch Sandbox with SHA-256 Auto-Rollback, and Critical Email Alert System) — built on strict **Hexagonal Architecture** with **code-enforced guardrails outside the LLM**.

---

## Key Capabilities

### 1. GLITCH AGENT — Universal Real-Time Self-Healing (`/self-heal`)
- **Universal Omni-Ingest (`POST /self-heal/ingest`)**: Accepts any stack trace, unhandled HTTP 5xx crash (via `GlobalBackendSelfHealFilter`), freeform text/JSON alert, GitHub push webhook, Prometheus Alertmanager alert, or arbitrary Git diff (local repo or external polyglot services).
- **Git Commit "Waiting for Approval" Gate**: Stage commits in `COMMIT_AWAITING_APPROVAL` (`Push Commit (Wait for Approval)`). If an operator approves a commit that triggers a post-push runtime error, **GLITCH AGENT** detects it immediately and auto-heals the source code.
- **Isolated Verification Sandbox + Mistake-Proof Live Source Patching**:
  - Verifies TypeScript patches in an isolated temp worktree (`tsc --noEmit` + behavioral regression probes), YAML/JSON config patches via strict parser, and external Python/JS diffs via `py_compile` / `node --check`.
  - Rejects dangerous code primitives (`eval`, `child_process`, `process.env`, path traversal) and unsafe TypeScript bypasses (`as any`, `@ts-ignore`).
  - Saves an immutable **SHA-256 pre-patch snapshot** before modifying live source, runs post-apply verification, automatically rolls back on regression, and provides 1-click **Rollback Source**.
- **Real-Time Visual Pipeline & SSE Streaming (`/api/self-heal/stream`)**: Live `Outcomes` Donut, `Tool Latency` bar graph, `5-Layer Shield` Ring, tap-to-inspect 6-stage flow (`01 Ingest → 02 Shield → 03 Tools → 04 Plan → 05 Sandbox → 06 Proof`), and 1-tap case filtering (`All · Healed · Pending · Commits · Escalated`).

### 2. Critical Decision & Important Event Email Alerts
- Automatic multipart **HTML + plain-text** emails via **Gmail OAuth2 REST API** (with non-blocking 3× retry, 60s deduplication, and synthetic load-test exclusion):
  - **`CRITICAL`**: SEV-1 incidents, Emergency Kill Switch engaged, Post-push error auto-healed.
  - **`ACTION_REQUIRED`**: Git commit staged for approval, Verified source patch ready, Remediation approval/review requested, Incident reopened.
  - **`HIGH`**: Escalation, 5-Layer Shield prompt injection blocked, Source patch rolled back.
  - **`IMPORTANT`**: Live source patched, Critical runtime auto-heal, Kill Switch released, Test email.
- Live status & 1-click test email API (`GET /notifications/email/status`, `POST /notifications/email/test`) and top-bar **`Alerts ON`** panel on `/self-heal`.

### 3. Incident Lifecycle, Multi-Window SLOs & Attribution
- **Multi-Window Burn-Rate SLO Engine** (`/slo`): 4-tier burn ladder, auditable exclusions, live `PATCH /slo/:service` overrides, OpenSLO export (`GET /slo/export`).
- **Root-Cause Attribution & Blast Radius** (`/attribution`): Correlates 4 change sources, explicit evidence gaps (`NEEDS_REVIEW` on Scenario P), and service-mesh edge topology.
- **Safety Chain & GitOps Saga** (`/incidents`, `/remediation`): 10-state lifecycle, 8-guard Chain of Responsibility, idempotent writes (`Idempotency-Key`), emergency Kill Switch (`L0` drop), and human-only incident closure.

### 4. Authentication, Operator Profile & Live Test Runner
- **HS256 Bearer JWT Auth + Durable Revocation**: `/login`, `/signup`, `/forgot-password`, `/reset-password`, `/profile` (with compressed raster avatar upload stored in PostgreSQL), `/change-password`, and server-enforced RBAC.
- **Built-In Live `/tests` Dashboard**: Trigger backend **Unit & Contract tests (224+)**, **Load & Concurrency tests (4 stages, 0 errors)**, and **GLITCH AGENT Self-Check** (`Rules`, `GLITCH AGENT`, `Fault Guard`) directly from the UI with live charts.

---

## System Architecture

```mermaid
flowchart LR
  UI["Next.js 16 Operator Console (:3001)"] -->|/api/ops & SSE| LB["Nginx HA Load Balancer (:8080)"]
  EXT["External Webhooks / Git Push / curl"] -->|X-Self-Heal-Webhook| LB
  LB --> API1["NestJS API-1"]
  LB --> API2["NestJS API-2"]
  API1 --> PG[("PostgreSQL 18 · cha_bagan_ops")]
  API2 --> PG
  API1 --> GLITCH["GLITCH AGENT · 5-Layer Shield + Sandbox"]
  GLITCH --> LLM["LLM Engine + Circuit Breaker → Rules Fallback"]
  GLITCH --> MAIL["Gmail OAuth2 Critical Alert Mailer"]
  WORKER["Outbox / Heartbeat / Remediation Worker"] --> PG
  WORKER --> MAIL
  API1 --> OTEL["OTel Collector → Prometheus / Loki / Tempo"]
```

- **Hexagonal Architecture (Ports & Adapters)**: `backend/src/domain/` contains **zero** imports of web frameworks, database drivers, HTTP clients, LLM SDKs, or Node/Git modules — enforced automatically on every build by [`backend/test/architecture/hexagonal-boundary.spec.ts`](backend/test/architecture/hexagonal-boundary.spec.ts).
- **10 Core Design Patterns**: Pipes & Filters, Strategy + Specification, Chain of Responsibility (8-guard safety gate), 10-state Lifecycle State Machine, Command + GitOps Saga with reverse compensations, Transactional Outbox (`FOR UPDATE SKIP LOCKED`), Event Sourcing + CQRS, Anti-Corruption Layer, Circuit Breaker / Bulkhead / Retry Budget, and Observer / Domain Events.
- **Additional Docs**:
  - [Master Test Cases & Demo Guide (`TEST_CASES.md`)](TEST_CASES.md)
  - [C4 Context & Container Diagrams](backend/docs/c4-architecture.md)
  - [Architecture Decision Records (ADRs 001–009)](backend/docs/adr/)
  - [Phase Delivery Map](backend/docs/phase-map.md) · [Judge Demo Script](backend/docs/judge-demo.md)

---

## Quickstart & Running in VS Code

### Prerequisites
- **Node.js 22+** (Node 24 recommended), **npm**, and **Docker Compose** (or local/Supabase PostgreSQL).

### Option A — Full HA Stack via Docker Compose + Frontend (Recommended)

```bash
# 1. Configure backend/.env (never commit .env)
cd backend
cp .env.example .env
# Optional: set GEMINI_API_KEY and GMAIL_* credentials in backend/.env

# 2. Start Postgres, Bootstrap (migrate + seed), API-1, API-2, Worker, Nginx (:8080), OTel/Prometheus/Loki/Tempo
docker compose up -d --build

# 3. Verify HA stack health
curl -fsS http://localhost:8080/ready
curl -fsS http://localhost:8080/meta/status
curl -fsS http://localhost:8080/notifications/email/status

# 4. In a second terminal, start the Next.js Operator Console (:3001) pointed at Nginx (:8080)
cd ../frontend
npm ci
BACKEND_URL=http://127.0.0.1:8080 npm run dev
```

Open **`http://localhost:3001`**.

### Option B — Local Direct Mode (No Docker HA)

```bash
# Terminal 1 — Backend API (:3000)
cd backend
npm ci
npm run build
npm run phase1 -- migrate
npm run seed
npm run sample:scenarios && npm run sample:generate
npm run start:dev

# Terminal 2 — Standalone Outbox & Remediation Worker (optional)
cd backend && npm run worker

# Terminal 3 — Next.js Frontend (:3001 → defaults to http://127.0.0.1:3000)
cd frontend && npm ci && npm run dev
```

> **One-Command Helper**: You can also run `./run.sh` from the repository root to start the local stack.

---

## Demo Accounts & Server-Side RBAC

Default password for all seeded demo users: **`ChaBaganDemo!2026`**

| Role | Email | Capabilities |
| --- | --- | --- |
| **`SRE`** | `sre@chabagan.ops` | Full incident, SLO, remediation, GLITCH AGENT, test email, Kill Switch, incident closure |
| **`Platform Engineer`** | `platform@chabagan.ops` | Full SRE capabilities + GitOps / live source patch & rollback ownership |
| **`Service Owner`** | `ledger.owner@chabagan.ops` / `payments.owner@chabagan.ops` | Team-scoped (`TEAM-LEDGER`, `TEAM-PAYMENTS`) attribution & plan decisions |
| **`Engineering Manager`** | `manager@chabagan.ops` | Read-only oversight (`403 Forbidden` on mutating endpoints) |

---

## Key API Endpoints

| Area | Endpoints |
| --- | --- |
| **Auth & Profile** | `POST /auth/login`, `POST /auth/signup`, `GET /auth/me`, `PATCH /auth/me`, `POST /auth/change-password`, `POST /auth/forgot-password`, `POST /auth/reset-password`, `POST /auth/logout` |
| **GLITCH AGENT** | `GET /self-heal/status`, `GET /self-heal/cases`, `GET /self-heal/cases/:id`, `GET /self-heal/commits`, `GET /self-heal/stream` (SSE), `POST /self-heal/ingest`, `POST /self-heal/simulate`, `GET /self-heal/probe/:fault`, `POST /self-heal/cases/:id/approve`, `POST /self-heal/cases/:id/rollback`, `POST /self-heal/cases/:id/approve-commit`, `POST /self-heal/cases/:id/reject-commit` |
| **Email Alerts** | `GET /notifications/email/status`, `POST /notifications/email/test` |
| **Incidents & Agent** | `POST /fixtures/load`, `POST /incidents`, `GET /incidents`, `GET /incidents/:id`, `POST /incidents/:id/:command`, `POST /incidents/:id/execute`, `POST /incidents/:id/verify`, `POST /agent/run`, `GET /agent/status`, `POST /agent/kill-switch` |
| **SLO & Meta** | `GET /services`, `GET /slo`, `PATCH /slo/:service`, `GET /slo/evaluate`, `GET /slo/export`, `GET /meta/status`, `GET /metrics`, `GET /healthz`, `GET /readyz` |

---

## Live Adapter Swap (Config Only — Zero Code Changes)

Switch any driven port in [`backend/config/adapters.config.yaml`](backend/config/adapters.config.yaml) or via environment variables:

| Port | Env / Config Key | Supported Adapters |
| --- | --- | --- |
| **Reasoning** | `REASONING_ADAPTER` (`reasoning`) | `llm` (Live AI + Circuit Breaker → Rules fallback) · `rules` (deterministic) · `fault` (Scenario R loop guard) |
| **Telemetry** | `TELEMETRY_ADAPTER` (`telemetry`) | `fixture` · `live` (Prometheus/Collector failover, Loki, Tempo) |
| **Change Events** | `CHANGE_EVENTS_ADAPTER` (`changeEvents`) | `fixture` · `git` (local Git commit history) |
| **Remediation** | `REMEDIATION_ADAPTER` (`remediation`) | `simulated` · `git-pr` (real bare Git repo PR/merge/compensation) |

---

## 5 Code-Enforced Guardrail Layers (`backend/src/domain/agent/guardrails.ts`)

1. **Input**: Redacts secrets & quarantines prompt-injection directives inside untrusted logs, commits, and webhooks (Scenario Q).
2. **Tool**: Strict allowlisted tools, argument schema validation, path jail (blocks `.env`, keys, `guardrails.ts`, `safety-chain`, `rbac.ts`), no shell/cluster writes, and `idempotencyKey` on mutations.
3. **Output**: Strict JSON schema parsing, evidence ID existence verification, and anti-fabricated-probability checks.
4. **Policy**: Safety Chain overrides model; agent can never elevate autonomy or act under active Kill Switch / `L0`.
5. **Budget**: Caps steps, tool calls, tokens, wall-clock time, actions/hour, and halts repeated identical tool loops (Scenario R).

---

## Automated Verification Suite

```bash
# Backend — Architecture boundary (2), TypeScript build, 0-warning oxlint, 224 unit/contract tests, 4 E2E tests
cd backend
npm run build
npm run lint
npm test
npm run test:e2e

# Frontend — 0-warning ESLint & Next.js 16 production build (all 18 routes)
cd ../frontend
npm run lint
npm run build
```

For full manual, API, webhook, and judge verification steps, see **[`TEST_CASES.md`](TEST_CASES.md)**.

---

## License

See [LICENSE](LICENSE).
