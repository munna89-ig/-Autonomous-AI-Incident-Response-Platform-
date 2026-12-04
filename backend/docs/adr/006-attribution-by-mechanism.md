# 006. Attribute by mechanism, decline when evidence is thin

The Attribute stage must name the exact control-plane object, field, old and new value, and change event, or decline. The most recent change is often innocent (Scenario J), the failing service is often the victim (Scenario A), and the mesh is sometimes not involved at all (Scenario L). Recency and loudness are therefore never ranking inputs.

## Decision

- **Classification is by `response_flags` x `reporter`.** Mesh-generated failures (UO, UC, UH, UT, RL, URX) are reported only by the caller's sidecar: the destination never saw the request. Genuine failures are reported by both sidecars. A destination whose own errors are fully explained by its failing outbound calls is marked `propagatedFrom` (a victim), and is excluded from the root failure count.
- **Mechanisms are data.** `src/domain/attribution/mechanisms.ts` maps object kind and field path to the expected signature: modes, reporter and Envoy counters. A change explains failures only when the predicted signature appears on the service its object resolves to through the catalog. Candidates are ranked by the share of failures explained, then by matching counters.
- **Ruled-out reasons are explicit.** A candidate is ruled out, with a stated reason, when:
  - it took effect after the onset (with a configurable grace period);
  - it relaxed the limit;
  - its signature was absent;
  - its object is unknown.

  Every answer lists at least one ruled-out alternative. For a mesh mechanism this includes the victim caller.
- **Decline instead of guessing.** NEEDS_REVIEW is returned when:
  - no metric (or counter) and no log or trace supports the mechanism;
  - Git history was rewritten;
  - two changes explain the same failures;
  - the failing destination is not a known identifier.

  `missingEvidence` lists the exact gaps: sampled-out traces, scrape gaps, unsearched change sources, and revisions that Git no longer contains.
- **Severity uses measured impact only.** Severity comes from the user-visible burn over the incident window, and from latency SLI burn, hidden segments or lost edge capacity. With no SLI evidence the severity is UNATTRIBUTED. Log and alert volume are never inputs.
- **Times are kept per stage.** Commit, merge and sync (or audit or flag) times are stored separately in UTC and shown in UTC+6. The effective time is the sync time when a GitOps record exists.

## Consequences

Adding a failure mechanism is a data change with a unit test, not a rule hidden in the ranking. Severity can read UNATTRIBUTED during telemetry outages; this is deliberate, because a guess would be indistinguishable from a measurement. Only Git has a live adapter today. GitOps, audit-log and flag sources are read from imported evidence until their adapters land.
