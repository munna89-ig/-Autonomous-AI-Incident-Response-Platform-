import { mkdir, writeFile } from 'node:fs/promises';

const columns = [
  'timestamp',
  'route',
  'service',
  'outcome',
  'attempt_number',
  'is_canary',
  'mesh_rejected',
  'latency_ms',
];
// Spread the prescribed failures across a five-minute window at 100 requests/second.
const rows = Array.from({ length: 30_000 }, (_, i) => {
  const failed = ((i + 1) * 4260) % 30000 < 4260;
  return [
    Math.floor(i / 100),
    '/v1/payments/charge',
    'payments-api',
    failed ? 'error' : 'success',
    1,
    false,
    false,
    52,
  ];
});
const sample = {
  provenance:
    'Simulated Phase 1 acceptance sample generated from the blueprint counts',
  window: {
    start: '2026-12-03T02:00:00+06:00',
    end: '2026-12-03T02:05:00+06:00',
  },
  request_observations: { columns, rows },
};
const dir = new URL('../fixtures/simulated/', import.meta.url);
await mkdir(dir, { recursive: true });
await writeFile(
  new URL('scenario-A.compact.json', dir),
  JSON.stringify(sample) + '\n',
);
console.log('Generated fixtures/simulated/scenario-A.compact.json');

// Phase 2 samples. Simulated from the blueprint's corrected (Part II) counts, not the official pack.
const spread = (i, bad, n) => ((i + 1) * bad) % n < bad;
const edge = (i, outcome, { attempt = 1, canary = false, shed = false } = {}) => [
  Math.floor(i / 100),
  '/v1/payments/charge',
  'gateway-edge',
  outcome,
  attempt,
  canary,
  shed,
  52,
];
const phase2 = {
  // 4,242 failing canary requests + 18 of 25,758 stable = 4,260 / 30,000.
  B: Array.from({ length: 30_000 }, (_, i) =>
    i < 4242
      ? edge(i, 'error', { canary: true })
      : edge(i, spread(i - 4242, 18, 25_758) ? 'error' : 'success'),
  ),
  // 9,000 mesh local rate-limit rejections; 21 of the 21,000 served requests fail.
  C: (() => {
    let served = 0;
    return Array.from({ length: 30_000 }, (_, i) =>
      spread(i, 9000, 30_000)
        ? edge(i, 'rate_limited', { shed: true })
        : edge(i, spread(served++, 21, 21_000) ? 'error' : 'success'),
    );
  })(),
  // 1,200 of 30,000 requests fail after 3 attempts: 2,400 retries, 32,400 attempts.
  D: Array.from({ length: 30_000 }, (_, i) =>
    spread(i, 1200, 30_000)
      ? [
          edge(i, 'error'),
          edge(i, 'error', { attempt: 2 }),
          edge(i, 'error', { attempt: 3 }),
        ]
      : [edge(i, 'success')],
  ).flat(),
};
for (const [id, scenarioRows] of Object.entries(phase2)) {
  await writeFile(
    new URL(`scenario-${id}.compact.json`, dir),
    JSON.stringify({
      provenance: `Simulated Phase 2 Scenario ${id} sample generated from the blueprint counts`,
      window: sample.window,
      request_observations: { columns, rows: scenarioRows },
    }) + '\n',
  );
  console.log(`Generated fixtures/simulated/scenario-${id}.compact.json`);
}
