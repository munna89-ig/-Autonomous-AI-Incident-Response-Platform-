"use client";

import { useState } from "react";
import {
  Bell,
  Bot,
  ChevronRight,
  Download,
  GitBranch,
  History,
  LayoutGrid,
  Plus,
  RefreshCw,
  ShieldCheck,
  Siren,
  Upload,
} from "lucide-react";
import type {
  AuditEventItem,
  AutonomyLevel,
  BackendHealth,
  IncidentStatus,
  OperatorRole,
  ScenarioDataset,
  ServiceRecord,
} from "@/lib/types";

export const SECTION_IDS = {
  overview: "overview",
  live: "live-incident",
  slo: "slo-burn",
  attribution: "attribution",
  remediation: "remediation",
  audit: "audit-trail",
} as const;

interface HarborOverviewProps {
  scenario: ScenarioDataset;
  services: ServiceRecord[];
  sloTarget: number;
  lifecycle: IncidentStatus;
  recoveryVerified: boolean;
  autonomy: AutonomyLevel;
  role: OperatorRole;
  health: BackendHealth;
  bstClock: string;
  auditLog: AuditEventItem[];
  operatorName: string | null;
  operatorEmail: string | null;
  killSwitchActive: boolean;
  fixturePath: string | null;
  loadingFixture: boolean;
  runningAgent: boolean;
  onLoadFixture: () => void;
  onRunAgent: () => void;
  onRefresh: () => void;
}

const fmtPct = (v: number, digits = 1) => `${v.toFixed(digits)}`;

function scrollTo(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

/** Burn rate decides first (page-tier burn is never "healthy"), then budget left. */
function budgetStatus(pct: number, burn: number) {
  if (burn >= 14.4 || pct < 20) return { label: "Burning", dot: "bg-[#d9622f]" };
  if (burn >= 1 || pct < 50) return { label: "Watch", dot: "bg-[#c98a1e]" };
  if (pct >= 50) return { label: "Healthy", dot: "bg-[#4f7a5f]" };
  if (pct >= 20) return { label: "Watch", dot: "bg-[#c98a1e]" };
  return { label: "Burning", dot: "bg-[#d9622f]" };
}

function shortTime(ts: string) {
  // "2026-12-03T02:05:12+06:00" -> "02:05"
  const m = /T(\d{2}:\d{2})/.exec(ts);
  return m ? m[1] : ts.slice(0, 5);
}

/** Per-service burn bars: one series, highlighted bars are the ones burning. */
function BurnBars({ services }: { services: ServiceRecord[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...services.map((s) => s.burnRate5m));
  return (
    <div className="relative">
      <div className="flex h-24 items-end gap-[2px]" role="img" aria-label="5-minute burn rate per service">
        {services.map((s, i) => {
          const h = Math.max(6, (s.burnRate5m / max) * 96);
          const hot = s.burnRate5m >= 1;
          return (
            <button
              key={s.id}
              type="button"
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              className="group flex h-full flex-1 items-end justify-center"
              aria-label={`${s.id}: burn ${s.burnRate5m}x`}
            >
              <span
                className={`w-full max-w-[10px] rounded-t-[4px] transition ${
                  hot ? "bg-[#d9622f]" : "bg-[#b9c4b5]"
                } ${hover === i ? "opacity-100" : hover === null ? "opacity-100" : "opacity-50"}`}
                style={{ height: `${h}px` }}
              />
            </button>
          );
        })}
      </div>
      {hover !== null && services[hover] && (
        <div className="pointer-events-none absolute -top-9 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-[#1b201b] px-2.5 py-1 text-[11px] text-[#f6f7f2]">
          {services[hover].id} · {services[hover].burnRate5m}x
          {services[hover].burnRate5m >= 1 ? " · burning" : ""}
        </div>
      )}
    </div>
  );
}

/** Ordered agent steps: cumulative reasoning time, one line with a hover crosshair. */
function TrajectoryLine({ scenario }: { scenario: ScenarioDataset }) {
  const steps = scenario.trajectory;
  const [hover, setHover] = useState<number | null>(null);
  if (steps.length < 2) {
    return <p className="text-xs text-white/70">Not enough agent steps to plot.</p>;
  }
  const cumulative = steps.reduce<number[]>(
    (out, s) => [...out, (out[out.length - 1] ?? 0) + s.durationMs],
    [],
  );
  const W = 260;
  const H = 110;
  const maxY = cumulative[cumulative.length - 1];
  const x = (i: number) => (i / (steps.length - 1)) * W;
  const y = (v: number) => H - (v / maxY) * (H - 12) - 4;
  const line = cumulative.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const area = `${line} L${W},${H} L0,${H} Z`;
  const last = steps.length - 1;
  const hi = hover ?? last;

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-28 w-full overflow-visible"
        role="img"
        aria-label="Cumulative agent reasoning time per step"
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const i = Math.round(((e.clientX - r.left) / r.width) * last);
          setHover(Math.max(0, Math.min(last, i)));
        }}
      >
        <defs>
          <linearGradient id="harbor-area" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((g) => (
          <line key={g} x1={0} x2={W} y1={H * g} y2={H * g} stroke="rgba(255,255,255,0.18)" strokeWidth={1} />
        ))}
        <path d={area} fill="url(#harbor-area)" />
        <path d={line} fill="none" stroke="#ffffff" strokeWidth={2} strokeLinecap="round" />
        <line x1={x(hi)} x2={x(hi)} y1={0} y2={H} stroke="rgba(255,255,255,0.45)" strokeDasharray="3 3" />
        <circle cx={x(hi)} cy={y(cumulative[hi])} r={5} fill="#ffffff" stroke="#6f8f77" strokeWidth={2} />
      </svg>
      <div
        className="pointer-events-none absolute -top-7 whitespace-nowrap rounded-full bg-[#1b201b] px-2.5 py-1 text-[11px] text-[#f6f7f2]"
        style={{ left: `clamp(0px, calc(${(x(hi) / W) * 100}% - 60px), calc(100% - 140px))` }}
      >
        Step {steps[hi].step} · {steps[hi].phase} · {cumulative[hi]} ms
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-white/70">
        <span>Step {steps[0].step}</span>
        <span>Step {steps[last].step}</span>
      </div>
    </div>
  );
}

/** Per-step latency histogram in the sage panel; flagged/blocked steps in orange. */
function StepBars({ scenario }: { scenario: ScenarioDataset }) {
  const [hover, setHover] = useState<number | null>(null);
  const steps = scenario.trajectory;
  const max = Math.max(1, ...steps.map((s) => s.durationMs));
  return (
    <div className="relative">
      <div className="flex h-16 items-end gap-[2px]">
        {steps.map((s, i) => {
          const flagged = s.guardrailVerdict !== "ALLOW";
          return (
            <span
              key={s.step}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              className={`flex-1 rounded-t-[4px] ${flagged ? "bg-[#e8774a]" : "bg-white/55"}`}
              style={{ height: `${Math.max(6, (s.durationMs / max) * 64)}px` }}
              aria-label={`Step ${s.step}: ${s.durationMs} ms, ${s.guardrailVerdict}`}
            />
          );
        })}
      </div>
      {hover !== null && (
        <div className="pointer-events-none absolute -top-8 left-0 whitespace-nowrap rounded-full bg-[#1b201b] px-2.5 py-1 text-[11px] text-[#f6f7f2]">
          Step {steps[hover].step} · {steps[hover].durationMs} ms · {steps[hover].guardrailVerdict}
        </div>
      )}
    </div>
  );
}

export function HarborOverview(p: HarborOverviewProps) {
  const { scenario, services, auditLog } = p;
  const edge =
    services.find((s) => s.id === "gateway-edge") ??
    services.find((s) => s.onEdgePath) ??
    services[0];
  const budget = Math.max(0, Math.min(100, edge?.budgetRemainingPct ?? 100));
  const status = budgetStatus(budget, edge?.burnRate5m ?? 0);
  const hottest = [...services].sort((a, b) => b.burnRate5m - a.burnRate5m)[0];
  const attribution = scenario.attribution;
  const blast = scenario.blastRadius;
  const timeline = auditLog.slice(0, 5);
  const operator = p.operatorName ?? (p.operatorEmail ? p.operatorEmail.split("@")[0] : "Operator");

  // Ring geometry
  const R = 150;
  const C = 2 * Math.PI * R;
  const arc = (budget / 100) * C;
  const knobAngle = (budget / 100) * 2 * Math.PI - Math.PI / 2;

  function exportAudit() {
    const blob = new Blob([JSON.stringify(auditLog, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `audit-${scenario.code}-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const stats = [
    { label: "Edge SLI", value: fmtPct((edge?.sli ?? 1) * 100, 2), unit: "%" },
    { label: "SLO target", value: fmtPct(p.sloTarget * 100, 1), unit: "%" },
    { label: "Burn 5m", value: `${edge?.burnRate5m ?? 0}`, unit: "x" },
    { label: "Edge p99", value: `${edge?.p99Ms ?? 0}`, unit: "ms" },
  ];

  const bubbles = [
    {
      pos: "left-[2%] top-[6%] h-32 w-32",
      title: "Severity",
      value: blast.severity,
      sub: `${blast.affectedServices.length} services`,
      tag: blast.severity === "SEV-1" ? { text: "Page", hot: true } : { text: "Ready", hot: false },
    },
    {
      pos: "right-[4%] top-[2%] h-24 w-24",
      title: "User errors",
      value: `${blast.userVisibleErrorPct}%`,
      sub: "user-visible",
    },
    {
      pos: "left-[2%] bottom-[6%] h-28 w-28",
      title: "Retry amp.",
      value: `${blast.retryAmplification}x`,
      sub: "internal",
      tag: blast.retryAmplification > 1.5 ? { text: "Watch", hot: true } : undefined,
    },
    {
      pos: "right-[2%] bottom-[4%] h-24 w-24",
      title: "Internal",
      value: `${blast.internalErrorPct}%`,
      sub: "errors",
    },
  ];

  const dock = [
    { id: SECTION_IDS.overview, icon: LayoutGrid, label: "Overview" },
    { id: SECTION_IDS.live, icon: Siren, label: "Live incident" },
    { id: SECTION_IDS.slo, icon: ShieldCheck, label: "SLO & burn" },
    { id: SECTION_IDS.attribution, icon: GitBranch, label: "Attribution" },
    { id: SECTION_IDS.remediation, icon: Bot, label: "Remediation" },
    { id: SECTION_IDS.audit, icon: History, label: "Audit trail" },
  ];

  return (
    <section id={SECTION_IDS.overview} className="harbor-frame relative rounded-[40px] p-5 md:p-7">
      {/* Top stat row */}
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div>
          <p className="text-[11px] uppercase tracking-[0.18em] text-[var(--h-ink-3)]">
            Scenario {scenario.code} · {p.bstClock}
          </p>
          <h2 className="mt-1 text-2xl font-normal tracking-tight text-[var(--h-ink)]">
            Good to see you, {operator}
          </h2>
        </div>
        <div className="flex flex-wrap gap-x-10 gap-y-4">
          {stats.map((s) => (
            <div key={s.label}>
              <p className="text-xs text-[var(--h-ink-2)]">{s.label}</p>
              <p className="harbor-display mt-1 text-4xl text-[var(--h-ink)]">
                {s.value}
                <span className="ml-1 text-sm text-[var(--h-ink-3)]">{s.unit}</span>
              </p>
            </div>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={p.onRefresh}
            title="Re-probe backend"
            className="harbor-card flex h-11 w-11 items-center justify-center rounded-full text-[var(--h-ink)]"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => scrollTo(SECTION_IDS.audit)}
            title="Audit trail"
            className="harbor-card relative flex h-11 w-11 items-center justify-center rounded-full text-[var(--h-ink)]"
          >
            <Bell className="h-4 w-4" />
            {p.killSwitchActive && (
              <span className="absolute right-2.5 top-2.5 h-2 w-2 rounded-full bg-[#d9622f]" />
            )}
          </button>
          <div className="harbor-card flex items-center gap-3 rounded-full py-1.5 pl-1.5 pr-4">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#1b201b] text-sm text-[#f6f7f2]">
              {operator.slice(0, 1).toUpperCase()}
            </span>
            <span className="leading-tight">
              <span className="block text-sm text-[var(--h-ink)]">{operator}</span>
              <span className="block text-[11px] text-[var(--h-ink-2)]">
                {p.role} · Autonomy {p.autonomy}
              </span>
            </span>
          </div>
        </div>
      </div>

      <div className="mt-6 grid gap-5 xl:grid-cols-[300px_minmax(0,1fr)_320px]">
        {/* Left column */}
        <div className="flex flex-col gap-4">
          <div className="harbor-card rounded-[28px] p-5">
            <div className="flex items-center gap-3">
              <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-[#dfe7da] text-xl text-[var(--h-sage-deep)]">
                {scenario.code}
              </span>
              <div className="min-w-0">
                <p className="truncate text-lg text-[var(--h-ink)]">{scenario.name}</p>
                <p className="truncate text-xs text-[var(--h-ink-2)]">{scenario.subtitle}</p>
              </div>
            </div>
            <div className="mt-4 flex flex-wrap gap-1.5">
              {[blast.severity, p.lifecycle, `Autonomy ${p.autonomy}`].map((c) => (
                <span key={c} className="rounded-full bg-[var(--h-surface-2)] px-3 py-1 text-xs text-[var(--h-ink-2)]">
                  {c}
                </span>
              ))}
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3 border-t border-[var(--h-line)] pt-4">
              <div>
                <p className="text-[11px] text-[var(--h-ink-3)]">Last event</p>
                <p className="text-sm text-[var(--h-ink)]">
                  {timeline[0] ? shortTime(timeline[0].timestampBst) : "—"} BST
                </p>
              </div>
              <div>
                <p className="text-[11px] text-[var(--h-ink-3)]">Recovery</p>
                <span className="mt-0.5 inline-flex items-center gap-1.5 rounded-full bg-[#dfe7da] px-2.5 py-0.5 text-xs text-[var(--h-sage-deep)]">
                  <span className={`h-1.5 w-1.5 rounded-full ${p.recoveryVerified ? "bg-[#4f7a5f]" : "bg-[#d9622f]"}`} />
                  {p.recoveryVerified ? "Verified" : "Pending"}
                </span>
              </div>
            </div>
          </div>

          <div className="harbor-card rounded-[28px] p-5">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-base text-[var(--h-ink)]">Burn rate</p>
                <p className="text-xs text-[var(--h-ink-3)]">5m window · per service</p>
              </div>
              <button
                type="button"
                onClick={() => scrollTo(SECTION_IDS.slo)}
                aria-label="Open SLO & burn section"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--h-surface-2)] text-[var(--h-ink)]"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-5">
              <BurnBars services={services} />
            </div>
            <div className="mt-4 flex items-end justify-between">
              <p className="harbor-display text-5xl text-[var(--h-ink)]">
                {hottest?.burnRate5m ?? 0}
                <span className="ml-1 text-sm text-[var(--h-ink-3)]">x max</span>
              </p>
              <span className="max-w-[120px] truncate rounded-full bg-[#fbe9e0] px-2.5 py-1 text-[11px] text-[#96361b]">
                {hottest?.id ?? "—"}
              </span>
            </div>
          </div>

          <div className="harbor-card rounded-[28px] p-5">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-base text-[var(--h-ink)]">Error budget</p>
                <p className="text-xs text-[var(--h-ink-3)]">{edge?.id ?? "edge"} · 30-day</p>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--h-surface-2)] px-2.5 py-1 text-[11px] text-[var(--h-ink)]">
                <span className={`h-1.5 w-1.5 rounded-full ${status.dot}`} />
                {status.label}
              </span>
            </div>
            <p className="harbor-display mt-4 text-5xl text-[var(--h-ink)]">
              {fmtPct(budget)}
              <span className="text-2xl text-[var(--h-ink-3)]">/100</span>
              <span className="ml-1 text-sm text-[var(--h-ink-3)]">%</span>
            </p>
            <div className="mt-4 flex h-6 items-end gap-[3px]" aria-hidden>
              {Array.from({ length: 40 }, (_, i) => {
                const filled = i < Math.round((budget / 100) * 40);
                const edgeTick = i === Math.max(0, Math.round((budget / 100) * 40) - 1);
                return (
                  <span
                    key={i}
                    className={`w-[2px] flex-1 rounded-full ${
                      edgeTick ? "h-6 bg-[#d9622f]" : filled ? "h-4 bg-[#394037]" : "h-3 bg-[#cdd4c8]"
                    }`}
                  />
                );
              })}
            </div>
            <div className="mt-1 flex justify-between text-[10px] text-[var(--h-ink-3)]">
              <span>0</span>
              <span>100</span>
            </div>
            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                onClick={p.onRunAgent}
                disabled={p.runningAgent || p.killSwitchActive || !p.health.alive}
                className="harbor-pill-dark h-12 flex-1 rounded-full text-sm transition disabled:cursor-not-allowed disabled:opacity-40"
              >
                {p.runningAgent ? "Agent running..." : "Run agent (rules)"}
              </button>
              <button
                type="button"
                onClick={() => scrollTo(SECTION_IDS.remediation)}
                aria-label="Open remediation"
                className="harbor-pill-dark flex h-12 w-12 items-center justify-center rounded-full"
              >
                <Plus className="h-5 w-5" />
              </button>
            </div>
          </div>
        </div>

        {/* Center: overview ring */}
        <div className="flex min-w-0 flex-col">
          <div className="flex justify-center">
            <button
              type="button"
              onClick={p.onLoadFixture}
              disabled={!p.fixturePath || p.loadingFixture || p.health.mode === "offline"}
              title={p.fixturePath ?? "No live SLO fixture for this scenario"}
              className="harbor-pill-dark inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm transition disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Upload className="h-4 w-4" />
              {p.loadingFixture ? "Loading fixture..." : "Load live fixture"}
            </button>
          </div>

          <div className="relative mx-auto mt-4 aspect-square w-full max-w-[520px]">
            {bubbles.map((b) => (
              <div
                key={b.title}
                className={`harbor-bubble absolute z-10 flex flex-col items-center justify-center rounded-full text-center ${b.pos}`}
              >
                {b.tag && (
                  <span className="absolute -top-2 right-0 inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[10px] text-[var(--h-ink)] shadow-sm">
                    {b.tag.hot && <span className="h-1.5 w-1.5 rounded-full bg-[#d9622f]" />}
                    {b.tag.text}
                  </span>
                )}
                <span className="text-[10px] text-[var(--h-ink-2)]">{b.title}</span>
                <span className="text-lg text-[var(--h-ink)]">{b.value}</span>
                <span className="text-[9px] text-[var(--h-ink-3)]">{b.sub}</span>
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
                strokeDasharray={`${arc} ${C}`}
                transform="rotate(-90 200 200)"
              />
              <circle
                cx={200 + R * Math.cos(knobAngle)}
                cy={200 + R * Math.sin(knobAngle)}
                r={7}
                fill="#ffffff"
                stroke="#3d6149"
                strokeWidth={2}
              />
              <line x1={200} y1={50} x2={200} y2={110} stroke="#a3ab9f" strokeWidth={1.5} />
            </svg>

            <div className="harbor-ring-core absolute inset-[18%] flex flex-col items-center justify-center rounded-full text-center">
              <div className="absolute inset-[7%] rounded-full border border-dashed border-white/80" />
              <p className="text-[11px] uppercase tracking-[0.22em] text-[var(--h-ink-2)]">
                Error budget remaining
              </p>
              <p className="harbor-display mt-2 text-6xl text-[var(--h-ink)] md:text-7xl">
                {Math.round(budget)}%
              </p>
              <p className="mt-2 flex items-center gap-1.5 text-xs text-[var(--h-ink-2)]">
                <span className={`h-1.5 w-1.5 rounded-full ${status.dot}`} />
                {status.label} · {p.lifecycle}
              </p>
            </div>

            <div className="harbor-dock absolute right-[-4px] top-1/2 z-10 hidden -translate-y-1/2 flex-col gap-1 rounded-full p-1.5 md:flex">
              {dock.slice(1, 5).map((d) => (
                <button
                  key={d.id}
                  type="button"
                  title={d.label}
                  onClick={() => scrollTo(d.id)}
                  className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--h-ink)] hover:bg-[#1b201b] hover:text-[#f6f7f2]"
                >
                  <d.icon className="h-4 w-4" />
                </button>
              ))}
            </div>
          </div>

          {/* Timeline */}
          <div className="mt-2">
            <p className="text-base text-[var(--h-ink)]">Incident timeline</p>
            <p className="text-xs text-[var(--h-ink-3)]">Latest {timeline.length} audit events · newest first</p>
            <div className="relative mt-3 space-y-2">
              {timeline.length === 0 && (
                <p className="text-xs text-[var(--h-ink-3)]">No audit events yet.</p>
              )}
              {timeline.map((ev, i) => (
                <div
                  key={`${ev.id}-${i}`}
                  className="harbor-card flex items-center gap-3 rounded-full py-1.5 pl-2 pr-3"
                  style={{ marginLeft: `${Math.min(i, 4) * 6}%`, maxWidth: "80%" }}
                >
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--h-surface-2)] text-[var(--h-ink)]">
                    <History className="h-3.5 w-3.5" />
                  </span>
                  <span className="truncate text-sm text-[var(--h-ink)]">{ev.eventType}</span>
                  <span className="hidden truncate text-xs text-[var(--h-ink-3)] md:inline">{ev.actor}</span>
                  <span
                    className={`ml-auto shrink-0 rounded-full px-2 py-0.5 text-[11px] ${
                      i === 0 ? "bg-[#d9622f] text-white" : "harbor-pill-dark"
                    }`}
                  >
                    {i === 0 ? "Now " : ""}
                    {shortTime(ev.timestampBst)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right: sage attribution panel */}
        <aside className="harbor-panel flex flex-col rounded-[32px] p-6">
          <p className="text-[11px] uppercase tracking-[0.2em] text-white/75">Attribution</p>
          <p className="mt-2 break-words text-2xl font-light leading-tight">{attribution.controlPlaneObject}</p>
          <p className="mt-1 text-xs text-white/75">
            {attribution.changeEventId} · {attribution.author}
          </p>
          <span className="mt-3 inline-flex w-fit items-center gap-1.5 rounded-full bg-white px-2.5 py-1 text-[11px] text-[var(--h-ink)]">
            <span className={`h-1.5 w-1.5 rounded-full ${attribution.decision === "ATTRIBUTED" ? "bg-[#4f7a5f]" : "bg-[#d9622f]"}`} />
            {attribution.decision === "ATTRIBUTED" ? "Cause attributed" : attribution.decision.replace("_", " ").toLowerCase()}
          </span>

          <div className="mt-5 grid grid-cols-2 gap-4">
            <div className="min-w-0">
              <p className="line-clamp-2 break-words text-xl font-light leading-tight" title={attribution.oldValue}>{attribution.oldValue || "—"}</p>
              <p className="mt-1 truncate text-xs text-white/75">Before · {attribution.field}</p>
            </div>
            <div className="min-w-0">
              <p className="line-clamp-2 break-words text-xl font-light leading-tight" title={attribution.newValue}>{attribution.newValue || "—"}</p>
              <p className="mt-1 text-xs text-white/75">After</p>
            </div>
          </div>

          <div className="mt-6 border-t border-white/20 pt-4">
            <div className="flex items-center justify-between text-xs">
              <span className="text-white/90">Agent trajectory</span>
              <span className="text-white/70">{scenario.trajectory.length} steps · cumulative ms</span>
            </div>
            <div className="mt-8">
              <TrajectoryLine scenario={scenario} />
            </div>
          </div>

          <div className="mt-5 flex items-center gap-2">
            <button
              type="button"
              onClick={() => scrollTo(SECTION_IDS.attribution)}
              className="harbor-pill-dark h-12 flex-1 rounded-full text-sm"
            >
              Open full report
            </button>
            <button
              type="button"
              onClick={exportAudit}
              title="Download audit trail (JSON)"
              className="harbor-pill-dark flex h-12 w-12 items-center justify-center rounded-full"
            >
              <Download className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-6 border-t border-white/20 pt-4">
            <div className="flex items-center justify-between">
              <span className="text-sm text-white/90">Step latency</span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-2.5 py-1 text-[11px] text-[var(--h-ink)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#d9622f]" />
                {scenario.trajectory.filter((s) => s.guardrailVerdict !== "ALLOW").length} flagged
              </span>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-4">
              <div>
                <p className="harbor-display text-3xl">
                  {scenario.trajectory.reduce((a, s) => a + s.tokens, 0)}
                </p>
                <p className="mt-1 text-xs text-white/75">Tokens used</p>
              </div>
              <div>
                <p className="harbor-display text-3xl">
                  {Math.max(0, ...scenario.trajectory.map((s) => s.durationMs))}
                  <span className="ml-1 text-sm text-white/75">ms</span>
                </p>
                <p className="mt-1 text-xs text-white/75">Slowest step</p>
              </div>
            </div>
            <div className="mt-8">
              <StepBars scenario={scenario} />
            </div>
          </div>
        </aside>
      </div>

      {/* Floating dock */}
      <nav
        aria-label="Dashboard sections"
        className="harbor-dock fixed bottom-5 left-1/2 z-40 flex -translate-x-1/2 items-center gap-1 rounded-full p-1.5"
      >
        {dock.map((d, i) => (
          <button
            key={d.id}
            type="button"
            title={d.label}
            onClick={() => scrollTo(d.id)}
            className={`flex h-11 w-11 items-center justify-center rounded-full transition ${
              i === 0
                ? "bg-[#1b201b] text-[#f6f7f2]"
                : "text-[var(--h-ink)] hover:bg-[#1b201b] hover:text-[#f6f7f2]"
            }`}
          >
            <d.icon className="h-[18px] w-[18px]" />
          </button>
        ))}
      </nav>
    </section>
  );
}
