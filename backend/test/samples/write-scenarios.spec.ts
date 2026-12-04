/**
 * `npm run sample:scenarios` writes the simulated demo incidents to
 * fixtures/simulated/demo-*.json for POST /fixtures/load. Under plain
 * `npm test` it only checks that every scenario serialises.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  scenarioA,
  scenarioE,
  scenarioJ,
  scenarioL,
  scenarioP,
} from '../support/phase4-scenarios.js';
import { scenarioF, scenarioG } from '../support/phase5-scenarios.js';
import {
  healthyAfter,
  outageAfter,
  scenarioH,
  scenarioM,
  stormAfter,
} from '../support/phase6-scenarios.js';
import { scenarioQ } from '../support/phase7-scenarios.js';

const SCENARIOS = {
  A: scenarioA,
  E: scenarioE,
  F: scenarioF,
  G: scenarioG,
  J: scenarioJ,
  L: scenarioL,
  P: scenarioP,
  H: scenarioH,
  M: scenarioM,
  Q: scenarioQ,
  // Post-action telemetry for POST /incidents/:id/verify (Phase 6).
  'A-after': () => healthyAfter(),
  'H-after': () => outageAfter(),
  'M-after': () => stormAfter(),
  'M-after-shed': () => healthyAfter('2026-12-03T02:20:00+06:00'),
};
const write = process.env.npm_lifecycle_event === 'sample:scenarios';

describe('demo scenario fixtures', () => {
  it('serialise (and are written by npm run sample:scenarios)', () => {
    const dir = join(process.cwd(), 'fixtures', 'simulated');
    if (write) mkdirSync(dir, { recursive: true });
    for (const [code, build] of Object.entries(SCENARIOS)) {
      const json = JSON.stringify(build(), null, 1);
      expect(JSON.parse(json)).toBeTruthy();
      if (write) writeFileSync(join(dir, `demo-${code}.json`), `${json}\n`);
    }
  });
});
