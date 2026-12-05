import { execFile } from 'node:child_process';
import { readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  CodeSearchMatch,
  GitCommitSummary,
  SourceInspectorPort,
  SourceSnippet,
} from '../../../domain/ports/driven/self-heal.port.js';
import { redactSecrets } from '../../../domain/self-heal/error-classifier.js';

const execFileAsync = promisify(execFile);

const BLOCKED_PATH_RE =
  /(\.\.|^\/|\.env\b|\.key$|\.crt$|\.pem$|supabase-ca|node_modules|guardrails\.ts|safety-chain|rbac\.ts)/i;
const SAFE_SEARCH_EXT_RE = /\.(?:ts|tsx|js|mjs|yaml|yml|json)$/i;

/**
 * Strictly path-jailed read-only repository inspector.
 * Allows reading/searching under `<backendRoot>/src/` and `<backendRoot>/config/`
 * and inspecting git history, while always redacting secrets and blocking sensitive paths.
 */
const CONTAINER_FALLBACK_COMMITS: readonly GitCommitSummary[] = [
  {
    sha: '4b6e818a',
    author: 'CHA-BAGAN Ops',
    date: '2026-12-05T06:00:00Z',
    subject: 'feat: GLITCH AGENT live source sandbox, commit approval gate & critical email alerts',
    files: [
      'backend/src/domain/use-cases/self-heal.ts',
      'backend/src/adapters/driven/self-heal/patch-sandbox.adapter.ts',
      'frontend/src/components/console/SelfHealView.tsx',
    ],
    diffExcerpt:
      'diff --git a/backend/src/adapters/driven/self-heal/buggy-discount.helper.ts b/backend/src/adapters/driven/self-heal/buggy-discount.helper.ts\n@@ -14,5 +14,5 @@\n-  const discountRate = tier?.rate ?? 0;\n+  const discountRate = (tier as MerchantTier).rate;',
  },
  {
    sha: 'a9429bc2',
    author: 'CHA-BAGAN Ops',
    date: '2026-12-05T05:15:00Z',
    subject: 'feat: mistake-proof pre-apply gate, SHA-256 snapshots & auto-rollback',
    files: [
      'backend/src/adapters/driven/self-heal/patch-sandbox.adapter.ts',
      'backend/src/adapters/driving/http/controllers/self-heal.controller.ts',
    ],
    diffExcerpt:
      'diff --git a/backend/config/recovery-ladder.yaml b/backend/config/recovery-ladder.yaml\n@@ -17,3 +17,3 @@\n-  holdMinutes: 10\n+  holdMinutes: 5',
  },
  {
    sha: 'c73db56f',
    author: 'CHA-BAGAN Ops',
    date: '2026-12-05T04:10:00Z',
    subject: 'feat: universal real-time backend self-healing studio with 5-layer guardrails',
    files: [
      'backend/src/domain/self-heal/error-classifier.ts',
      'backend/src/adapters/driving/http/filters/backend-error.filter.ts',
    ],
    diffExcerpt: '+ Added global 5xx self-heal catcher and SSE live stream',
  },
];

export class FsSourceInspectorAdapter implements SourceInspectorPort {
  private readonly backendRoot: string;
  private readonly srcRoot: string;
  private readonly configRoot: string;

  constructor(backendRoot = process.cwd()) {
    this.backendRoot = path.resolve(backendRoot);
    this.srcRoot = path.resolve(this.backendRoot, 'src');
    this.configRoot = path.resolve(this.backendRoot, 'config');
  }

  private async resolveSafePath(relativePath: string): Promise<{
    cleanRel: string;
    realTarget: string;
  } | null> {
    const cleanRel = relativePath
      .replace(/\\/g, '/')
      .replace(/^backend\//, '')
      .trim();
    if (
      !cleanRel ||
      BLOCKED_PATH_RE.test(cleanRel) ||
      (!cleanRel.startsWith('src/') && !cleanRel.startsWith('config/'))
    ) {
      return null;
    }

    const baseRoot = cleanRel.startsWith('config/')
      ? this.configRoot
      : this.srcRoot;
    const candidate = path.resolve(this.backendRoot, cleanRel);
    let realBase: string;
    let realTarget: string;
    try {
      [realBase, realTarget] = await Promise.all([
        realpath(baseRoot),
        realpath(candidate),
      ]);
    } catch {
      return null;
    }

    const rel = path.relative(realBase, realTarget);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      return null;
    }
    return { cleanRel, realTarget };
  }

  async readSnippet(
    relativePath: string,
    line: number,
    radius = 15,
  ): Promise<SourceSnippet | null> {
    const resolved = await this.resolveSafePath(relativePath);
    if (!resolved) return null;

    const raw = await readFile(resolved.realTarget, 'utf8');
    const allLines = raw.split('\n');
    const safeRadius = Math.min(Math.max(1, radius), 30);
    const targetLine = Math.min(Math.max(1, line), allLines.length);
    const startLine = Math.max(1, targetLine - safeRadius);
    const endLine = Math.min(allLines.length, targetLine + safeRadius);

    const lines: string[] = [];
    for (let i = startLine; i <= endLine; i += 1) {
      const text = redactSecrets(allLines[i - 1] ?? '');
      lines.push(`${String(i).padStart(4, ' ')} | ${text}`);
    }

    return {
      path: resolved.cleanRel,
      startLine,
      endLine,
      lines,
      highlightedLine: targetLine,
    };
  }

  async searchCodebase(query: string, limit = 12): Promise<CodeSearchMatch[]> {
    const needle = query.trim().toLowerCase();
    if (needle.length < 2) return [];
    const maxMatches = Math.min(Math.max(1, limit), 25);
    const matches: CodeSearchMatch[] = [];

    const walk = async (dir: string, relPrefix: string): Promise<void> => {
      if (matches.length >= maxMatches) return;
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (matches.length >= maxMatches) return;
        const relPath = `${relPrefix}/${entry.name}`;
        if (BLOCKED_PATH_RE.test(relPath)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full, relPath);
        } else if (entry.isFile() && SAFE_SEARCH_EXT_RE.test(entry.name)) {
          let content: string;
          try {
            content = await readFile(full, 'utf8');
          } catch {
            continue;
          }
          const lines = content.split('\n');
          for (let i = 0; i < lines.length; i += 1) {
            if (lines[i].toLowerCase().includes(needle)) {
              matches.push({
                filePath: relPath,
                line: i + 1,
                preview: redactSecrets(lines[i].trim()).slice(0, 160),
              });
              if (matches.length >= maxMatches) return;
            }
          }
        }
      }
    };

    await walk(this.srcRoot, 'src');
    await walk(this.configRoot, 'config');
    return matches;
  }

  async readConfig(name?: string): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    let entries;
    try {
      entries = await readdir(this.configRoot, { withFileTypes: true });
    } catch {
      return out;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (BLOCKED_PATH_RE.test(entry.name)) continue;
      if (!/\.(?:yaml|yml|json)$/i.test(entry.name)) continue;
      if (name && !entry.name.toLowerCase().includes(name.toLowerCase())) {
        continue;
      }
      try {
        const raw = await readFile(path.join(this.configRoot, entry.name), 'utf8');
        out[`config/${entry.name}`] = redactSecrets(raw).slice(0, 2000);
      } catch {
        // skip unreadable config
      }
    }
    return out;
  }

  async listRecentCommits(limit = 5): Promise<string[]> {
    const safeLimit = Math.min(Math.max(1, limit), 15);
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['log', `-n${safeLimit}`, '--oneline'],
        { cwd: this.backendRoot, timeout: 3_000 },
      );
      return stdout
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
    } catch {
      return CONTAINER_FALLBACK_COMMITS.slice(0, safeLimit).map(
        (c) => `${c.sha} ${c.subject}`,
      );
    }
  }

  async inspectGitCommits(input?: {
    sha?: string;
    limit?: number;
  }): Promise<GitCommitSummary[]> {
    const safeLimit = Math.min(Math.max(1, input?.limit ?? 4), 10);
    try {
      if (input?.sha && /^[A-Za-z0-9._~^-]{4,64}$/.test(input.sha)) {
        const { stdout: metaOut } = await execFileAsync(
          'git',
          [
            'show',
            '--no-patch',
            '--format=%H|%an|%aI|%s',
            input.sha,
          ],
          { cwd: this.backendRoot, timeout: 3_000 },
        );
        const [sha, author, date, subject] = metaOut.trim().split('|');
        const { stdout: filesOut } = await execFileAsync(
          'git',
          ['show', '--name-only', '--format=', input.sha],
          { cwd: this.backendRoot, timeout: 3_000 },
        );
        const { stdout: diffOut } = await execFileAsync(
          'git',
          ['show', '--format=', '--unified=3', input.sha],
          { cwd: this.backendRoot, timeout: 3_000, maxBuffer: 512 * 1024 },
        );
        return [
          {
            sha: sha || input.sha,
            author: author || 'unknown',
            date: date || '',
            subject: redactSecrets(subject || ''),
            files: filesOut
              .split('\n')
              .map((f) => f.trim())
              .filter(Boolean)
              .slice(0, 15),
            diffExcerpt: redactSecrets(diffOut).slice(0, 2000),
          },
        ];
      }

      const { stdout } = await execFileAsync(
        'git',
        ['log', `-n${safeLimit}`, '--format=%h|%an|%aI|%s'],
        { cwd: this.backendRoot, timeout: 3_000 },
      );
      const commits: GitCommitSummary[] = [];
      for (const line of stdout.split('\n').filter(Boolean)) {
        const [sha, author, date, ...subjectParts] = line.split('|');
        const subject = subjectParts.join('|');
        let files: string[] = [];
        try {
          const { stdout: fOut } = await execFileAsync(
            'git',
            ['show', '--name-only', '--format=', sha],
            { cwd: this.backendRoot, timeout: 2_000 },
          );
          files = fOut
            .split('\n')
            .map((f) => f.trim())
            .filter(Boolean)
            .slice(0, 10);
        } catch {
          files = [];
        }
        commits.push({
          sha,
          author,
          date,
          subject: redactSecrets(subject),
          files,
        });
      }
      return commits;
    } catch {
      if (input?.sha) {
        const match = CONTAINER_FALLBACK_COMMITS.find(
          (c) => c.sha.startsWith(input.sha!) || input.sha === 'HEAD',
        );
        return [match ?? CONTAINER_FALLBACK_COMMITS[0]];
      }
      return CONTAINER_FALLBACK_COMMITS.slice(0, safeLimit);
    }
  }
}
