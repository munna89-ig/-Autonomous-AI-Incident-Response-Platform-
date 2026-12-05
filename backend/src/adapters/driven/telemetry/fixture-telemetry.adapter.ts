import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type { FixtureSource } from '../../../domain/fixtures.js';
import { decodeFixture } from './compact.js';

const execFileAsync = promisify(execFile);

let pendingScenarioGen: Promise<void> | null = null;
let pendingCompactGen: Promise<void> | null = null;

async function ensureSimulatedFixture(relPath: string, backendRoot: string) {
  const normalized = relPath.replace(/\\/g, '/');
  if (!normalized.startsWith('simulated/')) return;
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

  if (normalized.includes('demo-')) {
    if (!pendingScenarioGen) {
      pendingScenarioGen = execFileAsync(npmCmd, ['run', 'sample:scenarios'], {
        cwd: backendRoot,
        timeout: 45_000,
      })
        .then(() => undefined)
        .catch(() => undefined)
        .finally(() => {
          pendingScenarioGen = null;
        });
    }
    await pendingScenarioGen;
  } else if (normalized.includes('.compact.json')) {
    if (!pendingCompactGen) {
      pendingCompactGen = execFileAsync(npmCmd, ['run', 'sample:generate'], {
        cwd: backendRoot,
        timeout: 45_000,
      })
        .then(() => undefined)
        .catch(() => undefined)
        .finally(() => {
          pendingCompactGen = null;
        });
    }
    await pendingCompactGen;
  }
}

export class JsonFixtureSource implements FixtureSource {
  constructor(private readonly root: string) {}

  async load(path: string) {
    const root = await realpath(this.root);
    let file: string;
    try {
      file = await realpath(resolve(root, path));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT' && path.replace(/\\/g, '/').startsWith('simulated/')) {
        await ensureSimulatedFixture(path, resolve(root, '..'));
        file = await realpath(resolve(root, path));
      } else {
        throw err;
      }
    }
    const name = relative(root, file);
    if (
      isAbsolute(name) ||
      name === '..' ||
      name.startsWith('..' + sep) ||
      !name.endsWith('.json')
    ) {
      throw new Error('Expected a JSON file inside the fixture directory');
    }
    const bytes = await readFile(file);
    const digest = createHash('sha256').update(bytes).digest('hex');
    return {
      source: name.split(sep).join('/'),
      digest,
      ...decodeFixture(
        JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')),
        name.endsWith('.compact.json'),
      ),
    };
  }
}
