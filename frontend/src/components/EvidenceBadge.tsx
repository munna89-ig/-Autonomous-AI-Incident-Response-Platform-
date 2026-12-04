"use client";

import type { EvidenceTag, IncidentStatus, Severity } from "@/lib/types";

const TAG_STYLES: Record<EvidenceTag, string> = {
  implemented: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  measured: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  simulated: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  proposed: "bg-violet-500/15 text-violet-300 border-violet-500/30",
};

export function EvidenceBadge({ tag }: { tag: EvidenceTag }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider ${TAG_STYLES[tag]}`}
      title={`14D Evidence Label: ${tag}`}
    >
      {tag}
    </span>
  );
}

const SEV_STYLES: Record<Severity, string> = {
  "SEV-1": "bg-rose-500/20 text-rose-300 border-rose-500/40",
  "SEV-2": "bg-amber-500/20 text-amber-300 border-amber-500/40",
  "SEV-3": "bg-sky-500/20 text-sky-300 border-sky-500/40",
  UNATTRIBUTED: "bg-zinc-500/20 text-zinc-300 border-zinc-500/40",
  NONE: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40",
};

export function SeverityBadge({ severity }: { severity: Severity }) {
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 font-mono text-xs font-semibold ${SEV_STYLES[severity]}`}
    >
      {severity}
    </span>
  );
}

const STATUS_STYLES: Record<IncidentStatus, string> = {
  DETECTED: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  ATTRIBUTING: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  ATTRIBUTED: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  NEEDS_REVIEW: "bg-amber-500/20 text-amber-200 border-amber-400/40",
  PLANNING: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
  AWAITING_APPROVAL: "bg-amber-500/20 text-amber-200 border-amber-400/50",
  EXECUTING: "bg-cyan-500/20 text-cyan-200 border-cyan-400/40",
  VERIFYING: "bg-violet-500/20 text-violet-200 border-violet-400/40",
  RESOLVED: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40",
  ESCALATED: "bg-rose-500/25 text-rose-200 border-rose-500/50",
};

export function LifecycleBadge({ status }: { status: IncidentStatus }) {
  return (
    <span
      className={`inline-flex items-center rounded border px-2.5 py-0.5 font-mono text-xs font-semibold tracking-wide ${STATUS_STYLES[status]}`}
    >
      {status}
    </span>
  );
}
