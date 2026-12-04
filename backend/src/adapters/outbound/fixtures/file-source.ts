import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { FixtureSource } from '../../../domain/fixtures.js';
import { decodeFixture } from './compact.js';

export class JsonFixtureSource implements FixtureSource {
  constructor(private readonly root: string) {}

  async load(path: string) {
    const root = await realpath(this.root);
    const file = await realpath(resolve(root, path));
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
