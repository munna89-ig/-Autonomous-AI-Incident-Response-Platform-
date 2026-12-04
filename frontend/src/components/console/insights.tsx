"use client";

import { useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bot,
  Brain,
  CheckCircle2,
  CircleDot,
  Clock3,
  Coins,
  FileSearch,
  Filter,
  Flame,
  Gauge,
  GitCommitHorizontal,
  Grid3x3,
  Hand,
  Layers,
  ListChecks,
  Network,
  Route,
  ScrollText,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  Siren,
  Timer,
  Undo2,
  User,
  Users,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { listIncidents, type LiveIncident, type LiveStatus } from "@/lib/incidents";
import { computeBurnLadder } from "@/lib/scenarios";
import type { EvidenceLink, RecoveryAction, ServiceRecord } from "@/lib/types";
import { CATEGORICAL, ChartCard, CountUp, Donut, HBars, Ring, StatTile, TONE, type Tone } from "./charts";
import { useConsole } from "./ConsoleContext";

const fmt = (n: number) => n.toLocaleString("en-US");

function serviceTone(s: ServiceRecord): Tone {
  if (s.burnRate5m >= 14.4 || s.budgetRemainingPct < 20) return "hot";
  if (s.burnRate5m >= 1 || s.budgetRemainingPct < 50) return "warn";
  return "ok";
}

/* ------------------------------------------------------------------ Incidents */

type IncidentRow = Pick<LiveIncident, "id" | "status" | "service" | "severity" | "autonomy" | "detectedAt" | "decision">;

const DONE: LiveStatus[] = ["RESOLVED"];
const HUMAN: LiveStatus[] = ["NEEDS_REVIEW", "AWAITING_APPROVAL", "ESCALATED"];

export function IncidentsInsights() {
  const c = useConsole();
  const [rows, setRows] = useState<IncidentRow[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const r = await listIncidents();
        if (!alive) return;
        if (r.ok && Array.isArray(r.body)) {
          setRows(r.body as IncidentRow[]);
          setFailed(false);
        } else setFailed(true);
      } catch {
        if (alive) setFailed(true);
      }
    };
    void load();
    const t = setInterval(() => void load(), 15_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [c.health.alive]);

  const list = rows ?? [];
  const resolved = list.filter((r) => DONE.includes(r.status)).length;
  const human = list.filter((r) => HUMAN.includes(r.status)).length;
  const active = list.length - resolved - human;
  const sev1 = list.filter((r) => r.severity === "SEV-1").length;

  const byService = Object.entries(
    list.reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.service]: (acc[r.service] ?? 0) + 1 }), {}),
  )
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([service, n]) => ({ key: service, label: service, value: n, icon: Server, color: TONE.sage }));

  const sevOrder = ["SEV-1", "SEV-2", "SEV-3"];
  const bySeverity = sevOrder.map((sev) => ({ sev, n: list.filter((r) => r.severity === sev).length }));
  const other = list.length - bySeverity.reduce((s, x) => s + x.n, 0);

  // Incidents per day (last 7 days that have data).
  const byDay = Object.entries(
    list.reduce<Record<string, number>>((acc, r) => {
      const d = (r.detectedAt ?? "").slice(0, 10) || "unknown";
      return { ...acc, [d]: (acc[d] ?? 0) + 1 };
    }, {}),
  )
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-7);
  const dayMax = Math.max(1, ...byDay.map((d) => d[1]));

  const note = failed ? "Backend offline" : rows === null ? "Loading" : undefined;

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile icon={Layers} label="Total" value={list.length} sub={note ?? "All incidents"} delay={0} />
        <StatTile icon={Activity} label="In progress" value={active} tone="warn" sub="Agent working" delay={60} />
        <StatTile icon={Hand} label="Needs a human" value={human} tone="hot" sub="Review, approve, escalated" delay={120} />
        <StatTile icon={CheckCircle2} label="Resolved" value={resolved} tone="ok" sub={`${sev1} were SEV-1`} delay={180} />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <ChartCard icon={CircleDot} title="Where incidents are" delay={120}>
          <Donut
            caption="Incidents by state"
            centre={
              <>
                <span className="harbor-display text-3xl text-[var(--h-ink)]">
                  <CountUp value={list.length} />
                </span>
                <span className="text-[10px] text-[var(--h-ink-3)]">incidents</span>
              </>
            }
            segments={[
              { key: "active", label: "In progress", value: active, color: TONE.warn },
              { key: "human", label: "Needs human", value: human, color: TONE.hot },
              { key: "done", label: "Resolved", value: resolved, color: TONE.ok },
            ]}
          />
        </ChartCard>
        <ChartCard icon={Server} title="Most affected services" delay={180}>
          <HBars rows={byService} empty={note ?? "No incidents yet"} />
        </ChartCard>
        <ChartCard icon={Siren} title="Severity & daily volume" delay={240}>
          <div className="grid grid-cols-4 gap-2">
            {[...bySeverity.map((s) => ({ label: s.sev, n: s.n })), { label: "Other", n: other }].map((s, i) => (
              <div key={s.label} className="rounded-2xl bg-[var(--h-surface-2)] p-2 text-center">
                <p className="text-[10px] text-[var(--h-ink-3)]">{s.label}</p>
                <p
                  className="harbor-display text-xl"
                  style={{ color: i === 0 && s.n ? TONE.hot : "var(--h-ink)" }}
                >
                  {s.n}
                </p>
              </div>
            ))}
          </div>
          <div className="mt-4 flex h-20 items-end gap-2" role="img" aria-label="Incidents per day">
            {byDay.length === 0 && <p className="w-full text-center text-xs text-[var(--h-ink-3)]">{note ?? "No history"}</p>}
            {byDay.map(([day, n], i) => (
              <div key={day} className="group relative flex h-full flex-1 flex-col items-center justify-end">
                <span className="pointer-events-none absolute -top-6 hidden whitespace-nowrap rounded-full bg-[#1b201b] px-2 py-0.5 text-[10px] text-white group-hover:block">
                  {day} · {n}
                </span>
                <span
                  className="h-grow w-full max-w-[22px] rounded-t-[4px] bg-[#6f8f77]"
                  style={{ height: `${Math.max(8, (n / dayMax) * 100)}%`, transformOrigin: "bottom", animationDelay: `${i * 60}ms` }}
                />
                <span className="mt-1 text-[9px] text-[var(--h-ink-3)]">{day.slice(5)}</span>
              </div>
            ))}
          </div>
        </ChartCard>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ SLO */

export function SloInsights() {
  const c = useConsole();
  const { scenario, services } = c;
  const edge = services.find((s) => s.id === "gateway-edge") ?? services[0];
  const rate = scenario.userVisibleTotal > 0 ? scenario.userVisibleErrors / scenario.userVisibleTotal : 0;
  const ladder = computeBurnLadder(rate, c.sloTarget, true);
  const firing = ladder.filter((t) => t.firing).length;
  const excluded = scenario.exclusions.reduce((s, e) => s + e.removedCount, 0);

  const budgetRows = [...services]
    .sort((a, b) => a.budgetRemainingPct - b.budgetRemainingPct)
    .map((s) => ({
      key: s.id,
      label: s.id,
      value: Math.max(0, s.budgetRemainingPct),
      display: `${Math.max(0, s.budgetRemainingPct).toFixed(0)}%`,
      color: TONE[serviceTone(s) as "ok" | "warn" | "hot"],
    }));

  const funnel = [
    { label: "Requests", value: scenario.totalRequests, icon: Network },
    { label: "Raw errors", value: scenario.rawErrors, icon: AlertTriangle },
    { label: "Excluded by rules", value: excluded, icon: Filter },
    { label: "User-visible errors", value: scenario.userVisibleErrors, icon: User },
  ];
  const funnelMax = Math.max(1, ...funnel.slice(1).map((f) => f.value));

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile icon={Gauge} label="Edge SLI" value={(1 - rate) * 100} digits={2} unit="%" tone={rate > 1 - c.sloTarget ? "hot" : "ok"} sub={`Target ${(c.sloTarget * 100).toFixed(1)}%`} />
        <StatTile icon={Coins} label="Budget left" value={Math.max(0, edge?.budgetRemainingPct ?? 100)} unit="%" tone={edge ? serviceTone(edge) : "ok"} sub="gateway-edge" delay={60} />
        <StatTile icon={Flame} label="5m burn" value={edge?.burnRate5m ?? 0} digits={1} unit="x" tone={(edge?.burnRate5m ?? 0) >= 14.4 ? "hot" : (edge?.burnRate5m ?? 0) >= 1 ? "warn" : "ok"} sub={`${firing}/4 alert tiers firing`} delay={120} />
        <StatTile icon={Timer} label="p99 latency" value={edge?.p99Ms ?? 0} unit="ms" sub="Edge" delay={180} />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <ChartCard icon={Coins} title="Error budget left per service" delay={120}>
          <HBars rows={budgetRows} max={100} />
        </ChartCard>
        <ChartCard
          icon={Flame}
          title="Multi-window burn alerts"
          delay={180}
          right={<span className="text-[11px] text-[var(--h-ink-3)]">tick = threshold</span>}
        >
          <div className="space-y-3">
            {ladder.map((t, i) => (
              <div key={t.tier}>
                <div className="mb-1 flex items-center justify-between text-xs">
                  <span className="flex items-center gap-1.5 text-[var(--h-ink-2)]">
                    {t.firing ? <Flame className="h-3.5 w-3.5" style={{ color: TONE.hot }} /> : <CheckCircle2 className="h-3.5 w-3.5" style={{ color: TONE.ok }} />}
                    {t.label}
                  </span>
                  <span className="tabular-nums text-[var(--h-ink)]">
                    {t.longWindow} {t.longRate}x · {t.shortWindow} {t.shortRate}x
                  </span>
                </div>
                {[t.longRate, t.shortRate].map((r, j) => {
                  const pct = Math.min(100, (r / (t.threshold * 2)) * 100);
                  const over = r >= t.threshold;
                  return (
                    <div key={j} className="relative mb-1 h-1.5 rounded-full bg-[var(--h-surface-2)]">
                      <div
                        className="h-grow-x h-full rounded-full"
                        style={{ width: `${Math.max(2, pct)}%`, background: over ? TONE.hot : TONE.sage, animationDelay: `${i * 80 + j * 40}ms` }}
                      />
                      <span className="absolute -top-0.5 left-1/2 h-2.5 w-0.5 rounded bg-[#1b201b]" />
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </ChartCard>
        <ChartCard icon={Filter} title="From raw errors to what users saw" delay={240}>
          <div className="space-y-2">
            {funnel.map((f, i) => {
              const Icon = f.icon;
              const pct = i === 0 ? 100 : Math.max(3, (f.value / funnelMax) * 92);
              return (
                <div key={f.label} className="flex items-center gap-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--h-surface-2)]">
                    <Icon className="h-3.5 w-3.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-[var(--h-ink-2)]">{f.label}</span>
                      <span className="tabular-nums text-[var(--h-ink)]">{fmt(f.value)}</span>
                    </div>
                    <div className="mt-1 h-2 rounded-full bg-[var(--h-surface-2)]">
                      <div
                        className="h-grow-x h-full rounded-full"
                        style={{ width: `${pct}%`, background: i === 3 ? TONE.hot : i === 2 ? TONE.ok : TONE.sage, animationDelay: `${i * 90}ms` }}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </ChartCard>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ Attribution */

const KIND_ICON: Record<EvidenceLink["kind"], LucideIcon> = {
  metric: Activity,
  log: ScrollText,
  trace: Route,
  change: GitCommitHorizontal,
};
const EVIDENCE_STATUS: Record<EvidenceLink["status"], { label: string; color: string }> = {
  verified: { label: "Verified", color: TONE.ok },
  "positive-absence": { label: "Ruled out by absence", color: TONE.sage },
  gap: { label: "Gap", color: TONE.hot },
};

export function AttributionInsights() {
  const c = useConsole();
  const a = c.scenario.attribution;
  const blast = c.scenario.blastRadius;
  const ev = a.evidenceLinks;
  const verified = ev.filter((e) => e.status === "verified").length;
  const found = a.decision === "ATTRIBUTED";
  const kinds: EvidenceLink["kind"][] = ["metric", "log", "trace", "change"];

  const blastRows = [
    { key: "user", label: "User-visible errors", value: blast.userVisibleErrorPct, display: `${blast.userVisibleErrorPct}%`, color: TONE.hot, icon: User },
    { key: "internal", label: "Internal errors", value: blast.internalErrorPct, display: `${blast.internalErrorPct}%`, color: TONE.warn, icon: Server },
    ...(blast.canaryErrorPct !== undefined
      ? [{ key: "canary", label: "Canary errors", value: blast.canaryErrorPct, display: `${blast.canaryErrorPct}%`, color: TONE.sage, icon: CircleDot }]
      : []),
    ...(blast.shedRatePct !== undefined
      ? [{ key: "shed", label: "Load shed", value: blast.shedRatePct, display: `${blast.shedRatePct}%`, color: TONE.sage, icon: Filter }]
      : []),
  ];

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile icon={found ? CheckCircle2 : Search} label="Root cause" text={found ? "Found" : a.decision === "NO_INCIDENT" ? "None" : "Review"} tone={found ? "ok" : "warn"} sub={c.attributionConfirmed ? "Confirmed by a human" : "Awaiting confirmation"} />
        <StatTile icon={FileSearch} label="Evidence verified" value={verified} unit={`/ ${ev.length}`} tone={verified === ev.length ? "ok" : "warn"} sub={`${ev.filter((e) => e.status === "gap").length} gaps`} delay={60} />
        <StatTile icon={XCircle} label="Alternatives ruled out" value={a.ruledOutAlternatives.length} sub="Other suspects checked" delay={120} />
        <StatTile icon={Network} label="Blast radius" value={blast.affectedServices.length} unit="services" tone={blast.severity === "SEV-1" ? "hot" : "warn"} sub={`${blast.severity} · ${blast.retryAmplification}x retries`} delay={180} />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <ChartCard icon={GitCommitHorizontal} title="What changed" delay={120}>
          <p className="break-words text-lg font-light text-[var(--h-ink)]">{a.controlPlaneObject || "—"}</p>
          <p className="mt-1 text-xs text-[var(--h-ink-3)]">{a.field}</p>
          <div className="mt-4 flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate rounded-2xl bg-[var(--h-surface-2)] px-3 py-2 text-sm text-[var(--h-ink)]" title={a.oldValue}>
              {a.oldValue || "—"}
            </span>
            <ArrowRight className="h-4 w-4 shrink-0 text-[var(--h-ink-3)]" />
            <span className="min-w-0 flex-1 truncate rounded-2xl bg-[#fbe9e0] px-3 py-2 text-sm text-[#96361b]" title={a.newValue}>
              {a.newValue || "—"}
            </span>
          </div>
          <div className="mt-4 space-y-1.5 text-xs text-[var(--h-ink-2)]">
            <p className="flex items-center gap-2"><User className="h-3.5 w-3.5" /> {a.author || "unknown"}</p>
            <p className="flex items-center gap-2"><GitCommitHorizontal className="h-3.5 w-3.5" /> {a.changeEventId || "—"}</p>
          </div>
        </ChartCard>
        <ChartCard icon={FileSearch} title="Evidence by signal" delay={180}>
          <div className="grid grid-cols-4 gap-2">
            {kinds.map((k, i) => {
              const items = ev.filter((e) => e.kind === k);
              const Icon = KIND_ICON[k];
              return (
                <div key={k} className="h-rise flex flex-col items-center rounded-2xl bg-[var(--h-surface-2)] p-2" style={{ animationDelay: `${200 + i * 70}ms` }}>
                  <Icon className="h-4 w-4 text-[var(--h-ink-2)]" />
                  <span className="harbor-display mt-1 text-2xl text-[var(--h-ink)]">{items.length}</span>
                  <span className="text-[10px] capitalize text-[var(--h-ink-3)]">{k}</span>
                  <div className="mt-2 flex flex-wrap justify-center gap-1">
                    {items.map((e) => (
                      <span key={e.id} title={`${e.title} · ${EVIDENCE_STATUS[e.status].label}`} className="h-2 w-2 rounded-full" style={{ background: EVIDENCE_STATUS[e.status].color }} />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="mt-4 flex flex-wrap gap-3 text-[11px] text-[var(--h-ink-2)]">
            {Object.values(EVIDENCE_STATUS).map((s) => (
              <span key={s.label} className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />
                {s.label}
              </span>
            ))}
          </div>
        </ChartCard>
        <ChartCard icon={Network} title="Who is affected" delay={240}>
          <HBars rows={blastRows} max={Math.max(10, ...blastRows.map((r) => r.value))} />
          <div className="mt-4 flex flex-wrap gap-1.5">
            {blast.userVisibleJourneys.slice(0, 5).map((j) => (
              <span key={j} className="inline-flex items-center gap-1 rounded-full bg-[var(--h-surface-2)] px-2.5 py-1 text-[11px] text-[var(--h-ink-2)]">
                <Route className="h-3 w-3" /> {j}
              </span>
            ))}
          </div>
        </ChartCard>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ Remediation */

const GUARD_ICON = { pass: CheckCircle2, warn: AlertTriangle, blocked: XCircle } as const;
const GUARD_COLOR = { pass: TONE.ok, warn: TONE.warn, blocked: TONE.hot } as const;
const LADDER: RecoveryAction["ladderLevel"][] = ["retry", "refresh", "circuit-break", "fall-back", "roll-back", "quarantine", "escalate"];
const BLAST_COLOR = { low: TONE.ok, medium: TONE.warn, high: TONE.hot } as const;

export function RemediationInsights() {
  const c = useConsole();
  const { safetyChain, recoveryPlan } = c.scenario;
  const passed = safetyChain.filter((g) => g.status === "pass").length;
  const reversible = recoveryPlan.filter((a) => a.reversibility === "reversible").length;
  const recommended = recoveryPlan.find((a) => a.recommended);
  const lifeTone: Tone = c.lifecycle === "RESOLVED" ? "ok" : c.lifecycle === "ESCALATED" ? "hot" : "warn";
  const revs: RecoveryAction["reversibility"][] = ["reversible", "conditional", "irreversible"];
  const radii: RecoveryAction["blastRadius"][] = ["low", "medium", "high"];

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile icon={Activity} label="Lifecycle" text={c.lifecycle.replace("_", " ").toLowerCase()} tone={lifeTone} sub={c.recoveryVerified ? "Recovery verified" : "Not yet verified"} />
        <StatTile icon={ShieldCheck} label="Safety guards" value={passed} unit={`/ ${safetyChain.length} pass`} tone={passed === safetyChain.length ? "ok" : "warn"} sub={`${safetyChain.filter((g) => g.status === "blocked").length} blocked`} delay={60} />
        <StatTile icon={ListChecks} label="Plan steps" value={recoveryPlan.length} sub={recommended ? `Recommended: ${recommended.ladderLevel}` : "No recommendation"} delay={120} />
        <StatTile icon={Undo2} label="Reversible" value={reversible} unit={`/ ${recoveryPlan.length}`} tone={reversible === recoveryPlan.length ? "ok" : "warn"} sub="Can be rolled back" delay={180} />
      </div>

      <ChartCard icon={ShieldCheck} title="Safety chain, in order" className="mt-4" delay={120}>
        <div className="flex gap-2 overflow-x-auto pb-1">
          {safetyChain.map((g, i) => {
            const Icon = GUARD_ICON[g.status];
            return (
              <div key={g.order} className="flex min-w-[118px] flex-1 items-center gap-2">
                <div
                  className="h-rise flex flex-1 flex-col items-center rounded-2xl bg-[var(--h-surface-2)] px-2 py-3 text-center"
                  style={{ animationDelay: `${i * 90}ms` }}
                  title={g.detail}
                >
                  <Icon className="h-5 w-5" style={{ color: GUARD_COLOR[g.status] }} />
                  <span className="mt-1.5 line-clamp-2 text-[11px] leading-tight text-[var(--h-ink)]">{g.name}</span>
                  <span className="mt-1 text-[10px] capitalize text-[var(--h-ink-3)]">{g.status}</span>
                </div>
                {i < safetyChain.length - 1 && <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--h-ink-3)]" />}
              </div>
            );
          })}
        </div>
      </ChartCard>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <ChartCard icon={Layers} title="Recovery ladder (gentlest first)" delay={180}>
          <ol className="relative space-y-2 pl-5 before:absolute before:bottom-2 before:left-[7px] before:top-2 before:w-0.5 before:bg-[var(--h-surface-2)]">
            {LADDER.map((level, i) => {
              const actions = recoveryPlan.filter((a) => a.ladderLevel === level);
              const rec = actions.some((a) => a.recommended);
              return (
                <li key={level} className="h-slide relative" style={{ animationDelay: `${i * 60}ms` }}>
                  <span
                    className="absolute -left-5 top-1.5 h-3.5 w-3.5 rounded-full border-2 border-white"
                    style={{ background: actions.length ? (rec ? TONE.ink : TONE.sage) : TONE.muted }}
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-sm capitalize ${actions.length ? "text-[var(--h-ink)]" : "text-[var(--h-ink-3)]"}`}>{level.replace("-", " ")}</span>
                    {rec && <span className="rounded-full bg-[#1b201b] px-2 py-0.5 text-[10px] text-white">Recommended</span>}
                  </div>
                  {actions.map((a) => (
                    <p key={a.step} className="truncate text-xs text-[var(--h-ink-3)]" title={a.title}>
                      {a.title}
                      {a.blockedByGuard && <span style={{ color: TONE.hot }}> · blocked</span>}
                    </p>
                  ))}
                </li>
              );
            })}
          </ol>
        </ChartCard>
        <ChartCard icon={Grid3x3} title="Risk map: reversibility × blast radius" delay={240}>
          <div className="grid grid-cols-[auto_1fr_1fr_1fr] gap-1.5 text-[11px]">
            <span />
            {radii.map((r) => (
              <span key={r} className="text-center capitalize text-[var(--h-ink-3)]">{r}</span>
            ))}
            {revs.map((rev) => (
              <div key={rev} className="contents">
                <span className="flex items-center pr-2 capitalize text-[var(--h-ink-3)]">{rev}</span>
                {radii.map((r) => {
                  const cell = recoveryPlan.filter((a) => a.reversibility === rev && a.blastRadius === r);
                  const risk = revs.indexOf(rev) + radii.indexOf(r);
                  return (
                    <div
                      key={r}
                      className="flex min-h-[58px] flex-wrap content-center items-center justify-center gap-1 rounded-xl p-1.5"
                      style={{ background: `${risk >= 3 ? TONE.hot : risk >= 2 ? TONE.warn : TONE.ok}${cell.length ? "2e" : "12"}` }}
                    >
                      {cell.map((a) => (
                        <span
                          key={a.step}
                          title={`${a.step}. ${a.title}`}
                          className={`h-pop-in flex h-6 w-6 items-center justify-center rounded-full text-[10px] text-white ${a.recommended ? "ring-2 ring-[#1b201b] ring-offset-1" : ""}`}
                          style={{ background: BLAST_COLOR[a.blastRadius] }}
                        >
                          {a.step}
                        </span>
                      ))}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
          <p className="mt-3 text-[11px] text-[var(--h-ink-3)]">Number = plan step · ringed = recommended</p>
        </ChartCard>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ Audit */

const TAGS = ["implemented", "measured", "simulated", "proposed"] as const;
const PHASES = ["Observe", "Plan", "Act", "Reflect"] as const;
const PHASE_ICON: Record<(typeof PHASES)[number], LucideIcon> = { Observe: Search, Plan: Brain, Act: Bot, Reflect: Clock3 };
const VERDICT = {
  ALLOW: { icon: CheckCircle2, color: TONE.ok },
  FLAGGED: { icon: AlertTriangle, color: TONE.warn },
  BLOCKED: { icon: ShieldAlert, color: TONE.hot },
} as const;

export function AuditInsights() {
  const c = useConsole();
  const log = c.auditLog;
  const live = c.liveAgentRun;
  const steps = live
    ? live.trajectory.map((s) => ({ phase: s.phase, ms: s.durationMs, tokens: s.tokens, verdicts: s.guardrailDecisions.map((d) => d.verdict) }))
    : c.scenario.trajectory.map((s) => ({ phase: s.phase, ms: s.durationMs, tokens: s.tokens, verdicts: [s.guardrailVerdict] }));
  const tokens = steps.reduce((s, x) => s + x.tokens, 0);
  const actors = Object.entries(log.reduce<Record<string, number>>((acc, e) => ({ ...acc, [e.actor]: (acc[e.actor] ?? 0) + 1 }), {}))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);
  const tagCounts = TAGS.map((t) => log.filter((e) => e.tag === t).length);
  const verdicts = (Object.keys(VERDICT) as (keyof typeof VERDICT)[]).map((v) => ({
    v,
    n: steps.flatMap((s) => s.verdicts).filter((x) => x === v).length,
  }));
  const phaseRows = PHASES.map((p) => {
    const ps = steps.filter((s) => s.phase === p);
    const ms = ps.reduce((s, x) => s + x.ms, 0);
    return { key: p, label: `${p} · ${ps.length} step${ps.length === 1 ? "" : "s"}`, value: ms, display: `${fmt(ms)} ms`, icon: PHASE_ICON[p], color: TONE.sage };
  });

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile icon={ScrollText} label="Audit events" value={log.length} sub="Recorded this session" />
        <StatTile icon={Users} label="Actors" value={actors.length} sub="Humans and agent" delay={60} />
        <StatTile icon={Bot} label="Agent steps" value={steps.length} sub={live ? `Live run · ${live.outcome}` : "Scenario trajectory"} delay={120} />
        <StatTile icon={Coins} label="Tokens used" value={tokens} sub={`${fmt(steps.reduce((s, x) => s + x.ms, 0))} ms reasoning`} delay={180} />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <ChartCard icon={Users} title="Who did what" delay={120}>
          <HBars
            rows={actors.map(([actor, n]) => ({ key: actor, label: actor, value: n, icon: /@|operator|human|sre|manager|owner/i.test(actor) ? User : Bot, color: TONE.sage }))}
            empty="No events yet"
          />
        </ChartCard>
        <ChartCard icon={Brain} title="Agent time by phase" delay={180}>
          <HBars rows={phaseRows} />
          <div className="mt-4 flex flex-wrap gap-2">
            {verdicts.map(({ v, n }) => {
              const Icon = VERDICT[v].icon;
              return (
                <span key={v} className="inline-flex items-center gap-1.5 rounded-full bg-[var(--h-surface-2)] px-2.5 py-1 text-[11px] text-[var(--h-ink-2)]">
                  <Icon className="h-3.5 w-3.5" style={{ color: VERDICT[v].color }} />
                  {v.toLowerCase()} {n}
                </span>
              );
            })}
          </div>
        </ChartCard>
        <ChartCard icon={Layers} title="How each event is backed" delay={240}>
          <div className="flex h-4 overflow-hidden rounded-full bg-[var(--h-surface-2)]" role="img" aria-label="Audit events by evidence tag">
            {TAGS.map((t, i) =>
              tagCounts[i] ? (
                <span
                  key={t}
                  className="h-grow-x h-full border-r-2 border-[var(--h-surface)] last:border-r-0"
                  title={`${t}: ${tagCounts[i]}`}
                  style={{ width: `${(tagCounts[i] / Math.max(1, log.length)) * 100}%`, background: CATEGORICAL[i], animationDelay: `${i * 80}ms` }}
                />
              ) : null,
            )}
          </div>
          <ul className="mt-4 space-y-1.5 text-xs">
            {TAGS.map((t, i) => (
              <li key={t} className="flex items-center justify-between">
                <span className="flex items-center gap-2 capitalize text-[var(--h-ink-2)]">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: CATEGORICAL[i] }} />
                  {t}
                </span>
                <span className="tabular-nums text-[var(--h-ink)]">{tagCounts[i]}</span>
              </li>
            ))}
          </ul>
          <div className="mt-4 flex items-center gap-3">
            <Ring value={log.length ? (tagCounts[0] + tagCounts[1]) / log.length : 0} color={CATEGORICAL[0]}>
              {log.length ? Math.round(((tagCounts[0] + tagCounts[1]) / log.length) * 100) : 0}%
            </Ring>
            <p className="text-xs text-[var(--h-ink-3)]">of events come from real implemented or measured behaviour</p>
          </div>
        </ChartCard>
      </div>
    </>
  );
}
