"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  checkBackendHealth,
  formatBst,
  getAuditHistory,
  getServices,
  getSlos,
  loadFixturePath,
  updateServiceSlo,
} from "@/lib/api";
import { SCENARIOS } from "@/lib/scenarios";
import type {
  AuditEventItem,
  AutonomyLevel,
  BackendHealth,
  IncidentStatus,
  OperatorRole,
  ServiceRecord,
} from "@/lib/types";
import { AttributionBlastPanel } from "./AttributionBlastPanel";
import {
  OPERATOR_SESSION_KEY,
  type OperatorSession,
} from "./LiquidGlassLogin";
import { LiveIncidentPanel } from "./LiveIncidentPanel";
import { RemediationSafetyPanel } from "./RemediationSafetyPanel";
import { SloBurnPanel } from "./SloBurnPanel";
import { TopControlBar } from "./TopControlBar";
import { TrajectoryAuditPanel } from "./TrajectoryAuditPanel";

const INITIAL_HEALTH: BackendHealth = {
  alive: false,
  ready: false,
  checkedAtBst: "2026-12-04T16:00:00+06:00",
  mode: "offline",
  message: "Probing backend /healthz and /readyz...",
};

export function OperatorDashboard() {
  const router = useRouter();
  const [health, setHealth] = useState<BackendHealth>(INITIAL_HEALTH);
  const [bstClock, setBstClock] = useState<string>("UTC+6 (BST)");
  const [role, setRole] = useState<OperatorRole>("SRE");
  const [operatorEmail, setOperatorEmail] = useState<string | null>(null);
  const [autonomy, setAutonomy] = useState<AutonomyLevel>("L1");
  const [killSwitchActive, setKillSwitchActive] = useState(false);

  const [activeScenarioId, setActiveScenarioId] = useState(SCENARIOS[0].id);
  const scenario =
    SCENARIOS.find((s) => s.id === activeScenarioId) ?? SCENARIOS[0];

  const [sloTarget, setSloTarget] = useState<number>(0.999);
  const [servicesOverride, setServicesOverride] = useState<
    Record<string, Partial<ServiceRecord>>
  >({});
  const [lifecycle, setLifecycle] = useState<IncidentStatus>(
    scenario.lifecycle,
  );
  const [recoveryVerified, setRecoveryVerified] = useState<boolean>(
    scenario.recoveryVerified,
  );
  const [attributionConfirmed, setAttributionConfirmed] = useState(false);
  const [takenOver, setTakenOver] = useState(false);
  const [loadingFixture, setLoadingFixture] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [auditLog, setAuditLog] = useState<AuditEventItem[]>(
    scenario.initialAudit,
  );

  const pushAudit = useCallback(
    (
      eventType: string,
      summary: string,
      tag: AuditEventItem["tag"] = "implemented",
      idempotencyKey?: string,
    ) => {
      const entry: AuditEventItem = {
        id: `AUD-${Date.now().toString().slice(-6)}`,
        timestampBst: formatBst(),
        actor: `operator:${role.toLowerCase().replace(/\s+/g, "_")}`,
        eventType,
        summary,
        idempotencyKey,
        tag,
      };
      setAuditLog((prev) => [entry, ...prev]);
    },
    [role],
  );

  const refreshBackend = useCallback(async () => {
    const h = await checkBackendHealth();
    setHealth(h);
    if (h.alive) {
      try {
        const [rows, slos] = await Promise.all([getServices(), getSlos()]);
        const sloMap = new Map(slos.map((s) => [s.service, s.objective]));
        const patch: Record<string, Partial<ServiceRecord>> = {};
        for (const row of rows) {
          const effective = sloMap.get(row.id);
          patch[row.id] = {
            team: row.team,
            onEdgePath: row.on_edge_path,
            objective:
              typeof effective === "number" && Number.isFinite(effective)
                ? effective
                : 0.999,
          };
          if (
            row.id === "gateway-edge" &&
            typeof effective === "number" &&
            Number.isFinite(effective)
          ) {
            setSloTarget(effective);
          }
        }
        setServicesOverride(patch);
      } catch {
        // Keep scenario defaults if /services or /slo is unavailable.
      }
    }
  }, []);

  useEffect(() => {
    const tick = () => setBstClock(formatBst());
    const id = setInterval(tick, 1000);
    const bootstrap = setTimeout(() => {
      tick();
      try {
        const raw =
          window.localStorage.getItem(OPERATOR_SESSION_KEY) ??
          window.sessionStorage.getItem(OPERATOR_SESSION_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<OperatorSession>;
          if (
            parsed.role &&
            ["SRE", "Platform", "Service Owner", "Manager"].includes(parsed.role)
          ) {
            setRole(parsed.role);
          }
          if (typeof parsed.email === "string" && parsed.email) {
            setOperatorEmail(parsed.email);
          }
        }
      } catch {
        // Ignore unavailable storage or malformed local session.
      }
      void refreshBackend();
    }, 0);
    return () => {
      clearInterval(id);
      clearTimeout(bootstrap);
    };
  }, [refreshBackend]);

  function handleScenarioChange(nextId: string) {
    const next = SCENARIOS.find((s) => s.id === nextId) ?? SCENARIOS[0];
    setActiveScenarioId(next.id);
    setLifecycle(next.lifecycle);
    setRecoveryVerified(next.recoveryVerified);
    setAttributionConfirmed(false);
    setTakenOver(false);
    setAuditLog(next.initialAudit);
    setToast(`Loaded Scenario ${next.code}: ${next.name}`);
  }

  function handleToggleKillSwitch() {
    if (!killSwitchActive) {
      setKillSwitchActive(true);
      setAutonomy("L0");
      pushAudit(
        "kill_switch.engaged",
        "Kill Switch activated: dropped all incidents to L0 Observe within 1 step and halted agent execution.",
        "implemented",
      );
      setToast("KILL SWITCH ENGAGED — Autonomy forced to L0 Observe.");
    } else {
      setKillSwitchActive(false);
      setAutonomy("L1");
      pushAudit(
        "kill_switch.released",
        "Kill Switch released by operator; autonomy restored to L1 Suggest.",
        "implemented",
      );
      setToast("Kill Switch released — Autonomy set to L1 Suggest.");
    }
  }

  function handleAutonomyChange(level: AutonomyLevel) {
    if (killSwitchActive && level !== "L0") return;
    setAutonomy(level);
    pushAudit(
      "autonomy.changed",
      `Operator set autonomy level to ${level}.`,
      "implemented",
    );
  }

  async function handleChangeSloTarget(target: number) {
    setSloTarget(target);
    setServicesOverride((prev) => ({
      ...prev,
      "gateway-edge": { ...(prev["gateway-edge"] ?? {}), objective: target },
    }));
    if (health.alive) {
      try {
        await updateServiceSlo("gateway-edge", target);
        pushAudit(
          "slo.objective_updated",
          `Persisted gateway-edge SLO override to ${(target * 100).toFixed(1)}% via PATCH /slo/gateway-edge; burn rates recomputed without re-ingesting.`,
          "measured",
        );
        setToast(
          `Updated live gateway-edge SLO to ${(target * 100).toFixed(1)}%`,
        );
        return;
      } catch {
        // Fall back to client recomputation note.
      }
    }
    pushAudit(
      "slo.objective_recomputed",
      `Recomputed SLI burn ladder and remaining budget for ${(target * 100).toFixed(1)}% target without re-ingesting.`,
      "simulated",
    );
  }

  async function handleLoadSampleFixture() {
    setLoadingFixture(true);
    try {
      const res = await loadFixturePath("simulated/scenario-A.compact.json");
      pushAudit(
        "fixture.loaded",
        `Imported live fixture stream ${res.stream} via POST /fixtures/load.`,
        "measured",
      );
      try {
        const history = await getAuditHistory(res.stream);
        if (history.length > 0) {
          setAuditLog((prev) => [
            ...history.map((h, i) => {
              const seq = h.version ?? h.seq ?? i + 1;
              return {
                id: `LIVE-${seq}`,
                timestampBst: h.recordedAt
                  ? formatBst(new Date(h.recordedAt))
                  : formatBst(),
                actor: "postgres.event_store",
                eventType: h.type,
                summary: `Persisted stream event #${seq} (${res.stream})`,
                tag: "measured" as const,
              };
            }),
            ...prev,
          ]);
        }
      } catch {
        // History fetch optional.
      }
      setToast(`Loaded live fixture stream: ${res.stream}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Backend unavailable";
      setToast(`Fixture load failed (${msg})`);
    } finally {
      setLoadingFixture(false);
    }
  }

  function handleConfirmAttribution() {
    setAttributionConfirmed(true);
    pushAudit(
      "attribution.confirmed",
      `Confirmed attribution: ${scenario.attribution.controlPlaneObject} (${scenario.attribution.changeEventId}).`,
      "implemented",
    );
  }

  function handleApprovePlan() {
    setLifecycle("VERIFYING");
    setRecoveryVerified(true);
    pushAudit(
      "remediation.approved_and_verified",
      "Approved Git Revert PR Saga; Argo CD sync confirmed and R8 hold verification passed (recovery_verified=true).",
      "simulated",
      `approve-${scenario.id}-${role.toLowerCase()}`,
    );
    setToast(
      "Plan approved -> GitOps Revert PR verified. Incident is now eligible for human-only closure.",
    );
  }

  function handleRejectPlan() {
    setLifecycle("ESCALATED");
    pushAudit(
      "remediation.rejected",
      "Operator rejected proposed plan and escalated incident.",
      "implemented",
    );
    setToast("Plan rejected — incident transitioned to ESCALATED.");
  }

  function handleTakeOver() {
    const next = !takenOver;
    setTakenOver(next);
    if (next) setAutonomy("L0");
    pushAudit(
      next ? "agent.takeover" : "agent.released",
      next
        ? "Operator took manual control of incident; agent paused at L0."
        : "Operator returned incident to supervised mode.",
      "implemented",
    );
  }

  function handleCloseIncident() {
    if (!recoveryVerified) return;
    setLifecycle("RESOLVED");
    pushAudit(
      "incident.closed_by_human",
      "Human-only closure recorded after recovery_verified=true; total error budget consumption logged.",
      "implemented",
    );
    setToast("Incident closed by human operator (RESOLVED).");
  }

  function handleSignOut() {
    try {
      window.localStorage.removeItem(OPERATOR_SESSION_KEY);
      window.sessionStorage.removeItem(OPERATOR_SESSION_KEY);
    } catch {
      // Ignore unavailable storage.
    }
    router.replace("/login");
  }

  const effectiveServices: ServiceRecord[] = scenario.services.map((svc) => ({
    ...svc,
    ...(servicesOverride[svc.id] ?? {}),
    ...(svc.id === "gateway-edge" ? { objective: sloTarget } : {}),
  }));

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <TopControlBar
        health={health}
        bstClock={bstClock}
        role={role}
        onRoleChange={setRole}
        autonomy={autonomy}
        onAutonomyChange={handleAutonomyChange}
        killSwitchActive={killSwitchActive}
        onToggleKillSwitch={handleToggleKillSwitch}
        scenarios={SCENARIOS}
        activeScenarioId={activeScenarioId}
        onScenarioChange={handleScenarioChange}
        onRefreshBackend={() => void refreshBackend()}
        onLoadSampleFixture={() => void handleLoadSampleFixture()}
        loadingFixture={loadingFixture}
        operatorEmail={operatorEmail}
        onSignOut={handleSignOut}
      />

      <main className="mx-auto max-w-[1600px] space-y-4 px-4 py-4 pb-12">
        {/* Active Incident Summary Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900/50 px-4 py-3">
          <div>
            <div className="flex items-center gap-2 font-mono text-xs text-emerald-400">
              <span>SCENARIO {scenario.code}</span>
              <span className="text-zinc-600">•</span>
              <span className="text-zinc-300 font-semibold">{scenario.name}</span>
            </div>
            <p className="mt-0.5 text-xs text-zinc-400">{scenario.subtitle}</p>
          </div>
          {toast && (
            <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-1.5 font-mono text-[11px] text-sky-200">
              {toast}
            </div>
          )}
        </div>

        {/* Phase 5 live: real incident lifecycle, safety chain and command API */}
        <LiveIncidentPanel
          role={role}
          autonomy={autonomy}
          backendLive={health.alive}
        />

        {/* D1: Observe & Advanced SLO Engine */}
        <SloBurnPanel
          scenario={scenario}
          services={effectiveServices}
          sloTarget={sloTarget}
          backendLive={health.alive}
          onChangeSloTarget={(t) => void handleChangeSloTarget(t)}
        />

        {/* D2: Attribution, Evidence Links & Blast Radius */}
        <AttributionBlastPanel
          scenario={scenario}
          attributionConfirmed={attributionConfirmed}
          onConfirmAttribution={handleConfirmAttribution}
        />

        {/* D3: Recovery Ladder, Safety Chain & Human Checkpoints */}
        <RemediationSafetyPanel
          scenario={scenario}
          lifecycle={lifecycle}
          recoveryVerified={recoveryVerified}
          role={role}
          autonomy={autonomy}
          killSwitchActive={killSwitchActive}
          takenOver={takenOver}
          onApprovePlan={handleApprovePlan}
          onRejectPlan={handleRejectPlan}
          onTakeOver={handleTakeOver}
          onCloseIncident={handleCloseIncident}
        />

        {/* Phase 7 + Audit: Agent Trajectory Replay & Persistent Audit History */}
        <TrajectoryAuditPanel
          scenario={scenario}
          auditLog={auditLog}
          killSwitchActive={killSwitchActive}
        />
      </main>
    </div>
  );
}
