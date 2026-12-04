import { describe, expect, it } from 'vitest';
import { DeterministicRulesReasoningAdapter } from '../../../src/adapters/driven/reasoning/deterministic-rules.adapter.js';
import { harness, scenarioF } from '../../support/phase5-scenarios.js';

describe('opening an incident with a background agent scheduler', () => {
  it('returns once the incident is stored and runs the agent afterwards', async () => {
    const tasks: (() => Promise<unknown>)[] = [];
    const h = harness(undefined, {
      reasoning: new DeterministicRulesReasoningAdapter(),
      defer: (task) => tasks.push(task),
    });
    const stream = await h.load(scenarioF());
    const opened = await h.open(stream, { autonomy: 'L3' });
    const id = opened.result.incidentId as string;

    expect(opened.created).toBe(true);
    expect(opened.result.agentRun).toEqual({
      runId: `auto-${id}`,
      status: 'started',
    });
    expect(tasks).toHaveLength(1);
    expect(await h.store.read(`agent/auto-${id}`)).toHaveLength(0);

    await tasks[0]();
    const run = await h.store.read(`agent/auto-${id}`);
    expect(run.some((e) => e.type === 'agent.step')).toBe(true);
    // The incident itself is unchanged by the deferred run.
    expect((await h.read(id)).status).toBe('AWAITING_APPROVAL');
  });

  it('still runs inline when no scheduler is given', async () => {
    const h = harness(undefined, {
      reasoning: new DeterministicRulesReasoningAdapter(),
    });
    const stream = await h.load(scenarioF());
    const opened = await h.open(stream, { autonomy: 'L3' });
    expect(opened.result.agentRun).toMatchObject({ steps: expect.any(Number) });
  });
});
