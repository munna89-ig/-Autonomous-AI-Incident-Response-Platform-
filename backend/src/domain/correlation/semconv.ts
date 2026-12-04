import type { Fields, Json } from '../entities/audit-event.entity.js';

/**
 * Anti-corruption layer for OpenTelemetry semantic conventions. Old (pre-1.20)
 * and vendor attribute names are rewritten to the current stable names at the
 * boundary, so the correlation core only ever sees one vocabulary.
 */
export const SEMCONV_RENAMES: Readonly<Record<string, string>> = {
  'http.status_code': 'http.response.status_code',
  'http.method': 'http.request.method',
  'http.url': 'url.full',
  'http.target': 'url.path',
  'http.route': 'http.route',
  'net.peer.name': 'server.address',
  'net.peer.port': 'server.port',
  'net.host.name': 'server.address',
  'http.user_agent': 'user_agent.original',
  'http.request_id': 'http.request.header.x-request-id',
  x_request_id: 'http.request.header.x-request-id',
  'x-request-id': 'http.request.header.x-request-id',
  request_id: 'http.request.header.x-request-id',
  destination_service_name: 'peer.service',
  source_workload: 'service.name',
  service_name: 'service.name',
};

export function normalizeAttributes(attrs: Fields): {
  attributes: Fields;
  renamed: string[];
} {
  const attributes: Fields = {};
  const renamed: string[] = [];
  for (const [key, value] of Object.entries(attrs)) {
    const target = SEMCONV_RENAMES[key];
    if (target && target !== key) {
      // The current name wins when both are present.
      if (!(target in attrs)) attributes[target] = value;
      renamed.push(key);
    } else attributes[key] = value;
  }
  return { attributes, renamed };
}

export function str(value: Json | undefined): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

/** Service names are compared lower-case with Kubernetes namespace suffixes removed. */
export function normalizeService(value: Json | undefined): string | undefined {
  const s = str(value)?.toLowerCase();
  return s?.replace(/\.(svc|cluster\.local).*$/, '').split('.')[0];
}

export type SpanKind =
  'CLIENT' | 'SERVER' | 'INTERNAL' | 'PRODUCER' | 'CONSUMER' | 'UNSPECIFIED';

export function normalizeKind(value: Json | undefined): SpanKind {
  const raw = str(value)
    ?.toUpperCase()
    .replace(/^SPAN_KIND_/, '');
  if (raw === '2') return 'SERVER';
  if (raw === '3') return 'CLIENT';
  return (
    (['CLIENT', 'SERVER', 'INTERNAL', 'PRODUCER', 'CONSUMER'] as const).find(
      (k) => k === raw,
    ) ?? 'UNSPECIFIED'
  );
}
