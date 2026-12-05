"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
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
  ScenarioDataset,
  ServiceRecord,
} from "@/lib/types";
import {
  clearStoredSession,
  logoutWithBackend,
  mapBackendRole,
  OPERATOR_SESSION_KEY,
  readStoredSession,
  saveStoredSession,
  type AuthUserDto,
} from "@/lib/auth";

const INITIAL_HEALTH: BackendHealth = {
  alive: false,
  ready: false,
  checkedAtBst: "2026-12-04T16:00:00+06:00",
  mode: "offline",
  message: "Probing backend /healthz and /readyz...",
};

/** Everything the console pages share. State lives in the layout, so it survives navigation. */
function useConsoleState() {
  const router = useRouter();
  const [health, setHealth] = useState<BackendHealth>(INITIAL_HEALTH);
  const [bstClock, setBstClock] = useState<string>("UTC+6 (BST)");
  const [role, setRole] = useState<OperatorRole>("SRE");
  const [operatorEmail, setOperatorEmail] = useState<string | null>(null);
  const [operatorName, setOperatorName] = useState<string | null>(null);
  const [operatorTeamId, setOperatorTeamId] = useState<string | null>(null);
  const [operatorAvatarUrl, setOperatorAvatarUrl] = useState<string | null>(null);
  const [sessionAuthenticated, setSessionAuthenticated] = useState(false);
  const [autonomy, setAutonomy] = useState<AutonomyLevel>("L1");
  const [killSwitchActive, setKillSwitchActive] = useState(false);

  const [activeScenarioId, setActiveScenarioId] = useState(SCENARIOS[0].id);
  const scenario: ScenarioDataset =
    SCENARIOS.find((s) => s.id === activeScenarioId) ?? SCENARIOS[0];

  const [sloTarget, setSloTarget] = useState<number>(0.999);
  const [servicesOverride, setServicesOverride] = useState<
    Record<string, Partial<ServiceRecord>>
  >({});
  const scenarioVersion = useRef(0);
  const fixturePath = ["A", "E", "F", "G", "H", "J", "L", "M", "P"].includes(
    scenario.code,
  )
    ? `simulated/demo-${scenario.code}.json`
    : ["B", "C", "D"].includes(scenario.code)
      ? `simulated/scenario-${scenario.code}.compact.json`
      : "simulated/demo-A.json";
  const [savingService, setSavingService] = useState<string | null>(null);
  const [activeStream, setActiveStream] = useState<string | null>(null);
  const [liveEval, setLiveEval] = useState<LiveSloEvaluation | null>(null);
  const [liveAgentRun, setLiveAgentRun] = useState<LiveAgentRunResponse | null>(
    null,
  );
  const [runningAgent, setRunningAgent] = useState(false);
  const [lifecycle, setLifecycle] = useState<IncidentStatus>(scenario.lifecycle);
  const [recoveryVerified, setRecoveryVerified] = useState<boolean>(
    scenario.recoveryVerified,
  );
  const [attributionConfirmed, setAttributionConfirmed] = useState(false);
  const [takenOver, setTakenOver] = useState(false);
  const [loadingFixture, setLoadingFixture] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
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
        setOperatorAvatarUrl(session.avatarUrl ?? null);
        setSessionAuthenticated(Boolean(session.accessToken));
      }
      void refreshBackend();
    }, 0);
    return () => {
      clearInterval(id);
      clearTimeout(bootstrap);
    };
  }, [refreshBackend]);

  // Toasts dismiss themselves.
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  function changeScenario(nextId: string) {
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
    setToast(`Scenario ${next.code} loaded`);
  }

  async function toggleKillSwitch() {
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
      setToast("Kill switch engaged · autonomy L0");
    } else {
      pushAudit(
        "kill_switch.released",
        "Kill Switch released by operator; autonomy restored to L1 Suggest.",
        "implemented",
      );
      setToast("Kill switch released · autonomy L1");
    }
  }

  async function runAgent(adapter: "llm" | "rules" | "fault") {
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
      setToast(`Agent run ${res.outcome}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Agent run failed";
      setToast(`Agent run error: ${msg}`);
    } finally {
      setRunningAgent(false);
    }
  }

  function changeAutonomy(level: AutonomyLevel) {
    if (killSwitchActive && level !== "L0") return;
    setAutonomy(level);
    pushAudit("autonomy.changed", `Operator set autonomy level to ${level}.`, "implemented");
  }

  async function changeServiceSlo(serviceId: string, target: number) {
    const version = scenarioVersion.current;
    setSavingService(serviceId);
    if (serviceId === "gateway-edge") setSloTarget(target);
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
      setToast(`${serviceId} SLO ${(target * 100).toFixed(1)}% saved`);
    } catch {
      pushAudit(
        "slo.objective_recomputed",
        `Recomputed ${serviceId} burn ladder and budget for ${(target * 100).toFixed(1)}% target locally.`,
        "simulated",
      );
      setToast(`${serviceId} SLO ${(target * 100).toFixed(1)}% (offline)`);
    } finally {
      setSavingService(null);
    }
  }

  async function loadFixture() {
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
                timestampBst: h.recordedAt ? formatBst(new Date(h.recordedAt)) : formatBst(),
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
      if (version === scenarioVersion.current) setToast("Live fixture loaded");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Backend unavailable";
      if (version === scenarioVersion.current) setToast(`Fixture load failed (${msg})`);
    } finally {
      if (version === scenarioVersion.current) setLoadingFixture(false);
    }
  }

  function confirmAttribution() {
    setAttributionConfirmed(true);
    pushAudit(
      "attribution.confirmed",
      `Confirmed attribution: ${scenario.attribution.controlPlaneObject} (${scenario.attribution.changeEventId}).`,
      "implemented",
    );
  }

  function approvePlan() {
    setLifecycle("VERIFYING");
    setRecoveryVerified(true);
    pushAudit(
      "remediation.approved_and_verified",
      "Approved Git Revert PR Saga; Argo CD sync confirmed and R8 hold verification passed (recovery_verified=true).",
      "simulated",
      `approve-${scenario.id}-${role.toLowerCase()}`,
    );
    setToast("Plan approved · recovery verified");
  }

  function rejectPlan() {
    setLifecycle("ESCALATED");
    pushAudit("remediation.rejected", "Operator rejected proposed plan and escalated incident.", "implemented");
    setToast("Plan rejected · escalated");
  }

  function takeOver() {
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

  function closeIncident() {
    if (!recoveryVerified) return;
    setLifecycle("RESOLVED");
    pushAudit(
      "incident.closed_by_human",
      "Human-only closure recorded after recovery_verified=true; total error budget consumption logged.",
      "implemented",
    );
    setToast("Incident resolved");
  }

  const syncSessionProfile = useCallback((profile: AuthUserDto) => {
    const mappedRole = mapBackendRole(profile.role);
    setOperatorEmail(profile.email);
    setOperatorName(profile.fullName);
    setOperatorTeamId(profile.teamId);
    setOperatorAvatarUrl(profile.avatarUrl);
    setRole(mappedRole);
    const existing = readStoredSession();
    if (existing && typeof window !== "undefined") {
      const remember = Boolean(window.localStorage.getItem(OPERATOR_SESSION_KEY));
      saveStoredSession(
        {
          ...existing,
          email: profile.email,
          name: profile.fullName,
          role: mappedRole,
          backendRole: profile.role,
          userId: profile.id,
          teamId: profile.teamId,
          avatarUrl: profile.avatarUrl,
        },
        remember,
      );
    }
  }, []);

  /** Revokes the token on the backend (best effort), then always clears the local session. */
  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await logoutWithBackend(readStoredSession()?.accessToken);
    } finally {
      clearStoredSession();
      router.replace("/login");
    }
  }

  const services: ServiceRecord[] = scenario.services.map((svc) => {
    const merged = {
      ...svc,
      ...(servicesOverride[svc.id] ?? {}),
      ...(svc.id === "gateway-edge" ? { objective: sloTarget } : {}),
    };
    const errorBudget = Math.max(1e-6, 1 - merged.objective);
    const burn5m = Number((merged.errorRate / errorBudget).toFixed(2));
    return {
      ...merged,
      burnRate5m: burn5m,
      burnRate1h: Number((burn5m * (5 / 60)).toFixed(2)),
      budgetRemainingPct: computeBudgetRemainingPct(merged.errorRate, merged.objective),
    };
  });

  return {
    health,
    bstClock,
    role,
    setRole,
    operatorEmail,
    operatorName,
    operatorTeamId,
    operatorAvatarUrl,
    sessionAuthenticated,
    autonomy,
    killSwitchActive,
    scenarios: SCENARIOS,
    scenario,
    activeScenarioId,
    sloTarget,
    services,
    fixturePath,
    savingService,
    liveEval,
    liveAgentRun,
    runningAgent,
    lifecycle,
    recoveryVerified,
    attributionConfirmed,
    takenOver,
    loadingFixture,
    toast,
    auditLog,
    refreshBackend,
    changeScenario,
    toggleKillSwitch,
    runAgent,
    changeAutonomy,
    changeServiceSlo,
    loadFixture,
    confirmAttribution,
    approvePlan,
    rejectPlan,
    takeOver,
    closeIncident,
    signOut,
    signingOut,
    syncSessionProfile,
  };
}

export type ConsoleState = ReturnType<typeof useConsoleState>;

const ConsoleContext = createContext<ConsoleState | null>(null);

export function ConsoleProvider({ children }: { children: ReactNode }) {
  const state = useConsoleState();
  return <ConsoleContext.Provider value={state}>{children}</ConsoleContext.Provider>;
}

export function useConsole() {
  const ctx = useContext(ConsoleContext);
  if (!ctx) throw new Error("useConsole must be used inside ConsoleProvider");
  return ctx;
}
