import type { Fields, Json } from '../entities/audit-event.entity.js';

export function isObject(v: Json | undefined): v is Fields {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Accepts an array of objects or a compact { columns, rows } table. */
export function rows(value: Json | undefined): Fields[] {
  if (Array.isArray(value)) return value.filter(isObject);
  if (
    isObject(value) &&
    Array.isArray(value.columns) &&
    Array.isArray(value.rows)
  ) {
    const cols = value.columns.map(String);
    return value.rows
      .filter((r): r is Json[] => Array.isArray(r))
      .map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i] ?? null])));
  }
  return [];
}

export function num(v: Json | undefined): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() && Number.isFinite(+v)) return +v;
  return undefined;
}

export const rowId = (prefix: string, i: number) =>
  `${prefix}-${String(i + 1).padStart(5, '0')}`;

/** Instant from an ISO string with an explicit zone, or seconds offset from `base`. */
export function instant(v: Json | undefined, base?: number) {
  if (typeof v === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(v)) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : undefined;
  }
  const n = num(v);
  return n !== undefined && base !== undefined ? base + n * 1000 : undefined;
}

/** Times are stored in UTC and displayed in Bangladesh Standard Time (UTC+6). */
export function timeRecord(ms: number | undefined) {
  if (ms === undefined) return undefined;
  return {
    utc: new Date(ms).toISOString(),
    bst: new Date(ms + 6 * 3600_000)
      .toISOString()
      .replace(/(?:\.000)?Z$/, '+06:00'),
  };
}

export function windowStart(evidence: Json) {
  const w = isObject(evidence) ? evidence.window : undefined;
  const s = isObject(w) ? w.start : undefined;
  return typeof s === 'string' ? instant(s) : undefined;
}
