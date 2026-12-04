import type { Fields, Json } from '../../../domain/events.js';
import type { Observation } from '../../../domain/fixtures.js';

function isObject(value: Json | undefined): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function atBangladeshTime(instant: number): string {
  return new Date(instant + 6 * 3600_000)
    .toISOString()
    .replace(/(?:\.000)?Z$/, '+06:00');
}

export function decodeFixture(
  data: Json,
  requireObservations = false,
): { evidence: Json; observations: Observation[] } {
  if (!isObject(data) || !('request_observations' in data)) {
    if (requireObservations)
      throw new Error('Missing request_observations in compact fixture');
    return { evidence: data, observations: [] };
  }
  const { request_observations: table, ...evidence } = data;
  if (Array.isArray(table)) {
    const seen = new Set<string>();
    const observations = table.map((row, index) => {
      if (
        !isObject(row) ||
        typeof row.outcome !== 'string' ||
        typeof row.timestamp !== 'string' ||
        !/(?:Z|[+-]\d{2}:\d{2})$/.test(row.timestamp) ||
        !Number.isFinite(Date.parse(row.timestamp))
      ) {
        throw new Error('Invalid named observation at row ' + (index + 1));
      }
      const id = row.id ?? 'REQ-' + String(index + 1).padStart(5, '0');
      if (typeof id !== 'string' || !id || seen.has(id))
        throw new Error('Invalid or duplicate observation ID');
      seen.add(id);
      return {
        ...row,
        id,
        outcome: row.outcome,
        timestamp: atBangladeshTime(Date.parse(row.timestamp)),
      };
    });
    return { observations, evidence };
  }
  if (
    !isObject(table) ||
    !Array.isArray(table.columns) ||
    !Array.isArray(table.rows)
  ) {
    throw new Error('Expected request_observations.columns and rows arrays');
  }
  const columns = table.columns;
  if (
    !columns.every((c): c is string => typeof c === 'string' && c.length > 0) ||
    new Set(columns).size !== columns.length ||
    columns.includes('id') ||
    !columns.includes('timestamp') ||
    !columns.includes('outcome')
  ) {
    throw new Error(
      'Invalid observation columns (expected unique names, timestamp and outcome)',
    );
  }
  const start = isObject(data.window) && data.window.start;
  if (
    typeof start !== 'string' ||
    !/(Z|[+-]\d\d:\d\d)$/.test(start) ||
    !Number.isFinite(Date.parse(start))
  ) {
    throw new Error('Expected window.start with an explicit timezone');
  }
  const startMs = Date.parse(start);
  const observations = table.rows.map((row, i) => {
    if (!Array.isArray(row) || row.length !== columns.length)
      throw new Error(`Invalid width at row ${i + 1}`);
    const fields: Fields = Object.fromEntries(
      columns.map((c, index) => [c, row[index]]),
    );
    const offset = fields.timestamp;
    if (
      typeof offset !== 'number' ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      typeof fields.outcome !== 'string'
    ) {
      throw new Error(`Invalid timestamp or outcome at row ${i + 1}`);
    }
    return {
      ...fields,
      outcome: fields.outcome,
      id: `REQ-${String(i + 1).padStart(5, '0')}`,
      timestamp: atBangladeshTime(startMs + offset * 1000),
    };
  });
  return { observations, evidence };
}
