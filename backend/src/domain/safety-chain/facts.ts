import type { Json } from '../entities/audit-event.entity.js';
import { principal, type Principal } from '../attribution/change-events.js';
import { instant, isObject, rows } from '../attribution/rows.js';
import { str } from '../correlation/semconv.js';

/** One write to a control-plane object, from any change source. */
export interface ObjectWrite {
  changeId: string;
  source: string;
  object: string;
  at: number;
  principals: (Principal & { role: string })[];
  message?: string;
}

export interface GitOpsApp {
  name: string;
  controller: string;
  selfHeal: boolean;
  autoSync: boolean;
  reconcileSeconds?: number;
  objects: string[];
}

export interface SyncWindow {
  kind: 'allow' | 'deny';
  start: number;
  end: number;
  applications: string[];
}

/** Facts the safety chain reads. Stored with the plan so a later approval re-evaluates the same facts. */
export interface SafetyFacts {
  now: number;
  writes: ObjectWrite[];
  apps: GitOpsApp[];
  windows: SyncWindow[];
}

interface ChangeLike {
  id: string;
  source: string;
  object: string;
  effectiveAt: number | null;
  message: string | null;
  author?: Principal;
  committer?: Principal;
  merger?: Principal;
  actor?: Principal;
}

/** ACL over the change history and GitOps evidence of an incident. */
export function safetyFacts(
  evidence: Json,
  changes: ChangeLike[],
  now: number,
): SafetyFacts {
  const ev = isObject(evidence) ? evidence : {};
  const writes: ObjectWrite[] = changes.flatMap((c) => {
    if (c.effectiveAt === null) return [];
    const principals: ObjectWrite['principals'] = [];
    const add = (p: Principal | undefined, role: string) =>
      p && principals.push({ ...p, role });
    add(c.author, 'author');
    add(c.committer, 'committer');
    add(c.merger, 'merger');
    add(c.actor, 'applied-by');
    return [
      {
        changeId: c.id,
        source: c.source,
        object: c.object,
        at: c.effectiveAt,
        principals,
        message: c.message ?? undefined,
      },
    ];
  });

  const apps: GitOpsApp[] = rows(ev.gitops_apps ?? ev.gitops_applications).map(
    (r) => ({
      name: str(r.name ?? r.application) ?? 'unknown',
      controller: str(r.controller) ?? 'gitops',
      selfHeal: r.self_heal === true || r.selfHeal === true,
      autoSync: r.auto_sync === true || r.autoSync === true,
      reconcileSeconds:
        typeof r.reconcile_seconds === 'number'
          ? r.reconcile_seconds
          : undefined,
      objects: Array.isArray(r.objects)
        ? r.objects.flatMap((o) => (typeof o === 'string' ? [o] : []))
        : [],
    }),
  );

  const windows: SyncWindow[] = rows(ev.sync_windows).flatMap((r) => {
    const start = instant(r.start);
    const end = instant(r.end);
    if (start === undefined || end === undefined) return [];
    return [
      {
        kind: str(r.kind) === 'allow' ? 'allow' : 'deny',
        start,
        end,
        applications: Array.isArray(r.applications)
          ? r.applications.flatMap((a) => (typeof a === 'string' ? [a] : []))
          : [],
      },
    ];
  });

  // Kubernetes audit rows that the attribution ACL folds away still count as writes.
  for (const r of rows(ev.k8s_audit ?? ev.audit_log)) {
    const verb = str(r.verb)?.toLowerCase();
    if (!verb || ['get', 'list', 'watch'].includes(verb)) continue;
    const id = str(r.auditID ?? r.audit_id ?? r.id);
    if (!id || writes.some((w) => w.changeId === id)) continue;
    const ref = isObject(r.objectRef) ? r.objectRef : {};
    const kind = str(ref.kind) ?? KIND[str(ref.resource) ?? ''];
    const name = str(ref.name);
    const at = instant(r.stageTimestamp ?? r.timestamp);
    const who = principal(r.user ?? r.username);
    if (!kind || !name || at === undefined || !who) continue;
    writes.push({
      changeId: id,
      source: 'k8s-audit',
      object: `${kind}/${name}`,
      at,
      principals: [{ ...who, role: 'applied-by' }],
      message: str(r.message ?? r.annotation),
    });
  }
  writes.sort((a, b) => a.at - b.at);
  return { now, writes, apps, windows };
}

const KIND: Record<string, string> = {
  destinationrules: 'DestinationRule',
  virtualservices: 'VirtualService',
  deployments: 'Deployment',
  configmaps: 'ConfigMap',
  services: 'Service',
  rollouts: 'Rollout',
};
