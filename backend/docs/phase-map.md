# Implementation by phase

| Phase | Architecture area | Current delivery |
| --- | --- | --- |
| 1 | Domain entities, ports, use cases, driving and driven adapters | Fixture loading and replay, TypeORM event store, idempotency, transactional outbox, seeded catalog, read projections, API and worker entry points |
| 1 | Operations scaffold | Compose, Nginx readiness routing, OTel Collector, Prometheus, Loki, Tempo, three YAML configuration files, C4 and five ADRs |
| 2 | `domain/slo` | Planned exclusion specifications, SLI calculator and burn ladder. Phase 1 preserves raw inputs and policy values. |
| 3 | `domain/correlation`, `adapters/driven/telemetry` | Planned evidence joins, live query adapters and failover. Phase 1 supplies the fixture reader and collector topology. |
| 4 | `domain/attribution`, `adapters/driven/change-events` | Planned mechanism classification, ranking and blast radius. Imported fixture revisions are readable. |
| 5 | `domain/state-machine`, `domain/safety-chain` | Planned transition enforcement and safety guards. Phase 1 defines the status vocabulary and replays recorded incident status. |
| 6 | `domain/saga`, `adapters/driven/remediation` | Planned GitOps revert saga, compensation, recovery verification and approved closure |
| 7 | `domain/agent`, `adapters/driven/reasoning` | Planned Gemini, deterministic and fault strategies, guardrails, budgets and trajectories |
| 8 | HTTP command controllers, worker scheduler, self-telemetry and operator UI | Planned incident commands, dashboards, platform alerts and full HA/chaos verification |

Phase 1 exposes the endpoints documented in the root README. Future command routes will be introduced with their validation, authorization and state-machine behavior.
