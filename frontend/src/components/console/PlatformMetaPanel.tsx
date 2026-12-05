"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Flame,
  Gauge,
  GitBranch,
  HeartPulse,
  Radio,
  RefreshCw,
  Server,
  ShieldAlert,
  Timer,
} from "lucide-react";
import {
  getPlatformMeta,
  triggerPlatformAlert,
  type PlatformAlertItem,
  type PlatformMetaStatus,
} from "@/lib/api";
import { HBars, Ring, TONE } from "./charts";
import { useConsole } from "./ConsoleContext";

function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function alertMeta(id: PlatformAlertItem["id"]) {
  switch (id) {
    case "IndicatorPageBurnThreshold":
      return {
        label: "Page Burn ≥ 14.4x",
        icon: Flame,
        testKey: "burn" as const,
      };
    case "WorkerStallOrQueueAgeExceeded":
      return {
        label: "Worker / Outbox Stall",
        icon: Cpu,
        testKey: null,
      };
    case "SelfHealingControllerRevertedPlatformAction":
      return {
        label: "GitOps Revert Conflict",
        icon: GitBranch,
        testKey: "controller-revert" as const,
      };
  }
}

export function PlatformMetaPanel() {
  const c = useConsole();
  const [meta, setMeta] = useState<PlatformMetaStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [toggling, setToggling] = useState<string | null>(null);
  const canMutate = c.role !== "Manager";

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const next = await getPlatformMeta();
      setMeta(next);
    } catch {
      // Keep last known snapshot when backend is restarting
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const poll = () => {
      void getPlatformMeta()
        .then((next) => {
          if (active) setMeta(next);
        })
        .catch(() => undefined);
    };
    poll();
    const timer = setInterval(poll, 12_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  async function onToggleAlert(
    alertKey: "burn" | "controller-revert",
    currentlyFiring: boolean,
  ) {
    setToggling(alertKey);
    try {
      const next = await triggerPlatformAlert(
        alertKey,
        currentlyFiring ? "clear" : "fire",
      );
      setMeta(next);
    } catch {
      // Non-fatal in offline mode
    } finally {
      setToggling(null);
    }
  }

  const slo = meta?.platformSlo;
  const worker = meta?.worker;
  const counters = meta?.counters;
  const watchdog = meta?.deadMansSwitch;
  const alerts = meta?.alerts ?? [];

  const statusTone =
    slo?.status === "BURNING"
      ? { bg: "bg-[#fbe9e0]", fg: "text-[#96361b]", dot: "bg-[#d9622f]" }
      : slo?.status === "DEGRADED"
        ? { bg: "bg-[#fdf3dc]", fg: "text-[#8a5d10]", dot: "bg-[#c98a1e]" }
        : { bg: "bg-[#e3efe7]", fg: "text-[#225236]", dot: "bg-[#4f7a5f]" };

  const latencyRows = slo
    ? [
        {
          key: "p50",
          label: "p50",
          value: Math.max(0.5, slo.p50Ms),
          display: fmtMs(slo.p50Ms),
          color: TONE.ok,
        },
        {
          key: "p95",
          label: "p95",
          value: Math.max(0.5, slo.p95Ms),
          display: fmtMs(slo.p95Ms),
          color: slo.p95Ms > slo.objectiveP95Ms ? TONE.hot : TONE.sage,
        },
        {
          key: "p99",
          label: "p99",
          value: Math.max(0.5, slo.p99Ms),
          display: fmtMs(slo.p99Ms),
          color: slo.p99Ms > slo.objectiveP95Ms ? TONE.warn : "#2f6fb0",
        },
      ]
    : [];

  const firingCount = alerts.filter((a) => a.state === "FIRING").length;

  return (
    <div className="harbor-card h-rise rounded-[32px] p-5" style={{ animationDelay: "320ms" }}>
      {/* Compact Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--h-surface-2)] text-[var(--h-ink)]">
            <Server className="h-4 w-4" />
          </span>
          <h2 className="text-sm font-medium text-[var(--h-ink)]">
            Platform Meta · 14B
          </h2>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${statusTone.bg} ${statusTone.fg}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${statusTone.dot}`} />
            {slo?.status ?? "SYNCING"}
          </span>
          {watchdog && (
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                watchdog.state === "ALIVE"
                  ? "bg-[#e3efe7] text-[#225236]"
                  : "bg-[#fbe9e0] text-[#96361b]"
              }`}
              title={`Watchdog Dead-Man's Switch · age ${fmtMs(watchdog.ageMs)}`}
            >
              <HeartPulse className="h-3 w-3" />
              Watchdog {watchdog.state}
            </span>
          )}
          {slo?.degradedReasons.map((reason) => (
            <span
              key={reason}
              className="inline-flex max-w-[260px] items-center gap-1 truncate rounded-full bg-[#fdf3dc] px-2.5 py-0.5 text-[10px] font-medium text-[#8a5d10]"
              title={reason}
            >
              <AlertTriangle className="h-3 w-3 shrink-0" />
              <span className="truncate">{reason.split(":")[0]}</span>
            </span>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <a
            href="/api/ops/metrics"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--h-surface-2)] px-3 py-1.5 text-[11px] font-medium text-[var(--h-ink-2)] transition hover:bg-[#dce3d8]"
          >
            <Radio className="h-3 w-3" />
            /metrics
          </a>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--h-surface-2)] px-3 py-1.5 text-[11px] font-medium text-[var(--h-ink)] transition hover:bg-[#dce3d8] disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
            Sync
          </button>
        </div>
      </div>

      {/* Row 1: 4 Visual Metric Cards */}
      <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {/* Platform SLO Ring */}
        <div className="flex items-center gap-3.5 rounded-[22px] bg-[var(--h-surface-2)]/70 p-3.5">
          <Ring
            value={slo?.availabilitySli ?? 1}
            color={
              slo?.status === "BURNING"
                ? TONE.hot
                : slo?.status === "DEGRADED"
                  ? TONE.warn
                  : TONE.ok
            }
            size={60}
          >
            <span className="font-mono text-[11px] font-semibold">
              {slo ? `${(slo.availabilitySli * 100).toFixed(1)}%` : "—"}
            </span>
          </Ring>
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-1 text-[11px] text-[var(--h-ink-3)]">
              <Gauge className="h-3 w-3" /> Platform SLI
            </p>
            <p className="mt-0.5 font-mono text-base font-semibold text-[var(--h-ink)]">
              {slo?.requestsTotal.toLocaleString("en-US") ?? "0"}{" "}
              <span className="text-[11px] font-normal text-[var(--h-ink-3)]">
                req
              </span>
            </p>
            <p className="text-[10px] text-[var(--h-ink-3)]">
              {slo?.errorsTotal ?? 0} err · {slo?.budgetRemainingPct ?? 100}% budget
            </p>
          </div>
        </div>

        {/* Worker & Outbox Queue */}
        <div className="flex flex-col justify-between rounded-[22px] bg-[var(--h-surface-2)]/70 p-3.5">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-[11px] text-[var(--h-ink-3)]">
              <Cpu className="h-3.5 w-3.5" /> Worker & Outbox
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                worker?.stalled
                  ? "bg-[#fbe9e0] text-[#96361b]"
                  : "bg-[#e3efe7] text-[#225236]"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  worker?.stalled ? "bg-[#d9622f]" : "bg-[#4f7a5f]"
                }`}
              />
              {worker?.stalled ? "STALLED" : "ALIVE"}
            </span>
          </div>
          <div className="mt-2 grid grid-cols-3 gap-1.5 text-center">
            <div className="rounded-xl bg-white/75 px-2 py-1.5">
              <p className="font-mono text-xs font-semibold text-[var(--h-ink)]">
                {fmtMs(worker?.heartbeatAgeMs)}
              </p>
              <p className="text-[9px] text-[var(--h-ink-3)]">Heartbeat</p>
            </div>
            <div className="rounded-xl bg-white/75 px-2 py-1.5">
              <p className="font-mono text-xs font-semibold text-[var(--h-ink)]">
                {worker?.queueDepth ?? 0}
              </p>
              <p className="text-[9px] text-[var(--h-ink-3)]">Queue</p>
            </div>
            <div className="rounded-xl bg-white/75 px-2 py-1.5">
              <p className="font-mono text-xs font-semibold text-[var(--h-ink)]">
                {fmtMs(worker?.oldestQueueAgeMs)}
              </p>
              <p className="text-[9px] text-[var(--h-ink-3)]">Age</p>
            </div>
          </div>
        </div>

        {/* Latency Distribution Chart */}
        <div className="rounded-[22px] bg-[var(--h-surface-2)]/70 p-3.5">
          <div className="mb-2 flex items-center justify-between text-[11px] text-[var(--h-ink-3)]">
            <span className="flex items-center gap-1.5">
              <Timer className="h-3.5 w-3.5" /> API Latency
            </span>
            <span className="font-mono text-[10px]">
              ≤ {slo?.objectiveP95Ms ?? 500}ms
            </span>
          </div>
          <HBars
            rows={latencyRows}
            max={Math.max(slo?.objectiveP95Ms ?? 500, slo?.p99Ms ?? 10)}
            empty="Waiting for traffic"
          />
        </div>

        {/* Actions & AI Counters */}
        <div className="flex flex-col justify-between rounded-[22px] bg-[var(--h-surface-2)]/70 p-3.5">
          <div className="flex items-center justify-between text-[11px] text-[var(--h-ink-3)]">
            <span className="flex items-center gap-1.5">
              <Activity className="h-3.5 w-3.5" /> Execution & OTel
            </span>
            <span className="font-mono text-[10px]">
              {meta?.recentSpans.length ?? 0} spans
            </span>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-1.5 text-center">
            <div className="rounded-xl bg-white/75 px-2 py-1.5">
              <p className="font-mono text-xs font-semibold text-[#225236]">
                {counters?.actionsSucceeded ?? 0} / {counters?.actionsFailed ?? 0}
              </p>
              <p className="text-[9px] text-[var(--h-ink-3)]">Actions OK/Fail</p>
            </div>
            <div className="rounded-xl bg-white/75 px-2 py-1.5">
              <p className="font-mono text-xs font-semibold text-[var(--h-ink)]">
                {counters?.llmCallsTotal ?? 0} / {counters?.llmFallbacksTotal ?? 0}
              </p>
              <p className="text-[9px] text-[var(--h-ink-3)]">AI / Fallback</p>
            </div>
          </div>
        </div>
      </div>

      {/* Row 2: 3 Mandatory 14B Platform Alerts */}
      <div className="mt-3">
        <div className="mb-2 flex items-center justify-between px-1">
          <span className="flex items-center gap-1.5 text-[11px] uppercase tracking-[0.16em] text-[var(--h-ink-3)]">
            <ShieldAlert className="h-3.5 w-3.5" />
            {alerts.length > 0
              ? `14B Platform Alerts (${alerts.length - firingCount}/${alerts.length} Clear)`
              : "14B Platform Alerts (Syncing...)"}
          </span>
          <span className="text-[10px] text-[var(--h-ink-3)]">
            Fire / Clear verified live
          </span>
        </div>
        <div className="grid gap-2.5 md:grid-cols-3">
          {alerts.map((al) => {
            const info = alertMeta(al.id);
            const Icon = info.icon;
            const firing = al.state === "FIRING";
            return (
              <div
                key={al.id}
                className={`flex items-center justify-between gap-2 rounded-[20px] border px-3.5 py-2.5 transition-colors ${
                  firing
                    ? "border-[#d9622f]/40 bg-[#fbe9e0]/70"
                    : "border-transparent bg-[var(--h-surface-2)]/70"
                }`}
                title={`${al.condition} · ${al.evidence}`}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
                      firing
                        ? "bg-[#d9622f] text-white"
                        : "bg-white text-[#4f7a5f]"
                    }`}
                  >
                    {firing ? (
                      <Icon className="h-4 w-4" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium text-[var(--h-ink)]">
                      {info.label}
                    </p>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-[var(--h-ink-3)]">
                      <span
                        className={`font-semibold ${
                          firing ? "text-[#96361b]" : "text-[#225236]"
                        }`}
                      >
                        {al.state}
                      </span>
                      <span>·</span>
                      <span className="truncate">{al.window}</span>
                      <span>·</span>
                      <span className="font-mono">{al.transitions.length}×</span>
                    </div>
                  </div>
                </div>

                {info.testKey && (
                  <button
                    type="button"
                    disabled={!canMutate || toggling === info.testKey}
                    onClick={() => void onToggleAlert(info.testKey, firing)}
                    className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-semibold transition disabled:opacity-40 ${
                      firing
                        ? "bg-[#1b201b] text-white hover:bg-[#313a31]"
                        : "bg-white text-[var(--h-ink)] hover:bg-[#e5ebe2]"
                    }`}
                    title={
                      canMutate
                        ? firing
                          ? "Clear alert (verify recovery)"
                          : "Fire alert (verify firing)"
                        : "Read-only role"
                    }
                  >
                    {toggling === info.testKey
                      ? "..."
                      : firing
                        ? "Clear"
                        : "Fire"}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
