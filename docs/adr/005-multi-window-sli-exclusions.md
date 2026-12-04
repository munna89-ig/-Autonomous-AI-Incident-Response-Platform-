# 005. Preserve raw evidence for SLO recomputation

Store every request and the original metric series before exclusion. Configuration identifies per-service objectives, canary traffic, local rate limiting, retries and paired short and long burn windows. The planned evaluator will report separate exclusion counts, apply both windows for each tier and label missing scrape coverage. Retaining raw evidence lets operators change policy without re-importing fixtures.
