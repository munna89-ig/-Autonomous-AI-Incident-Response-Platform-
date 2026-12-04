"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  checkBackendHealth,
  evaluateSloStream,
  formatBst,
  getAgentStatus,
  getAuditHistory,
  getServices,
  getSlos,
  loadFixturePath,
  runLiveAgent,
  setBackendKillSwitch,
  updateServiceSlo,
  type LiveAgentRunResponse,
  type LiveSloEvaluation,
} from "@/lib/api";
import { computeBudgetRemainingPct, SCENARIOS } from "@/lib/scenarios";
import type {
  AuditEventItem,
  AutonomyLevel,
  BackendHealth,
  IncidentStatus,
  OperatorRole,
  ServiceRecord,
} from "@/lib/types";
import { AttributionBlastPanel } from "./AttributionBlastPanel";
import { HarborOverview, SECTION_IDS } from "./HarborOverview";
import {
  clearStoredSession,
  logoutWithBackend,
  readStoredSession,
} from "@/lib/auth";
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
  const [operatorName, setOperatorName] = useState<string | null>(null);
  const [operatorTeamId, setOperatorTeamId] = useState<string | null>(null);
  const [sessionAuthenticated, setSessionAuthenticated] = useState(false);
  const [autonomy, setAutonomy] = useState<AutonomyLevel>("L1");
  const [killSwitchActive, setKillSwitchActive] = useState(false);

  const [activeScenarioId, setActiveScenarioId] = useState(SCENARIOS[0].id);
  const scenario =
    SCENARIOS.find((s) => s.id === activeScenarioId) ?? SCENARIOS[0];

  const [sloTarget, setSloTarget] = useState<number>(0.999);
  const [servicesOverride, setServicesOverride] = useState<
    Record<string, Partial<ServiceRecord>>
  >({});
  const scenarioVersion = useRef(0);
  const fixturePath = scenario.code === "F"
    ? "simulated/demo-F.json"
    : ["A", "B"].includes(scenario.code)
      ? `simulated/scenario-${scenario.code}.compact.json`
      : null;
  const [savingService, setSavingService] = useState<string | null>(null);
  const [activeStream, setActiveStream] = useState<string | null>(null);
  const [liveEval, setLiveEval] = useState<LiveSloEvaluation | null>(null);
  const [liveAgentRun, setLiveAgentRun] = useState<LiveAgentRunResponse | null>(
    null,
  );
  const [runningAgent, setRunningAgent] = useState(false);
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
        const sloByService = new Map(slos.map((s) => [s.service, s.objective]));
        const patch: Record<string, Partial<ServiceRecord>> = {};
        for (const row of rows) {
          const effective = sloByService.get(row.id) ?? 0.999;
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
      try {
        const st = await getAgentStatus();
        setKillSwitchActive(st.killSwitch.active);
        if (st.killSwitch.active) setAutonomy("L0");
      } catch {
        // Agent status optional.
      }
    }
  }, []);

  useEffect(() => {
    const tick = () => setBstClock(formatBst());
    const id = setInterval(tick, 1000);
    const bootstrap = setTimeout(() => {
      tick();
      const session = readStoredSession();
      if (session) {
        if (["SRE", "Platform", "Service Owner", "Manager"].includes(session.role)) {
          setRole(session.role);
        }
        setOperatorEmail(session.email);
        setOperatorName(session.name ?? null);
        setOperatorTeamId(session.teamId ?? null);
        setSessionAuthenticated(Boolean(session.accessToken));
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
    scenarioVersion.current++;
    setLiveEval(null);
    setLiveAgentRun(null);
    setActiveStream(null);
    setLoadingFixture(false);
    setActiveScenarioId(next.id);
    setLifecycle(next.lifecycle);
    setRecoveryVerified(next.recoveryVerified);
    setAttributionConfirmed(false);
    setTakenOver(false);
    setAuditLog(next.initialAudit);
    setToast(`Loaded Scenario ${next.code}: ${next.name}`);
  }

  async function handleToggleKillSwitch() {
    const nextActive = !killSwitchActive;
    setKillSwitchActive(nextActive);
    setAutonomy(nextActive ? "L0" : "L1");
    if (health.alive) {
      try {
        await setBackendKillSwitch(
          nextActive,
          `operator:${role.toLowerCase()}`,
          nextActive
            ? "Emergency Kill Switch engaged from Operator UI"
            : "Kill Switch released from Operator UI",
        );
      } catch {
        // Keep local toggle even if backend call fails.
      }
    }
    if (nextActive) {
      pushAudit(
        "kill_switch.engaged",
        "Kill Switch activated: dropped all incidents to L0 Observe within 1 step and halted agent execution.",
        "implemented",
      );
      setToast("KILL SWITCH ENGAGED — Autonomy forced to L0 Observe.");
    } else {
      pushAudit(
        "kill_switch.released",
        "Kill Switch released by operator; autonomy restored to L1 Suggest.",
        "implemented",
      );
      setToast("Kill Switch released — Autonomy set to L1 Suggest.");
    }
  }

  async function handleRunLiveAgent(adapter: "llm" | "rules" | "fault") {
    setRunningAgent(true);
    try {
      const evidence = scenario.attribution.evidenceLinks.map((ev) => ({
        id: ev.id,
        source: ev.source,
        timestamp: ev.timestampBst,
        attributes: {
          title: ev.title,
          snippet: ev.snippet,
          controlPlaneObject: scenario.attribution.controlPlaneObject,
          field: scenario.attribution.field,
          commit: scenario.attribution.changeEventId,
        },
      }));
      const res = await runLiveAgent({
        incidentId: `INC-${scenario.code}-live`,
        service: "payments-api",
        autonomy,
        adapter,
        evidence,
      });
      setLiveAgentRun(res);
      pushAudit(
        "agent.run_completed",
        `Live Phase 7 agent run ${res.runId} (${res.adapter.adapter}) -> ${res.outcome} (${res.trajectory.length} steps, ${res.promptInjections.length} prompt injections flagged).`,
        "measured",
      );
      setToast(
        `Agent run ${res.runId} finished: ${res.outcome} via ${res.adapter.adapter}`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Agent run failed";
      setToast(`Agent run error: ${msg}`);
    } finally {
      setRunningAgent(false);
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

  async function handleChangeServiceSlo(serviceId: string, target: number) {
    const version = scenarioVersion.current;
    setSavingService(serviceId);
    if (serviceId === "gateway-edge") {
      setSloTarget(target);
    }
    setServicesOverride((prev) => ({
      ...prev,
      [serviceId]: { ...(prev[serviceId] ?? {}), objective: target },
    }));
    try {
      await updateServiceSlo(serviceId, target);
      if (serviceId === "gateway-edge" && activeStream) {
        try {
          const evaluated = await evaluateSloStream(activeStream, serviceId);
          if (version === scenarioVersion.current) setLiveEval(evaluated);
        } catch {
          // Live stream evaluation optional.
        }
      }
      pushAudit(
        "slo.objective_updated",
        `Persisted ${serviceId} SLO override to ${(target * 100).toFixed(1)}% via PATCH /slo/${serviceId}; burn rates recomputed live without re-ingesting.`,
        "measured",
      );
      setToast(
        `Saved SLO target: ${serviceId} SLO = ${(target * 100).toFixed(1)}%`,
      );
    } catch {
      pushAudit(
        "slo.objective_recomputed",
        `Recomputed ${serviceId} burn ladder and budget for ${(target * 100).toFixed(1)}% target locally.`,
        "simulated",
      );
      setToast(
        `Recomputed ${serviceId} SLO = ${(target * 100).toFixed(1)}% (offline fallback)`,
      );
    } finally {
      setSavingService(null);
    }
  }

  async function handleChangeSloTarget(target: number) {
    await handleChangeServiceSlo("gateway-edge", target);
  }

  async function handleLoadSampleFixture() {
    if (!fixturePath) return;
    const version = scenarioVersion.current;
    setLiveEval(null);
    setLoadingFixture(true);
    try {
      const res = await loadFixturePath(fixturePath);
      if (version !== scenarioVersion.current) return;
      setActiveStream(res.stream);
      try {
        const evaluated = await evaluateSloStream(res.stream, "gateway-edge");
        if (version !== scenarioVersion.current) return;
        setLiveEval(evaluated);
      } catch {
        // Live evaluation optional.
      }
      if (version !== scenarioVersion.current) return;
      pushAudit(
        "fixture.loaded",
        `Imported live fixture stream ${res.stream} via POST /fixtures/load.`,
        "measured",
      );
      try {
        const history = await getAuditHistory(res.stream);
        if (version !== scenarioVersion.current) return;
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
      if (version === scenarioVersion.current) setToast(`Loaded live fixture stream: ${res.stream}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Backend unavailable";
      if (version === scenarioVersion.current) setToast(`Fixture load failed (${msg})`);
    } finally {
      if (version === scenarioVersion.current) setLoadingFixture(false);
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

  async function handleSignOut() {
    const token = readStoredSession()?.accessToken;
    await logoutWithBackend(token);
    clearStoredSession();
    router.replace("/login");
  }

  const effectiveServices: ServiceRecord[] = scenario.services.map((svc) => {
    const merged = {
      ...svc,
      ...(servicesOverride[svc.id] ?? {}),
      ...(svc.id === "gateway-edge" ? { objective: sloTarget } : {}),
    };
    const errorBudget = Math.max(1e-6, 1 - merged.objective);
    const dynamicBurn5m = Number((merged.errorRate / errorBudget).toFixed(2));
    const dynamicBurn1h = Number((dynamicBurn5m * (5 / 60)).toFixed(2));
    const dynamicBudget = computeBudgetRemainingPct(
      merged.errorRate,
      merged.objective,
    );
    return {
      ...merged,
      burnRate5m: dynamicBurn5m,
      burnRate1h: dynamicBurn1h,
      budgetRemainingPct: dynamicBudget,
    };
  });

  return (
    <div className="harbor min-h-screen pb-24">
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
        fixturePath={fixturePath}
        loadingFixture={loadingFixture}
        operatorEmail={operatorEmail}
        operatorName={operatorName}
        operatorTeamId={operatorTeamId}
        sessionAuthenticated={sessionAuthenticated}
        onSignOut={() => void handleSignOut()}
      />

      <main className="harbor-sections mx-auto max-w-[1600px] space-y-5 px-4 py-5 pb-12">
        <HarborOverview
          scenario={scenario}
          services={effectiveServices}
          sloTarget={sloTarget}
          lifecycle={lifecycle}
          recoveryVerified={recoveryVerified}
          autonomy={autonomy}
          role={role}
          health={health}
          bstClock={bstClock}
          auditLog={auditLog}
          operatorName={operatorName}
          operatorEmail={operatorEmail}
          killSwitchActive={killSwitchActive}
          fixturePath={fixturePath}
          loadingFixture={loadingFixture}
          runningAgent={runningAgent}
          onLoadFixture={() => void handleLoadSampleFixture()}
          onRunAgent={() => void handleRunLiveAgent("rules")}
          onRefresh={() => void refreshBackend()}
        />

        {/* Active Incident Summary Strip */}
        <div className="harbor-card flex flex-wrap items-center justify-between gap-3 rounded-full px-6 py-3">
          <div>
            <div className="flex items-center gap-2 font-mono text-xs text-emerald-400">
              <span>SCENARIO {scenario.code}</span>
              <span className="text-zinc-600">•</span>
              <span className="text-zinc-300 font-semibold">{scenario.name}</span>
            </div>
            <p className="mt-0.5 text-xs text-zinc-400">{scenario.subtitle}</p>
          </div>
          {toast && (
            <div className="harbor-pill-dark rounded-full px-4 py-1.5 text-[11px]">
              {toast}
            </div>
          )}
        </div>

        {/* Phase 5 live: real incident lifecycle, safety chain and command API */}
        <div id={SECTION_IDS.live} className="scroll-mt-28">
          <LiveIncidentPanel
          role={role}
          autonomy={autonomy}
          backendLive={health.alive}
        />
        </div>

        {/* D1: Observe & Advanced SLO Engine */}
        <div id={SECTION_IDS.slo} className="scroll-mt-28">
          <SloBurnPanel
          scenario={scenario}
          services={effectiveServices}
          sloTarget={sloTarget}
          backendLive={health.alive}
          savingService={savingService}
          liveEval={liveEval}
          onChangeSloTarget={(t) => void handleChangeSloTarget(t)}
          onChangeServiceSlo={(id, t) => void handleChangeServiceSlo(id, t)}
        />
        </div>

        {/* D2: Attribution, Evidence Links & Blast Radius */}
        <div id={SECTION_IDS.attribution} className="scroll-mt-28">
          <AttributionBlastPanel
          scenario={scenario}
          attributionConfirmed={attributionConfirmed}
          onConfirmAttribution={handleConfirmAttribution}
        />
        </div>

        {/* D3: Recovery Ladder, Safety Chain & Human Checkpoints */}
        <div id={SECTION_IDS.remediation} className="scroll-mt-28">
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
        </div>

        {/* Phase 7 + Audit: Agent Trajectory Replay & Persistent Audit History */}
        <div id={SECTION_IDS.audit} className="scroll-mt-28">
          <TrajectoryAuditPanel
          scenario={scenario}
          auditLog={auditLog}
          killSwitchActive={killSwitchActive}
          backendLive={health.alive}
          liveAgentRun={liveAgentRun}
          runningAgent={runningAgent}
          onRunLiveAgent={(adapter) => void handleRunLiveAgent(adapter)}
        />
        </div>
      </main>
    </div>
  );
}
