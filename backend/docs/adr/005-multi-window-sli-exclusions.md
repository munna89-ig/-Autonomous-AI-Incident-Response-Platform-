# 005. Preserve raw evidence for SLO recomputation

Store every request and the original metric series before exclusion. Configuration identifies per-service objectives, canary traffic, local rate limiting, retries and paired short and long burn windows. Retaining raw evidence lets operators change policy without re-importing fixtures.

## Phase 2 implementation

- Exclusions are Specification objects (`src/domain/slo/exclusions.ts`). Rules are evaluated in a fixed order (canary, mesh rate limit, retry) and the first enabled match claims a request, so removed counts never overlap. Each rule explains itself (`removed 4242 requests: rollout = canary`) and the report gives the SLI with that one rule switched off.
- A tier fires only when the long AND short windows both reach its threshold. The single-window decision is reported next to it for contrast.
- When a window reaches back before the available data, `history: assume-clean` fills the missing minutes with zero errors at the observed request rate, and the assumption is written into the report. With a 5-minute Scenario A fixture this gives the corrected 1h burn of 11.8x (< 14.4x). `history: observed-only` marks such windows `insufficientHistory` and never fires them.
- Cumulative counters follow Prometheus semantics: a decrease is a reset and the post-reset value is the increase. A sample spacing beyond `gapToleranceIntervals` is recorded as a scrape gap and raises the no-data alert. Increases across a gap are counted once.
- Segments (merchant, route) with fewer than `lowTrafficMinRequests` are reported as `insufficient-traffic`, not breaching.
- The objective is resolved on every request (database override > YAML > seed), and evaluation replays the stored event stream.
