import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { Fields } from '../../../domain/entities/audit-event.entity.js';
import type {
  MitigationRequest,
  RemediationGateway,
  RevertRequest,
} from '../../../domain/ports/driven/remediation.port.js';

const exec = promisify(execFile);

const short = (s: string) =>
  createHash('sha256').update(s).digest('hex').slice(0, 7);

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await exec('git', args, {
    cwd,
    maxBuffer: 8 * 1024 * 1024,
    timeout: 15_000,
    windowsHide: true,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'cha-bagan-ops-bot',
      GIT_AUTHOR_EMAIL: 'ops-bot@kolapata.example',
      GIT_COMMITTER_NAME: 'cha-bagan-ops-bot',
      GIT_COMMITTER_EMAIL: 'ops-bot@kolapata.example',
    },
  });
  return stdout.trim();
}

/**
 * Local bare-Git Pull Request remediation adapter (R11, Section 19).
 * Executes real Git branch creation, manifest revert commits, merges, and
 * compensating branch cleanup / revert commits against a local bare Git repo
 * without using a shell.
 */
export class LocalGitPrRemediation implements RemediationGateway {
  readonly kind = 'git-pr';
  private readonly branches = new Map<string, { branch: string; sha: string }>();

  constructor(private readonly bareRepoPath: string) {}

  private async withWorktree<T>(fn: (dir: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), 'cha-gitpr-'));
    try {
      await git(dir, ['clone', this.bareRepoPath, '.']);
      return await fn(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async openRevertPr(r: RevertRequest) {
    const safeRef = short(r.idempotencyKey);
    const branch = `cha-bagan/revert-${r.revertOf.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 12)}-${safeRef}`;
    const pr = `PR-${(parseInt(safeRef, 16) % 9000) + 1000}`;

    const sha = await this.withWorktree(async (dir) => {
      await git(dir, ['checkout', '-B', branch]);
      const safeName = r.object.replace(/[^A-Za-z0-9._-]/g, '_');
      const manifestRel = join('infra', 'mesh', `${safeName}.revert.yaml`);
      const manifestAbs = join(dir, manifestRel);
      await mkdir(dirname(manifestAbs), { recursive: true });
      const content = [
        `# Revert PR ${pr} for incident ${r.incidentId}`,
        `# Idempotency-Key: ${r.idempotencyKey}`,
        `# Evidence: ${r.evidence.join(', ')}`,
        `object: ${r.object}`,
        `revertOf: ${r.revertOf}`,
        ...r.restores.map(
          (f) =>
            `restore: ${f.path} (${JSON.stringify(f.from)} -> ${JSON.stringify(f.to)})`,
        ),
        '',
      ].join('\n');
      await writeFile(manifestAbs, content, 'utf8');
      await git(dir, ['add', '--', manifestRel]);
      await git(dir, [
        'commit',
        '-m',
        `revert(${r.object}): restore prior value (${pr}, inc ${r.incidentId})`,
      ]);
      const head = await git(dir, ['rev-parse', '--short', 'HEAD']);
      await git(dir, ['push', '-u', 'origin', branch]);
      return head;
    });

    this.branches.set(pr, { branch, sha });
    return {
      pr,
      url: `file://${this.bareRepoPath}#${branch}`,
      branch,
    };
  }

  async checkPr(_pr: string, r: RevertRequest) {
    const ci = r.simulation?.ci === 'failed' ? 'failed' : 'passed';
    return {
      ci: ci as 'passed' | 'failed',
      checks:
        ci === 'passed'
          ? ['git-diff-valid', 'kubeconform', 'policy-check']
          : ['kubeconform: FAILED'],
      approvedBy: null,
    };
  }

  async mergeAndSync(pr: string, r: RevertRequest) {
    const meta = this.branches.get(pr);
    const synced = r.simulation?.sync !== 'timeout';
    const revision = await this.withWorktree(async (dir) => {
      if (meta) {
        await git(dir, ['fetch', 'origin', meta.branch]);
        await git(dir, [
          'merge',
          '--no-ff',
          `origin/${meta.branch}`,
          '-m',
          `Merge ${pr} (${meta.branch})`,
        ]);
        await git(dir, ['push', 'origin', 'HEAD']);
      }
      return git(dir, ['rev-parse', '--short', 'HEAD']);
    });
    const syncedAt = r.at + 30_000;
    return {
      revision,
      controller: 'argocd',
      synced,
      syncedAt,
      detail: synced
        ? `Merged ${pr} into bare GitOps repo (${revision}); Synced/Healthy`
        : `Merged ${pr} (${revision}); controller sync timed out`,
    };
  }

  async closePr(pr: string, _r: RevertRequest): Promise<Fields> {
    const meta = this.branches.get(pr);
    if (meta) {
      await this.withWorktree(async (dir) => {
        try {
          await git(dir, ['push', 'origin', '--delete', meta.branch]);
        } catch {
          // Branch already deleted.
        }
      });
    }
    return { pr, state: 'closed', branchDeleted: Boolean(meta) };
  }

  async reapplyRevision(
    object: string,
    revision: string,
    _r: RevertRequest,
  ): Promise<Fields> {
    const compRev = await this.withWorktree(async (dir) => {
      await git(dir, [
        'commit',
        '--allow-empty',
        '-m',
        `compensate(${object}): reapply prior revision ${revision}`,
      ]);
      await git(dir, ['push', 'origin', 'HEAD']);
      return git(dir, ['rev-parse', '--short', 'HEAD']);
    });
    return {
      object,
      revision: compRev,
      via: 'git-pr compensation commit pushed to bare repo',
    };
  }

  async setAutoSync(app: string, enabled: boolean, _key: string): Promise<Fields> {
    return { app, autoSync: enabled, via: 'git-pr-controller-hook' };
  }

  async apply(m: MitigationRequest) {
    return {
      applied: m.simulation?.apply !== 'failed',
      detail: `${m.mechanism} queued via git-pr for ${m.target}`,
      at: m.at + 15_000,
    };
  }

  async undo(m: MitigationRequest): Promise<Fields> {
    return { mechanism: m.mechanism, target: m.target, undone: true };
  }
}
