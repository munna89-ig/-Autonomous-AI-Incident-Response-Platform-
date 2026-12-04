import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseAllDocuments } from 'yaml';
import type {
  Fields,
  Json,
} from '../../../domain/entities/audit-event.entity.js';
import type { TimeWindow } from '../../../domain/entities/observation.entity.js';
import type {
  ChangeEventQuery,
  ChangeFeed,
} from '../../../domain/ports/driven/change-event.port.js';

const exec = promisify(execFile);

export type GitRunner = (repo: string, args: string[]) => Promise<string>;

/** Runs git without a shell; arguments are passed as an array, never interpolated. */
export const runGit: GitRunner = async (repo, args) => {
  const { stdout } = await exec('git', ['-C', repo, ...args], {
    maxBuffer: 16 * 1024 * 1024,
    timeout: 10_000,
    windowsHide: true,
  });
  return stdout;
};

function isObject(v: unknown): v is Record<string, Json> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Leaf values keyed by dotted path; `spec.` is dropped so paths read like the CRD fields. */
export function leaves(
  value: Json,
  prefix = '',
  out = new Map<string, Json>(),
) {
  if (Array.isArray(value)) {
    if (!value.length) out.set(prefix, []);
    value.forEach((v, i) => leaves(v, `${prefix}[${i}]`, out));
  } else if (isObject(value)) {
    for (const [k, v] of Object.entries(value))
      leaves(v, prefix ? `${prefix}.${k}` : k, out);
  } else out.set(prefix.replace(/^spec\./, ''), value);
  return out;
}

function objects(text: string) {
  const map = new Map<string, Json>();
  for (const doc of parseAllDocuments(text)) {
    const v = doc.toJSON() as Json;
    if (!isObject(v) || typeof v.kind !== 'string') continue;
    const meta = isObject(v.metadata) ? v.metadata : {};
    if (typeof meta.name !== 'string') continue;
    const { metadata: _m, status: _s, ...rest } = v;
    map.set(`${v.kind}/${meta.name}`, rest);
  }
  return map;
}

/** Field-level diff of every Kubernetes object in two versions of a manifest file. */
export function diffManifests(before: string, after: string) {
  const a = objects(before);
  const b = objects(after);
  const out: { object: string; changes: Fields[] }[] = [];
  for (const object of new Set([...a.keys(), ...b.keys()])) {
    const la = leaves(a.get(object) ?? {});
    const lb = leaves(b.get(object) ?? {});
    const changes: Fields[] = [];
    for (const path of new Set([...la.keys(), ...lb.keys()])) {
      if (path === 'kind' || path === 'apiVersion') continue;
      const x = la.get(path) ?? null;
      const y = lb.get(path) ?? null;
      if (JSON.stringify(x) !== JSON.stringify(y))
        changes.push({ field: path, old: x, new: y });
    }
    if (changes.length) out.push({ object, changes });
  }
  return out;
}

const SEP = '\x1f';
const REC = '\x1e';

/**
 * Git history adapter for infra/mesh and infra/services: one change row per
 * object per commit, with author, committer and merger kept apart, and
 * commit and merge times recorded separately.
 */
export class GitHistoryChanges implements ChangeEventQuery {
  constructor(
    private readonly repo: string,
    private readonly paths: string[],
    private readonly git: GitRunner = runGit,
  ) {}

  private async show(rev: string, file: string) {
    try {
      return await this.git(this.repo, ['show', `${rev}:${file}`]);
    } catch {
      return '';
    }
  }

  private async mergers(window: TimeWindow) {
    const out = new Map<string, { by: string; at: string }>();
    const log = await this.git(this.repo, [
      'log',
      '--merges',
      `--since=${window.start}`,
      `--format=%H${SEP}%P${SEP}%cn${SEP}%cI`,
    ]);
    for (const line of log.split('\n').filter(Boolean)) {
      const [, parents, by, at] = line.split(SEP);
      const [first, second] = parents.split(' ');
      if (!second) continue;
      const merged = await this.git(this.repo, [
        'rev-list',
        `${first}..${second}`,
      ]);
      for (const sha of merged.split('\n').filter(Boolean))
        if (!out.has(sha)) out.set(sha, { by, at });
    }
    return out;
  }

  async listChanges(window: TimeWindow): Promise<ChangeFeed[]> {
    for (const t of [window.start, window.end])
      if (!Number.isFinite(Date.parse(t))) throw new Error('Invalid window');
    const log = await this.git(this.repo, [
      'log',
      '--no-merges',
      `--since=${window.start}`,
      `--until=${window.end}`,
      `--format=${REC}%H${SEP}%an${SEP}%cn${SEP}%aI${SEP}%cI${SEP}%s`,
      '--name-only',
      '--',
      ...this.paths,
    ]);
    const merges = await this.mergers(window);
    const rows: Fields[] = [];
    for (const record of log.split(REC).filter((r) => r.trim())) {
      const [header, ...files] = record.split('\n');
      const [sha, author, committer, authored, committed, subject] =
        header.split(SEP);
      for (const file of files.filter((f) => /\.ya?ml$/.test(f.trim()))) {
        const path = file.trim();
        const diff = diffManifests(
          await this.show(`${sha}^`, path),
          await this.show(sha, path),
        );
        for (const d of diff)
          rows.push({
            source: 'git',
            sha,
            repo: path,
            object: d.object,
            changes: d.changes,
            author,
            committer,
            authored_at: authored,
            committed_at: committed,
            merged_by: merges.get(sha)?.by ?? null,
            merged_at: merges.get(sha)?.at ?? null,
            message: subject,
          });
      }
    }
    return [{ source: 'git', rows }];
  }
}
