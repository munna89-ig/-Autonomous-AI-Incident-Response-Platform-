import type { Fields, Json } from '../entities/audit-event.entity.js';
import { normalizeService, str } from '../correlation/semconv.js';
import { instant, isObject, rowId, rows, timeRecord } from './rows.js';

/** R3: the four change sources every attribution must search. */
export const CHANGE_SOURCES = [
  'git',
  'gitops',
  'k8s-audit',
  'feature-flag',
] as const;
export type ChangeSource = (typeof CHANGE_SOURCES)[number];

export type PrincipalKind = 'human' | 'bot' | 'service-account';
export interface Principal {
  name: string;
  kind: PrincipalKind;
}

/** Separates people from automation: service accounts, then bots and controllers, then humans. */
export function principal(value: Json | undefined): Principal | undefined {
  const name = isObject(value)
    ? str(value.username ?? value.name ?? value.login)
    : str(value);
  if (!name) return undefined;
  const s = name.toLowerCase();
  if (/^system:serviceaccount:|serviceaccount|(^|[-_])sa$/.test(s))
    return { name, kind: 'service-account' };
  if (
    /\[bot\]$|(^|[-_:])bot($|[-_:])|argo|flux|kustomize-controller|helm-controller|renovate|dependabot|github-actions|gitops|^automated$|^system:/.test(
      s,
    )
  )
    return { name, kind: 'bot' };
  return { name, kind: 'human' };
}

export interface FieldChange {
  path: string;
  from: Json;
  to: Json;
}

export interface ChangeEvent {
  /** Commit SHA, audit ID or flag-change ID, never rewritten. */
  id: string;
  ref: string;
  source: ChangeSource;
  object: string;
  kind: string;
  name: string;
  /** Explicit owning service (flags, ConfigMaps); otherwise resolved from the catalog. */
  service?: string;
  repo?: string;
  fields: FieldChange[];
  message?: string;
  author?: Principal;
  merger?: Principal;
  committer?: Principal;
  /** Who applied it to the cluster: GitOps controller, kubectl user or flag editor. */
  actor?: Principal;
  times: {
    committed?: { utc: string; bst: string };
    merged?: { utc: string; bst: string };
    synced?: { utc: string; bst: string };
    applied?: { utc: string; bst: string };
  };
  effectiveAt?: number;
  effectiveBasis: string;
  revision?: string;
}

export interface SourceSearch {
  source: ChangeSource;
  searched: boolean;
  events: number;
  detail: string;
}

export interface ChangeHistoryGap {
  kind: 'history-rewritten' | 'source-unavailable' | 'invalid-record';
  source: ChangeSource;
  detail: string;
}

const KINDS: Record<string, string> = {
  destinationrules: 'DestinationRule',
  virtualservices: 'VirtualService',
  envoyfilters: 'EnvoyFilter',
  deployments: 'Deployment',
  rollouts: 'Rollout',
  services: 'Service',
  configmaps: 'ConfigMap',
  pods: 'Pod',
  horizontalpodautoscalers: 'HorizontalPodAutoscaler',
};

function objectName(raw: Fields): { kind: string; name: string } | undefined {
  const direct = str(raw.object);
  if (direct?.includes('/')) {
    const [kind, ...rest] = direct.split('/');
    return { kind, name: rest.join('/') };
  }
  const ref = isObject(raw.objectRef) ? raw.objectRef : raw;
  const resource = str(ref.resource)?.toLowerCase();
  const kind =
    str(ref.kind) ?? (resource ? (KINDS[resource] ?? resource) : undefined);
  const name = str(ref.name);
  return kind && name ? { kind, name } : undefined;
}

function fieldChanges(raw: Fields): FieldChange[] {
  const list = rows(raw.changes ?? raw.fields ?? raw.diff);
  const out = list.flatMap((c) => {
    const path = str(c.field ?? c.path);
    return path
      ? [
          {
            path,
            from: c.old ?? c.from ?? c.previous ?? c.previousValue ?? null,
            to: c.new ?? c.to ?? c.current ?? c.currentValue ?? null,
          },
        ]
      : [];
  });
  const single = str(raw.field ?? raw.path);
  if (!out.length && single)
    out.push({
      path: single,
      from:
        raw.previous_value ?? raw.previousValue ?? raw.old ?? raw.from ?? null,
      to: raw.current_value ?? raw.currentValue ?? raw.new ?? raw.to ?? null,
    });
  return out;
}

function sourceOf(raw: Fields, fallback: ChangeSource): ChangeSource {
  const s = str(raw.source)?.toLowerCase().replace(/[_\s]/g, '-');
  if (s === 'git' || s === 'commit') return 'git';
  if (s === 'gitops' || s === 'argocd' || s === 'flux' || s === 'sync')
    return 'gitops';
  if (s === 'k8s-audit' || s === 'kubernetes-audit' || s === 'audit')
    return 'k8s-audit';
  if (s === 'feature-flag' || s === 'flag' || s === 'flagd')
    return 'feature-flag';
  return fallback;
}

/** Raw rows grouped by source; a key that is present means the source was searched. */
export function rawChangeRows(evidence: Json) {
  const ev = isObject(evidence) ? evidence : {};
  const grouped: Record<ChangeSource, Fields[] | undefined> = {
    git: undefined,
    gitops: undefined,
    'k8s-audit': undefined,
    'feature-flag': undefined,
  };
  const add = (s: ChangeSource, list: Fields[]) =>
    (grouped[s] = [...(grouped[s] ?? []), ...list]);
  const keyed: [ChangeSource, Json | undefined][] = [
    ['git', ev.git_commits ?? ev.commits],
    ['gitops', ev.gitops_syncs ?? ev.sync_events],
    ['k8s-audit', ev.k8s_audit ?? ev.audit_log],
    ['feature-flag', ev.feature_flags ?? ev.flag_changes],
  ];
  for (const [s, v] of keyed) if (v !== undefined) add(s, rows(v));
  const mixed = ev.change_events ?? ev.config_revisions;
  if (isObject(mixed) && !Array.isArray(mixed.rows)) {
    for (const s of CHANGE_SOURCES) {
      const v = mixed[s] ?? mixed[s.replace('-', '_')];
      if (v !== undefined) add(s, rows(v));
    }
  } else if (mixed !== undefined) {
    const list = rows(mixed);
    for (const r of list) add(sourceOf(r, 'git'), [r]);
    // A combined feed names the sources it covered.
    const searched = isObject(ev.change_sources_searched)
      ? Object.keys(ev.change_sources_searched)
      : Array.isArray(ev.change_sources_searched)
        ? ev.change_sources_searched.flatMap((x) =>
            typeof x === 'string' ? [x] : [],
          )
        : [];
    for (const s of searched) {
      const src = sourceOf({ source: s }, 'git');
      grouped[src] ??= [];
    }
  }
  return grouped;
}

/**
 * ACL for change events. Joins Git commits with the GitOps sync that applied
 * them so commit, merge and sync times are recorded separately, and reports
 * syncs of revisions Git no longer has (rewritten history).
 */
export function normalizeChanges(
  grouped: Record<ChangeSource, Fields[] | undefined>,
) {
  const changes: ChangeEvent[] = [];
  const gaps: ChangeHistoryGap[] = [];
  let n = 0;
  const syncs = (grouped.gitops ?? []).map((raw) => ({
    raw,
    revision: str(raw.revision ?? raw.sha ?? raw.commit)?.toLowerCase(),
    at: instant(raw.synced_at ?? raw.finished_at ?? raw.timestamp),
    actor: principal(raw.initiated_by ?? raw.actor ?? raw.user) ?? {
      name: str(raw.controller) ?? 'gitops-controller',
      kind: 'bot' as const,
    },
    matched: false,
  }));

  for (const raw of grouped.git ?? []) {
    const ref = rowId('CHG', n++);
    const sha = str(raw.sha ?? raw.commit ?? raw.id ?? raw.revision);
    const obj = objectName(raw);
    if (!sha || !obj) {
      gaps.push({
        kind: 'invalid-record',
        source: 'git',
        detail: `${ref}: commit without SHA or object reference`,
      });
      continue;
    }
    const lower = sha.toLowerCase();
    const sync = syncs.find(
      (s) =>
        s.revision &&
        (s.revision.startsWith(lower) || lower.startsWith(s.revision)),
    );
    if (sync) sync.matched = true;
    const committed = instant(raw.committed_at ?? raw.timestamp ?? raw.date);
    const merged = instant(raw.merged_at);
    const synced = instant(raw.synced_at) ?? sync?.at;
    const effectiveAt = synced ?? merged ?? committed;
    if (raw.rewritten === true || raw.forced === true)
      gaps.push({
        kind: 'history-rewritten',
        source: 'git',
        detail: `commit ${sha} was force-pushed or rewritten; its diff cannot be trusted`,
      });
    changes.push({
      id: sha,
      ref,
      source: 'git',
      object: `${obj.kind}/${obj.name}`,
      ...obj,
      service: normalizeService(raw.service),
      repo: str(raw.repo ?? raw.path),
      fields: fieldChanges(raw),
      message: str(raw.message ?? raw.subject),
      author: principal(raw.author),
      merger: principal(raw.merged_by ?? raw.merger),
      committer: principal(raw.committer),
      actor: sync?.actor ?? principal(raw.applied_by),
      times: {
        committed: timeRecord(committed),
        merged: timeRecord(merged),
        synced: timeRecord(synced),
      },
      effectiveAt,
      effectiveBasis:
        synced !== undefined
          ? 'GitOps sync time'
          : merged !== undefined
            ? 'merge time (no sync record)'
            : 'commit time (no merge or sync record)',
      revision: sha,
    });
  }

  for (const s of syncs) {
    if (s.matched || !s.revision) continue;
    gaps.push({
      kind: 'history-rewritten',
      source: 'gitops',
      detail: `GitOps synced revision ${s.revision} that Git history does not contain (rewritten or force-pushed history)`,
    });
  }

  for (const raw of grouped['k8s-audit'] ?? []) {
    const ref = rowId('CHG', n++);
    const obj = objectName(raw);
    const verb = str(raw.verb)?.toLowerCase();
    if (!obj || (verb && ['get', 'list', 'watch'].includes(verb))) continue;
    const at = instant(
      raw.stageTimestamp ??
        raw.requestReceivedTimestamp ??
        raw.timestamp ??
        raw.applied_at,
    );
    changes.push({
      id: str(raw.auditID ?? raw.audit_id ?? raw.id) ?? ref,
      ref,
      source: 'k8s-audit',
      object: `${obj.kind}/${obj.name}`,
      ...obj,
      service: normalizeService(raw.service),
      fields: fieldChanges(raw),
      message: str(raw.message ?? raw.annotation),
      actor: principal(raw.user ?? raw.username),
      times: { applied: timeRecord(at) },
      effectiveAt: at,
      effectiveBasis: 'Kubernetes audit timestamp',
    });
  }

  for (const raw of grouped['feature-flag'] ?? []) {
    const ref = rowId('CHG', n++);
    const flag = str(raw.flag ?? raw.key ?? raw.name);
    if (!flag) continue;
    const at = instant(raw.changed_at ?? raw.timestamp);
    const field = str(raw.field) ?? 'state';
    changes.push({
      id: str(raw.id) ?? ref,
      ref,
      source: 'feature-flag',
      object: `FeatureFlag/${flag}`,
      kind: 'FeatureFlag',
      name: flag,
      service: normalizeService(raw.service ?? raw.owner_service),
      fields: [
        {
          path: field,
          from: raw.previous ?? raw.old ?? raw.from ?? null,
          to: raw.current ?? raw.new ?? raw.to ?? raw.value ?? null,
        },
      ],
      message: str(raw.message ?? raw.reason),
      actor: principal(raw.changed_by ?? raw.actor ?? raw.user),
      times: { applied: timeRecord(at) },
      effectiveAt: at,
      effectiveBasis: 'flag change time',
    });
  }

  const searched: SourceSearch[] = CHANGE_SOURCES.map((source) => {
    const list = grouped[source];
    const events =
      source === 'gitops'
        ? (list?.length ?? 0)
        : changes.filter((c) => c.source === source).length;
    return {
      source,
      searched: list !== undefined,
      events,
      detail:
        list === undefined
          ? `${source}: not supplied by any adapter (not searched)`
          : `${source}: searched, ${events} event(s)`,
    };
  });
  for (const s of searched)
    if (!s.searched)
      gaps.push({
        kind: 'source-unavailable',
        source: s.source,
        detail: s.detail,
      });
  return { changes, searched, gaps };
}

/** Change events with numeric/boolean values in a stable display form. */
export function describeField(f: FieldChange) {
  return `${f.path} ${JSON.stringify(f.from)} -> ${JSON.stringify(f.to)}`;
}
