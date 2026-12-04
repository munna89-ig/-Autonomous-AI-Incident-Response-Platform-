import type { Fields, Json } from './events.js';

export interface Observation extends Fields {
  id: string;
  timestamp: string;
  outcome: string;
}

export interface Fixture {
  source: string;
  digest: string;
  evidence: Json;
  observations: Observation[];
}

export interface FixtureSource {
  load(path: string): Promise<Fixture>;
}
