# C4 architecture

## System context

```mermaid
flowchart LR
  operator["On-call engineer"] -->|Load fixtures and inspect evidence| system["CHA-BAGAN OPS AI"]
  fixtures["Kolapata Pay fixture pack"] -->|Requests, metrics, logs, traces, revisions| system
  system -.->|Planned live queries| mesh["Service mesh and Kubernetes"]
  system -.->|Planned approved revert PR| git["Git and GitOps controller"]
  system -.->|Planned bounded reasoning| gemini["Gemini"]
```

## Containers

```mermaid
flowchart LR
  op["Operator"] -->|HTTP 8080| lb["Nginx"]
  lb --> api1["Nest API 1"]
  lb --> api2["Nest API 2"]
  cli["Fixture CLI"] --> pg[("PostgreSQL")]
  api1 -->|TypeORM| pg
  api2 -->|TypeORM| pg
  worker["Nest worker"] -->|Deliver outbox and renew heartbeat| pg
  source["Instrumented workload"] -->|OTLP| otel["OTel Collector"]
  prom["Prometheus"] -->|Scrape| otel
  api1 -->|PromQL, failover to collector export| prom
  api1 -->|LogQL| loki
  api1 -->|TraceQL| tempo
  worker -->|Probe readiness, record outages| otel
  otel -->|Logs via OTLP HTTP| loki["Loki"]
  otel -->|Sampled traces via OTLP| tempo["Tempo"]
```

Compose provisions an isolated PostgreSQL volume. Direct API, worker and CLI runs share the configured PostgreSQL session pooler. Both API processes consult the same worker heartbeat. The collector stack provides infrastructure for subsequent live telemetry adapters. [Loki OTLP ingestion](https://grafana.com/docs/loki/latest/send-data/otel/)
