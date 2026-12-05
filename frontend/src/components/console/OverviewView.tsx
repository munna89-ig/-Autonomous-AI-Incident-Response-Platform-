"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Code2,
  Download,
  Gauge,
  GitBranch,
  History,
  Layers,
  Play,
  Shield,
  ShieldCheck,
  Siren,
  Sparkles,
  Wrench,
  Zap,
} from "lucide-react";
import type { ScenarioDataset, ServiceRecord } from "@/lib/types";
import { fetchSelfHealStatus, type SelfHealStatusResponse } from "@/lib/self-heal";
import { CountUp } from "./charts";
import { useConsole } from "./ConsoleContext";
import { PlatformMetaPanel } from "./PlatformMetaPanel";

function statusOf(budgetPct: number, burn: number) {
  if (burn >= 14.4 || budgetPct < 20) return { label: "Burning", tone: "hot" as const, dot: "bg-[#d9622f]" };
  if (burn >= 1 || budgetPct < 50) return { label: "Watch", tone: "warn" as const, dot: "bg-[#c98a1e]" };
  return { label: "Healthy", tone: "ok" as const, dot: "bg-[#4f7a5f]" };
}

const shortTime = (ts: string) => /T(\d{2}:\d{2})/.exec(ts)?.[1] ?? ts.slice(0, 5);

/** Per-service 5m burn; bars at or above 1x burn are highlighted and labelled. */
function BurnBars({ services }: { services: ServiceRecord[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...services.map((s) => s.burnRate5m));
  return (
    <div className="relative">
      <div className="flex h-24 items-end gap-[3px]" role="img" aria-label="5-minute burn rate per service">
        {services.map((s, i) => {
          const hot = s.burnRate5m >= 1;
          return (
            <span
              key={s.id}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              className="flex h-full flex-1 cursor-default items-end justify-center"
            >
              <span
                className={`h-grow w-full max-w-[12px] rounded-t-[4px] ${hot ? "bg-[#d9622f]" : "bg-[#c3ccbf]"} ${
                  hover !== null && hover !== i ? "opacity-40" : ""
                } transition-opacity`}
                style={{ height: `${Math.max(6, (s.burnRate5m / max) * 96)}px`, animationDelay: `${i * 60}ms` }}
              />
            </span>
          );
        })}
      </div>
      {hover !== null && services[hover] && (
        <div className="pointer-events-none absolute -top-9 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-[#1b201b] px-2.5 py-1 text-[11px] text-[#f6f7f2]">
          {services[hover].id} · {services[hover].burnRate5m}x
        </div>
      )}
    </div>
  );
}

/** Ordered agent steps → cumulative reasoning time, with a hover crosshair. */
function TrajectoryLine({ scenario }: { scenario: ScenarioDataset }) {
  const steps = scenario.trajectory;
  const [hover, setHover] = useState<number | null>(null);
  if (steps.length < 2) return null;
  const cumulative = steps.reduce<number[]>((out, s) => [...out, (out[out.length - 1] ?? 0) + s.durationMs], []);
  const W = 260;
  const H = 100;
  const maxY = cumulative[cumulative.length - 1];
  const last = steps.length - 1;
  const x = (i: number) => (i / last) * W;
  const y = (v: number) => H - (v / maxY) * (H - 12) - 4;
  const line = cumulative.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const hi = hover ?? last;
  return (
    <div className="relative pt-7">
      <div
        className="pointer-events-none absolute top-0 whitespace-nowrap rounded-full bg-[#1b201b] px-2.5 py-1 text-[11px] text-[#f6f7f2]"
        style={{ left: `clamp(0px, calc(${(x(hi) / W) * 100}% - 50px), calc(100% - 110px))` }}
      >
        {steps[hi].phase} · {cumulative[hi]} ms
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-24 w-full overflow-visible"
        role="img"
        aria-label="Cumulative agent reasoning time per step"
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setHover(Math.max(0, Math.min(last, Math.round(((e.clientX - r.left) / r.width) * last))));
        }}
      >
        <defs>
          <linearGradient id="h-area" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#fff" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#fff" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.33, 0.66].map((g) => (
          <line key={g} x1={0} x2={W} y1={H * g} y2={H * g} stroke="rgba(255,255,255,0.18)" />
        ))}
        <path d={`${line} L${W},${H} L0,${H} Z`} fill="url(#h-area)" className="h-fade" />
        <path d={line} fill="none" stroke="#fff" strokeWidth={2} strokeLinecap="round" pathLength={1} className="h-draw-line" />
        <line x1={x(hi)} x2={x(hi)} y1={0} y2={H} stroke="rgba(255,255,255,0.45)" strokeDasharray="3 3" />
        <circle cx={x(hi)} cy={y(cumulative[hi])} r={5} fill="#fff" stroke="#6f8f77" strokeWidth={2} />
      </svg>
    </div>
  );
}

function Tile({
  href,
  icon: Icon,
  label,
  children,
  delay,
}: {
  href: string;
  icon: typeof Gauge;
  label: string;
  children: React.ReactNode;
  delay: number;
}) {
  return (
    <Link
      href={href}
      className="h-tile harbor-card h-rise group flex flex-col rounded-[28px] p-5"
      style={{ animationDelay: `${delay}ms` }}
    >
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-2 text-sm text-[var(--h-ink-2)]">
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--h-surface-2)] text-[var(--h-ink)] transition-transform duration-300 group-hover:rotate-[-8deg] group-hover:scale-110">
            <Icon className="h-4 w-4" />
          </span>
          {label}
        </span>
        <ArrowUpRight className="h-4 w-4 text-[var(--h-ink-3)] transition-transform duration-300 group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
      </div>
      <div className="mt-4 flex-1">{children}</div>
    </Link>
  );
}

export function OverviewView() {
  const c = useConsole();
  const [selfHealStatus, setSelfHealStatus] = useState<SelfHealStatusResponse | null>(null);

  useEffect(() => {
    let active = true;
    void fetchSelfHealStatus()
      .then((res) => {
        if (active) setSelfHealStatus(res);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [c.liveAgentRun]);
  const { scenario, services } = c;
  const edge = services.find((s) => s.id === "gateway-edge") ?? services.find((s) => s.onEdgePath) ?? services[0];
  const budget = Math.max(0, Math.min(100, edge?.budgetRemainingPct ?? 100));
  const burn = edge?.burnRate5m ?? 0;
  const status = statusOf(budget, burn);
  const blast = scenario.blastRadius;
  const attribution = scenario.attribution;
  const hottest = [...services].sort((a, b) => b.burnRate5m - a.burnRate5m)[0];
  const timeline = c.auditLog.slice(0, 4);

  const R = 150;
  const C = 2 * Math.PI * R;
  const arc = (budget / 100) * C;
  const knob = (budget / 100) * 2 * Math.PI - Math.PI / 2;

  const stats = [
    { label: "Edge SLI", value: (edge?.sli ?? 1) * 100, digits: 2, unit: "%" },
    { label: "Target", value: c.sloTarget * 100, digits: 1, unit: "%" },
    { label: "Burn", value: burn, digits: 0, unit: "x" },
    { label: "p99", value: edge?.p99Ms ?? 0, digits: 0, unit: "ms" },
  ];

  const bubbles = [
    { pos: "left-[1%] top-[5%] h-32 w-32", title: "Severity", value: blast.severity, hot: blast.severity === "SEV-1" },
    { pos: "right-[3%] top-[1%] h-24 w-24", title: "User errors", value: `${blast.userVisibleErrorPct}%` },
    { pos: "left-[2%] bottom-[5%] h-28 w-28", title: "Retry amp", value: `${blast.retryAmplification}x` },
    { pos: "right-[1%] bottom-[3%] h-24 w-24", title: "Services", value: `${blast.affectedServices.length}` },
  ];

  function exportAudit() {
    const blob = new Blob([JSON.stringify(c.auditLog, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `audit-${scenario.code}-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="harbor-frame space-y-6 rounded-[40px] p-5 md:p-7">
      {/* GLITCH AGENT Studio — Highlighted Visual Hero Banner */}
      <div className="h-rise relative overflow-hidden rounded-[32px] bg-[#161c17] p-5 text-[#f2f6f0] shadow-sm md:p-6">
        <div className="flex flex-wrap items-center justify-between gap-5">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#254d34] px-3 py-1 text-[11px] font-semibold tracking-wide text-[#9ff0b6]">
                <span className="h-2 w-2 animate-pulse rounded-full bg-[#6fe693]" />
                GLITCH AGENT
              </span>
              {["Auto-Heal", "Git Gate", "Sandbox", "Rollback"].map((tag) => (
                <span
                  key={tag}
                  className="rounded-full bg-white/10 px-2.5 py-0.5 font-mono text-[10px] text-[#cfd9cc]"
                >
                  {tag}
                </span>
              ))}
            </div>

            {/* Visual 6-Node Icon Pipeline */}
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { icon: Zap, label: "Ingest" },
                { icon: Shield, label: "Shield" },
                { icon: Wrench, label: "Tools" },
                { icon: Layers, label: "Plan" },
                { icon: Code2, label: "Sandbox" },
                { icon: CheckCircle2, label: "200 OK" },
              ].map((step, i, arr) => {
                const StepIcon = step.icon;
                return (
                  <span key={step.label} className="inline-flex items-center gap-1.5">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-medium text-[#e8f0e6]">
                      <StepIcon className="h-3 w-3 text-[#7be09c]" />
                      {step.label}
                    </span>
                    {i < arr.length - 1 && <ArrowRight className="h-3 w-3 opacity-45" />}
                  </span>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            {/* Compact Live Telemetry Visual Bar + Icon Counters */}
            <div className="space-y-2">
              <div className="grid grid-cols-4 gap-2 text-center">
                {[
                  {
                    icon: CheckCircle2,
                    label: "Healed",
                    value:
                      (selfHealStatus?.counts.resolvedAuto ?? 0) +
                      (selfHealStatus?.counts.approvedAndApplied ?? 0),
                    tone: "text-[#9ff0b6]",
                  },
                  {
                    icon: GitBranch,
                    label: "Commits",
                    value: selfHealStatus?.counts.commitsAwaitingApproval ?? 0,
                    tone: "text-[#ffd791]",
                  },
                  {
                    icon: Code2,
                    label: "Patches",
                    value: selfHealStatus?.counts.patchVerifiedAwaitingApproval ?? 0,
                    tone: "text-[#cde7ff]",
                  },
                  {
                    icon: Shield,
                    label: "Shields",
                    value: selfHealStatus?.counts.promptInjectionsBlocked ?? 0,
                    tone: "text-[#ffb59e]",
                  },
                ].map((m) => {
                  const MIcon = m.icon;
                  return (
                    <div key={m.label} className="rounded-2xl bg-white/8 px-3 py-2">
                      <p className={`inline-flex items-center gap-1 font-mono text-base font-semibold ${m.tone}`}>
                        <MIcon className="h-3.5 w-3.5" />
                        {m.value}
                      </p>
                      <p className="text-[10px] text-[#b9cab7]">{m.label}</p>
                    </div>
                  );
                })}
              </div>
              {(() => {
                const healed =
                  (selfHealStatus?.counts.resolvedAuto ?? 0) +
                  (selfHealStatus?.counts.approvedAndApplied ?? 0);
                const pending =
                  (selfHealStatus?.counts.commitsAwaitingApproval ?? 0) +
                  (selfHealStatus?.counts.patchVerifiedAwaitingApproval ?? 0);
                const shields = selfHealStatus?.counts.promptInjectionsBlocked ?? 0;
                const total = Math.max(1, healed + pending + shields);
                return (
                  <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-white/10" title="Healed / Pending / Shields">
                    <div style={{ width: `${(healed / total) * 100}%` }} className="bg-[#6fe693]" />
                    <div style={{ width: `${(pending / total) * 100}%` }} className="bg-[#ffd791]" />
                    <div style={{ width: `${(shields / total) * 100}%` }} className="bg-[#ff9b7d]" />
                  </div>
                );
              })()}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Link
                href="/self-heal"
                className="inline-flex items-center gap-1.5 rounded-full bg-[#7be09c] px-4 py-2.5 text-xs font-semibold text-[#122618] transition hover:bg-[#95eaaf]"
              >
                <Wrench className="h-3.5 w-3.5" />
                GLITCH Studio
                <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
              <button
                type="button"
                onClick={() => void c.runAgent("llm")}
                disabled={c.runningAgent || c.killSwitchActive || !c.health.alive}
                className="inline-flex items-center gap-1.5 rounded-full bg-white/12 px-4 py-2.5 text-xs font-medium text-white transition hover:bg-white/20 disabled:opacity-40"
              >
                <Sparkles className={`h-3.5 w-3.5 ${c.runningAgent ? "animate-spin" : ""}`} />
                {c.runningAgent ? "Thinking..." : "Run Agent"}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Stat row */}
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div className="h-rise">
          <p className="text-[11px] uppercase tracking-[0.2em] text-[var(--h-ink-3)]">Scenario {scenario.code}</p>
          <h1 className="mt-1 text-2xl tracking-tight text-[var(--h-ink)]">{scenario.name}</h1>
        </div>
        <div className="flex flex-wrap gap-x-10 gap-y-4">
          {stats.map((s, i) => (
            <div key={s.label} className="h-rise" style={{ animationDelay: `${80 + i * 70}ms` }}>
              <p className="text-xs text-[var(--h-ink-3)]">{s.label}</p>
              <p className="harbor-display mt-1 text-4xl text-[var(--h-ink)]">
                <CountUp value={s.value} digits={s.digits} />
                <span className="ml-1 text-sm text-[var(--h-ink-3)]">{s.unit}</span>
              </p>
            </div>
          ))}
        </div>
      </div>

      <div className="mt-7 grid gap-5 xl:grid-cols-[290px_minmax(0,1fr)_320px]">
        {/* Left tiles */}
        <div className="flex flex-col gap-4">
          <Tile href="/incidents" icon={Siren} label="Incident" delay={120}>
            <div className="flex flex-wrap gap-1.5">
              {[blast.severity, c.lifecycle.replace("_", " "), `Autonomy ${c.autonomy}`].map((t) => (
                <span key={t} className="rounded-full bg-[var(--h-surface-2)] px-3 py-1 text-xs text-[var(--h-ink-2)]">
                  {t}
                </span>
              ))}
            </div>
            <div className="mt-4 flex items-center gap-2 text-sm text-[var(--h-ink)]">
              <span className="relative flex h-2 w-2">
                {!c.recoveryVerified && <span className="h-ping absolute inset-0 rounded-full bg-[#d9622f]" />}
                <span className={`relative h-2 w-2 rounded-full ${c.recoveryVerified ? "bg-[#4f7a5f]" : "bg-[#d9622f]"}`} />
              </span>
              {c.recoveryVerified ? "Recovery verified" : "Recovery pending"}
            </div>
          </Tile>

          <Tile href="/slo" icon={Gauge} label="Burn rate" delay={200}>
            <BurnBars services={services} />
            <div className="mt-4 flex items-end justify-between">
              <p className="harbor-display text-5xl text-[var(--h-ink)]">
                <CountUp value={hottest?.burnRate5m ?? 0} />
                <span className="ml-1 text-sm text-[var(--h-ink-3)]">x</span>
              </p>
              <span className="max-w-[130px] truncate rounded-full bg-[#fbe9e0] px-2.5 py-1 text-[11px] text-[#96361b]">
                {hottest?.id}
              </span>
            </div>
          </Tile>

          <div className="harbor-card h-rise rounded-[28px] border border-[#4f7a5f]/25 p-5" style={{ animationDelay: "280ms" }}>
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium text-[var(--h-ink)]">GLITCH AGENT</p>
              <span className="inline-flex items-center gap-1 rounded-full bg-[#dceadf] px-2 py-0.5 text-[10px] font-medium text-[#1f5134]">
                <CheckCircle2 className="h-3 w-3" />
                Live AI
              </span>
            </div>
            <p className="mt-1 text-xs text-[var(--h-ink-3)]">
              {c.liveAgentRun
                ? `${c.liveAgentRun.adapter.adapter === "llm" ? "GLITCH AGENT" : c.liveAgentRun.adapter.adapter} · ${c.liveAgentRun.outcome}`
                : "GLITCH AGENT · Sandbox & Auto-Heal"}
            </p>
            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                onClick={() => void c.runAgent("llm")}
                disabled={c.runningAgent || c.killSwitchActive || !c.health.alive}
                title={!c.health.alive ? "Backend offline" : "Run bounded GLITCH AGENT"}
                className="harbor-pill-dark inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-full text-sm transition disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Play className={`h-4 w-4 ${c.runningAgent ? "animate-spin" : ""}`} />
                {c.runningAgent ? "Running..." : "Run GLITCH AGENT"}
              </button>
              <Link
                href="/self-heal"
                aria-label="Open GLITCH AGENT"
                title="Open GLITCH AGENT"
                className="harbor-pill-dark flex h-12 w-12 items-center justify-center rounded-full"
              >
                <Code2 className="h-5 w-5" />
              </Link>
              <Link
                href="/remediation"
                aria-label="Remediation"
                title="Remediation"
                className="harbor-pill-dark flex h-12 w-12 items-center justify-center rounded-full"
              >
                <Bot className="h-5 w-5" />
              </Link>
            </div>
          </div>
        </div>

        {/* Center ring */}
        <div className="flex min-w-0 flex-col">
          <div className="relative mx-auto aspect-square w-full max-w-[520px]">
            {bubbles.map((b, i) => (
              <div
                key={b.title}
                className={`harbor-bubble h-bob absolute z-10 flex flex-col items-center justify-center rounded-full text-center ${b.pos}`}
                style={{ animationDelay: `${i * -1.3}s` }}
              >
                {b.hot && (
                  <span className="absolute right-[12%] top-[12%] flex h-3 w-3">
                    <span className="h-ping absolute inset-0 rounded-full bg-[#d9622f]" />
                    <span className="relative h-3 w-3 rounded-full border-2 border-white bg-[#d9622f]" />
                  </span>
                )}
                <span className="text-[10px] text-[var(--h-ink-3)]">{b.title}</span>
                <span className="text-lg text-[var(--h-ink)]">{b.value}</span>
              </div>
            ))}

            <svg viewBox="0 0 400 400" className="absolute inset-0 h-full w-full" aria-hidden>
              <circle cx={200} cy={200} r={R} fill="none" stroke="#dfe4da" strokeWidth={6} />
              <circle
                cx={200}
                cy={200}
                r={R}
                fill="none"
                stroke="#3d6149"
                strokeWidth={6}
                strokeLinecap="round"
                strokeDasharray={`${C} ${C}`}
                strokeDashoffset={C - arc}
                transform="rotate(-90 200 200)"
                className="h-draw-ring"
                style={{ ["--h-c" as string]: `${C}` }}
              />
              <circle
                cx={200 + R * Math.cos(knob)}
                cy={200 + R * Math.sin(knob)}
                r={7}
                fill="#fff"
                stroke="#3d6149"
                strokeWidth={2}
                className="h-fade"
                style={{ animationDelay: "900ms" }}
              />
            </svg>

            <div className="harbor-ring-core h-breathe-soft absolute inset-[18%] flex flex-col items-center justify-center rounded-full text-center">
              <div className="h-spin-slow absolute inset-[7%] rounded-full border border-dashed border-white/80" />
              <p className="text-[11px] uppercase tracking-[0.22em] text-[var(--h-ink-2)]">Error budget</p>
              <p className="harbor-display mt-2 text-6xl text-[var(--h-ink)] md:text-7xl">
                <CountUp value={budget} />%
              </p>
              <p className="mt-2 flex items-center gap-1.5 text-xs text-[var(--h-ink-2)]">
                <span className={`h-1.5 w-1.5 rounded-full ${status.dot}`} />
                {status.label}
              </p>
            </div>
          </div>

          {/* Timeline */}
          <Link href="/audit" className="group mt-3 block">
            <div className="flex items-center justify-between px-1">
              <p className="flex items-center gap-2 text-base text-[var(--h-ink)]">
                <History className="h-4 w-4" /> Timeline
              </p>
              <ArrowUpRight className="h-4 w-4 text-[var(--h-ink-3)] transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
            </div>
            <div className="mt-3 space-y-2">
              {timeline.map((ev, i) => (
                <div
                  key={`${ev.id}-${i}`}
                  className="harbor-card h-slide flex items-center gap-3 rounded-full py-1.5 pl-2 pr-2"
                  style={{ marginLeft: `${i * 6}%`, maxWidth: "82%", animationDelay: `${300 + i * 90}ms` }}
                >
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--h-surface-2)]">
                    <span className={`h-2 w-2 rounded-full ${i === 0 ? "bg-[#d9622f]" : "bg-[#a3ab9f]"}`} />
                  </span>
                  <span className="truncate text-sm text-[var(--h-ink)]">{ev.eventType.replace(/[._]/g, " ")}</span>
                  <span
                    className={`ml-auto shrink-0 rounded-full px-2.5 py-0.5 text-[11px] ${
                      i === 0 ? "bg-[#d9622f] text-white" : "harbor-pill-dark"
                    }`}
                  >
                    {shortTime(ev.timestampBst)}
                  </span>
                </div>
              ))}
            </div>
          </Link>
        </div>

        {/* Right sage panel */}
        <aside className="harbor-panel h-rise flex flex-col rounded-[32px] p-6" style={{ animationDelay: "160ms" }}>
          <div className="flex items-center justify-between">
            <p className="flex items-center gap-2 text-[11px] uppercase tracking-[0.2em] text-white/75">
              <GitBranch className="h-3.5 w-3.5" /> Root cause
            </p>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-2.5 py-1 text-[11px] text-[var(--h-ink)]">
              <span className={`h-1.5 w-1.5 rounded-full ${attribution.decision === "ATTRIBUTED" ? "bg-[#4f7a5f]" : "bg-[#d9622f]"}`} />
              {attribution.decision === "ATTRIBUTED" ? "Found" : "Review"}
            </span>
          </div>
          <p className="mt-3 break-words text-2xl font-light leading-tight">{attribution.controlPlaneObject}</p>

          <div className="mt-5 flex items-center gap-3 rounded-2xl bg-white/10 p-3">
            <span className="min-w-0 flex-1 truncate text-lg font-light" title={attribution.oldValue}>
              {attribution.oldValue.split(" ")[0] || "—"}
            </span>
            <span className="text-white/60">→</span>
            <span className="min-w-0 flex-1 truncate text-right text-lg font-light text-[#ffd9c7]" title={attribution.newValue}>
              {attribution.newValue.split(" ")[0] || "—"}
            </span>
          </div>

          <div className="mt-5">
            <p className="text-xs text-white/80">Agent trajectory</p>
            <TrajectoryLine scenario={scenario} />
          </div>

          <div className="mt-auto flex items-center gap-2 pt-6">
            <Link href="/attribution" className="harbor-pill-dark flex h-12 flex-1 items-center justify-center rounded-full text-sm">
              Open report
            </Link>
            <button
              type="button"
              onClick={exportAudit}
              title="Download audit (JSON)"
              className="harbor-pill-dark flex h-12 w-12 items-center justify-center rounded-full"
            >
              <Download className="h-4 w-4" />
            </button>
          </div>

          <Link
            href="/remediation"
            className="group mt-4 flex items-center justify-between rounded-2xl bg-white/10 p-3 text-sm transition hover:bg-white/20"
          >
            <span className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4" />
              {scenario.safetyChain.filter((g) => g.status === "pass").length}/{scenario.safetyChain.length} guards pass
            </span>
            <ArrowUpRight className="h-4 w-4 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
          </Link>
        </aside>
      </div>

      {/* Section 14B: Live Platform Meta-Observability, Worker/Queue Health & 3 Mandatory Alerts */}
      <PlatformMetaPanel />
    </section>
  );
}
