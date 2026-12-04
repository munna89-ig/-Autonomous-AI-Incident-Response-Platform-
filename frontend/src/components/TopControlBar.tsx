"use client";

import Link from "next/link";
import {
  Activity,
  LogIn,
  LogOut,
  OctagonAlert,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Upload,
  UserCheck,
} from "lucide-react";
import type {
  AutonomyLevel,
  BackendHealth,
  OperatorRole,
  ScenarioDataset,
} from "@/lib/types";
import { EvidenceBadge } from "./EvidenceBadge";

const ROLES: OperatorRole[] = ["SRE", "Platform", "Service Owner", "Manager"];

const AUTONOMY_META: Record<
  AutonomyLevel,
  { label: string; desc: string }
> = {
  L0: { label: "L0 Observe", desc: "Read-only / Kill Switch default" },
  L1: { label: "L1 Suggest", desc: "Attribution & Git PR proposals" },
  L2: { label: "L2 Act + Approval", desc: "Execute after human sign-off" },
  L3: { label: "L3 Guardrailed", desc: "Idempotent allowlisted actions" },
};

interface TopControlBarProps {
  health: BackendHealth;
  bstClock: string;
  role: OperatorRole;
  onRoleChange: (role: OperatorRole) => void;
  autonomy: AutonomyLevel;
  onAutonomyChange: (level: AutonomyLevel) => void;
  killSwitchActive: boolean;
  onToggleKillSwitch: () => void;
  scenarios: ScenarioDataset[];
  activeScenarioId: string;
  onScenarioChange: (id: string) => void;
  onRefreshBackend: () => void;
  onLoadSampleFixture: () => void;
  fixturePath: string | null;
  loadingFixture: boolean;
  operatorEmail?: string | null;
  operatorName?: string | null;
  operatorTeamId?: string | null;
  sessionAuthenticated?: boolean;
  onSignOut?: () => void;
}

export function TopControlBar({
  health,
  bstClock,
  role,
  onRoleChange,
  autonomy,
  onAutonomyChange,
  killSwitchActive,
  onToggleKillSwitch,
  scenarios,
  activeScenarioId,
  onScenarioChange,
  onRefreshBackend,
  onLoadSampleFixture,
  fixturePath,
  loadingFixture,
  operatorEmail,
  operatorName,
  operatorTeamId,
  sessionAuthenticated,
  onSignOut,
}: TopControlBarProps) {
  const canControlAutonomy = role === "SRE" || role === "Platform";
  const canToggleKillSwitch = role === "SRE" || role === "Platform";
  const healthDot =
    health.mode === "live"
      ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]"
      : health.mode === "degraded"
        ? "bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.8)]"
        : "bg-zinc-500";

  return (
    <header className="sticky top-0 z-30 border-b border-zinc-800/90 bg-zinc-950/95 backdrop-blur">
      {killSwitchActive && (
        <div className="flex items-center justify-between gap-3 bg-rose-950/90 px-4 py-2 text-xs text-rose-100 border-b border-rose-500/40">
          <div className="flex items-center gap-2 font-mono">
            <OctagonAlert className="h-4 w-4 text-rose-400 shrink-0" />
            <span>
              <strong>KILL SWITCH ENGAGED</strong> — All incidents dropped to{" "}
              <code className="rounded bg-rose-900 px-1 py-0.5">L0 Observe</code>{" "}
              within 1 step. Autonomous agent execution halted.
            </span>
          </div>
          <button
            type="button"
            onClick={onToggleKillSwitch}
            className="rounded border border-rose-400/50 bg-rose-900/60 px-2.5 py-1 font-mono text-[11px] font-semibold text-rose-100 hover:bg-rose-800/80 transition"
          >
            Release Kill Switch
          </button>
        </div>
      )}

      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3 px-4 py-3">
        {/* Brand + Live Clock + Backend Health */}
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
            <Activity className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-bold tracking-tight text-zinc-100 sm:text-base">
                CHA-BAGAN OPS AI
              </h1>
              <EvidenceBadge tag={health.mode === "live" ? "implemented" : "simulated"} />
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400 font-mono">
              <span>Kolapata Pay Ltd.</span>
              <span>•</span>
              <span className="text-zinc-300">{bstClock}</span>
              <span>•</span>
              <span className="inline-flex items-center gap-1.5" title={health.message}>
                <span className={`h-2 w-2 rounded-full ${healthDot}`} />
                <span className="uppercase">{health.mode}</span>
              </span>
            </div>
          </div>
        </div>

        {/* Right Control Strip */}
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Scenario Selector */}
          <div className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/80 px-2 py-1">
            <span className="text-[10px] font-mono uppercase text-zinc-500">
              Scenario
            </span>
            <select
              aria-label="Select verification scenario"
              value={activeScenarioId}
              onChange={(e) => onScenarioChange(e.target.value)}
              className="bg-transparent text-xs font-medium text-zinc-100 focus:outline-none cursor-pointer"
            >
              {scenarios.map((sc) => (
                <option
                  key={sc.id}
                  value={sc.id}
                  className="bg-zinc-900 text-zinc-100"
                >
                  {sc.code}: {sc.name}
                </option>
              ))}
            </select>
          </div>

          {/* Role Switcher */}
          <div
            className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/80 p-1"
            title={
              sessionAuthenticated
                ? `Role enforced by authenticated session (${role}${operatorTeamId ? ` · ${operatorTeamId}` : ""})`
                : "Select operator role"
            }
          >
            <UserCheck className="ml-1 h-3.5 w-3.5 text-zinc-400" />
            {ROLES.map((r) => (
              <button
                key={r}
                type="button"
                disabled={Boolean(sessionAuthenticated && role !== r)}
                onClick={() => onRoleChange(r)}
                className={`rounded px-2 py-1 text-[11px] font-medium transition ${
                  role === r
                    ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                    : "text-zinc-400 hover:text-zinc-200 disabled:opacity-35 disabled:cursor-not-allowed"
                }`}
              >
                {r}
              </button>
            ))}
          </div>

          {/* Autonomy L0-L3 Selector */}
          <div className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/80 p-1">
            {(["L0", "L1", "L2", "L3"] as AutonomyLevel[]).map((lvl) => {
              const active = autonomy === lvl;
              const disabled =
                !canControlAutonomy || (killSwitchActive && lvl !== "L0");
              return (
                <button
                  key={lvl}
                  type="button"
                  disabled={disabled}
                  title={
                    !canControlAutonomy
                      ? `Role ${role} may not control autonomy`
                      : `${AUTONOMY_META[lvl].label}: ${AUTONOMY_META[lvl].desc}`
                  }
                  onClick={() => onAutonomyChange(lvl)}
                  className={`rounded px-2 py-1 font-mono text-[11px] font-semibold transition ${
                    active
                      ? lvl === "L0"
                        ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                        : "bg-sky-500/20 text-sky-300 border border-sky-500/40"
                      : "text-zinc-400 hover:text-zinc-200 disabled:opacity-35 disabled:cursor-not-allowed"
                  }`}
                >
                  {lvl}
                </button>
              );
            })}
          </div>

          {/* Load Live Fixture + Refresh */}
          <button
            type="button"
            onClick={onLoadSampleFixture}
            disabled={!fixturePath || loadingFixture || health.mode === "offline"}
            title={fixturePath ?? "No live SLO fixture for this scenario"}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 disabled:cursor-not-allowed transition"
          >
            <Upload className="h-3.5 w-3.5" />
            {loadingFixture ? "Loading..." : "Load Fixture"}
          </button>

          <button
            type="button"
            onClick={onRefreshBackend}
            title="Re-probe /healthz, /readyz, /services, /slo"
            className="inline-flex items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>

          <Link
            href="/login?switch=1"
            title={
              operatorEmail
                ? `Signed in as ${operatorName ?? operatorEmail}${operatorTeamId ? ` (${operatorTeamId})` : ""} — switch operator`
                : "Open Liquid Glass operator login"
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.06] px-2.5 py-1.5 text-xs font-medium text-zinc-200 backdrop-blur-md hover:border-emerald-400/40 hover:bg-emerald-500/15 hover:text-emerald-200 transition"
          >
            <LogIn className="h-3.5 w-3.5" />
            <span>
              {operatorName ?? (operatorEmail ? operatorEmail.split("@")[0] : "Login")}
            </span>
            {operatorTeamId && (
              <span className="rounded bg-emerald-500/15 px-1 py-0.5 font-mono text-[10px] text-emerald-300">
                {operatorTeamId.replace("TEAM-", "")}
              </span>
            )}
          </Link>

          {onSignOut && (
            <button
              type="button"
              onClick={onSignOut}
              title="Sign out and return to /login"
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-400 hover:border-rose-500/40 hover:text-rose-200 transition"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          )}

          {/* Kill Switch */}
          <button
            type="button"
            disabled={!canToggleKillSwitch}
            title={
              canToggleKillSwitch
                ? "Toggle emergency Kill Switch"
                : `Role ${role} may not activate Kill Switch`
            }
            onClick={onToggleKillSwitch}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-xs font-bold uppercase tracking-wide transition disabled:opacity-40 disabled:cursor-not-allowed ${
              killSwitchActive
                ? "border-rose-400 bg-rose-600 text-white shadow-[0_0_16px_rgba(225,29,72,0.5)]"
                : "border-rose-500/50 bg-rose-500/15 text-rose-300 hover:bg-rose-600 hover:text-white"
            }`}
          >
            {killSwitchActive ? (
              <ShieldAlert className="h-3.5 w-3.5" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5" />
            )}
            {killSwitchActive ? "KILLED (L0)" : "KILL SWITCH"}
          </button>
        </div>
      </div>
    </header>
  );
}
