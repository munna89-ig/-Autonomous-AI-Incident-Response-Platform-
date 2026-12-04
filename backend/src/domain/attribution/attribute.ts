import type { Json } from '../entities/audit-event.entity.js';
import type {
  CLog,
  CSpan,
  EvidenceGap,
  OrphanClientSpan,
} from '../correlation/correlate.js';
import { normalizeService, str } from '../correlation/semconv.js';
import {
  describeField,
  type ChangeEvent,
  type ChangeHistoryGap,
  type FieldChange,
  type SourceSearch,
} from './change-events.js';
import {
  citeFailures,
  MODE_LABELS,
  type FailureEvidence,
  type FailureMode,
  type FailureProfile,
} from './failure-modes.js';
import {
  expectedSignature,
  mechanismFor,
  type Mechanism,
} from './mechanisms.js';
import { isObject, num, rowId, rows, timeRecord } from './rows.js';

export interface Citation {
  kind: 'metric' | 'log' | 'trace' | 'counter' | 'change' | 'pod' | 'request';
  id: string;
  detail: string;
  link?: string;
}

export interface PodState {
  id: string;
  pod: string;
  service?: string;
  phase?: string;
  reason?: string;
  ready: boolean;
  restarts?: number;
}

export function podStates(evidence: Json): PodState[] {
  const ev = isObject(evidence) ? evidence : {};
  return rows(ev.pod_status ?? ev.pods).flatMap((r, i) => {
    const pod = str(r.pod ?? r.name);
    if (!pod) return [];
    const reason = str(r.reason ?? r.state ?? r.status);
    const ready =
      r.ready === true ||
      (r.ready === undefined && !/crash|error|oom|backoff/i.test(reason ?? ''));
    return [
      {
        id: str(r.id) ?? rowId('POD', i),
        pod,
        service: normalizeService(r.service ?? r.app ?? r.workload),
        phase: str(r.phase),
        reason,
        ready,
        restarts: num(r.restarts ?? r.restart_count),
      },
    ];
  });
}

export interface Candidate {
  rank: number;
  change: {
    id: string;
    source: string;
    object: string;
    fields: string[];
    message?: string;
    author?: string;
    merger?: string;
    actor?: string;
    principals: { name: string; kind: string; role: string }[];
    times: ChangeEvent['times'];
    effectiveBasis: string;
  };
  target?: string;
  mechanism?: string;
  expected?: string;
  expectedModes: FailureMode[];
  explainedFailures: number;
  explainedShare: number;
  countersMatched: string[];
  corroboratedBy: string[];
  verdict: 'attributed' | 'contributing' | 'ruled-out' | 'unresolved';
  reason: string;
}

export interface AttributionConfig {
  effectiveGraceSeconds: number;
  minExplainedShare: number;
}

export interface AttributionContext {
  profile: FailureProfile;
  failures: FailureEvidence;
  changes: ChangeEvent[];
  changeGaps: ChangeHistoryGap[];
  searched: SourceSearch[];
  /** Control-plane object (Kind/name) -> owning service, from the catalog. */
  objectService: Record<string, string>;
  services: Set<string>;
  onset?: number;
  spans: CSpan[];
  orphans: OrphanClientSpan[];
  logs: CLog[];
  correlationGaps: EvidenceGap[];
  metricGaps: string[];
  pods: PodState[];
  link: (kind: Citation['kind'], id: string) => string | undefined;
  config: AttributionConfig;
}

function principals(c: ChangeEvent) {
  const out: Candidate['change']['principals'] = [];
  const add = (p: ChangeEvent['author'], role: string) =>
    p && out.push({ name: p.name, kind: p.kind, role });
  add(c.author, 'author');
  add(c.committer, 'committer');
  add(c.merger, 'merger');
  add(c.actor, 'applied-by');
  return out;
}

function changeSummary(c: ChangeEvent, fields: FieldChange[]) {
  return {
    id: c.id,
    source: c.source,
    object: c.object,
    fields: fields.map(describeField),
    message: c.message,
    author: c.author?.name,
    merger: c.merger?.name,
    actor: c.actor?.name,
    principals: principals(c),
    times: c.times,
    effectiveBasis: c.effectiveBasis,
  };
}

function fmt(ms: number | undefined) {
  return ms === undefined ? 'unknown time' : timeRecord(ms)!.bst;
}

/** Evaluates one change against the observed failure signature. */
function evaluate(
  c: ChangeEvent,
  ctx: AttributionContext,
): Omit<Candidate, 'rank'> {
  const target = c.service ?? ctx.objectService[c.object] ?? undefined;
  const matched = c.fields
    .map((f) => ({ f, m: mechanismFor(c.kind, f.path) }))
    .filter((x): x is { f: FieldChange; m: Mechanism } => !!x.m);
  const primary = matched[0];
  const base = {
    change: changeSummary(c, primary ? matched.map((x) => x.f) : c.fields),
    target,
    mechanism: primary?.m.id,
    expected: primary ? expectedSignature(primary.m) : undefined,
    expectedModes: [...new Set(matched.flatMap((x) => x.m.expects.modes))],
    explainedFailures: 0,
    explainedShare: 0,
    countersMatched: [] as string[],
    corroboratedBy: [] as string[],
  };
  if (!target || !ctx.services.has(target))
    return {
      ...base,
      verdict: 'unresolved',
      reason: `${c.object} does not resolve to a known service${target ? ` (${target})` : ''}; no similar name is substituted`,
    };
  if (!primary)
    return {
      ...base,
      verdict: 'ruled-out',
      reason: `no known failure mechanism for ${c.fields.map((f) => f.path).join(', ') || 'this change'} on ${c.kind}`,
    };
  const loosened = matched.every(
    (x) => x.m.restrictive(x.f.from, x.f.to) === false,
  );
  if (loosened)
    return {
      ...base,
      verdict: 'ruled-out',
      reason: `the change relaxes ${primary.f.path}; it cannot cause rejections`,
    };
  const grace = ctx.config.effectiveGraceSeconds * 1000;
  if (
    ctx.onset !== undefined &&
    c.effectiveAt !== undefined &&
    c.effectiveAt > ctx.onset + grace
  )
    return {
      ...base,
      verdict: 'ruled-out',
      reason: `took effect at ${fmt(c.effectiveAt)} (${c.effectiveBasis}), after failures began at ${fmt(ctx.onset)}`,
    };
  const dest = ctx.profile.destinations.find((d) => d.service === target);
  const modes = new Set(matched.flatMap((x) => x.m.expects.modes));
  const both = primary.m.expects.reporter === 'both';
  const explained = !dest
    ? 0
    : both
      ? dest.ownGenuine
      : Object.entries(dest.byMode)
          .filter(([mode]) => modes.has(mode as FailureMode))
          .reduce((n, [, v]) => n + v, 0);
  const counters = [
    ...new Set(matched.flatMap((x) => x.m.expects.counters)),
  ].filter((name) =>
    ctx.failures.counters.some(
      (k) =>
        k.name === name && k.value > 0 && (!k.service || k.service === target),
    ),
  );
  const total = ctx.profile.totalFailures || 1;
  const observed = ctx.profile.dominant
    ? `${MODE_LABELS[ctx.profile.dominant.mode]} toward ${ctx.profile.dominant.destination}`
    : 'no failures';
  if (explained === 0)
    return {
      ...base,
      countersMatched: counters,
      verdict: 'ruled-out',
      reason: `mechanism ${primary.m.id} predicts ${expectedSignature(primary.m)} on ${target}; observed none of it. Discriminator: observed ${observed}`,
    };
  return {
    ...base,
    explainedFailures: explained,
    explainedShare: Math.round((explained / total) * 1e6) / 1e6,
    countersMatched: counters,
    verdict: 'contributing',
    reason: `${primary.m.description}. Explains ${explained} of ${ctx.profile.totalFailures} failures on ${target}${counters.length ? `; ${counters.join(' & ')} > 0` : ''}`,
  };
}

/** Same object, field and target value from several sources is one change, corroborated. */
function dedupe(changes: ChangeEvent[]) {
  const order: ChangeSource[] = ['git', 'k8s-audit', 'feature-flag', 'gitops'];
  const sorted = [...changes].sort(
    (a, b) => order.indexOf(a.source) - order.indexOf(b.source),
  );
  const fieldKeys = (x: ChangeEvent) =>
    x.fields.map((f) => `${f.path}=${JSON.stringify(f.to)}`);
  // One write is the same change as another when it sets a subset of the same
  // fields to the same values on the same object, e.g. a GitOps controller's
  // audit record applying a commit.
  const same = (a: ChangeEvent, b: ChangeEvent) => {
    if (a.object !== b.object || !a.fields.length || !b.fields.length)
      return false;
    const ka = fieldKeys(a);
    const kb = fieldKeys(b);
    return ka.every((k) => kb.includes(k)) || kb.every((k) => ka.includes(k));
  };
  const kept: { change: ChangeEvent; corroboratedBy: string[] }[] = [];
  for (const c of sorted) {
    const twin = kept.find(
      (k) => k.change.source !== c.source && same(k.change, c),
    );
    if (twin) twin.corroboratedBy.push(`${c.source}:${c.id}`);
    else kept.push({ change: c, corroboratedBy: [] });
  }
  return kept;
}
type ChangeSource = ChangeEvent['source'];

/** Ranks every change by mechanism fit: explained share, then matching Envoy counters. Recency is not a factor. */
export function rankCandidates(ctx: AttributionContext): Candidate[] {
  const evaluated = dedupe(ctx.changes).map(({ change, corroboratedBy }) => ({
    ...evaluate(change, ctx),
    corroboratedBy,
  }));
  const order = {
    contributing: 0,
    unresolved: 1,
    'ruled-out': 2,
    attributed: 0,
  };
  evaluated.sort(
    (a, b) =>
      order[a.verdict] - order[b.verdict] ||
      b.explainedShare - a.explainedShare ||
      b.countersMatched.length - a.countersMatched.length,
  );
  const top = evaluated[0];
  if (
    top?.verdict === 'contributing' &&
    top.explainedShare >= ctx.config.minExplainedShare
  )
    top.verdict = 'attributed';
  return evaluated.map((c, i) => ({ ...c, rank: i + 1 }));
}

/* ---------- Evidence citations ---------- */

function cite(
  ctx: AttributionContext,
  kind: Citation['kind'],
  id: string,
  detail: string,
): Citation {
  const link = ctx.link(kind, id);
  return link ? { kind, id, detail, link } : { kind, id, detail };
}

function failureCitations(
  ctx: AttributionContext,
  target: string,
  modes: FailureMode[],
) {
  const ids = citeFailures(ctx.failures, target, modes);
  const byId = (list: FailureEvidence['metrics'], id: string) =>
    list.find((r) => r.id === id);
  const out: Citation[] = [];
  for (const id of ids.metrics) {
    const r = byId(ctx.failures.metrics, id)!;
    out.push(
      cite(
        ctx,
        'metric',
        id,
        `${r.count} x ${r.code} ${r.flags.join(',') || '-'} reporter=${r.reporter} ${r.source ?? '?'} -> ${target}`,
      ),
    );
  }
  for (const id of ids.logs) {
    const r = byId(ctx.failures.logs, id)!;
    out.push(
      cite(
        ctx,
        'log',
        id,
        `access log ${r.code} ${r.flags.join(',') || '-'} reporter=${r.reporter} -> ${target}`,
      ),
    );
  }
  for (const id of ids.requests)
    out.push(cite(ctx, 'request', id, `request failed toward ${target}`));
  return out;
}

function counterCitations(
  ctx: AttributionContext,
  names: string[],
  target: string,
) {
  return ctx.failures.counters
    .filter(
      (k) => names.includes(k.name) && (!k.service || k.service === target),
    )
    .map((k) =>
      cite(
        ctx,
        'counter',
        k.id,
        `${k.name}{cluster=${k.service ?? '?'}} = ${k.value}`,
      ),
    );
}

function traceCitations(
  ctx: AttributionContext,
  target: string,
  mesh: boolean,
) {
  const out: Citation[] = [];
  for (const o of ctx.orphans)
    if (mesh && o.callee === target && out.length < 5)
      out.push(
        cite(
          ctx,
          'trace',
          o.span,
          `CLIENT span ${o.caller ?? '?'} -> ${target} (${o.statusCode ?? '?'}) with no ${target} SERVER span: the request never reached ${target}`,
        ),
      );
  for (const s of ctx.spans) {
    if (out.length >= 5) break;
    const failed = (s.statusCode ?? 0) >= 500;
    if (!failed) continue;
    if (!mesh && s.service === target && s.kind === 'SERVER')
      out.push(
        cite(
          ctx,
          'trace',
          s.id,
          `${target} SERVER span returned ${s.statusCode}: the error originates inside ${target}`,
        ),
      );
  }
  return out;
}

/* ---------- Non-change causes ---------- */

const SATURATION =
  /(connection pool|pool) (is )?(exhausted|saturated|timed out|full)|too many connections|connection is not available|timeout acquiring|remaining connection slots/i;

function dependencyCause(ctx: AttributionContext, target: string) {
  const spans = ctx.spans.filter(
    (s) =>
      s.service === target &&
      s.kind === 'CLIENT' &&
      ((s.statusCode ?? 0) >= 500 ||
        s.attributes.error === true ||
        str(s.attributes['otel.status_code']) === 'ERROR' ||
        str(s.attributes['error.type']) !== undefined) &&
      (s.attributes['db.system'] !== undefined || s.peerService !== undefined),
  );
  const logs = ctx.logs.filter(
    (l) => l.service === target && SATURATION.test(l.message),
  );
  const named = spans
    .map(
      (s) =>
        str(s.attributes['db.name']) ??
        str(s.attributes['db.namespace']) ??
        s.peerService ??
        str(s.attributes['db.system']),
    )
    .find(Boolean);
  if (!spans.length && !logs.length) return undefined;
  return {
    dependency: named,
    system: spans.map((s) => str(s.attributes['db.system'])).find(Boolean),
    spans: spans.slice(0, 5),
    logs: logs.slice(0, 5),
  };
}

export interface Attribution {
  status: 'ATTRIBUTED' | 'NEEDS_REVIEW' | 'NO_FAILURES';
  cause:
    | {
        kind: 'change';
        change: Candidate['change'];
        mechanism: string;
        target: string;
        summary: string;
      }
    | {
        kind: 'upstream-dependency';
        service: string;
        dependency: string;
        system?: string;
        summary: string;
      }
    | {
        kind: 'pod-failure';
        service?: string;
        pods: string[];
        reason?: string;
        summary: string;
      }
    | null;
  discriminator?: string;
  evidence: Citation[];
  ruledOut: { hypothesis: string; reason: string }[];
  missingEvidence: string[];
  unknownIdentifiers: string[];
  declineReasons: string[];
}

function missing(ctx: AttributionContext) {
  const out: string[] = [];
  for (const g of ctx.correlationGaps)
    if (
      g.kind === 'evidence-unavailable' ||
      g.kind === 'sampled-out' ||
      g.kind === 'split-tail-sampling' ||
      g.kind === 'dropped-exemplar'
    )
      out.push(
        `${g.detail.startsWith(g.source) ? g.detail : `${g.source}: ${g.detail}`}${g.count > 1 ? ` (${g.count})` : ''}`,
      );
  for (const m of ctx.metricGaps) out.push(`metrics: ${m}`);
  for (const g of ctx.changeGaps)
    if (g.kind !== 'invalid-record') out.push(`change history: ${g.detail}`);
  return [...new Set(out)];
}

/**
 * Attribute stage. Produces one cause with concrete metric / log / trace
 * citations and at least one ruled-out alternative, or declines with
 * NEEDS_REVIEW naming exactly what is missing. Never substitutes an ID.
 */
export function attribute(
  ctx: AttributionContext,
  candidates: Candidate[],
): Attribution {
  const ruledOut: Attribution['ruledOut'] = candidates
    .filter((c) => c.verdict !== 'attributed')
    .map((c) => ({
      hypothesis:
        `${c.change.source}:${c.change.id} ${c.change.object} ${c.change.fields.join('; ')}`.trim(),
      reason:
        c.verdict === 'contributing'
          ? `ranked #${c.rank}: explains only ${c.explainedFailures} failures (${(c.explainedShare * 100).toFixed(1)}%)`
          : c.reason,
    }));
  const unknownIdentifiers = [
    ...new Set([
      ...candidates
        .filter((c) => c.verdict === 'unresolved')
        .map((c) => c.change.object),
      ...ctx.profile.destinations
        .map((d) => d.service)
        .filter((s) => s !== 'unknown' && !ctx.services.has(s)),
    ]),
  ];
  const gapsMissing = missing(ctx);
  const decline = (
    reasons: string[],
    evidence: Citation[] = [],
    cause: Attribution['cause'] = null,
  ): Attribution => ({
    status: 'NEEDS_REVIEW',
    cause,
    evidence,
    ruledOut: ensureAlternative(ruledOut, ctx, candidates),
    missingEvidence: gapsMissing,
    unknownIdentifiers,
    declineReasons: reasons,
  });

  const unhealthyPods = ctx.pods.filter((p) => !p.ready);
  const top = ctx.profile.destinations[0];
  if (!top || ctx.profile.totalFailures === 0) {
    if (unhealthyPods.length) {
      const service = unhealthyPods[0].service;
      const all = ctx.pods.filter((p) => p.service === service);
      return {
        status: 'ATTRIBUTED',
        cause: {
          kind: 'pod-failure',
          service,
          pods: unhealthyPods.map((p) => p.pod),
          reason: unhealthyPods[0].reason,
          summary: `${unhealthyPods.length} of ${all.length} ${service ?? ''} pods not ready (${unhealthyPods.map((p) => `${p.pod}: ${p.reason ?? p.phase ?? 'not ready'}${p.restarts !== undefined ? `, ${p.restarts} restarts` : ''}`).join('; ')}); the remaining replicas serve traffic`,
        },
        evidence: unhealthyPods.map((p) =>
          cite(
            ctx,
            'pod',
            p.id,
            `${p.pod} ${p.reason ?? p.phase ?? 'not ready'}`,
          ),
        ),
        ruledOut: ensureAlternative(
          [
            ...ruledOut,
            {
              hypothesis: `${service} service-wide failure`,
              reason: `only ${unhealthyPods.length} of ${all.length} replicas are unhealthy and no 5xx/429 was observed`,
            },
          ],
          ctx,
          candidates,
        ),
        missingEvidence: gapsMissing,
        unknownIdentifiers,
        declineReasons: [],
      };
    }
    if (gapsMissing.length)
      return decline([
        'no failures could be classified and evidence is missing; absence of evidence is not evidence of health',
      ]);
    return {
      status: 'NO_FAILURES',
      cause: null,
      evidence: [],
      ruledOut: ensureAlternative(ruledOut, ctx, candidates),
      missingEvidence: [],
      unknownIdentifiers,
      declineReasons: [],
    };
  }

  if (!ctx.services.has(top.service))
    return decline([
      `failures point at "${top.service}", which is not a known service; refusing to substitute a similar name`,
    ]);

  const rewritten = ctx.changeGaps.some((g) => g.kind === 'history-rewritten');
  const best = candidates.find((c) => c.verdict === 'attributed');
  const runnerUp = candidates.find(
    (c) => c !== best && c.verdict === 'contributing',
  );

  if (best && best.target && best.mechanism) {
    const mech = best.mechanism;
    const modes = best.expectedModes;
    const mesh = !modes.includes('upstream-5xx');
    const evidence = [
      cite(
        ctx,
        'change',
        best.change.id,
        `${best.change.object}: ${best.change.fields.join('; ')}`,
      ),
      ...counterCitations(ctx, best.countersMatched, best.target),
      ...failureCitations(ctx, best.target, modes),
      ...traceCitations(ctx, best.target, mesh),
    ];
    const has = (k: Citation['kind'][]) =>
      evidence.some((e) => k.includes(e.kind));
    const lacking: string[] = [];
    if (!has(['metric', 'counter']))
      lacking.push('no metric series supports the mechanism');
    if (!has(['log', 'trace']))
      lacking.push(
        'neither a log line nor a trace span supports the mechanism',
      );
    if (rewritten && best.change.source === 'git')
      lacking.push(
        'Git history was rewritten; the attributed commit cannot be verified',
      );
    if (runnerUp && runnerUp.explainedShare === best.explainedShare)
      lacking.push(
        `${runnerUp.change.id} explains the same failures; no discriminator separates them`,
      );
    if (lacking.length) return decline(lacking, evidence);
    const exonerated = mesh
      ? []
      : [
          {
            hypothesis: `mesh configuration for ${best.target} (connection pool, outlier detection, timeouts)`,
            reason: `failures are genuine 5xx at both reporters with no mesh response flag`,
          },
        ];
    const callers = top.callers.filter((c) => c !== best.target);
    const victim =
      mesh && callers.length
        ? [
            {
              hypothesis: `${callers.join(', ')} is broken (restart or scale it)`,
              reason: `${callers.join(', ')} only relays the ${top.meshAtSourceOnly} rejections its sidecar received for ${best.target}; it is the victim`,
            },
          ]
        : [];
    return {
      status: 'ATTRIBUTED',
      cause: {
        kind: 'change',
        change: best.change,
        mechanism: mech,
        target: best.target,
        summary: `${best.change.object} ${best.change.fields.join('; ')} (${best.change.source} ${best.change.id})`,
      },
      discriminator: `${best.expected} on ${best.target} (observed: ${top.finding})`,
      evidence,
      ruledOut: ensureAlternative(
        [...victim, ...exonerated, ...ruledOut],
        ctx,
        candidates,
        true,
      ),
      missingEvidence: gapsMissing,
      unknownIdentifiers,
      declineReasons: [],
    };
  }

  // No change explains it: genuine errors at both reporters point inside the service.
  if (top.genuineAtBothReporters > 0 && top.meshAtSourceOnly === 0) {
    const dep = dependencyCause(ctx, top.service);
    const meshRuledOut = {
      hypothesis: `mesh configuration for ${top.service} (connection pool, outlier detection, timeouts)`,
      reason: `failures are genuine 5xx at both reporters with no UO/UC/UH/UT flags: the mesh delivered every request`,
    };
    const evidence = [
      ...failureCitations(ctx, top.service, ['upstream-5xx']),
      ...traceCitations(ctx, top.service, false),
      ...(dep?.spans ?? []).map((s) =>
        cite(
          ctx,
          'trace',
          s.id,
          `${top.service} CLIENT span to ${s.peerService ?? str(s.attributes['db.system']) ?? 'dependency'} failed`,
        ),
      ),
      ...(dep?.logs ?? []).map((l) =>
        cite(ctx, 'log', l.id, l.message.slice(0, 160)),
      ),
    ];
    if (!dep?.dependency)
      return decline(
        [
          `${top.service} returns genuine errors but no change and no named dependency explains them`,
          dep
            ? 'saturation is logged but the dependency is not identified in any span'
            : 'no dependency span or saturation log found',
        ],
        evidence,
      );
    return {
      status: 'ATTRIBUTED',
      cause: {
        kind: 'upstream-dependency',
        service: top.service,
        dependency: dep.dependency,
        system: dep.system,
        summary: `${top.service} is failing on its upstream dependency ${dep.dependency}${dep.system ? ` (${dep.system})` : ''}: ${dep.logs.length ? 'connection pool saturated' : 'dependency calls fail'}`,
      },
      discriminator: `genuine 503 at both reporters on ${top.service} (no mesh response flags)`,
      evidence,
      ruledOut: ensureAlternative([meshRuledOut, ...ruledOut], ctx, candidates),
      missingEvidence: gapsMissing,
      unknownIdentifiers,
      declineReasons: [],
    };
  }

  const partial = candidates.find((c) => c.verdict === 'contributing');
  return decline([
    partial
      ? `best candidate ${partial.change.id} explains only ${(partial.explainedShare * 100).toFixed(1)}% of failures (minimum ${ctx.config.minExplainedShare * 100}%)`
      : `no change in ${
          ctx.searched
            .filter((s) => s.searched)
            .map((s) => s.source)
            .join(', ') || 'any source'
        } has a mechanism matching ${top.finding}`,
  ]);
}

/** Every answer carries at least one ruled-out alternative. */
function ensureAlternative(
  list: Attribution['ruledOut'],
  ctx: AttributionContext,
  candidates: Candidate[],
  attributed = false,
) {
  if (list.length) return list;
  const searched = ctx.searched.filter((s) => s.searched).map((s) => s.source);
  if (attributed)
    return [
      {
        hypothesis: 'a different change',
        reason: `no other change in ${searched.join(', ') || 'the searched sources'} has a matching mechanism`,
      },
    ];
  return [
    {
      hypothesis: 'a recent configuration change caused this',
      reason: candidates.length
        ? 'no ranked change matches the observed failure mechanism'
        : `no change found in the searched sources (${searched.join(', ') || 'none'})`,
    },
  ];
}
