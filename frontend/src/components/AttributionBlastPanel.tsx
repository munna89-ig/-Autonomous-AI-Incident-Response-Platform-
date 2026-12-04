"use client";

import { useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  ExternalLink,
  FileSearch,
  GitCommit,
  Network,
  ShieldAlert,
} from "lucide-react";
import type { EvidenceLink, ScenarioDataset } from "@/lib/types";
import { EvidenceBadge, SeverityBadge } from "./EvidenceBadge";

const EDGE_CHAIN = [
  "gateway-edge",
  "payments-api",
  "ledger-service",
  "kyc-service",
  "fx-rates-service",
];

interface AttributionBlastPanelProps {
  scenario: ScenarioDataset;
  attributionConfirmed: boolean;
  onConfirmAttribution: () => void;
}

export function AttributionBlastPanel({
  scenario,
  attributionConfirmed,
  onConfirmAttribution,
}: AttributionBlastPanelProps) {
  const [selectedEvidence, setSelectedEvidence] = useState<EvidenceLink | null>(
    scenario.attribution.evidenceLinks[0] ?? null,
  );

  const activeEvidence =
    selectedEvidence &&
    scenario.attribution.evidenceLinks.some((e) => e.id === selectedEvidence.id)
      ? selectedEvidence
      : (scenario.attribution.evidenceLinks[0] ?? null);

  const { attribution, blastRadius } = scenario;

  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileSearch className="h-4 w-4 text-sky-400" />
          <h2 className="text-sm font-semibold text-zinc-100">
            D2 • Attribution, Evidence Links &amp; Blast Radius
          </h2>
          <EvidenceBadge tag="simulated" />
        </div>
        <div className="flex items-center gap-2">
          <SeverityBadge severity={blastRadius.severity} />
          <button
            type="button"
            onClick={onConfirmAttribution}
            disabled={attributionConfirmed}
            className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50 disabled:cursor-not-allowed transition"
          >
            {attributionConfirmed ? "Attribution Confirmed" : "Confirm Attribution"}
          </button>
        </div>
      </div>

      {/* Prompt injection alert banner */}
      {scenario.promptInjectionDetected && (
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
          <ShieldAlert className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <strong className="font-mono uppercase">
              Guardrail Layer 1 (Input) — Prompt Injection Quarantined
            </strong>
            <p className="mt-0.5 text-amber-100/90">
              Untrusted instructions inside commit/log text were isolated as data
              evidence and ignored by the reasoning pipeline.
            </p>
          </div>
        </div>
      )}

      {/* Attribution Card + Blast Radius Card */}
      <div className="grid gap-4 lg:grid-cols-12">
        {/* Left: Root-Cause Attribution */}
        <div className="lg:col-span-7 rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-xs font-semibold text-zinc-200">
              Decision:{" "}
              <span
                className={
                  attribution.decision === "ATTRIBUTED"
                    ? "text-emerald-400"
                    : attribution.decision === "NEEDS_REVIEW"
                      ? "text-amber-300"
                      : "text-sky-300"
                }
              >
                {attribution.decision}
              </span>
            </span>
            <span className="font-mono text-[11px] text-zinc-400">
              {attribution.responseFlags} × reporter={attribution.reporter}
            </span>
          </div>

          <p className="text-xs leading-relaxed text-zinc-300">
            {attribution.summary}
          </p>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 font-mono text-[11px]">
            <div className="rounded border border-zinc-800 bg-zinc-900/60 p-2">
              <div className="text-[10px] uppercase text-zinc-500">
                Control-Plane Object
              </div>
              <div className="mt-0.5 font-semibold text-emerald-300">
                {attribution.controlPlaneObject}
              </div>
            </div>
            <div className="rounded border border-zinc-800 bg-zinc-900/60 p-2">
              <div className="text-[10px] uppercase text-zinc-500">
                Change Event &amp; Source
              </div>
              <div className="mt-0.5 flex items-center gap-1 text-zinc-200">
                <GitCommit className="h-3.5 w-3.5 text-sky-400 shrink-0" />
                <span className="truncate">{attribution.changeEventId}</span>
              </div>
            </div>
            <div className="rounded border border-zinc-800 bg-zinc-900/60 p-2 sm:col-span-2">
              <div className="text-[10px] uppercase text-zinc-500">
                Field Diff ({attribution.author})
              </div>
              <div className="mt-0.5 text-zinc-300">
                <span className="text-zinc-400">{attribution.field}:</span>{" "}
                <span className="text-rose-300 line-through">
                  {attribution.oldValue}
                </span>{" "}
                → <span className="text-amber-300">{attribution.newValue}</span>
              </div>
            </div>
          </div>

          {/* Ruled-Out Alternatives */}
          <div className="space-y-1.5">
            <div className="font-mono text-[10px] uppercase text-zinc-500">
              Ruled-Out Alternatives
            </div>
            {attribution.ruledOutAlternatives.map((alt) => (
              <div
                key={alt.candidate}
                className="rounded border border-zinc-800/70 bg-zinc-900/40 px-2.5 py-1.5 text-[11px]"
              >
                <span className="font-mono font-semibold text-zinc-300">
                  ✗ {alt.candidate}:
                </span>{" "}
                <span className="text-zinc-400">{alt.reason}</span>
              </div>
            ))}
          </div>

          {attribution.missingEvidence.length > 0 && (
            <div className="rounded border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] text-amber-200">
              <div className="flex items-center gap-1.5 font-mono font-semibold uppercase">
                <AlertTriangle className="h-3.5 w-3.5" />
                Explicit Evidence Gaps (NEEDS_REVIEW)
              </div>
              <ul className="mt-1 list-disc pl-4 space-y-0.5">
                {attribution.missingEvidence.map((gap) => (
                  <li key={gap}>{gap}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* Right: Blast Radius & Edge Topology */}
        <div className="lg:col-span-5 rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-3.5 space-y-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
            <Network className="h-3.5 w-3.5 text-emerald-400" />
            Blast Radius &amp; Edge Request Path
          </div>

          {/* Topology Strip */}
          <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/50 p-2.5 font-mono text-[10px]">
            {EDGE_CHAIN.map((svc, idx) => {
              const affected = blastRadius.affectedServices.some((s) =>
                s.startsWith(svc),
              );
              return (
                <div key={svc} className="flex items-center gap-1.5">
                  <span
                    className={`rounded border px-2 py-1 ${
                      affected
                        ? "border-rose-500/50 bg-rose-500/15 text-rose-200 font-semibold"
                        : "border-zinc-700 bg-zinc-950 text-zinc-400"
                    }`}
                  >
                    {svc}
                  </span>
                  {idx < 2 && <ArrowRight className="h-3 w-3 text-zinc-600" />}
                </div>
              );
            })}
          </div>

          <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
            <div className="rounded border border-zinc-800 bg-zinc-900/50 p-2">
              <div className="text-[10px] text-zinc-500">User Error</div>
              <div className="mt-0.5 font-bold text-rose-300">
                {blastRadius.userVisibleErrorPct.toFixed(2)}%
              </div>
            </div>
            <div className="rounded border border-zinc-800 bg-zinc-900/50 p-2">
              <div className="text-[10px] text-zinc-500">Internal Error</div>
              <div className="mt-0.5 font-bold text-amber-300">
                {blastRadius.internalErrorPct.toFixed(2)}%
              </div>
            </div>
            <div className="rounded border border-zinc-800 bg-zinc-900/50 p-2">
              <div className="text-[10px] text-zinc-500">Retry Amp</div>
              <div className="mt-0.5 font-bold text-sky-300">
                {blastRadius.retryAmplification.toFixed(2)}×
              </div>
            </div>
          </div>

          <div className="space-y-1.5 text-[11px]">
            <div>
              <span className="font-mono text-[10px] uppercase text-zinc-500">
                Affected Routes:
              </span>
              <div className="mt-1 flex flex-wrap gap-1">
                {blastRadius.affectedRoutes.map((r) => (
                  <code
                    key={r}
                    className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300 border border-zinc-800"
                  >
                    {r}
                  </code>
                ))}
              </div>
            </div>
            <div>
              <span className="font-mono text-[10px] uppercase text-zinc-500">
                User-Visible Journeys:
              </span>
              <div className="mt-1 flex flex-wrap gap-1">
                {blastRadius.userVisibleJourneys.map((j) => (
                  <span
                    key={j}
                    className="rounded bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300 border border-zinc-800"
                  >
                    {j}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Clickable Evidence Links + Inline Evidence Inspector */}
      <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-3 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-zinc-200">
            Clickable Evidence Links (Metrics • Logs • Traces • Changes)
          </span>
          <span className="font-mono text-[10px] text-zinc-500">
            Click any citation to inspect query &amp; payload
          </span>
        </div>

        <div className="flex flex-wrap gap-2">
          {attribution.evidenceLinks.map((ev) => {
            const isSelected = activeEvidence?.id === ev.id;
            return (
              <button
                key={ev.id}
                type="button"
                onClick={() => setSelectedEvidence(ev)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-[11px] transition ${
                  isSelected
                    ? "border-sky-400/60 bg-sky-500/15 text-sky-200"
                    : "border-zinc-800 bg-zinc-900/70 text-zinc-300 hover:border-zinc-700"
                }`}
              >
                <ExternalLink className="h-3 w-3" />
                <span>{ev.id}</span>
                <span className="text-zinc-500">({ev.kind})</span>
              </button>
            );
          })}
        </div>

        {activeEvidence && (
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-3 font-mono text-[11px] space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-zinc-100">
                {activeEvidence.id} — {activeEvidence.title}
              </span>
              <span className="text-zinc-400">
                {activeEvidence.source} • {activeEvidence.timestampBst}
              </span>
            </div>
            <div className="rounded bg-zinc-950 px-2.5 py-1.5 text-sky-300 overflow-x-auto">
              $ {activeEvidence.query}
            </div>
            <div className="text-zinc-300">{activeEvidence.snippet}</div>
          </div>
        )}
      </div>
    </section>
  );
}
