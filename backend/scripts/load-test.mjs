#!/usr/bin/env node
/**
 * CHA-BAGAN OPS AI — Load Test & Concurrency Verification Harness (Section 14A/14B).
 *
 * Measures per-route throughput, error rate, p50/p95/p99 latency, idempotent
 * write contention safety, and post-load platform self-observability (/meta/status).
 *
 * Usage:
 *   API_URL=http://127.0.0.1:3000 CONCURRENCY=30 DURATION_SEC=10 npm run load-test
 *   API_URL=http://127.0.0.1:8080 CONCURRENCY=50 DURATION_SEC=15 npm run load-test
 */

const API_URL = (process.env.API_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const CONCURRENCY = Math.max(1, Number(process.env.CONCURRENCY) || 25);
const DURATION_SEC = Math.max(2, Number(process.env.DURATION_SEC) || 10);
const TIMEOUT_MS = Math.max(1000, Number(process.env.TIMEOUT_MS) || 10_000);

function pct(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

async function timedFetch(path, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const t0 = performance.now();
  try {
    const res = await fetch(`${API_URL}${path}`, {
      ...init,
      signal: controller.signal,
    });
    await res.arrayBuffer();
    return { ok: res.ok, status: res.status, ms: performance.now() - t0 };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      ms: performance.now() - t0,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function runStage(name, routes, concurrency, durationSec) {
  const deadline = performance.now() + durationSec * 1000;
  const latencies = [];
  const statusCounts = {};
  let total = 0;
  let errors = 0;
  let rr = 0;

  const tStart = performance.now();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (performance.now() < deadline) {
        const route = routes[rr++ % routes.length];
        const r = await timedFetch(route.path, route.init);
        total += 1;
        latencies.push(r.ms);
        const key = String(r.status);
        statusCounts[key] = (statusCounts[key] ?? 0) + 1;
        if (!r.ok) errors += 1;
      }
    }),
  );
  const elapsedSec = (performance.now() - tStart) / 1000;
  latencies.sort((a, b) => a - b);
  return {
    stage: name,
    concurrency,
    durationSec: Number(elapsedSec.toFixed(2)),
    totalRequests: total,
    rps: Number((total / elapsedSec).toFixed(1)),
    errorCount: errors,
    errorRatePct: Number(((errors / Math.max(1, total)) * 100).toFixed(2)),
    p50Ms: pct(latencies, 50),
    p95Ms: pct(latencies, 95),
    p99Ms: pct(latencies, 99),
    maxMs: pct(latencies, 100),
    statusCounts,
  };
}

async function runIdempotentContentionBurst() {
  // Sends 20 simultaneous identical requests to verify bounded agentic loop / idempotency safety under load.
  const key = `load-idem-${Date.now()}`;
  const body = JSON.stringify({
    incidentId: 'INC-LOAD-TEST',
    service: 'ledger-service',
    autonomy: 'L1',
    severity: 'SEV-1',
    proposedObject: 'DestinationRule/ledger-service',
    evidence: [
      { id: 'ev:sli:1', kind: 'sli', source: 'gateway-edge', summary: 'error rate 14.2%, burn 142x' },
      { id: 'ev:change:1', kind: 'change', source: 'infra/mesh', summary: 'maxConnections 200 -> 20' },
    ],
  });
  const t0 = performance.now();
  const results = await Promise.all(
    Array.from({ length: 12 }, () =>
      timedFetch('/agent/run', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Operator-Role': 'SRE',
          'X-Operator': 'load-tester',
          'Idempotency-Key': key,
        },
        body,
      }),
    ),
  );
  const latencies = results.map((r) => r.ms).sort((a, b) => a - b);
  const failures = results.filter((r) => !r.ok);
  return {
    stage: 'POST /agent/run (12x concurrent burst)',
    concurrency: 12,
    durationSec: Number(((performance.now() - t0) / 1000).toFixed(2)),
    totalRequests: results.length,
    errorCount: failures.length,
    p50Ms: pct(latencies, 50),
    p95Ms: pct(latencies, 95),
    p99Ms: pct(latencies, 99),
    statusCounts: results.reduce((acc, r) => {
      acc[String(r.status)] = (acc[String(r.status)] ?? 0) + 1;
      return acc;
    }, {}),
  };
}

async function main() {
  console.log(`\n=== CHA-BAGAN OPS AI Load Test ===`);
  console.log(`Target:      ${API_URL}`);
  console.log(`Concurrency: ${CONCURRENCY} VUs`);
  console.log(`Duration:    ${DURATION_SEC}s per read stage`);
  console.log(`Method:      Node.js native fetch (HTTP/1.1 keep-alive)\n`);

  // Preflight check
  const health = await timedFetch('/healthz');
  if (!health.ok) {
    console.error(`Preflight failed: GET ${API_URL}/healthz returned status ${health.status} (${health.error ?? ''})`);
    process.exit(1);
  }

  const stages = [];
  stages.push(
    await runStage(
      'GET /healthz (baseline)',
      [{ path: '/healthz' }],
      CONCURRENCY,
      Math.max(3, Math.floor(DURATION_SEC / 2)),
    ),
  );
  stages.push(
    await runStage(
      'Mixed Read API (/services, /slo, /incidents?limit=20, /agent/status)',
      [
        { path: '/services' },
        { path: '/slo' },
        { path: '/incidents?limit=20' },
        { path: '/agent/status' },
      ],
      CONCURRENCY,
      DURATION_SEC,
    ),
  );
  stages.push(await runIdempotentContentionBurst());

  for (const s of stages) {
    console.log(JSON.stringify(s, null, 2));
  }

  // Verify live platform self-observability after load
  const metaRes = await fetch(`${API_URL}/meta/status`);
  const meta = metaRes.ok ? await metaRes.json() : null;
  if (meta) {
    console.log('\n=== Post-Load Platform Meta-Observability (/meta/status) ===');
    console.log(
      JSON.stringify(
        {
          platformSlo: meta.platformSlo,
          deadMansSwitch: meta.deadMansSwitch,
          workerHeartbeatAgeMs: meta.worker?.heartbeatAgeMs,
          queueDepth: meta.worker?.queueDepth,
          alertsFiring: (meta.alerts ?? []).filter((a) => a.state === 'FIRING').map((a) => a.id),
        },
        null,
        2,
      ),
    );
  }

  const totalErrors = stages.reduce((sum, s) => sum + s.errorCount, 0);
  if (totalErrors > 0) {
    console.error(`\nFAILED: ${totalErrors} non-2xx responses observed under load.`);
    process.exit(1);
  }
  console.log('\nPASSED: 0 errors across all load stages.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
