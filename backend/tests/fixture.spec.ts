import { describe, expect, it } from 'vitest';
import { decodeFixture } from '../src/adapters/outbound/fixtures/compact.js';

const compact = {
  window: { start: '2026-12-03T23:59:59+06:00' },
  request_observations: {
    columns: ['outcome', 'merchant', 'timestamp'],
    rows: [
      ['success', 'M-test', 0],
      ['error', 'M-next', 2],
    ],
  },
  trace_spans: [{ trace_id: 'abc' }],
};

describe('compact fixture contract', () => {
  it('uses declared columns, derives IDs and handles midnight in Bangladesh', () => {
    const { observations, evidence } = decodeFixture(compact);
    expect(observations).toEqual([
      {
        outcome: 'success',
        merchant: 'M-test',
        timestamp: '2026-12-03T23:59:59+06:00',
        id: 'REQ-00001',
      },
      {
        outcome: 'error',
        merchant: 'M-next',
        timestamp: '2026-12-04T00:00:01+06:00',
        id: 'REQ-00002',
      },
    ]);
    expect(evidence).toEqual({
      window: compact.window,
      trace_spans: compact.trace_spans,
    });
  });
  it('preserves standalone agentic evidence', () => {
    const faults = [{ output: 'bad json' }];
    expect(decodeFixture(faults)).toEqual({
      evidence: faults,
      observations: [],
    });
    expect(() => decodeFixture(faults, true)).toThrow(/Missing/);
  });
  it('rejects malformed rows and implicit timezones', () => {
    expect(() =>
      decodeFixture({ ...compact, window: { start: '2026-12-03' } }),
    ).toThrow(/timezone/);
    expect(() =>
      decodeFixture({
        ...compact,
        request_observations: {
          columns: ['timestamp', 'outcome'],
          rows: [[0]],
        },
      }),
    ).toThrow(/width/);
  });
});
