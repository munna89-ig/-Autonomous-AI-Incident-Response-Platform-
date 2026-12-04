import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  diffManifests,
  GitHistoryChanges,
} from '../../src/adapters/driven/change-events/git-history.adapter.js';
import { normalizeChanges } from '../../src/domain/attribution/change-events.js';

const rule = (
  max: number,
  pending: number,
) => `apiVersion: networking.istio.io/v1
kind: DestinationRule
metadata:
  name: ledger-service
spec:
  host: ledger-service
  trafficPolicy:
    connectionPool:
      tcp:
        maxConnections: ${max}
      http:
        http1MaxPendingRequests: ${pending}
`;

describe('GitHistoryChanges contract (real git repository)', () => {
  let repo: string;
  const git = (args: string[], env: Record<string, string> = {}) =>
    execFileSync('git', ['-C', repo, ...args], {
      env: { ...process.env, ...env },
      encoding: 'utf8',
    });
  const as = (name: string, date: string) => ({
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: `${name}@example.test`,
    GIT_COMMITTER_NAME: name,
    GIT_COMMITTER_EMAIL: `${name}@example.test`,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  });

  beforeAll(() => {
    repo = mkdtempSync(path.join(tmpdir(), 'cha-bagan-git-'));
    git(['init', '-q', '-b', 'main']);
    mkdirSync(path.join(repo, 'infra/mesh'), { recursive: true });
    mkdirSync(path.join(repo, 'docs'), { recursive: true });
    writeFileSync(path.join(repo, 'infra/mesh/ledger.yaml'), rule(200, 1024));
    git(['add', '.']);
    git(
      ['commit', '-q', '-m', 'baseline'],
      as('platform-bot[bot]', '2026-12-02T10:00:00Z'),
    );
    git(['checkout', '-q', '-b', 'tune']);
    writeFileSync(path.join(repo, 'infra/mesh/ledger.yaml'), rule(20, 32));
    writeFileSync(path.join(repo, 'docs/readme.md'), 'unrelated\n');
    git(['add', '.']);
    git(
      ['commit', '-q', '-m', 'tune ledger pool'],
      as('rafiq', '2026-12-02T19:58:00Z'),
    );
    git(['checkout', '-q', 'main']);
    git(
      ['merge', '-q', '--no-ff', 'tune', '-m', 'merge tune'],
      as('nadia', '2026-12-02T20:00:00Z'),
    );
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it('reads field-level changes with author and merger kept apart', async () => {
    const adapter = new GitHistoryChanges(repo, [
      'infra/mesh',
      'infra/services',
    ]);
    const [feed] = await adapter.listChanges({
      start: '2026-12-02T12:00:00Z',
      end: '2026-12-02T21:00:00Z',
    });
    expect(feed.source).toBe('git');
    expect(feed.rows).toHaveLength(1);
    const row = feed.rows[0];
    expect(row).toMatchObject({
      object: 'DestinationRule/ledger-service',
      author: 'rafiq',
      merged_by: 'nadia',
      message: 'tune ledger pool',
    });
    const normalized = normalizeChanges({
      git: feed.rows,
      gitops: undefined,
      'k8s-audit': undefined,
      'feature-flag': undefined,
    });
    const change = normalized.changes[0];
    expect(change.fields).toEqual([
      {
        path: 'trafficPolicy.connectionPool.tcp.maxConnections',
        from: 200,
        to: 20,
      },
      {
        path: 'trafficPolicy.connectionPool.http.http1MaxPendingRequests',
        from: 1024,
        to: 32,
      },
    ]);
    expect(change.author).toEqual({ name: 'rafiq', kind: 'human' });
    expect(change.merger).toEqual({ name: 'nadia', kind: 'human' });
    expect(change.times.committed?.bst).toBe('2026-12-03T01:58:00+06:00');
    expect(change.times.merged?.utc).toBe('2026-12-02T20:00:00.000Z');
  });

  it('diffs multi-document manifests per object', () => {
    const out = diffManifests(
      rule(200, 1024),
      `${rule(200, 64)}---\n${rule(5, 5).replace('ledger-service\nspec', 'ledger-canary\nspec')}`,
    );
    expect(out.map((d) => d.object)).toEqual([
      'DestinationRule/ledger-service',
      'DestinationRule/ledger-canary',
    ]);
  });
});
