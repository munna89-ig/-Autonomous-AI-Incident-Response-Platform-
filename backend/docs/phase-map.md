# Implementation by phase

| Phase | Architecture area | Current delivery |
| --- | --- | --- |
| 1 | Domain entities, ports, use cases, driving and driven adapters | Fixture loading and replay, TypeORM event store, idempotency, transactional outbox, seeded catalog, read projections, API and worker entry points |
| 1 | Operations scaffold | Compose, Nginx readiness routing, OTel Collector, Prometheus, Loki, Tempo, three YAML configuration files, C4 and five ADRs |
| 2 | `domain/slo`, `use-cases/slo-evaluation`, `SloController` | Implemented: gateway-edge SLI from raw requests and metric series (independent paths), canary / mesh rate-limit / retry exclusion specifications with per-rule counts and SLI-without-each-rule, 4-tier multi-window burn ladder beside the single-window rate, error budget, Occurrences vs Timeslices, counter-reset and scrape-gap handling with a no-data alert, p99 latency SLI per route, per-merchant SLI with a low-traffic guard, OpenSLO and Prometheus rule export. Evaluation replays stored events, so SLO changes apply without re-ingesting. |
| 3 | `domain/correlation`, `use-cases/collect-correlate`, `adapters/driven/telemetry/live`, `TelemetryHealthPoller` | Implemented: Correlate stage joins requests, spans, logs and exemplars by trace_id, x-request-id and exemplars, and joins services by normalized labels. Orphan CLIENT spans are reported as positive evidence. Failed joins, broken traceparents, split tail sampling, dropped exemplars and sampled-out traces are explicit gaps. Semconv ACL. Live PromQL / LogQL / TraceQL adapters with bulkhead, pacing, timeout, size cap and circuit breaker. Prometheus fails over to the collector's own export, and read-only degraded mode applies when both fail. Event-sourced source health with a labelled degraded mode; the ingest ledger prevents double counting on recovery. Collector: health_check, semconv transform on all signals, error-keeping tail sampling, retrying exporters. |
| 4 | `domain/attribution`, `adapters/driven/change-events` | Planned mechanism classification, ranking and blast radius. Imported fixture revisions are readable. |
| 5 | `domain/state-machine`, `domain/safety-chain` | Planned transition enforcement and safety guards. Phase 1 defines the status vocabulary and replays recorded incident status. |
| 6 | `domain/saga`, `adapters/driven/remediation` | Planned GitOps revert saga, compensation, recovery verification and approved closure |
| 7 | `domain/agent`, `adapters/driven/reasoning` | Planned Gemini, deterministic and fault strategies, guardrails, budgets and trajectories |
| 8 | HTTP command controllers, worker scheduler, self-telemetry and operator UI | Planned incident commands, dashboards, platform alerts and full HA/chaos verification |

Phase 1 exposes the endpoints documented in the root README. Future command routes will be introduced with their validation, authorization and state-machine behavior.
