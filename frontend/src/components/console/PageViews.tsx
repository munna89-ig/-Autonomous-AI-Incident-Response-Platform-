"use client";

import { Bot, Gauge, GitBranch, History, PanelsTopLeft, Siren } from "lucide-react";
import { AttributionBlastPanel } from "../AttributionBlastPanel";
import { LiveIncidentPanel } from "../LiveIncidentPanel";
import { RemediationSafetyPanel } from "../RemediationSafetyPanel";
import { SloBurnPanel } from "../SloBurnPanel";
import { TrajectoryAuditPanel } from "../TrajectoryAuditPanel";
import { useConsole } from "./ConsoleContext";
import { PageHeader, StatusChip } from "./PageHeader";
import { SectionLabel } from "./charts";
import {
  AttributionInsights,
  AuditInsights,
  IncidentsInsights,
  RemediationInsights,
  SloInsights,
} from "./insights";

/** Existing detailed panels, each on its own page inside a Harbor card. */
function Panel({ children }: { children: React.ReactNode }) {
  return (
    <>
      <SectionLabel icon={PanelsTopLeft}>Details & actions</SectionLabel>
      <div className="h-panel h-rise">{children}</div>
    </>
  );
}

export function IncidentsView() {
  const c = useConsole();
  return (
    <>
      <PageHeader
        icon={Siren}
        title="Incidents"
        hint="Open, decide and follow an incident end to end"
        right={<StatusChip tone={c.health.alive ? "ok" : "warn"}>{c.health.alive ? "Backend live" : "Offline"}</StatusChip>}
      />
      <IncidentsInsights />
      <Panel>
        <LiveIncidentPanel role={c.role} autonomy={c.autonomy} backendLive={c.health.alive} />
      </Panel>
    </>
  );
}

export function SloView() {
  const c = useConsole();
  const edge = c.services.find((s) => s.id === "gateway-edge");
  const burn = edge?.burnRate5m ?? 0;
  return (
    <>
      <PageHeader
        icon={Gauge}
        title="SLO & burn"
        hint="How fast the error budget is burning"
        right={
          <StatusChip tone={burn >= 14.4 ? "hot" : burn >= 1 ? "warn" : "ok"}>
            {burn}x burn
          </StatusChip>
        }
      />
      <SloInsights />
      <Panel>
        <SloBurnPanel
          scenario={c.scenario}
          services={c.services}
          sloTarget={c.sloTarget}
          backendLive={c.health.alive}
          savingService={c.savingService}
          liveEval={c.liveEval}
          onChangeSloTarget={(t) => void c.changeServiceSlo("gateway-edge", t)}
          onChangeServiceSlo={(id, t) => void c.changeServiceSlo(id, t)}
        />
      </Panel>
    </>
  );
}

export function AttributionView() {
  const c = useConsole();
  const found = c.scenario.attribution.decision === "ATTRIBUTED";
  return (
    <>
      <PageHeader
        icon={GitBranch}
        title="Attribution"
        hint="What changed, the evidence, and who is affected"
        right={
          <StatusChip tone={c.attributionConfirmed ? "ok" : found ? "warn" : "hot"}>
            {c.attributionConfirmed ? "Confirmed" : found ? "Awaiting confirm" : "Needs review"}
          </StatusChip>
        }
      />
      <AttributionInsights />
      <Panel>
        <AttributionBlastPanel
          scenario={c.scenario}
          attributionConfirmed={c.attributionConfirmed}
          onConfirmAttribution={c.confirmAttribution}
        />
      </Panel>
    </>
  );
}

export function RemediationView() {
  const c = useConsole();
  const tone = c.lifecycle === "RESOLVED" ? "ok" : c.lifecycle === "ESCALATED" ? "hot" : "warn";
  return (
    <>
      <PageHeader
        icon={Bot}
        title="Remediation"
        hint="Recovery plan, safety gates and human approval"
        right={<StatusChip tone={tone}>{c.lifecycle.replace("_", " ").toLowerCase()}</StatusChip>}
      />
      <RemediationInsights />
      <Panel>
        <RemediationSafetyPanel
          scenario={c.scenario}
          lifecycle={c.lifecycle}
          recoveryVerified={c.recoveryVerified}
          role={c.role}
          autonomy={c.autonomy}
          killSwitchActive={c.killSwitchActive}
          takenOver={c.takenOver}
          onApprovePlan={c.approvePlan}
          onRejectPlan={c.rejectPlan}
          onTakeOver={c.takeOver}
          onCloseIncident={c.closeIncident}
        />
      </Panel>
    </>
  );
}

export function AuditView() {
  const c = useConsole();
  return (
    <>
      <PageHeader
        icon={History}
        title="Audit trail"
        hint="Every decision, step and agent action"
        right={<StatusChip tone="ok">{c.auditLog.length} events</StatusChip>}
      />
      <AuditInsights />
      <Panel>
        <TrajectoryAuditPanel
          scenario={c.scenario}
          auditLog={c.auditLog}
          killSwitchActive={c.killSwitchActive}
          backendLive={c.health.alive}
          liveAgentRun={c.liveAgentRun}
          runningAgent={c.runningAgent}
          onRunLiveAgent={(a) => void c.runAgent(a)}
        />
      </Panel>
    </>
  );
}
