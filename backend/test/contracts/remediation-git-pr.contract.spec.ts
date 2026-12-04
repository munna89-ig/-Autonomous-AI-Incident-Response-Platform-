import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalGitPrRemediation } from '../../src/adapters/driven/remediation/git-pr.adapter.js';
import { adapterConfig } from '../../src/config/config.loader.js';

const exec = promisify(execFile);

async function runGit(cwd: string, args: string[]) {
  const { stdout } = await exec('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
  return stdout.trim();
}

describe('Remediation Port — Local Bare Git PR Adapter & Config Swap', () => {
  const prevRem = process.env.REMEDIATION_ADAPTER;

  afterEach(() => {
    if (prevRem === undefined) delete process.env.REMEDIATION_ADAPTER;
    else process.env.REMEDIATION_ADAPTER = prevRem;
  });

  it('opens a real revert PR branch, merges into a local bare repo, and runs compensation commits', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cha-bare-test-'));
    const bare = join(root, 'infra.git');
    const seed = join(root, 'seed');
    try {
      await runGit(root, ['init', '--bare', bare]);
      await runGit(root, ['clone', bare, seed]);
      await writeFile(join(seed, 'README.md'), 'infra mesh repo\n', 'utf8');
      await runGit(seed, ['add', 'README.md']);
      await runGit(seed, ['commit', '-m', 'init']);
      await runGit(seed, ['push', '-u', 'origin', 'HEAD']);

      const gw = new LocalGitPrRemediation(bare);
      const req = {
        incidentId: 'INC-gitpr-01',
        idempotencyKey: 'rev-a41f9c2-ledger',
        object: 'DestinationRule/ledger-service',
        restores: [
          {
            path: 'trafficPolicy.connectionPool.tcp.maxConnections',
            from: 20,
            to: 200,
          },
        ],
        revertOf: 'a41f9c2',
        evidence: ['EV-MET-001', 'EV-CHG-004'],
        at: Date.parse('2026-12-03T02:06:00+06:00'),
        simulation: {},
      };

      const opened = await gw.openRevertPr(req);
      expect(opened.pr).toMatch(/^PR-\d{4}$/);
      expect(opened.branch).toContain('cha-bagan/revert-');

      const merged = await gw.mergeAndSync(opened.pr, req);
      expect(merged.synced).toBe(true);
      expect(merged.revision).toBeTruthy();

      const closed = await gw.closePr(opened.pr, req);
      expect(closed.state).toBe('closed');

      const comp = await gw.reapplyRevision(req.object, 'a41f9c2', req);
      expect(comp.revision).toBeTruthy();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 15_000);

  it('swaps remediation adapter via config only (simulated <-> git-pr)', () => {
    process.env.REMEDIATION_ADAPTER = 'simulated';
    expect(adapterConfig().remediation).toBe('simulated');
    process.env.REMEDIATION_ADAPTER = 'git-pr';
    expect(adapterConfig().remediation).toBe('git-pr');
  });
});
