"use client";

import { useState } from "react";
import {
  Bot,
  ChevronLeft,
  ChevronRight,
  History,
  Play,
  ShieldCheck,
} from "lucide-react";
import type { LiveAgentRunResponse } from "@/lib/api";
import type {
  AgentTrajectoryStep,
  AuditEventItem,
  ScenarioDataset,
} from "@/lib/types";
import { EvidenceBadge } from "./EvidenceBadge";

const GUARDRAIL_LAYERS = [
  "Input",
  "Tool",
  "Output",
  "Policy",
  "Budget",
] as const;

interface TrajectoryAuditPanelProps {
  scenario: ScenarioDataset;
  auditLog: AuditEventItem[];
  killSwitchActive: boolean;
  backendLive: boolean;
  liveAgentRun: LiveAgentRunResponse | null;
  runningAgent: boolean;
  onRunLiveAgent: (adapter: "llm" | "rules" | "fault") => void;
}

function mapLiveSteps(run: LiveAgentRunResponse): AgentTrajectoryStep[] {
  return run.trajectory.map((s) => {
    const blocked = s.guardrailDecisions.find((d) => d.verdict === "BLOCKED");
    const flagged = s.guardrailDecisions.find((d) => d.verdict === "FLAGGED");
    const primary = blocked ?? flagged ?? s.guardrailDecisions[0];
    return {
      step: s.step,
      phase: s.phase,
      timestampBst: s.timestamp,
      inputDigest: s.inputDigest,
      reasoningSummary: s.reasoningSummary,
      tool: s.tool,
      args: JSON.stringify(s.args),
      result: s.result,
      guardrailLayer: primary?.layer ?? "Policy",
      guardrailVerdict: primary?.verdict ?? "ALLOW",
      durationMs: s.durationMs,
      tokens: s.tokens,
    };
  });
}

export function TrajectoryAuditPanel({
  scenario,
  auditLog,
  killSwitchActive,
  backendLive,
  liveAgentRun,
  runningAgent,
  onRunLiveAgent,
}: TrajectoryAuditPanelProps) {
  const [stepIdx, setStepIdx] = useState(0);
  const [selectedAdapter, setSelectedAdapter] = useState<
    "llm" | "rules" | "fault"
  >("llm");

  const steps = liveAgentRun ? mapLiveSteps(liveAgentRun) : scenario.trajectory;
  const safeIdx = Math.min(stepIdx, Math.max(0, steps.length - 1));
  const current = steps[safeIdx];

  return (
    <section className="grid gap-4 lg:grid-cols-12">
      {/* Left: Live Agent Trajectory Replay & 5 Guardrail Layers */}
      <div className="lg:col-span-7 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-violet-400" />
            <h2 className="text-sm font-semibold text-zinc-100">
              Phase 7 • GLITCH AGENT Trajectory &amp; 5 Guardrail Layers
            </h2>
            <EvidenceBadge tag={liveAgentRun ? "measured" : "simulated"} />
          </div>
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs">
            <select
              aria-label="Reasoning adapter"
              value={selectedAdapter}
              onChange={(e) =>
                setSelectedAdapter(e.target.value as "llm" | "rules" | "fault")
              }
              className="rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-200 focus:outline-none"
            >
              <option value="llm">GLITCH AGENT (Circuit Breaker)</option>
              <option value="rules">Deterministic Rules</option>
              <option value="fault">Fault Adapter (Scenario R)</option>
            </select>
            <button
              type="button"
              disabled={!backendLive || runningAgent}
              onClick={() => {
                setStepIdx(0);
                onRunLiveAgent(selectedAdapter);
              }}
              className="inline-flex items-center gap-1 rounded border border-violet-500/50 bg-violet-500/20 px-2.5 py-1 text-[11px] font-semibold text-violet-200 hover:bg-violet-500/30 disabled:opacity-40 disabled:cursor-not-allowed transition"
            >
              <Play className="h-3 w-3" />
              {runningAgent ? "Running..." : "Run GLITCH AGENT"}
            </button>
            <button
              type="button"
              disabled={safeIdx <= 0}
              onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
              className="rounded border border-zinc-800 bg-zinc-950 p-1 text-zinc-300 hover:bg-zinc-800 disabled:opacity-35"
              aria-label="Previous trajectory step"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <span className="px-1.5 text-zinc-300">
              {safeIdx + 1}/{steps.length}
            </span>
            <button
              type="button"
              disabled={safeIdx >= steps.length - 1}
              onClick={() =>
                setStepIdx((i) => Math.min(steps.length - 1, i + 1))
              }
              className="rounded border border-zinc-800 bg-zinc-950 p-1 text-zinc-300 hover:bg-zinc-800 disabled:opacity-35"
              aria-label="Next trajectory step"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Live Adapter & Circuit Breaker Status Strip */}
        {liveAgentRun && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-violet-500/30 bg-violet-950/20 px-3 py-1.5 font-mono text-[11px] text-violet-200">
            <span>
              run={liveAgentRun.runId} • adapter=
              <strong>
                {liveAgentRun.adapter.adapter === "llm"
                  ? "GLITCH AGENT"
                  : liveAgentRun.adapter.adapter}
              </strong>
              {liveAgentRun.adapter.model
                ? ` (${/gemini/i.test(liveAgentRun.adapter.model) ? "GLITCH-Engine" : liveAgentRun.adapter.model})`
                : ""}{" "}
              • breaker={liveAgentRun.adapter.circuitState ?? "CLOSED"} •
              outcome=<strong>{liveAgentRun.outcome}</strong>
            </span>
            {liveAgentRun.adapter.lastError && (
              <span className="text-amber-300">
                {liveAgentRun.adapter.lastError}
              </span>
            )}
          </div>
        )}

        {/* 5 Guardrail Layer Pills */}
        <div className="flex flex-wrap items-center gap-1.5">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
          {GUARDRAIL_LAYERS.map((layer) => {
            const active = current?.guardrailLayer === layer;
            const verdict = active ? current.guardrailVerdict : "ALLOW";
            return (
              <span
                key={layer}
                className={`rounded border px-2 py-0.5 font-mono text-[10px] ${
                  active && verdict === "BLOCKED"
                    ? "border-rose-500/60 bg-rose-500/20 text-rose-200 font-bold"
                    : active && verdict === "FLAGGED"
                      ? "border-amber-500/60 bg-amber-500/20 text-amber-200 font-bold"
                      : active
                        ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200 font-semibold"
                        : "border-zinc-800 bg-zinc-950 text-zinc-500"
                }`}
              >
                {layer}
                {active ? `: ${verdict}` : ""}
              </span>
            );
          })}
          {killSwitchActive && (
            <span className="rounded border border-rose-500 bg-rose-600/30 px-2 py-0.5 font-mono text-[10px] font-bold text-rose-100">
              HALTED BY KILL SWITCH
            </span>
          )}
        </div>

        {/* Step selector pills */}
        <div className="flex flex-wrap gap-1.5">
          {steps.map((s, idx) => (
            <button
              key={s.step}
              type="button"
              onClick={() => setStepIdx(idx)}
              className={`rounded-md border px-2 py-1 font-mono text-[10px] transition ${
                idx === safeIdx
                  ? "border-violet-400/60 bg-violet-500/20 text-violet-200"
                  : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700"
              }`}
            >
              #{s.step} {s.phase} ({s.tool})
            </button>
          ))}
        </div>

        {current && (
          <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3 font-mono text-[11px] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-zinc-400">
              <span>
                Phase: <strong className="text-violet-300">{current.phase}</strong>{" "}
                • Tool: <strong className="text-sky-300">{current.tool}</strong>
              </span>
              <span>
                {current.durationMs}ms • {current.tokens} tok •{" "}
                {current.inputDigest}
              </span>
            </div>
            <p className="font-sans text-xs text-zinc-200">
              {current.reasoningSummary}
            </p>
            <div className="rounded bg-zinc-900 px-2.5 py-1.5 text-zinc-300 overflow-x-auto">
              args: {current.args}
            </div>
            <div
              className={`rounded px-2.5 py-1.5 ${
                current.guardrailVerdict === "BLOCKED"
                  ? "bg-rose-950/50 text-rose-200 border border-rose-500/30"
                  : current.guardrailVerdict === "FLAGGED"
                    ? "bg-amber-950/50 text-amber-200 border border-amber-500/30"
                    : "bg-emerald-950/30 text-emerald-200 border border-emerald-500/20"
              }`}
            >
              result: {current.result}
            </div>
          </div>
        )}
      </div>

      {/* Right: Persistent Audit History */}
      <div className="lg:col-span-5 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-zinc-100">
              Persistent Audit History (Event Store)
            </h2>
          </div>
          <span className="font-mono text-[10px] text-zinc-500">
            {auditLog.length} events • UTC+6
          </span>
        </div>

        <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
          {auditLog.map((ev) => (
            <div
              key={ev.id}
              className="rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-2.5 text-xs space-y-1"
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="font-mono text-[11px] font-semibold text-sky-300">
                  {ev.eventType}
                </span>
                <EvidenceBadge tag={ev.tag} />
              </div>
              <p className="text-zinc-300 text-[11px]">{ev.summary}</p>
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-zinc-500">
                <span>actor: {ev.actor}</span>
                <span>{ev.timestampBst}</span>
              </div>
              {ev.idempotencyKey && (
                <div className="font-mono text-[10px] text-zinc-500">
                  idempotency_key: <code>{ev.idempotencyKey}</code>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
