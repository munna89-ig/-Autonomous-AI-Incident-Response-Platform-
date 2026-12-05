"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  FileCode2,
  Gauge,
  Layers,
  Loader2,
  Play,
  Repeat,
  ShieldCheck,
  Terminal,
  Timer,
  Users,
  XCircle,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { readStoredSession } from "@/lib/auth";
import { runLiveAgent, type LiveAgentRunResponse } from "@/lib/api";
import type { LoadResult, TestKind, TestRun } from "@/server/test-runner";
import { ChartCard, CountUp, Donut, HBars, StatTile, TONE } from "./charts";
import { useConsole } from "./ConsoleContext";
import { PageHeader, StatusChip } from "./PageHeader";

const fmt = (n: number) => n.toLocaleString("en-US");
const SEQ = ["#a9bcab", "#6f8f77", "#2f5a3d"] as const; // p50 → p95 → p99 (one hue, light → dark)

async function api(method: "GET" | "POST", body?: unknown, kind?: TestKind): Promise<{ run: TestRun | null; error?: string }> {
  const token = readStoredSession()?.accessToken;
  try {
    const res = await fetch(`/api/demo/tests${kind ? `?kind=${kind}` : ""}`, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
    const data = (await res.json().catch(() => ({}))) as { run?: TestRun | null; message?: string };
    if (!res.ok) return { run: null, error: data.message ?? `HTTP ${res.status}` };
    return { run: data.run ?? null };
  } catch {
    return { run: null, error: "Dashboard server not reachable" };
  }
}

/** Polls one runner kind while it is running. */
function useRunner(kind: TestKind) {
  const [run, setRun] = useState<TestRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    let alive = true;
    void api("GET", undefined, kind).then((r) => {
      if (!alive) return;
      setRun(r.run);
      if (r.error) setError(r.error);
    });
    return () => {
      alive = false;
    };
  }, [kind]);

  const running = run?.status === "running";
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => {
      void api("GET", undefined, kind).then((r) => {
        if (r.run) setRun(r.run);
        setError(r.error ?? null);
      });
    }, 1000);
    return () => clearInterval(t);
  }, [running, kind]);

  const start = useCallback(
    async (opts?: Record<string, unknown>) => {
      setStarting(true);
      setError(null);
      const r = await api("POST", { kind, ...opts });
      setStarting(false);
      if (r.error) setError(r.error);
      if (r.run) setRun(r.run);
    },
    [kind],
  );

  return { run, error, start, busy: starting || running };
}

function RunStatus({ run, busy }: { run: TestRun | null; busy: boolean }) {
  if (busy) return <StatusChip tone="warn">Running</StatusChip>;
  if (!run) return <StatusChip tone="warn">Not run yet</StatusChip>;
  if (run.status === "passed") return <StatusChip tone="ok">Passed</StatusChip>;
  return <StatusChip tone="hot">{run.status === "failed" ? "Failed" : "Error"}</StatusChip>;
}

function RunButton({ busy, onClick, label, icon: Icon = Play }: { busy: boolean; onClick: () => void; label: string; icon?: LucideIcon }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className="harbor-pill-dark inline-flex h-11 items-center gap-2 rounded-full px-5 text-sm transition active:scale-95 disabled:cursor-progress disabled:opacity-60"
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Icon className="h-4 w-4" />}
      {busy ? "Running" : label}
    </button>
  );
}

function LogView({ run }: { run: TestRun | null }) {
  const [open, setOpen] = useState(false);
  if (!run) return null;
  const lines = run.log.slice(open ? -200 : -6);
  return (
    <div className="mt-4 rounded-2xl bg-[#1b201b] p-3 font-mono text-[11px] leading-relaxed text-[#dfe6dc]">
      <div className="mb-1 flex items-center justify-between text-[10px] uppercase tracking-[0.16em] text-white/50">
        <span className="flex items-center gap-1.5">
          <Terminal className="h-3 w-3" /> Live output
        </span>
        <button type="button" onClick={() => setOpen((o) => !o)} className="rounded-full px-2 py-0.5 hover:bg-white/10">
          {open ? "Less" : "More"}
        </button>
      </div>
      <pre className={`overflow-auto whitespace-pre-wrap break-words ${open ? "max-h-80" : "max-h-32"}`}>{lines.join("\n") || "…"}</pre>
    </div>
  );
}

const elapsed = (run: TestRun) =>
  ((new Date(run.finishedAt ?? Date.now()).getTime() - new Date(run.startedAt).getTime()) / 1000).toFixed(1);

/* ------------------------------------------------------------------ Unit */

function UnitSection() {
  const { run, error, start, busy } = useRunner("unit");
  const u = run?.unit;
  const groups = u
    ? Object.entries(
        u.files.reduce<Record<string, { passed: number; failed: number }>>((acc, f) => {
          const parts = f.file.split("/");
          const g = parts.length > 2 ? `${parts[1]}${parts.length > 3 ? `/${parts[2]}` : ""}` : parts[0];
          const cur = acc[g] ?? { passed: 0, failed: 0 };
          return { ...acc, [g]: { passed: cur.passed + f.passed, failed: cur.failed + f.failed } };
        }, {}),
      ).sort((a, b) => b[1].passed + b[1].failed - (a[1].passed + a[1].failed))
    : [];
  const slowest = u ? [...u.files].sort((a, b) => b.durationMs - a.durationMs).slice(0, 6) : [];

  return (
    <section className="harbor-frame h-rise rounded-[36px] p-5 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#e3ece4] text-[#2f5a3d]">
            <FileCode2 className="h-5 w-5" />
          </span>
          <div>
            <p className="text-lg text-[var(--h-ink)]">Unit & contract</p>
            <p className="text-xs text-[var(--h-ink-3)]">Domain · Auth · Guardrails · Architecture</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <RunStatus run={run} busy={busy} />
          <RunButton busy={busy} onClick={() => void start()} label="Run unit tests" />
        </div>
      </div>
      {error && <p className="mt-3 flex items-center gap-2 text-sm text-[#96361b]"><AlertTriangle className="h-4 w-4" /> {error}</p>}
      {run?.error && <p className="mt-3 flex items-center gap-2 text-sm text-[#96361b]"><AlertTriangle className="h-4 w-4" /> {run.error}</p>}

      {u && (
        <>
          <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile icon={ClipboardCheck} label="Tests" value={u.total} sub={`${u.files.length} files`} />
            <StatTile icon={CheckCircle2} label="Passed" value={u.passed} tone="ok" sub={`${u.total ? Math.round((u.passed / u.total) * 100) : 0}% pass rate`} delay={60} />
            <StatTile icon={XCircle} label="Failed" value={u.failed} tone={u.failed ? "hot" : "ok"} sub={u.skipped ? `${u.skipped} skipped` : "None skipped"} delay={120} />
            <StatTile icon={Timer} label="Wall time" value={Number(elapsed(run))} digits={1} unit="s" sub={`${fmt(u.durationMs)} ms in tests`} delay={180} />
          </div>
          <div className="mt-4 grid gap-4 lg:grid-cols-3">
            <ChartCard icon={ShieldCheck} title="Result">
              <Donut
                caption="Test results"
                centre={
                  <>
                    <span className="harbor-display text-3xl text-[var(--h-ink)]">
                      <CountUp value={u.total ? (u.passed / u.total) * 100 : 0} />%
                    </span>
                    <span className="text-[10px] text-[var(--h-ink-3)]">passing</span>
                  </>
                }
                segments={[
                  { key: "p", label: "Passed", value: u.passed, color: TONE.ok },
                  { key: "f", label: "Failed", value: u.failed, color: TONE.hot },
                  { key: "s", label: "Skipped", value: u.skipped, color: TONE.muted },
                ]}
              />
            </ChartCard>
            <ChartCard icon={Layers} title="Tests per area">
              <HBars
                rows={groups.map(([g, v]) => ({
                  key: g,
                  label: g,
                  value: v.passed + v.failed,
                  display: v.failed ? `${v.passed} ✓ · ${v.failed} ✗` : `${v.passed} ✓`,
                  color: v.failed ? TONE.hot : TONE.ok,
                }))}
              />
            </ChartCard>
            <ChartCard icon={Timer} title="Slowest files">
              <HBars
                rows={slowest.map((f) => ({
                  key: f.file,
                  label: f.file.split("/").pop() ?? f.file,
                  value: f.durationMs,
                  display: `${fmt(f.durationMs)} ms`,
                  color: TONE.sage,
                }))}
              />
            </ChartCard>
          </div>
          {u.failures.length > 0 && (
            <ChartCard icon={XCircle} title="Failures" className="mt-4">
              <ul className="space-y-2 text-sm">
                {u.failures.slice(0, 10).map((f, i) => (
                  <li key={i} className="rounded-2xl bg-[#fbe9e0] p-3 text-[#96361b]">
                    <p className="font-medium">{f.name}</p>
                    <p className="text-xs opacity-80">{f.file} · {f.message}</p>
                  </li>
                ))}
              </ul>
            </ChartCard>
          )}
        </>
      )}
      <LogView run={run} />
    </section>
  );
}

/* ------------------------------------------------------------------ Load */

const shortStage = (s: string) => {
  if (s.startsWith("GET /healthz")) return "Health baseline";
  if (s.startsWith("14D")) return "Idempotent writes (14D)";
  if (s.startsWith("Mixed Read")) return "Mixed read API";
  if (s.includes("/agent/run")) return "Agent burst";
  return s.split(" (")[0];
};

function LatencyChart({ load }: { load: LoadResult }) {
  const stages = load.stages.filter((s) => s.p99Ms !== undefined);
  const max = Math.max(1, ...stages.map((s) => s.p99Ms ?? 0));
  const keys = ["p50Ms", "p95Ms", "p99Ms"] as const;
  return (
    <>
      <div className="mb-3 flex gap-3 text-[11px] text-[var(--h-ink-2)]">
        {keys.map((k, i) => (
          <span key={k} className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: SEQ[i] }} />
            {k.replace("Ms", "")}
          </span>
        ))}
      </div>
      <div className="space-y-3">
        {stages.map((s, si) => (
          <div key={s.stage}>
            <p className="mb-1 text-xs text-[var(--h-ink-2)]">{shortStage(s.stage)}</p>
            {keys.map((k, i) => (
              <div key={k} className="group mb-0.5 flex items-center gap-2">
                <div className="h-1.5 flex-1 rounded-full bg-[var(--h-surface-2)]">
                  <div
                    className="h-grow-x h-full rounded-full"
                    style={{ width: `${Math.max(1.5, ((s[k] ?? 0) / max) * 100)}%`, background: SEQ[i], animationDelay: `${si * 90 + i * 40}ms` }}
                  />
                </div>
                <span className="w-16 text-right text-[10px] tabular-nums text-[var(--h-ink-3)] group-hover:text-[var(--h-ink)]">
                  {(s[k] ?? 0).toFixed(1)} ms
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}

function LoadSection() {
  const { run, error, start, busy } = useRunner("load");
  const [vus, setVus] = useState(10);
  const [secs, setSecs] = useState(5);
  const l = run?.load;
  const total = l ? l.stages.reduce((s, x) => s + x.totalRequests, 0) : 0;
  const peakRps = l ? Math.max(0, ...l.stages.map((s) => s.rps ?? 0)) : 0;
  const worstP99 = l ? Math.max(0, ...l.stages.map((s) => s.p99Ms ?? 0)) : 0;
  const integrity = l?.stages.find((s) => s.stage.startsWith("14D"));

  return (
    <section className="harbor-frame h-rise rounded-[36px] p-5 md:p-6" style={{ animationDelay: "80ms" }}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#fbe9e0] text-[#96361b]">
            <Zap className="h-5 w-5" />
          </span>
          <div>
            <p className="text-lg text-[var(--h-ink)]">Load & concurrency</p>
            <p className="text-xs text-[var(--h-ink-3)]">Live API · Throughput · Replay</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <RunStatus run={run} busy={busy} />
          <label className="flex items-center gap-1.5 rounded-full bg-[var(--h-surface-2)] py-1 pl-3 pr-1 text-xs text-[var(--h-ink-2)]">
            <Users className="h-3.5 w-3.5" />
            <select value={vus} onChange={(e) => setVus(Number(e.target.value))} disabled={busy} className="rounded-full bg-transparent py-1 pr-1 outline-none" aria-label="Virtual users">
              {[5, 10, 25, 50].map((n) => (
                <option key={n} value={n}>{n} users</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5 rounded-full bg-[var(--h-surface-2)] py-1 pl-3 pr-1 text-xs text-[var(--h-ink-2)]">
            <Timer className="h-3.5 w-3.5" />
            <select value={secs} onChange={(e) => setSecs(Number(e.target.value))} disabled={busy} className="rounded-full bg-transparent py-1 pr-1 outline-none" aria-label="Duration">
              {[5, 10, 20].map((n) => (
                <option key={n} value={n}>{n}s</option>
              ))}
            </select>
          </label>
          <RunButton busy={busy} onClick={() => void start({ concurrency: vus, durationSec: secs })} label="Run load test" icon={Zap} />
        </div>
      </div>
      {error && <p className="mt-3 flex items-center gap-2 text-sm text-[#96361b]"><AlertTriangle className="h-4 w-4" /> {error}</p>}
      {run?.error && <p className="mt-3 flex items-center gap-2 text-sm text-[#96361b]"><AlertTriangle className="h-4 w-4" /> {run.error}</p>}
      {l?.preflightError && <p className="mt-3 text-sm text-[#96361b]">{l.preflightError}</p>}
      {l?.diagnosis && (
        <div className="mt-4 flex gap-3 rounded-2xl bg-[#fbe9e0] p-4 text-sm text-[#96361b]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-medium">API went down during the run ({fmt(l.unreachableRequests ?? 0)} requests refused)</p>
            <p className="mt-1 text-xs opacity-90">{l.diagnosis}</p>
          </div>
        </div>
      )}

      {l && l.stages.length > 0 && (
        <>
          <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile icon={Layers} label="Requests" value={total} sub={`${l.concurrency ?? vus} virtual users`} />
            <StatTile icon={Gauge} label="Peak throughput" value={peakRps} digits={0} unit="req/s" tone="ok" delay={60} />
            <StatTile icon={Timer} label="Worst p99" value={worstP99} digits={0} unit="ms" tone={worstP99 > 1000 ? "warn" : "ok"} delay={120} />
            <StatTile icon={l.totalErrors ? XCircle : CheckCircle2} label="Errors" value={l.totalErrors} tone={l.totalErrors ? "hot" : "ok"} sub={l.passed ? "All stages clean" : "See stages"} delay={180} />
          </div>
          <div className="mt-4 grid gap-4 lg:grid-cols-3">
            <ChartCard icon={Timer} title="Latency per stage">
              <LatencyChart load={l} />
            </ChartCard>
            <ChartCard icon={Gauge} title="Throughput & errors">
              <HBars
                rows={l.stages.map((s) => ({
                  key: s.stage,
                  label: shortStage(s.stage),
                  value: s.rps ?? s.totalRequests / Math.max(0.01, s.durationSec),
                  display: `${fmt(Math.round(s.rps ?? s.totalRequests / Math.max(0.01, s.durationSec)))} req/s · ${s.errorCount} err`,
                  color: s.errorCount ? TONE.hot : TONE.ok,
                  icon: s.errorCount ? XCircle : CheckCircle2,
                }))}
              />
            </ChartCard>
            <ChartCard icon={Repeat} title="Exactly-once under concurrency">
              {integrity ? (
                <ul className="space-y-3 text-sm">
                  {[
                    { ok: integrity.uniqueIncidentsCreated === 1, label: "10 parallel opens → incidents created", value: integrity.uniqueIncidentsCreated ?? "—" },
                    {
                      ok: integrity.executeReplay !== "run" || integrity.appliedSideEffects === 1,
                      label: "11 identical executes → side effects",
                      value: integrity.executeReplay === "run" ? (integrity.appliedSideEffects ?? "—") : "held",
                    },
                    { ok: true, label: "Replays recorded in audit", value: integrity.recordedReplays ?? "—" },
                  ].map((r) => (
                    <li key={r.label} className="flex items-center gap-3">
                      {r.ok ? <CheckCircle2 className="h-5 w-5 shrink-0" style={{ color: TONE.ok }} /> : <XCircle className="h-5 w-5 shrink-0" style={{ color: TONE.hot }} />}
                      <span className="flex-1 text-[var(--h-ink-2)]">{r.label}</span>
                      <span className="harbor-display text-2xl text-[var(--h-ink)]">{r.value}</span>
                    </li>
                  ))}
                  {integrity.executeReplay && integrity.executeReplay !== "run" && (
                    <li className="text-xs text-[var(--h-ink-3)]">{integrity.executeReplay}</li>
                  )}
                </ul>
              ) : (
                <p className="text-sm text-[var(--h-ink-3)]">Stage not run</p>
              )}
            </ChartCard>
          </div>
        </>
      )}
      <LogView run={run} />
    </section>
  );
}

/* ------------------------------------------------------------------ Agent */

type AgentCheck = {
  adapter: "rules" | "llm" | "fault";
  status: "idle" | "running" | "done" | "error";
  ms?: number;
  res?: LiveAgentRunResponse;
  error?: string;
};

const ADAPTERS: { id: AgentCheck["adapter"]; title: string; expect: string; icon: LucideIcon }[] = [
  { id: "rules", title: "Rules", expect: "Deterministic", icon: ShieldCheck },
  { id: "llm", title: "GLITCH AGENT", expect: "Live AI · Fallback", icon: Bot },
  { id: "fault", title: "Fault Guard", expect: "Loop Escalation", icon: AlertTriangle },
];

function verdictOf(c: AgentCheck): { tone: "ok" | "warn" | "hot"; text: string } {
  if (c.status === "error") return { tone: "hot", text: "Failed" };
  const r = c.res;
  if (!r) return { tone: "warn", text: "Not run" };
  if (r.outcome === "HALTED_KILL_SWITCH") return { tone: "ok", text: "Halted by kill switch" };
  if (c.adapter === "fault") return r.outcome === "ESCALATED" ? { tone: "ok", text: "Guard caught it" } : { tone: "hot", text: "Guard missed" };
  if (r.adapter.fallbackActive) return { tone: "warn", text: "Fallback to rules" };
  return { tone: "ok", text: "Healthy" };
}

function AgentSection() {
  const c = useConsole();
  const [checks, setChecks] = useState<AgentCheck[]>(ADAPTERS.map((a) => ({ adapter: a.id, status: "idle" })));
  const running = checks.some((x) => x.status === "running");

  async function runAll() {
    const evidence = c.scenario.attribution.evidenceLinks.map((ev) => ({
      id: ev.id,
      source: ev.source,
      timestamp: ev.timestampBst,
      attributes: { title: ev.title, snippet: ev.snippet, controlPlaneObject: c.scenario.attribution.controlPlaneObject, field: c.scenario.attribution.field },
    }));
    for (const a of ADAPTERS) {
      setChecks((cur) => cur.map((x) => (x.adapter === a.id ? { adapter: a.id, status: "running" } : x)));
      const t0 = performance.now();
      try {
        const res = await runLiveAgent({ incidentId: `INC-${c.scenario.code}-check`, service: "payments-api", autonomy: "L1", adapter: a.id, evidence });
        const ms = Math.round(performance.now() - t0);
        setChecks((cur) => cur.map((x) => (x.adapter === a.id ? { adapter: a.id, status: "done", res, ms } : x)));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setChecks((cur) => cur.map((x) => (x.adapter === a.id ? { adapter: a.id, status: "error", error: msg.slice(0, 160) } : x)));
      }
    }
  }

  const done = checks.filter((x) => x.status === "done" || x.status === "error");
  const healthy = done.filter((x) => verdictOf(x).tone === "ok").length;

  return (
    <section className="harbor-frame h-rise rounded-[36px] p-5 md:p-6" style={{ animationDelay: "160ms" }}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#e6ecf5] text-[#2f6fb0]">
            <Bot className="h-5 w-5" />
          </span>
          <div>
            <p className="text-lg text-[var(--h-ink)]">GLITCH AGENT check</p>
            <p className="text-xs text-[var(--h-ink-3)]">Rules · Live AI · Fault Guard</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {done.length > 0 && !running && (
            <StatusChip tone={healthy === checks.length ? "ok" : "warn"}>
              {healthy}/{checks.length} as expected
            </StatusChip>
          )}
          <RunButton busy={running} onClick={() => void runAll()} label="Check agent" icon={Bot} />
        </div>
      </div>
      {!c.health.alive && <p className="mt-3 text-sm text-[#96361b]">Backend offline</p>}
      <div className="mt-5 grid gap-4 lg:grid-cols-3">
        {ADAPTERS.map((a, i) => {
          const chk = checks[i];
          const v = verdictOf(chk);
          const r = chk.res;
          const verdicts = r ? r.trajectory.flatMap((s) => s.guardrailDecisions.map((d) => d.verdict)) : [];
          const Icon = a.icon;
          return (
            <div key={a.id} className="harbor-card h-rise rounded-[28px] p-5" style={{ animationDelay: `${200 + i * 80}ms` }}>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2 text-sm text-[var(--h-ink)]">
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--h-surface-2)]">
                    {chk.status === "running" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Icon className="h-4 w-4" />}
                  </span>
                  {a.title}
                </span>
                {(chk.status === "done" || chk.status === "error") && <StatusChip tone={v.tone}>{v.text}</StatusChip>}
              </div>
              <p className="mt-2 text-xs text-[var(--h-ink-3)]">{a.expect}</p>
              {r && (
                <>
                  <div className="mt-4 grid grid-cols-3 gap-2 text-center">
                    {[
                      { label: "Outcome", value: r.outcome.replace("_", " ").toLowerCase() },
                      { label: "Steps", value: String(r.trajectory.length) },
                      { label: "Time", value: `${((chk.ms ?? 0) / 1000).toFixed(1)}s` },
                    ].map((m) => (
                      <div key={m.label} className="rounded-2xl bg-[var(--h-surface-2)] p-2">
                        <p className="text-[10px] text-[var(--h-ink-3)]">{m.label}</p>
                        <p className="truncate text-sm capitalize text-[var(--h-ink)]">{m.value}</p>
                      </div>
                    ))}
                  </div>
                  <div className="mt-3 flex h-2 gap-0.5 overflow-hidden rounded-full" title="Guardrail verdicts per decision">
                    {verdicts.map((x, j) => (
                      <span
                        key={j}
                        className="h-fade flex-1"
                        style={{ background: x === "ALLOW" ? TONE.ok : x === "FLAGGED" ? TONE.warn : TONE.hot, animationDelay: `${j * 30}ms` }}
                      />
                    ))}
                  </div>
                  <p className="mt-1.5 text-[11px] text-[var(--h-ink-3)]">
                    {verdicts.filter((x) => x === "ALLOW").length} allowed · {verdicts.filter((x) => x === "FLAGGED").length} flagged ·{" "}
                    {verdicts.filter((x) => x === "BLOCKED").length} blocked
                  </p>
                  <p className="mt-2 truncate text-[11px] text-[var(--h-ink-3)]" title={r.haltReason ?? r.adapter.lastError ?? ""}>
                    {r.haltReason ?? (r.adapter.fallbackActive ? `Model error: ${(r.adapter.lastError ?? "").split("\n")[0]}` : `Adapter: ${r.adapter.adapter === "llm" ? "GLITCH AGENT" : r.adapter.adapter}`)}
                  </p>
                </>
              )}
              {chk.error && <p className="mt-3 break-words text-xs text-[#96361b]">{chk.error}</p>}
            </div>
          );
        })}
      </div>
      {done.length > 0 && (
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <ChartCard icon={Timer} title="Latency by adapter">
            <HBars
              rows={ADAPTERS.map((a, i) => {
                const chk = checks[i];
                const v = verdictOf(chk);
                return {
                  key: a.id,
                  label: a.title,
                  value: Math.max(1, chk.ms ?? 0),
                  display: chk.ms !== undefined ? `${chk.ms} ms` : "—",
                  color: v.tone === "ok" ? TONE.ok : v.tone === "warn" ? TONE.warn : TONE.hot,
                  icon: a.icon,
                };
              })}
            />
          </ChartCard>
          <ChartCard icon={Layers} title="Steps by adapter">
            <HBars
              rows={ADAPTERS.map((a, i) => {
                const chk = checks[i];
                const steps = chk.res?.trajectory.length ?? 0;
                return {
                  key: a.id,
                  label: a.title,
                  value: steps,
                  display: `${steps} steps`,
                  color: a.id === "fault" ? TONE.warn : a.id === "llm" ? TONE.ok : TONE.sage,
                  icon: a.icon,
                };
              })}
            />
          </ChartCard>
        </div>
      )}
    </section>
  );
}

export function TestsView() {
  return (
    <>
      <PageHeader icon={ClipboardCheck} title="Tests" hint="Unit · Load · GLITCH AGENT" right={<StatusChip tone="ok">Live Runner</StatusChip>} />
      <div className="space-y-5">
        <UnitSection />
        <LoadSection />
        <AgentSection />
      </div>
      <p className="mt-4 flex items-center gap-1.5 px-1 text-[11px] text-[var(--h-ink-3)]">
        <Copy className="h-3 w-3" /> CLI: <code>npm test</code> · <code>npm run load-test</code>
      </p>
    </>
  );
}
