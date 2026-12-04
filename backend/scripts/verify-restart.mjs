import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

function run(...args) {
  return JSON.parse(
    execFileSync(
      process.execPath,
      ['--env-file-if-exists=.env', 'dist/src/adapters/driving/cli.js', ...args],
      { encoding: 'utf8' },
    ),
  );
}

const path = process.argv[2] ?? 'simulated/scenario-A.compact.json';
const initial = run('import', path);
const replay = run('replay', initial.stream);
assert.deepEqual(
  [replay.requests, replay.errors, replay.errorPercent],
  [30000, 4260, 14.2],
);
assert.deepEqual(run('import', path), initial);
assert.deepEqual(run('replay', initial.stream), replay);
console.log(
  JSON.stringify({ ...replay, restartVerified: true, reimportVerified: true }),
);
