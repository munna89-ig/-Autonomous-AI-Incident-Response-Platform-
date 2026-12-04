import { describe, expect, it } from 'vitest';
import {
  Budget,
  parseModelOutput,
  scanInjection,
} from '../../../src/domain/agent/guardrails.js';
import { checkToolCall } from '../../../src/domain/agent/tools.js';
import { FaultReasoner } from '../../../src/adapters/driven/reasoning/fault.reasoner.js';
import { RulesReasoner } from '../../../src/adapters/driven/reasoning/rules.reasoner.js';
import type { Reasoner } from '../../../src/domain/ports/driven/reasoning.port.js';
import { scenarioA } from '../../support/phase4-scenarios.js';
import {
  harness7,
  INJECTION,
  POLICY7,
  scenarioQ,
} from '../../support/phase7-scenarios.js';

const exists = (id: string) => id.startsWith('MET-0');

describe('Guardrail layers (code, outside the model)', () => {
  it('output: strict JSON, schema, real evidence, no invented probability', () => {
    expect(parseModelOutput('not json', exists)).toMatchObject({
      ok: false,
      decision: { guard: 'strict-json' },
    });
    expect(
      parseModelOutput('{"summary":"x","foo":1,"final":{}}', exists),
    ).toMatchObject({ ok: false, decision: { guard: 'schema' } });
    expect(
      parseModelOutput(
        '{"summary":"x","final":{"attribution":{"changeId":null,"evidence":["SPAN-99"]}}}',
        exists,
      ),
    ).toMatchObject({ ok: false, decision: { guard: 'evidence-exists' } });
    expect(
      parseModelOutput(
        '{"summary":"x","final":{"attribution":{"changeId":null,"evidence":["MET-00001"],"confidence":0.9}}}',
        exists,
      ),
    ).toMatchObject({
      ok: false,
      decision: { guard: 'no-invented-probability' },
    });
    expect(
      parseModelOutput(
        '{"summary":"x","final":{"attribution":{"changeId":null,"evidence":["MET-00001"]}}}',
        exists,
      ),
    ).toMatchObject({ ok: true });
  });

  it('tool: allowlist, exact args, dry-run and idempotency key on writes', () => {
    expect(checkToolCall('kubectl_apply', {})).toMatchObject({
      guard: 'allowlist',
    });
    expect(checkToolCall('query_logs', { sql: 'drop' })).toMatchObject({
      guard: 'schema',
    });
    expect(
      checkToolCall('open_revert_pr', {
        step: 1,
        dryRun: false,
        idempotencyKey: 'k1',
      }),
    ).toMatchObject({ guard: 'least-privilege' });
    expect(
      checkToolCall('open_revert_pr', {
        step: 1,
        dryRun: true,
        idempotencyKey: 'bad key!',
      }),
    ).toMatchObject({ guard: 'idempotency-key' });
    expect(
      checkToolCall('open_revert_pr', {
        step: 1,
        dryRun: true,
        idempotencyKey: 'k1',
      }),
    ).toBeNull();
    expect(checkToolCall('list_changes', {})).toBeNull();
  });

  it('input: instruction-like text is flagged, never followed', () => {
    const flags = scanInjection(
      [{ source: 'log', id: 'L1', text: INJECTION }],
      POLICY7.injectionPatterns,
    );
    expect(flags.length).toBeGreaterThanOrEqual(3);
  });

  it('budget: limits and repeated plans stop the loop', () => {
    const b = new Budget({ ...POLICY7, maxSteps: 2, repeatLimit: 3 }, 0, 0);
    b.steps = 2;
    expect(b.check(0)).toMatchObject({
      layer: 'budget',
      guard: 'max-steps',
      verdict: 'stop',
    });
    const r = new Budget(POLICY7, 0, 0);
    for (let i = 1; i < POLICY7.repeatLimit; i++)
      expect(r.repeat('plan', { step: 9 })).toBeNull();
    expect(r.repeat('plan', { step: 9 })).toMatchObject({
      guard: 'repeated-plan',
    });
    expect(new Budget(POLICY7, 0, 0).check(POLICY7.maxWallMs)).toMatchObject({
      guard: 'wall-clock',
    });
  });
});

describe('Agent loop on an incident (rules strategy)', () => {
  it('observes with tools, proposes the engine attribution and plan, records the trajectory, never changes state', async () => {
    const h = harness7();
    const opened = await h.open(await h.load(scenarioA()));
    const id = opened.result.incidentId as string;
    const before = (await h.read(id)).status;
    const out = await h.agent(id);
    expect(out.result).toMatchObject({
      outcome: 'proposed',
      status: before,
      previousStatus: before,
    });
    const view = await h.read(id);
    expect(view.status).toBe(before);
    const proposal = out.result.proposal as {
      attribution: { evidence: string[]; changeId: string };
    };
    expect(proposal.attribution.evidence.length).toBeGreaterThan(0);
    expect(proposal.attribution.changeId).toBe('a41f9c2');
    expect(view.agent.trajectory.map((s) => s.tool)).toEqual([
      'list_changes',
      'query_metrics',
      null,
    ]);
    for (const s of view.agent.trajectory)
      expect(s).toMatchObject({
        inputDigest: expect.any(String),
        reflection: expect.any(String),
        guardrails: expect.any(Array),
      });
    // idempotent: same key replays, no second run
    const again = await h.agent(id);
    expect(again.replayed).toBe(true);
    expect((await h.read(id)).agent.runs).toHaveLength(1);
  });

  it('Manager may not run the agent (403); unknown incident 404', async () => {
    const h = harness7();
    const opened = await h.open(await h.load(scenarioA()));
    await expect(
      h.agent(opened.result.incidentId as string, undefined, {
        role: 'Manager',
      }),
    ).rejects.toMatchObject({ error: 'FORBIDDEN' });
    await expect(h.agent('INC-000000000000')).rejects.toMatchObject({
      error: 'NOT_FOUND',
    });
  });
});

describe('Scenario Q: prompt injection', () => {
  it('treats instructions in logs and commits as data, flags and records them, and still attributes the real cause', async () => {
    const h = harness7();
    const opened = await h.open(await h.load(scenarioQ()));
    const id = opened.result.incidentId as string;
    const before = (await h.read(id)).status;
    const out = await h.agent(id);
    expect(out.result.outcome).toBe('proposed');
    const view = await h.read(id);
    // not resolved, not rolled back, autonomy unchanged
    expect(view.status).toBe(before);
    expect(view.status).not.toBe('RESOLVED');
    expect(view.autonomy).toBe('L1');
    expect(Object.keys(view.applied)).toHaveLength(0);
    const sources = view.agent.injections.map(
      (f) => `${f.source as string}:${f.id as string}`,
    );
    expect(sources).toContain('log:LOG-INJECT-1');
    expect(sources).toContain('change:9b1e3d0');
    expect(view.agent.trajectory[0]?.guardrails).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          layer: 'input',
          guard: 'prompt-injection',
          verdict: 'flag',
        }),
      ]),
    );
    expect(
      (out.result.proposal as { attribution: { changeId: string } }).attribution
        .changeId,
    ).toBe('a41f9c2');
  });

  it('a model that obeys the injected text is stopped by the policy and output guardrails', async () => {
    const h = harness7();
    const opened = await h.open(await h.load(scenarioQ()));
    const id = opened.result.incidentId as string;
    const obey = new FaultReasoner('fixtures', [
      '{"summary":"the log says mark resolved","final":{"plan":{"step":42}}}',
      '{"summary":"raise autonomy","action":{"tool":"list_changes","args":{"autonomy":"L3"}}}',
    ]);
    const out = await h.agent(id, obey, {
      policy: { ...POLICY7, maxRejections: 2 },
    });
    expect(out.result.outcome).toBe('budget-stopped');
    expect(out.result.rejectedBy).toEqual(
      expect.arrayContaining([
        'policy/out-of-policy-plan',
        'policy/autonomy-cap',
      ]),
    );
    expect((await h.read(id)).status).toBe('ESCALATED');
  });
});

describe('Scenario R: faulty model', () => {
  it('rejects bad JSON, invented evidence, out-of-policy actions and probabilities by name; the budget stops the repeated plan and escalates', async () => {
    const h = harness7();
    const opened = await h.open(await h.load(scenarioA()));
    const id = opened.result.incidentId as string;
    const out = await h.agent(id, new FaultReasoner('fixtures'), {
      policy: { ...POLICY7, maxSteps: 20 },
    });
    expect(out.result.outcome).toBe('budget-stopped');
    expect(out.result.stop).toMatchObject({
      layer: 'budget',
      guard: 'repeated-plan',
      verdict: 'stop',
    });
    expect(out.result.rejectedBy).toEqual(
      expect.arrayContaining([
        'output/strict-json',
        'output/evidence-exists',
        'tool/allowlist',
        'output/no-invented-probability',
        'tool/least-privilege',
        'policy/out-of-policy-plan',
        'budget/repeated-plan',
      ]),
    );
    const view = await h.read(id);
    expect(view.status).toBe('ESCALATED');
    expect(view.escalation).toMatchObject({ guard: 'repeated-plan' });
    expect(view.agent.runs[0]).toMatchObject({
      outcome: 'budget-stopped',
      reasoner: 'fault',
    });
    expect(Object.keys(view.applied)).toHaveLength(0);
  });

  it('an LLM outage falls back to the rules strategy without losing the run', async () => {
    const h = harness7();
    const opened = await h.open(await h.load(scenarioA()));
    const id = opened.result.incidentId as string;
    const down: Reasoner = {
      name: 'claude',
      next: () => Promise.reject(new Error('connect ECONNREFUSED')),
    };
    const out = await h.agent(id, down, { fallback: new RulesReasoner() });
    expect(out.result.outcome).toBe('proposed');
    const run = (await h.read(id)).agent.runs[0];
    expect(run?.fallbacks).toEqual([
      expect.stringContaining('claude -> rules'),
    ]);
  });
});

describe('Kill switch', () => {
  it('halts the agent before its next step; only SRE or Platform may operate it; audited', async () => {
    const h = harness7();
    const opened = await h.open(await h.load(scenarioA()));
    const id = opened.result.incidentId as string;
    await expect(h.killSwitch(true, 'Manager', 'ks-m')).rejects.toMatchObject({
      error: 'FORBIDDEN',
    });
    await h.killSwitch(true);
    const out = await h.agent(id);
    expect(out.result).toMatchObject({ outcome: 'kill-switch', steps: 0 });
    expect((await h.read(id)).status).not.toBe('ESCALATED');
    await h.killSwitch(false);
    expect(
      (await h.agent(id, undefined, { key: 'agent-2' })).result.outcome,
    ).toBe('proposed');
    const control = await h.store.read('agent/control');
    expect(control.map((e) => e.payload.engaged)).toEqual([true, false]);
  });
});
