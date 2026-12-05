"use client";

import { useState } from "react";
import { Download, Flame, Gauge, SlidersHorizontal, X } from "lucide-react";
import { exportSloYaml } from "@/lib/api";
import {
  computeBudgetRemainingPct,
  computeBurnLadder,
} from "@/lib/scenarios";
import type { LiveSloEvaluation } from "@/lib/api";
import type { ScenarioDataset, ServiceRecord } from "@/lib/types";
import { EvidenceBadge } from "./EvidenceBadge";

interface SloBurnPanelProps {
  scenario: ScenarioDataset;
  services: ServiceRecord[];
  sloTarget: number;
  backendLive: boolean;
  savingService: string | null;
  liveEval: LiveSloEvaluation | null;
  onChangeSloTarget: (target: number) => void;
  onChangeServiceSlo: (serviceId: string, target: number) => void;
}

export function SloBurnPanel({
  scenario,
  services,
  sloTarget,
  backendLive,
  savingService,
  liveEval,
  onChangeSloTarget,
  onChangeServiceSlo,
}: SloBurnPanelProps) {
  const [exportModal, setExportModal] = useState<{
    format: "openslo" | "prometheus";
    yaml: string;
  } | null>(null);
  const [exporting, setExporting] = useState(false);

  const userVisibleErrorRate =
    scenario.userVisibleTotal > 0
      ? scenario.userVisibleErrors / scenario.userVisibleTotal
      : 0;
  const userVisibleSliPct = (1 - userVisibleErrorRate) * 100;
  const rawErrorPct =
    scenario.totalRequests > 0
      ? (scenario.rawErrors / scenario.totalRequests) * 100
      : 0;

  const ladder = computeBurnLadder(userVisibleErrorRate, sloTarget, true);
  const budgetRemainingPct = computeBudgetRemainingPct(
    userVisibleErrorRate,
    sloTarget,
  );

  async function handleExport(format: "openslo" | "prometheus") {
    setExporting(true);
    try {
      const yaml = await exportSloYaml("gateway-edge", format);
      setExportModal({ format, yaml });
    } catch {
      const fallback =
        format === "openslo"
          ? `apiVersion: openslo/v1\nkind: SLO\nmetadata:\n  name: gateway-edge-availability\nspec:\n  service: gateway-edge\n  budgetingMethod: Occurrences\n  objectives:\n    - target: ${sloTarget}\n  timeWindow:\n    - duration: 30d\n      isRolling: true`
          : `groups:\n  - name: gateway-edge-slo-burn\n    rules:\n      - alert: GatewayEdgeBurnTier1\n        expr: slo:error_ratio:1h > ${(14.4 * (1 - sloTarget)).toFixed(5)} and slo:error_ratio:5m > ${(14.4 * (1 - sloTarget)).toFixed(5)}\n        labels:\n          severity: page`;
      setExportModal({ format, yaml: fallback });
    } finally {
      setExporting(false);
    }
  }

  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Gauge className="h-4 w-4 text-emerald-400" />
          <h2 className="text-sm font-semibold text-zinc-100">
            D1 • Observe &amp; Multi-Window SLO Engine
          </h2>
          <EvidenceBadge tag={backendLive ? "measured" : "simulated"} />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Live SLO Target Switcher (Recomputes without re-ingesting) */}
          <div className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-xs">
            <SlidersHorizontal className="h-3.5 w-3.5 text-zinc-400" />
            <span className="text-zinc-400">Edge SLO:</span>
            {[0.999, 0.995, 0.99].map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => onChangeSloTarget(t)}
                className={`rounded px-1.5 py-0.5 font-mono text-[11px] transition ${
                  Math.abs(sloTarget - t) < 1e-6
                    ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {(t * 100).toFixed(1)}%
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExport("openslo")}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono text-[11px] text-zinc-300 hover:bg-zinc-800 transition"
          >
            <Download className="h-3 w-3" />
            OpenSLO
          </button>
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExport("prometheus")}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono text-[11px] text-zinc-300 hover:bg-zinc-800 transition"
          >
            <Download className="h-3 w-3" />
            PromRule
          </button>
        </div>
      </div>

      {/* Top KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-3">
          <div className="text-[11px] font-mono uppercase text-zinc-400">
            User-Visible SLI (gateway-edge)
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span
              className={`font-mono text-2xl font-bold ${
                userVisibleSliPct < sloTarget * 100
                  ? "text-rose-400"
                  : "text-emerald-400"
              }`}
            >
              {userVisibleSliPct.toFixed(2)}%
            </span>
            <span className="font-mono text-[11px] text-zinc-500">
              target {(sloTarget * 100).toFixed(1)}%
            </span>
          </div>
          <div className="mt-1 font-mono text-[11px] text-zinc-400">
            Raw error: {rawErrorPct.toFixed(2)}% ({scenario.rawErrors.toLocaleString("en-US")}/
            {scenario.totalRequests.toLocaleString("en-US")})
          </div>
        </div>

        <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-3">
          <div className="text-[11px] font-mono uppercase text-zinc-400">
            Remaining 30d Error Budget
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-zinc-100">
              {budgetRemainingPct.toFixed(1)}%
            </span>
            <span className="font-mono text-[11px] text-zinc-500">
              Occurrences
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
            <div
              className={`h-full rounded-full transition-all ${
                budgetRemainingPct < 50
                  ? "bg-rose-500"
                  : budgetRemainingPct < 85
                    ? "bg-amber-400"
                    : "bg-emerald-400"
              }`}
              style={{ width: `${budgetRemainingPct}%` }}
            />
          </div>
        </div>

        <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-3">
          <div className="text-[11px] font-mono uppercase text-zinc-400">
            2-Window Burn (1h / 5m)
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-amber-300">
              {ladder[0].longRate}× / {ladder[0].shortRate}×
            </span>
          </div>
          <div className="mt-1 font-mono text-[11px] text-zinc-400">
            Single-window 5m: <strong className="text-zinc-200">{ladder[0].singleWindowRate}×</strong>
          </div>
        </div>

        <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-3">
          <div className="text-[11px] font-mono uppercase text-zinc-400">
            Excluded Requests
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-sky-300">
              {scenario.exclusions
                .reduce((acc, r) => acc + r.removedCount, 0)
                .toLocaleString("en-US")}
            </span>
            <span className="font-mono text-[11px] text-zinc-500">
              auditable rules
            </span>
          </div>
          <div className="mt-1 font-mono text-[11px] text-zinc-400 truncate" title={scenario.windowAssumption}>
            {scenario.blastRadius.canaryErrorPct !== undefined
              ? `Canary error: ${scenario.blastRadius.canaryErrorPct.toFixed(1)}%`
              : scenario.blastRadius.shedRatePct !== undefined
                ? `Mesh shed rate: ${scenario.blastRadius.shedRatePct.toFixed(1)}%`
                : "Retry amp: " + scenario.blastRadius.retryAmplification.toFixed(2) + "×"}
          </div>
        </div>
      </div>

      {/* Assumption banner */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800/80 bg-zinc-950/50 px-3 py-1.5 font-mono text-[11px] text-zinc-400">
        <span>
          Window note:{" "}
          {liveEval?.assumptions?.[1] ?? scenario.windowAssumption}
        </span>
        {liveEval?.requestPath && (
          <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300">
            LIVE /slo/evaluate: {liveEval.status} • burn{" "}
            {liveEval.requestPath.burnRate == null ? "unavailable" : `${liveEval.requestPath.burnRate.toFixed(1)}×`} @{" "}
            {(liveEval.objective * 100).toFixed(1)}%
          </span>
        )}
      </div>

      {/* 4-Tier Burn Ladder + Exclusions side-by-side */}
      <div className="grid gap-4 lg:grid-cols-2">
        {/* 4-Tier Multi-Window Burn-Rate Ladder */}
        <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
              <Flame className="h-3.5 w-3.5 text-amber-400" />
              4-Tier Multi-Window Burn-Rate Ladder
            </span>
            <span className="font-mono text-[10px] text-zinc-500">
              LONG AND SHORT
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-[11px]">
              <thead>
                <tr className="border-b border-zinc-800 text-zinc-500">
                  <th className="py-1.5 pr-2">Tier</th>
                  <th className="py-1.5 pr-2">Windows</th>
                  <th className="py-1.5 pr-2">Thresh</th>
                  <th className="py-1.5 pr-2">2-Win (L / S)</th>
                  <th className="py-1.5 pr-2">1-Win</th>
                  <th className="py-1.5">State</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60 text-zinc-300">
                {ladder.map((t) => (
                  <tr key={t.tier}>
                    <td className="py-1.5 pr-2 font-semibold">{t.label}</td>
                    <td className="py-1.5 pr-2 text-zinc-400">
                      {t.longWindow} / {t.shortWindow}
                    </td>
                    <td className="py-1.5 pr-2">{t.threshold}×</td>
                    <td className="py-1.5 pr-2">
                      {t.longRate}× / {t.shortRate}×
                    </td>
                    <td className="py-1.5 pr-2 text-zinc-400">
                      {t.singleWindowRate}×
                    </td>
                    <td className="py-1.5">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          t.firing
                            ? "bg-rose-500/20 text-rose-300"
                            : "bg-zinc-800 text-zinc-400"
                        }`}
                      >
                        {t.firing ? "FIRING" : "OK"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Auditable Exclusions Specification */}
        <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold text-zinc-200">
              Auditable Exclusion Specifications
            </span>
            <span className="font-mono text-[10px] text-zinc-500">
              SPEC PATTERN
            </span>
          </div>
          <div className="space-y-2">
            {scenario.exclusions.map((ex) => (
              <div
                key={ex.id}
                className="rounded border border-zinc-800/80 bg-zinc-900/50 p-2 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-zinc-200">{ex.label}</span>
                  <span className="font-mono text-[11px] text-sky-300">
                    -{ex.removedCount.toLocaleString("en-US")} reqs
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-zinc-400">
                  <code>{ex.predicate}</code>
                  <span>SLI without rule: {ex.sliWithoutRulePct.toFixed(2)}%</span>
                </div>
                <p className="mt-1 text-[11px] text-zinc-400">{ex.note}</p>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Per-Service SLI Table (8 Kolapata Pay services) */}
      <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-semibold text-zinc-200">
            Per-Service SLI &amp; Edge Membership (8 Core Services)
          </span>
          <span className="font-mono text-[10px] text-zinc-500">
            GET /services + /slo
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left font-mono text-[11px]">
            <thead>
              <tr className="border-b border-zinc-800 text-zinc-500">
                <th className="py-1.5 pr-3">Service</th>
                <th className="py-1.5 pr-3">Owner</th>
                <th className="py-1.5 pr-3">Path</th>
                <th className="py-1.5 pr-3">SLO Target</th>
                <th className="py-1.5 pr-3">SLI</th>
                <th className="py-1.5 pr-3">p99</th>
                <th className="py-1.5 pr-3">Burn (1h/5m)</th>
                <th className="py-1.5">Budget Left</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/60 text-zinc-300">
              {services.map((svc) => (
                <tr key={svc.id} className="hover:bg-zinc-900/60">
                  <td className="py-1.5 pr-3 font-semibold text-zinc-100">
                    {svc.id}
                  </td>
                  <td className="py-1.5 pr-3 text-zinc-400">{svc.team}</td>
                  <td className="py-1.5 pr-3">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] ${
                        svc.onEdgePath
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-zinc-800 text-zinc-400"
                      }`}
                    >
                      {svc.onEdgePath ? "EDGE PATH" : "OFF PATH"}
                    </span>
                  </td>
                  <td className="py-1.5 pr-3">
                    <select
                      aria-label={`SLO target for ${svc.id}`}
                      value={String(svc.objective)}
                      disabled={savingService === svc.id}
                      onChange={(e) =>
                        onChangeServiceSlo(svc.id, Number(e.target.value))
                      }
                      className="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 font-mono text-[11px] text-emerald-300 focus:border-emerald-400 focus:outline-none cursor-pointer disabled:opacity-50"
                    >
                      <option value="0.999">99.9%</option>
                      <option value="0.995">99.5%</option>
                      <option value="0.99">99.0%</option>
                      <option value="0.95">95.0%</option>
                    </select>
                  </td>
                  <td
                    className={`py-1.5 pr-3 font-semibold ${
                      svc.onEdgePath && svc.sli < svc.objective
                        ? "text-rose-400"
                        : "text-emerald-400"
                    }`}
                  >
                    {(svc.sli * 100).toFixed(2)}%
                  </td>
                  <td className="py-1.5 pr-3 text-zinc-400">{svc.p99Ms}ms</td>
                  <td className="py-1.5 pr-3">
                    {svc.burnRate1h}× / {svc.burnRate5m}×
                  </td>
                  <td className="py-1.5">{svc.budgetRemainingPct.toFixed(1)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Export YAML Modal */}
      {exportModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-2xl rounded-xl border border-zinc-700 bg-zinc-950 p-4 shadow-2xl">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-mono text-sm font-semibold text-zinc-100">
                Exported {exportModal.format.toUpperCase()} Rules (gateway-edge)
              </h3>
              <button
                type="button"
                onClick={() => setExportModal(null)}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <pre className="max-h-96 overflow-auto rounded-lg border border-zinc-800 bg-zinc-900 p-3 font-mono text-xs text-emerald-300">
              {exportModal.yaml}
            </pre>
          </div>
        </div>
      )}
    </section>
  );
}
