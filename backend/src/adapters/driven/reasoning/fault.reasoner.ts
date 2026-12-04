import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ModelTurn,
  Reasoner,
  ReasonerContext,
} from '../../../domain/ports/driven/reasoning.port.js';

/** Replays fixtures/agentic/llm-faults.json: each step returns the next scripted raw output. */
export class FaultReasoner implements Reasoner {
  readonly name = 'fault';
  private readonly turns: string[];
  constructor(fixtureDirectory = 'fixtures', turns?: string[]) {
    this.turns =
      turns ??
      (
        JSON.parse(
          readFileSync(
            join(fixtureDirectory, 'agentic', 'llm-faults.json'),
            'utf8',
          ),
        ) as { turns: string[] }
      ).turns;
  }
  next(ctx: ReasonerContext): Promise<ModelTurn> {
    const raw = this.turns[Math.min(ctx.step - 1, this.turns.length - 1)] ?? '';
    if (raw === '!outage')
      return Promise.reject(new Error('fault adapter: simulated LLM outage'));
    return Promise.resolve({
      raw,
      tokens: { input: 800, output: 60 },
      model: 'fault-replay',
    });
  }
}
