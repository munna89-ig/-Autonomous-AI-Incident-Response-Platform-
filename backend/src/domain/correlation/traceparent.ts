/** W3C Trace Context `traceparent`: version-traceid-parentid-flags. */
const TRACEPARENT =
  /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

export type TraceparentResult =
  | { valid: true; traceId: string; parentId: string; sampled: boolean }
  | { valid: false; reason: string };

export function parseTraceparent(header: string): TraceparentResult {
  const m = TRACEPARENT.exec(header.trim());
  if (!m) return { valid: false, reason: 'malformed traceparent' };
  const [, version, traceId, parentId, flags] = m;
  if (version === 'ff') return { valid: false, reason: 'forbidden version ff' };
  if (/^0+$/.test(traceId))
    return { valid: false, reason: 'all-zero trace-id' };
  if (/^0+$/.test(parentId))
    return { valid: false, reason: 'all-zero parent-id' };
  return {
    valid: true,
    traceId,
    parentId,
    sampled: (parseInt(flags, 16) & 1) === 1,
  };
}

export function isTraceId(value: string) {
  return /^[0-9a-f]{32}$/.test(value) && !/^0+$/.test(value);
}
