# CHA-BAGAN OPS AI

Run Phase 1 from the repository root with Node.js 24. The Nest API, standalone outbox worker and fixture CLI share a PostgreSQL event store through TypeORM.

## Compose

```sh
docker compose up --build -d
curl http://localhost:8080/readyz
curl http://localhost:8080/services
```

Compose bootstraps its own PostgreSQL volume, applies migrations, seeds the catalog and launches two API replicas and a worker. Nginx probes each replica for liveness and readiness. Readiness requires a reachable database and a worker heartbeat from the last 15 seconds. When the worker heartbeat expires, Nginx continues routing reads to live APIs. The OTel Collector accepts OTLP on 4317/4318. Prometheus, Loki and Tempo expose local ports 9090, 3100 and 3200. Set `COMPOSE_POSTGRES_PASSWORD` to override the local password using URL-safe characters.

## Direct PostgreSQL or Supabase setup

On a new checkout copy `.env.example` to `.env` and set `DATABASE_URL`. The supplied CA verifies Supabase pooler TLS. For a local loopback database with TLS disabled set `DATABASE_SSL=disable`.

```sh
npm ci
npm run build
npm run phase1 -- migrate
npm run seed
```

Run `npm run worker` and `npm run start:prod` in separate terminals. The direct API listens on port 3000. The seed creates eight services, eight control-plane objects and eight initial SLOs. TypeORM migrations preserve existing fixture streams, receipts and notifications. SQL views provide observations and incident status from stored events.

## Fixture ingestion and replay

```sh
npm run sample:generate
npm run verify:restart
npm run phase1 -- import corrected/scenario-B.compact.json
npm run phase1 -- replay "<stream returned by import>"
```

The simulated Scenario A acceptance sample contains 30,000 requests and 4,260 errors (14.2%). The restart check counts persisted rows in a fresh process and repeats the import to check idempotency. The official pack is distributed separately. Place its files beneath `fixtures/`, including `corrected/`, `advanced/` and `agentic/`. Run `npm run verify:restart -- scenario-A.compact.json` with the official file. Compact rows use one-based IDs and second offsets. Verbose observations retain their supplied IDs. Request timestamps use UTC+6 at the input boundary and UTC in storage.

| HTTP route | Phase 1 behavior |
| --- | --- |
| `GET /healthz`, `GET /readyz` | Process liveness and dependency readiness |
| `GET /services`, `GET /slo` | Service directory and effective per-service objectives |
| `PATCH /slo/:service` | Persist an objective override, e.g. `{"objective":0.99}` |
| `POST /fixtures/load` | Import `{"path":"simulated/scenario-A.compact.json"}` and return its stream |
| `GET /observations` | Read requests with optional stream, limit (1–500) and offset |
| `GET /revisions` | Page through fixture configuration revisions |
| `GET /history/:entityId` | Read events in order. URL-encode the full stream ID |

## Phase 2: SLO engine (R1, R8)

| HTTP route | Behavior |
| --- | --- |
| `GET /slo/evaluate?stream=<id>&service=<svc>` | Replays a stored stream and evaluates it under the current policy. `service` defaults to `measurementPoint` (gateway-edge) |
| `GET /slo/export?service=<svc>&format=openslo\|prometheus` | YAML export of the SLO or the burn-rate recording and alert rules |

CLI: `npm run phase1 -- evaluate "<stream>" [service]`.

The report contains:

- the user-visible SLI from raw requests (`requestPath`) and from metric series (`metricPath`), with `pathAgreement`
- per-rule exclusion counts with the SLI recomputed without each rule
- canary health and the shed rate
- retry amplification (`upstream_rq_total`, `upstream_rq_retry`, failed-attempt rate, attempts per failed request, load amplification)
- the 4-tier ladder with single-window and two-window decisions
- remaining error budget, Occurrences vs Timeslices
- counter resets, scrape gaps and the no-data alert (`counter_samples` evidence)
- p99 latency SLI per route, and per-merchant SLI with a low-traffic guard

Missing evidence is listed in `evidenceGaps`, and every assumption is listed in `assumptions`. `PATCH /slo/:service` followed by another evaluate recomputes the burn rate and tier decisions on the stored data.

Policy keys live in `config/slo.config.yaml`: `tiers`, `exclusions`, `history` (`assume-clean` | `observed-only`), `lowTrafficMinRequests`, `latency`, `segmentField` and `counters`.

`npm run sample:generate` also writes simulated Scenario B, C and D files to `fixtures/simulated/` (git-ignored). `test/unit/slo/` checks Scenarios A, B, C, D and N, the SLO change and 72h counters against the blueprint's corrected numbers. Evidence label: **simulated**. These are not the official pack. Re-run against `fixtures/corrected/` once the pack is placed there.

## Architecture

Domain entities, symbols, ports and fixture use cases live under `src/domain/`. Nest binds the ports in the composition root. Driving adapters expose HTTP, CLI and worker entry points. Driven adapters own fixture decoding and PostgreSQL access. TypeORM migrations and seeds implement the persistence role labeled Prisma in the planning tree. See [C4 diagrams](docs/c4-architecture.md), [architecture decisions](docs/adr/) and [the phase map](docs/phase-map.md).

The API re-reads SLO YAML for each SLO request and adapter YAML for each fixture import. Database overrides take precedence over YAML targets. The recovery ladder and planned reasoning bindings configure subsequent phases.

## Verification

```sh
npm test
npm run test:e2e
npm run lint
```

The build checks the domain import boundary. Export `TEST_DATABASE_URL` for a dedicated test database and configure its TLS settings. Run `npm run test:db`, run `npm run verify:runtime` to exercise the compiled API and worker. CI also checks Compose readiness and single-replica failover.
