"use client";

import {
  CheckCircle2,
  Hand,
  Lock,
  Shield,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import type {
  AutonomyLevel,
  IncidentStatus,
  OperatorRole,
  ScenarioDataset,
} from "@/lib/types";
import { EvidenceBadge, LifecycleBadge } from "./EvidenceBadge";

const LIFECYCLE_STEPS: IncidentStatus[] = [
  "DETECTED",
  "ATTRIBUTING",
  "ATTRIBUTED",
  "PLANNING",
  "AWAITING_APPROVAL",
  "EXECUTING",
  "VERIFYING",
  "RESOLVED",
];

interface RemediationSafetyPanelProps {
  scenario: ScenarioDataset;
  lifecycle: IncidentStatus;
  recoveryVerified: boolean;
  role: OperatorRole;
  autonomy: AutonomyLevel;
  killSwitchActive: boolean;
  takenOver: boolean;
  onApprovePlan: () => void;
  onRejectPlan: () => void;
  onTakeOver: () => void;
  onCloseIncident: () => void;
}

export function RemediationSafetyPanel({
  scenario,
  lifecycle,
  recoveryVerified,
  role,
  autonomy,
  killSwitchActive,
  takenOver,
  onApprovePlan,
  onRejectPlan,
  onTakeOver,
  onCloseIncident,
}: RemediationSafetyPanelProps) {
  const hasBlockedSafetyGuard = scenario.safetyChain.some(
    (g) => g.status === "blocked" && !g.name.toLowerCase().includes("approval"),
  );
  const canApproveRole =
    role === "SRE" || role === "Platform" || role === "Service Owner";
  const canApprove =
    canApproveRole &&
    !killSwitchActive &&
    !hasBlockedSafetyGuard &&
    lifecycle === "AWAITING_APPROVAL";

  const canClose =
    (role === "SRE" || role === "Platform") &&
    recoveryVerified &&
    lifecycle !== "RESOLVED";

  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Shield className="h-4 w-4 text-amber-400" />
          <h2 className="text-sm font-semibold text-zinc-100">
            D3 • Recovery Ladder, Safety Gate Chain &amp; Human Checkpoints
          </h2>
          <EvidenceBadge tag="simulated" />
        </div>
        <div className="flex items-center gap-2">
          <span className="font-mono text-[11px] text-zinc-400">
            Autonomy: <strong className="text-sky-300">{autonomy}</strong>
          </span>
          <LifecycleBadge status={lifecycle} />
        </div>
      </div>

      {/* Lifecycle State Machine Stepper */}
      <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-3">
        <div className="mb-2 flex items-center justify-between font-mono text-[10px] uppercase text-zinc-500">
          <span>Strict Lifecycle State Machine</span>
          <span>
            cause_removed={String(scenario.causeRemoved)} • symptom_resolved=
            {String(scenario.symptomResolved)} • recovery_verified=
            {String(recoveryVerified)}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {LIFECYCLE_STEPS.map((st) => {
            const isCurrent = lifecycle === st;
            return (
              <span
                key={st}
                className={`rounded border px-2 py-1 font-mono text-[10px] transition ${
                  isCurrent
                    ? "border-emerald-400 bg-emerald-500/20 text-emerald-200 font-bold"
                    : "border-zinc-800 bg-zinc-900/60 text-zinc-500"
                }`}
              >
                {st}
              </span>
            );
          })}
          {(lifecycle === "ESCALATED" || lifecycle === "NEEDS_REVIEW") && (
            <span className="rounded border border-rose-500/60 bg-rose-500/20 px-2 py-1 font-mono text-[10px] font-bold text-rose-200">
              {lifecycle}
            </span>
          )}
        </div>
      </div>

      {/* Safety Gate Chain + Recovery Ladder */}
      <div className="grid gap-4 lg:grid-cols-12">
        {/* Safety Chain */}
        <div className="lg:col-span-5 rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-zinc-200">
              Chain of Responsibility Safety Gate
            </span>
            <span className="font-mono text-[10px] text-zinc-500">
              CODE-ENFORCED
            </span>
          </div>
          <div className="space-y-1.5">
            {scenario.safetyChain.map((g) => (
              <div
                key={g.name}
                className="flex items-start gap-2 rounded border border-zinc-800/80 bg-zinc-900/50 p-2 text-[11px]"
              >
                {g.status === "pass" ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />
                ) : g.status === "warn" ? (
                  <ShieldAlert className="h-3.5 w-3.5 text-amber-400 shrink-0 mt-0.5" />
                ) : (
                  <XCircle className="h-3.5 w-3.5 text-rose-400 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0">
                  <div className="font-mono font-semibold text-zinc-200">
                    {g.order}. {g.name}
                  </div>
                  <div className="text-zinc-400">{g.detail}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Recovery Ladder Plan + Human Checkpoint Actions */}
        <div className="lg:col-span-7 rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-3 flex flex-col justify-between gap-3">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-200">
                Ordered Recovery Ladder Plan
              </span>
              <span className="font-mono text-[10px] text-zinc-500">
                GITOPS REVERT SAGA
              </span>
            </div>

            {scenario.recoveryPlan.map((act) => (
              <div
                key={act.step}
                className={`rounded-lg border p-3 space-y-2 ${
                  act.blockedByGuard
                    ? "border-rose-500/40 bg-rose-950/20"
                    : act.recommended
                      ? "border-emerald-500/35 bg-emerald-950/15"
                      : "border-zinc-800 bg-zinc-900/50"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold text-zinc-100">
                    Step {act.step} [{act.ladderLevel}]
                  </span>
                  <div className="flex flex-wrap gap-1.5 font-mono text-[10px]">
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-sky-300">
                      {act.idempotencyClass}
                    </span>
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-emerald-300">
                      {act.reversibility}
                    </span>
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-amber-300">
                      blast:{act.blastRadius}
                    </span>
                  </div>
                </div>
                <p className="text-xs text-zinc-200">{act.title}</p>
                <div className="font-mono text-[10px] text-zinc-400">
                  Target: {act.target}
                </div>
                {act.blockedByGuard && (
                  <div className="rounded bg-rose-500/15 px-2 py-1 font-mono text-[10px] text-rose-300">
                    REFUSED BY GUARD: {act.blockedByGuard}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Human Checkpoint Controls */}
          <div className="border-t border-zinc-800 pt-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!canApprove}
                  onClick={onApprovePlan}
                  title={
                    !canApproveRole
                      ? "Switch role to SRE or Platform to approve remediation"
                      : killSwitchActive
                        ? "Release Kill Switch before approving"
                        : hasBlockedSafetyGuard
                          ? "Blocked by Safety Gate guard"
                          : "Approve Git Revert PR Saga"
                  }
                  className="rounded-lg border border-emerald-500/50 bg-emerald-500/20 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-40 disabled:cursor-not-allowed transition"
                >
                  Approve Plan
                </button>
                <button
                  type="button"
                  disabled={lifecycle === "RESOLVED" || lifecycle === "ESCALATED"}
                  onClick={onRejectPlan}
                  className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-40 disabled:cursor-not-allowed transition"
                >
                  Reject &amp; Escalate
                </button>
                <button
                  type="button"
                  onClick={onTakeOver}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                    takenOver
                      ? "border-amber-400/60 bg-amber-500/20 text-amber-200"
                      : "border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800"
                  }`}
                >
                  <Hand className="h-3.5 w-3.5" />
                  {takenOver ? "Operator In Control" : "Take Over Agent"}
                </button>
              </div>

              <button
                type="button"
                disabled={!canClose}
                onClick={onCloseIncident}
                title={
                  canClose
                    ? "Human-only closure (POST /incidents/{id}/closure)"
                    : "409 Conflict: Human-only closure refused until recovery_verified=true"
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/15 px-3 py-1.5 text-xs font-semibold text-violet-200 hover:bg-violet-500/25 disabled:opacity-40 disabled:cursor-not-allowed transition"
              >
                <Lock className="h-3.5 w-3.5" />
                Close Incident
              </button>
            </div>
            <p className="font-mono text-[10px] text-zinc-500">
              Active role: <strong className="text-zinc-300">{role}</strong> •
              Approval timeout escalates (never auto-approves) • Closure requires
              verified recovery.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
