import type { Json } from '../entities/audit-event.entity.js';
import type { FailureMode } from './failure-modes.js';

/**
 * Failure mechanisms: how a field change on a control-plane object shows up in
 * the data plane. Attribution ranks changes by whether the observed failure
 * signature matches the mechanism, never by how recent the change is.
 */
export interface Mechanism {
  id: string;
  description: string;
  appliesTo(kind: string, path: string): boolean;
  /** true: the change tightened the limit; false: it loosened it; undefined: no direction. */
  restrictive(from: Json, to: Json): boolean | undefined;
  expects: {
    modes: FailureMode[];
    reporter: 'source-only' | 'both';
    counters: string[];
  };
}

/** Durations like 250ms, 5s, 1m, 1.5s, or plain numbers (taken as given). */
export function magnitude(v: Json): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v !== 'string') return undefined;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m|h)?\s*$/.exec(v);
  if (!m) return undefined;
  const scale = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[m[2] ?? ''] ?? 1;
  return Number(m[1]) * scale;
}

const lowered = (from: Json, to: Json) => {
  const a = magnitude(from);
  const b = magnitude(to);
  return a === undefined || b === undefined ? undefined : b < a;
};

const meshKinds = new Set(['DestinationRule', 'EnvoyFilter', 'Sidecar']);
const appKinds = new Set(['Deployment', 'Rollout', 'StatefulSet']);

export const MECHANISMS: readonly Mechanism[] = [
  {
    id: 'connection-pool-max-connections',
    description:
      'maxConnections caps the TCP pool to the upstream: upstream_cx_overflow fires first and requests queue; once the pending queue is also full Envoy rejects with 503 UO, counted by upstream_rq_pending_overflow, at the caller sidecar only',
    appliesTo: (k, p) =>
      meshKinds.has(k) && p.endsWith('connectionPool.tcp.maxConnections'),
    restrictive: lowered,
    expects: {
      modes: ['UO'],
      reporter: 'source-only',
      counters: ['upstream_cx_overflow', 'upstream_rq_pending_overflow'],
    },
  },
  {
    id: 'connection-pool-pending-requests',
    description:
      'http1MaxPendingRequests bounds the queue in front of the pool: overflowing it returns 503 UO counted by upstream_rq_pending_overflow',
    appliesTo: (k, p) =>
      meshKinds.has(k) &&
      p.endsWith('connectionPool.http.http1MaxPendingRequests'),
    restrictive: lowered,
    expects: {
      modes: ['UO'],
      reporter: 'source-only',
      counters: ['upstream_rq_pending_overflow'],
    },
  },
  {
    id: 'connection-pool-max-requests',
    description:
      'http2MaxRequests / maxRequestsPerConnection bound concurrent requests: overflow returns 503 UO at the caller sidecar',
    appliesTo: (k, p) =>
      meshKinds.has(k) &&
      /connectionPool\.http\.(http2MaxRequests|maxRequestsPerConnection|maxConcurrentStreams)$/.test(
        p,
      ),
    restrictive: lowered,
    expects: {
      modes: ['UO'],
      reporter: 'source-only',
      counters: ['upstream_rq_pending_overflow'],
    },
  },
  {
    id: 'outlier-detection',
    description:
      'outlier detection ejects upstream hosts; with every host ejected the caller sidecar returns 503 UH (no healthy upstream)',
    appliesTo: (k, p) => meshKinds.has(k) && /outlierDetection\./.test(p),
    // Direction depends on the field (fewer errors to eject vs longer ejection), so it is not judged.
    restrictive: () => undefined,
    expects: {
      modes: ['UH'],
      reporter: 'source-only',
      counters: [
        'outlier_detection_ejections_active',
        'upstream_cx_none_healthy',
      ],
    },
  },
  {
    id: 'connection-termination',
    description:
      'idle timeouts, keepalive, maximum connection duration or TLS mode changes terminate upstream connections mid-request: 503 UC at the caller sidecar',
    appliesTo: (k, p) =>
      meshKinds.has(k) &&
      /(idleTimeout|tcpKeepalive|maxConnectionDuration|tls\.mode)/.test(p),
    restrictive: () => undefined,
    expects: {
      modes: ['UC'],
      reporter: 'source-only',
      counters: ['upstream_cx_destroy_remote_with_active_rq'],
    },
  },
  {
    id: 'route-timeout',
    description:
      'a shorter route timeout cancels slow requests: 504 UT (deadline exceeded) at the caller sidecar',
    appliesTo: (k, p) =>
      k === 'VirtualService' && /(^|\.)(timeout|perTryTimeout)$/.test(p),
    restrictive: lowered,
    expects: {
      modes: ['UT'],
      reporter: 'source-only',
      counters: ['upstream_rq_timeout'],
    },
  },
  {
    id: 'retry-policy',
    description:
      'retry policy changes amplify load (more attempts) or surface exhaustion as URX',
    appliesTo: (k, p) => k === 'VirtualService' && /retries\./.test(p),
    restrictive: () => undefined,
    expects: {
      modes: ['URX'],
      reporter: 'source-only',
      counters: ['upstream_rq_retry', 'upstream_rq_retry_overflow'],
    },
  },
  {
    id: 'local-rate-limit',
    description:
      'a lower local rate-limit token bucket sheds requests with 429 RL',
    appliesTo: (k, p) =>
      (k === 'EnvoyFilter' || meshKinds.has(k)) &&
      /(local_rate_limit|token_bucket|max_tokens|tokens_per_fill|rateLimit)/i.test(
        p,
      ),
    restrictive: lowered,
    expects: { modes: ['RL'], reporter: 'source-only', counters: [] },
  },
  {
    id: 'application-release',
    description:
      'a new application revision that returns errors produces genuine 5xx at both reporters on the released service',
    appliesTo: (k, p) =>
      appKinds.has(k) && /(image|template|containers|env|args|command)/.test(p),
    restrictive: () => undefined,
    expects: { modes: ['upstream-5xx'], reporter: 'both', counters: [] },
  },
  {
    id: 'application-config',
    description:
      'a feature-flag flip or ConfigMap patch changes application behaviour: genuine 5xx at both reporters on the owning service',
    appliesTo: (k) => k === 'FeatureFlag' || k === 'ConfigMap',
    restrictive: () => undefined,
    expects: { modes: ['upstream-5xx'], reporter: 'both', counters: [] },
  },
];

export function mechanismFor(kind: string, path: string) {
  return MECHANISMS.find((m) => m.appliesTo(kind, path));
}

export function expectedSignature(m: Mechanism) {
  return m.expects.reporter === 'both'
    ? `${m.expects.modes.join('/')} at both reporters`
    : `${m.expects.modes.join('/')} at reporter=source only`;
}
