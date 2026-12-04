import { createHash } from 'node:crypto';
import type { Fields } from '../../../domain/entities/audit-event.entity.js';
import type {
  MitigationRequest,
  RemediationGateway,
  RevertRequest,
} from '../../../domain/ports/driven/remediation.port.js';

const short = (s: string) =>
  createHash('sha256').update(s).digest('hex').slice(0, 7);
const sim = (s: Fields, key: string, fallback: string) =>
  typeof s[key] === 'string' ? (s[key] as string) : fallback;
const num = (s: Fields, key: string, fallback: number) =>
  typeof s[key] === 'number' ? (s[key] as number) : fallback;

/**
 * Simulated Git host + GitOps controller. Deterministic: outcomes come from
 * the fixture's `remediation_sim` block (ci, sync, sync_seconds, apply, repo).
 * Every side effect is keyed, so a repeated call returns the first result and
 * `effects` counts real effects only. Evidence label: simulated.
 */
export class SimulatedGitOps implements RemediationGateway {
  readonly kind = 'simulated';
  /** Effects actually applied, in order (for audits and tests). */
  readonly effects: { key: string; kind: string; detail: Fields }[] = [];
  private readonly done = new Map<string, unknown>();

  private once<T>(key: string, kind: string, run: () => T): T {
    if (this.done.has(key)) return this.done.get(key) as T;
    const out = run();
    this.done.set(key, out);
    this.effects.push({
      key,
      kind,
      detail: JSON.parse(JSON.stringify(out)) as Fields,
    });
    return out;
  }

  openRevertPr(r: RevertRequest) {
    return Promise.resolve(
      this.once(`${r.idempotencyKey}:pr`, 'open-pr', () => {
        const pr = `PR-${(parseInt(short(r.idempotencyKey), 16) % 9000) + 1000}`;
        const repo = sim(r.simulation, 'repo', 'infra/mesh');
        return {
          pr,
          url: `https://git.example.internal/${repo}/pull/${pr.slice(3)}`,
          branch: `cha-bagan/revert-${r.revertOf.slice(0, 12)}-${short(r.idempotencyKey)}`,
        };
      }),
    );
  }

  checkPr(_pr: string, r: RevertRequest) {
    const ci =
      sim(r.simulation, 'ci', 'passed') === 'failed' ? 'failed' : 'passed';
    return Promise.resolve({
      ci: ci as 'passed' | 'failed',
      checks:
        ci === 'passed'
          ? ['kubeconform', 'policy-check', 'diff-preview']
          : ['kubeconform: FAILED'],
      approvedBy: null,
    });
  }

  mergeAndSync(pr: string, r: RevertRequest) {
    return Promise.resolve(
      this.once(`${r.idempotencyKey}:merge`, 'merge-and-sync', () => {
        const synced = sim(r.simulation, 'sync', 'synced') === 'synced';
        const syncedAt = r.at + num(r.simulation, 'sync_seconds', 45) * 1000;
        return {
          revision: short(`${pr}:merge`),
          controller: sim(r.simulation, 'controller', 'argocd'),
          synced,
          syncedAt,
          detail: synced
            ? `merged ${pr}; controller reports Synced/Healthy at ${new Date(syncedAt).toISOString()}`
            : 'controller did not report Synced within the timeout',
        };
      }),
    );
  }

  closePr(pr: string, r: RevertRequest) {
    return Promise.resolve(
      this.once(`${r.idempotencyKey}:close`, 'close-pr', () => ({
        pr,
        state: 'closed',
      })) as Fields,
    );
  }

  reapplyRevision(object: string, revision: string, r: RevertRequest) {
    return Promise.resolve(
      this.once(`${r.idempotencyKey}:reapply`, 'reapply-revision', () => ({
        object,
        revision,
        via: 'revert-of-revert PR, merged and synced',
      })) as Fields,
    );
  }

  setAutoSync(app: string, enabled: boolean, key: string) {
    return Promise.resolve(
      this.once(
        key,
        enabled ? 'resume-auto-sync' : 'suspend-auto-sync',
        () => ({ app, autoSync: enabled }),
      ) as Fields,
    );
  }

  apply(m: MitigationRequest) {
    return Promise.resolve(
      this.once(`${m.idempotencyKey}:apply`, `apply:${m.mechanism}`, () => {
        const ok = sim(m.simulation, 'apply', 'ok') === 'ok';
        return {
          applied: ok,
          detail: ok
            ? `${m.mechanism} applied to ${m.target}`
            : `${m.mechanism} rejected by the cluster`,
          at: m.at + 15_000,
        };
      }),
    );
  }

  undo(m: MitigationRequest) {
    return Promise.resolve(
      this.once(`${m.idempotencyKey}:undo`, `undo:${m.mechanism}`, () => ({
        mechanism: m.mechanism,
        target: m.target,
        undone: true,
      })) as Fields,
    );
  }
}
