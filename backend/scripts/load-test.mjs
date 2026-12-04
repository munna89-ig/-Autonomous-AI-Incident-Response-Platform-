#!/usr/bin/env node
/**
 * CHA-BAGAN OPS AI — Load Test & Concurrency Verification Harness (Section 14A/14B/14D).
 *
 * Measures per-route throughput, error rate, p50/p95/p99 latency, concurrent
 * idempotent write & replay integrity (14D), bounded agent concurrency, and
 * post-load platform self-observability (/meta/status).
 *
 * Usage:
 *   API_URL=http://127.0.0.1:8080 CONCURRENCY=50 DURATION_SEC=10 npm run load-test
 *   API_URL=http://127.0.0.1:3000 CONCURRENCY=20 DURATION_SEC=8 npm run load-test
 *
 * Authentication for write requests (fixture load, incidents, agent runs):
 *   - AUTH_TOKEN=<bearer token from POST /auth/login>, or
 *   - start the API with ALLOW_HEADER_AUTH=true so X-Operator-Role headers are accepted.
 * Without either, every write returns 401 and the run fails.
 *
 * Note: write stages create real incidents. If the worker runs with Gmail alerts
 * configured, set ALERT_EMAIL_ENABLED=false on it to avoid alert emails.
 */

const API_URL = (process.env.API_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const CONCURRENCY = Math.max(1, Number(process.env.CONCURRENCY) || 25);
const DURATION_SEC = Math.max(2, Number(process.env.DURATION_SEC) || 10);
const TIMEOUT_MS = Math.max(1000, Number(process.env.TIMEOUT_MS) || 15_000);
const FIXTURE_PATH = process.env.LOAD_FIXTURE ?? 'simulated/demo-A.json';
let authToken = process.env.AUTH_TOKEN?.trim() || '';
/** Optional: also write the machine-readable result here (used by the dashboard's Tests page). */
const RESULT_FILE = process.env.LOAD_RESULT_FILE?.trim() || '';

async function writeResult(result) {
  if (!RESULT_FILE) return;
  const { writeFile } = await import('node:fs/promises');
  await writeFile(RESULT_FILE, JSON.stringify(result, null, 2), 'utf8');
}

/** Identity for write requests: Bearer token (explicit or auto-logged-in), else operator headers. */
function writeHeaders(idempotencyKey) {
  return {
    'Content-Type': 'application/json',
    ...(authToken
      ? { Authorization: `Bearer ${authToken}` }
      : { 'X-Operator-Role': 'SRE', 'X-Operator': 'load-tester' }),
    ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
  };
}

async function ensureAuthToken() {
  if (authToken) return;
  const email = process.env.LOAD_AUTH_EMAIL ?? 'sre@chabagan.ops';
  const password =
    process.env.LOAD_AUTH_PASSWORD ??
    process.env.DEMO_USER_PASSWORD ??
    'ChaBaganDemo!2026';
  const res = await timedFetch(
    '/auth/login',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    },
    true,
  );
  if (res.ok && typeof res.body?.accessToken === 'string') {
    authToken = res.body.accessToken;
  }
}

function pct(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

/** Requests that never reached a running API (refused / reset connection). */
let unreachableCount = 0;
let firstUnreachableAt = null;

function isUnreachable(err) {
  const code = err?.cause?.code ?? err?.code;
  const hit = ['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET'].includes(code);
  if (hit) {
    unreachableCount += 1;
    firstUnreachableAt ??= new Date().toISOString();
  }
  return hit;
}

async function timedFetch(path, init = {}, parseJson = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const t0 = performance.now();
  try {
    const res = await fetch(`${API_URL}${path}`, {
      ...init,
      signal: controller.signal,
    });
    const body = parseJson ? await res.json().catch(() => null) : (await res.arrayBuffer(), null);
    return { ok: res.ok, status: res.status, ms: performance.now() - t0, body };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      ms: performance.now() - t0,
      body: null,
      error: err instanceof Error ? err.message : String(err),
      // ECONNREFUSED / ECONNRESET mean the API process was not there at all.
      unreachable: isUnreachable(err),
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

async function runIncidentReplayIntegrityStage() {
  const fix = await timedFetch(
    '/fixtures/load',
    {
      method: 'POST',
      headers: writeHeaders(),
      body: JSON.stringify({ path: FIXTURE_PATH }),
    },
    true,
  );
  if (!fix.ok || !fix.body?.stream) {
    return {
      stage: '14D Idempotent Incident Open + Execute Replay (FAILED: fixture unavailable)',
      concurrency: 0,
      durationSec: 0,
      totalRequests: 1,
      // A skipped integrity stage must fail the run, never pass silently.
      errorCount: 1,
      incidentId: null,
      note: `POST /fixtures/load (${FIXTURE_PATH}) returned HTTP ${fix.status}${fix.status === 401 ? ' - set AUTH_TOKEN or start the API with ALLOW_HEADER_AUTH=true' : ''}`,
    };
  }
  const stream = fix.body.stream;
  const openKey = `load-open-${Date.now()}`;
  const t0 = performance.now();

  // 10 simultaneous identical POST /incidents with the same Idempotency-Key
  const opens = await Promise.all(
    Array.from({ length: 10 }, () =>
      timedFetch(
        '/incidents',
        {
          method: 'POST',
          headers: writeHeaders(openKey),
          body: JSON.stringify({ stream }),
        },
        true,
      ),
    ),
  );
  const openIds = new Set(opens.map((r) => r.body?.incidentId).filter(Boolean));
  const incidentId = [...openIds][0] ?? null;

  let execResults = [];
  let appliedCount = null;
  let replayCount = null;
  let approveFailed = 0;
  let approveHeldByRbac = false;
  let executeReplay = 'not run: no incident opened';
  if (incidentId) {
    const path = `/incidents/${encodeURIComponent(incidentId)}`;
    let status = (await timedFetch(path, {}, true)).body?.status ?? null;

    if (status === 'AWAITING_APPROVAL') {
      // Approve so we can test concurrent idempotent execution
      const approve = await timedFetch(
        `${path}/plan-decision`,
        {
          method: 'POST',
          headers: writeHeaders(`load-approve-${Date.now()}`),
          body: JSON.stringify({ decision: 'approve', note: 'Load test approval' }),
        },
        true,
      );
      // A role that may not approve plans (e.g. Service Owner) is correctly refused:
      // that is RBAC working, not a failure. The execute replay is then skipped.
      if (approve.status === 403) approveHeldByRbac = true;
      else if (!approve.ok) approveFailed = 1;
      status = approve.body?.status ?? (await timedFetch(path, {}, true)).body?.status ?? null;
    }

    if (status === 'EXECUTING') {
      executeReplay = 'run';
      // 10 simultaneous identical POST /incidents/:id/execute with the SAME Idempotency-Key (14D)
      const execKey = `load-exec-${Date.now()}`;
      const exec = () =>
        timedFetch(
          `${path}/execute`,
          { method: 'POST', headers: writeHeaders(execKey), body: JSON.stringify({}) },
          true,
        );
      execResults = await Promise.all(Array.from({ length: 10 }, exec));
      // + 1 sequential duplicate replay to prove action_replayed audit event after initial commit
      execResults.push(await exec());

      // A role without execute permission is refused every time: RBAC working.
      if (execResults.every((r) => r.status === 403)) {
        approveHeldByRbac = true;
        execResults = [];
      }

      const viewRes = await timedFetch(path, {}, true);
      appliedCount = viewRes.body?.applied ? Object.keys(viewRes.body.applied).length : null;
      replayCount = viewRes.body?.replays ?? null;
    } else {
      // The platform correctly held the action (escalated / needs review): there is
      // nothing executable, so only the concurrent-open integrity is measured.
      executeReplay = `skipped: incident is ${status ?? 'unknown'}, not EXECUTING`;
    }
  }

  if (approveHeldByRbac)
    executeReplay =
      'skipped: your role may not approve or execute plans (RBAC 403, as designed); log in as SRE or Platform to test execute replay';

  const all = [...opens, ...execResults];
  const latencies = all.map((r) => r.ms).sort((a, b) => a - b);
  const failures = all.filter((r) => !r.ok);
  const integrityErrors =
    (openIds.size !== 1 ? 1 : 0) +
    (executeReplay === 'run' && appliedCount !== 1 ? 1 : 0) +
    approveFailed;

  return {
    stage: '14D Concurrent Idempotent Open (10x) + Execute Replay (10x)',
    concurrency: 10,
    durationSec: Number(((performance.now() - t0) / 1000).toFixed(2)),
    totalRequests: all.length,
    errorCount: failures.length + integrityErrors,
    uniqueIncidentsCreated: openIds.size,
    executeReplay,
    approveFailed: approveFailed === 1,
    approveHeldByRbac,
    appliedSideEffects: appliedCount,
    recordedReplays: replayCount,
    incidentId,
    p50Ms: pct(latencies, 50),
    p95Ms: pct(latencies, 95),
    p99Ms: pct(latencies, 99),
    statusCounts: all.reduce((acc, r) => {
      acc[String(r.status)] = (acc[String(r.status)] ?? 0) + 1;
      return acc;
    }, {}),
  };
}

async function runAgentContentionBurst() {
  const key = `load-agent-${Date.now()}`;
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
        headers: writeHeaders(key),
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
  console.log(`\n=== CHA-BAGAN OPS AI Load Test (Section 14A/14B/14D) ===`);
  console.log(`Target:      ${API_URL}`);
  console.log(`Concurrency: ${CONCURRENCY} VUs`);
  console.log(`Duration:    ${DURATION_SEC}s per read stage`);
  console.log(`Method:      Node.js native fetch (HTTP/1.1 keep-alive)`);
  console.log(`Timestamp:   ${new Date().toISOString()}\n`);

  const health = await timedFetch('/healthz');
  if (!health.ok) {
    console.error(`Preflight failed: GET ${API_URL}/healthz returned status ${health.status} (${health.error ?? ''})`);
    await writeResult({ target: API_URL, passed: false, totalErrors: 1, stages: [], preflightError: `GET /healthz returned ${health.status}` });
    process.exit(1);
  }
  await ensureAuthToken();

  const stages = [];
  stages.push(
    await runStage(
      'GET /healthz (baseline)',
      [{ path: '/healthz' }],
      CONCURRENCY,
      Math.max(3, Math.floor(DURATION_SEC / 2)),
    ),
  );

  // Stage 2: Populate a real incident & prove 14D concurrent idempotency before read storm
  const replayStage = await runIncidentReplayIntegrityStage();
  stages.push(replayStage);

  const readRoutes = [
    { path: '/services' },
    { path: '/slo' },
    { path: '/incidents?limit=20' },
    { path: '/agent/status' },
    ...(replayStage.incidentId
      ? [{ path: `/incidents/${encodeURIComponent(replayStage.incidentId)}` }]
      : []),
  ];
  stages.push(
    await runStage(
      'Mixed Read API (populated DB: /services, /slo, /incidents, /incidents/:id, /agent/status)',
      readRoutes,
      CONCURRENCY,
      DURATION_SEC,
    ),
  );

  stages.push(await runAgentContentionBurst());

  for (const s of stages) {
    console.log(JSON.stringify(s, null, 2));
  }

  const meta = (await timedFetch('/meta/status', {}, true)).body;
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
  const after = await timedFetch('/healthz');
  const diagnosis = unreachableCount
    ? `The API was unreachable for ${unreachableCount} request(s) from ${firstUnreachableAt} (connection refused/reset): it stopped or restarted during the run${after.ok ? ' and is back now' : ' and is still down'}. ` +
      'Under `nest start --watch` any rebuild restarts it; run the API with `npm run start:prod` for load tests.'
    : null;
  if (diagnosis) console.error(`
DIAGNOSIS: ${diagnosis}`);
  await writeResult({
    diagnosis,
    unreachableRequests: unreachableCount,
    target: API_URL,
    concurrency: CONCURRENCY,
    durationSec: DURATION_SEC,
    finishedAt: new Date().toISOString(),
    passed: totalErrors === 0,
    totalErrors,
    stages,
    meta: meta
      ? {
          platformSlo: meta.platformSlo ?? null,
          queueDepth: meta.worker?.queueDepth ?? null,
          alertsFiring: (meta.alerts ?? []).filter((a) => a.state === 'FIRING').map((a) => a.id),
        }
      : null,
  });
  if (totalErrors > 0) {
    console.error(`\nFAILED: ${totalErrors} error(s) observed under load.`);
    process.exit(1);
  }
  console.log('\nPASSED: 0 errors across all load & concurrency stages.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
