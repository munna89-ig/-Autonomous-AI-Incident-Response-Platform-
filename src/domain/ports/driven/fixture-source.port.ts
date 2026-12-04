import type { Fixture } from '../../entities/observation.entity.js';
export interface FixtureSource {
  load(path: string): Promise<Fixture>;
}
