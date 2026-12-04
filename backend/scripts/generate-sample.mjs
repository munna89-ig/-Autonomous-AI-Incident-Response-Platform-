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
