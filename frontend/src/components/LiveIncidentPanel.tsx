"use client";

import { useState } from "react";
import { loadFixturePath } from "@/lib/api";
import {
  closeIncident,
  decideAttribution,
  decidePlan,
  escalateIncident,
  executeIncidentAction,
  reopenIncident,
  resumeIncident,
  runAgent,
  verifyIncident,
  getIncident,
  openIncident,
  type ApiResult,
  type LiveGuard,
  type LiveIncident,
} from "@/lib/incidents";
import type { AutonomyLevel, OperatorRole } from "@/lib/types";
import { EvidenceBadge } from "./EvidenceBadge";

const DEMOS = [
  { code: "A", label: "A · Git pool cut (revert PR)" },
  { code: "E", label: "E · crashing pod (quarantine)" },
  { code: "F", label: "F · human emergency edit 22 min ago" },
  { code: "G", label: "G · Argo CD vs auto-tuner contention" },
  { code: "H", label: "H · remediation fails (Phase 6)" },
  { code: "M", label: "M · metastable retry storm (Phase 6)" },
  { code: "Q", label: "Q · prompt injection in logs and commits (Phase 7)" },
  { code: "L", label: "L · dependency outage" },
  { code: "P", label: "P · ambiguous → NEEDS_REVIEW" },
];

const LIFECYCLE = [
  "DETECTED",
  "ATTRIBUTING",
  "ATTRIBUTED",
  "NEEDS_REVIEW",
  "PLANNING",
  "AWAITING_APPROVAL",
  "EXECUTING",
  "VERIFYING",
  "RESOLVED",
  "ESCALATED",
];

const VERDICT_STYLE: Record<LiveGuard["verdict"], string> = {
  pass: "text-emerald-300",
  "require-approval": "text-amber-300",
  block: "text-rose-300",
  escalate: "text-rose-300",
  skipped: "text-zinc-500",
};

interface Props {
  role: OperatorRole;
  autonomy: AutonomyLevel;
  backendLive: boolean;
}

/**
 * Phase 5 live incident: loads a demo fixture into the backend, opens an
 * incident and drives it through the real command API, showing every HTTP
 * response (including 403/409 refusals) verbatim.
 */
export function LiveIncidentPanel({ role, autonomy, backendLive }: Props) {
  const [demo, setDemo] = useState("F");
  const [incident, setIncident] = useState<LiveIncident | null>(null);
  const [busy, setBusy] = useState(false);
  const [responses, setResponses] = useState<
    { label: string; status: number; body: unknown }[]
  >([]);
  const [lastPlanKey, setLastPlanKey] = useState<string | null>(null);
  const [lastExecKey, setLastExecKey] = useState<string | null>(null);
  const [after, setAfter] = useState("A-after");

  async function verifyWith(id: string, code: string) {
    const loaded = await loadFixturePath(`simulated/demo-${code}.json`);
    return verifyIncident(id, loaded.stream, op);
  }

  const op = { role, name: `ui.${role.toLowerCase().replace(/\s+/g, "-")}` };
  const log = (label: string, r: ApiResult<unknown>) =>
    setResponses((prev) =>
      [{ label, status: r.status, body: r.body }, ...prev].slice(0, 8),
    );

  async function refresh(id: string) {
    const r = await getIncident(id);
    if (r.ok) setIncident(r.body as LiveIncident);
  }

  async function run(label: string, fn: () => Promise<ApiResult<unknown>>) {
    setBusy(true);
    try {
      const r = await fn();
      log(label, r);
      if (incident) await refresh(incident.id);
    } catch (err) {
      setResponses((prev) => [
        { label, status: 0, body: String(err) },
        ...prev,
      ]);
    } finally {
      setBusy(false);
    }
  }

  async function open() {
    setBusy(true);
    setResponses([]);
    setLastPlanKey(null);
    try {
      const loaded = await loadFixturePath(`simulated/demo-${demo}.json`);
      const r = await openIncident(
        loaded.stream,
        op,
        autonomy === "L0" ? "L3" : autonomy,
      );
      log(`POST /incidents (demo-${demo})`, r);
      const body = r.body as { incidentId?: string | null };
      if (r.ok && body.incidentId) await refresh(body.incidentId);
    } catch (err) {
      setResponses([
        {
          label: "load fixture",
          status: 0,
          body: `${String(err)} — run: npm run sample:scenarios`,
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  const rec = incident?.plan.find((a) => a.recommended);
  const recSafety = incident?.safety.find((s) => s.step === rec?.step);
  const refused =
    incident?.safety.filter(
      (s) => s.step !== rec?.step && s.decision !== "execute",
    ) ?? [];

  return (
    <section className="space-y-4 rounded-xl border border-emerald-700/40 bg-zinc-900/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-mono text-sm font-semibold text-emerald-300">
            LIVE · Phase 5 incident lifecycle & safety chain
          </h2>
          <p className="text-xs text-zinc-400">
            Real backend: POST /fixtures/load → POST /incidents → commands. Role
            from the top bar is sent as X-Operator-Role.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <EvidenceBadge tag={backendLive ? "measured" : "simulated"} />
          <select
            className="rounded border border-zinc-700 bg-zinc-950 px-2 py-1 font-mono text-xs"
            value={demo}
            onChange={(e) => setDemo(e.target.value)}
          >
            {DEMOS.map((d) => (
              <option key={d.code} value={d.code}>
                {d.label}
              </option>
            ))}
          </select>
          <button
            className="rounded bg-emerald-600 px-3 py-1 text-xs font-semibold text-white disabled:opacity-40"
            disabled={busy || !backendLive}
            onClick={() => void open()}
          >
            Open incident
          </button>
        </div>
      </div>
      {!backendLive && (
        <p className="font-mono text-xs text-amber-300">
          Backend offline — start the API (see docs/judge-demo.md); the panels
          below show the static scenarios.
        </p>
      )}

      {incident && (
        <>
          <div className="flex flex-wrap gap-1">
            {LIFECYCLE.map((s) => (
              <span
                key={s}
                className={`rounded px-2 py-0.5 font-mono text-[10px] ${
                  s === incident.status
                    ? "bg-emerald-500/30 font-bold text-emerald-200 ring-1 ring-emerald-400"
                    : "bg-zinc-800 text-zinc-500"
                }`}
              >
                {s}
              </span>
            ))}
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-2 text-xs">
              <div className="font-mono text-zinc-300">
                {incident.id} · {incident.service} · {incident.severity} ·
                autonomy {incident.autonomy}
              </div>
              <div>
                <span className="text-zinc-500">Cause: </span>
                {incident.attribution?.cause?.summary ?? (
                  <span className="text-amber-300">
                    NEEDS_REVIEW —{" "}
                    {incident.attribution?.declineReasons?.join("; ")}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-1">
                {(incident.attribution?.evidence ?? []).slice(0, 8).map((e) => (
                  <a
                    key={`${e.kind}-${e.id}`}
                    href={e.link ? `/api/ops${e.link}` : undefined}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] text-sky-300 hover:underline"
                  >
                    {e.kind}:{e.id}
                  </a>
                ))}
              </div>
              <div className="font-mono text-[11px] text-zinc-400">
                Recovery ladder
              </div>
              <ol className="space-y-1">
                {incident.plan.map((a) => (
                  <li
                    key={a.step}
                    className={`rounded border px-2 py-1 ${
                      a.recommended
                        ? "border-emerald-500/50 bg-emerald-500/10"
                        : "border-zinc-800"
                    } ${a.applicable ? "" : "opacity-50"}`}
                  >
                    <span className="font-mono text-zinc-400">
                      {a.step}. {a.level}
                    </span>{" "}
                    {a.recommended && (
                      <span className="text-emerald-300">★ </span>
                    )}
                    {a.title}
                    <div className="font-mono text-[10px] text-zinc-500">
                      {a.idempotencyClass} · {a.reversibility} · blast{" "}
                      {a.blastRadius}
                      {a.skipReason ? ` · skipped: ${a.skipReason}` : ""}
                    </div>
                  </li>
                ))}
              </ol>
            </div>

            <div className="space-y-2 text-xs">
              <div className="font-mono text-[11px] text-zinc-400">
                Safety chain for step {recSafety?.step}:{" "}
                <b className="text-zinc-200">{recSafety?.decision}</b>
                {recSafety?.stoppedBy
                  ? ` (stopped by ${recSafety.stoppedBy})`
                  : ""}
              </div>
              <ol className="space-y-1">
                {recSafety?.guards.map((g) => (
                  <li
                    key={g.order}
                    className="rounded border border-zinc-800 px-2 py-1"
                  >
                    <span className="font-mono text-zinc-400">
                      {g.order}. {g.guard}
                    </span>{" "}
                    <span className={`font-mono ${VERDICT_STYLE[g.verdict]}`}>
                      {g.verdict}
                    </span>
                    <div className="text-zinc-400">{g.reason}</div>
                  </li>
                ))}
              </ol>
              {refused.map((s) => (
                <div
                  key={s.step}
                  className="rounded border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-rose-200"
                >
                  Step {s.step} {s.decision}
                  {s.stoppedBy ? ` by ${s.stoppedBy}` : ""}:{" "}
                  {s.guards.find((g) => g.guard === s.stoppedBy)?.reason}
                </div>
              ))}
              {incident.escalation && (
                <div className="rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-rose-200">
                  ESCALATED: {incident.escalation.reason}
                  {incident.escalation.evidence && (
                    <div className="font-mono text-[10px]">
                      evidence: {incident.escalation.evidence.join(", ")}
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-wrap gap-2 pt-1">
                {incident.status === "NEEDS_REVIEW" && (
                  <button
                    className="rounded bg-sky-700 px-2 py-1 text-white disabled:opacity-40"
                    disabled={busy}
                    onClick={() =>
                      void run("confirm attribution", () =>
                        decideAttribution(incident.id, "confirm", op),
                      )
                    }
                  >
                    Confirm attribution
                  </button>
                )}
                <button
                  className="rounded bg-emerald-700 px-2 py-1 text-white disabled:opacity-40"
                  disabled={busy}
                  onClick={() => {
                    const key = `plan-${incident.id}-${Date.now().toString(36)}`;
                    setLastPlanKey(key);
                    void run(`approve plan as ${role}`, () =>
                      decidePlan(incident.id, "approve", op, key),
                    );
                  }}
                >
                  Approve plan
                </button>
                <button
                  className="rounded border border-zinc-600 px-2 py-1 disabled:opacity-40"
                  disabled={busy || !lastPlanKey}
                  title="Resend the last approval with the same Idempotency-Key"
                  onClick={() =>
                    lastPlanKey &&
                    void run("replay approval (same key)", () =>
                      decidePlan(incident.id, "approve", op, lastPlanKey),
                    )
                  }
                >
                  Replay approval
                </button>
                <button
                  className="rounded bg-rose-800 px-2 py-1 text-white disabled:opacity-40"
                  disabled={busy}
                  onClick={() =>
                    void run("reject plan", () =>
                      decidePlan(incident.id, "reject", op),
                    )
                  }
                >
                  Reject
                </button>
                <button
                  className="rounded bg-amber-700 px-2 py-1 text-white disabled:opacity-40"
                  disabled={busy}
                  onClick={() =>
                    void run("escalate", () =>
                      escalateIncident(
                        incident.id,
                        "operator escalation from UI",
                        op,
                      ),
                    )
                  }
                >
                  Escalate
                </button>
                <button
                  className="rounded bg-zinc-700 px-2 py-1 text-white disabled:opacity-40"
                  disabled={busy}
                  title="Refused with 409 until recovery_verified"
                  onClick={() =>
                    void run("close incident", () =>
                      closeIncident(incident.id, op),
                    )
                  }
                >
                  Close incident
                </button>
                {incident.status === "ESCALATED" && (
                  <button
                    className="rounded bg-violet-700 px-2 py-1 text-white disabled:opacity-40"
                    disabled={busy}
                    title="Human takes ownership: ESCALATED -> PLANNING (escalation kept)"
                    onClick={() =>
                      void run(`resume as ${role}`, () =>
                        resumeIncident(
                          incident.id,
                          op,
                          "taking ownership from the UI",
                        ),
                      )
                    }
                  >
                    Resume (take ownership)
                  </button>
                )}
                {incident.status === "RESOLVED" && (
                  <button
                    className="rounded bg-violet-700 px-2 py-1 text-white disabled:opacity-40"
                    disabled={busy}
                    title="Recovery did not hold: RESOLVED -> ATTRIBUTING (closure kept)"
                    onClick={() =>
                      void run("reopen", () =>
                        reopenIncident(
                          incident.id,
                          "recovery did not hold (UI)",
                          op,
                        ),
                      )
                    }
                  >
                    Reopen
                  </button>
                )}
              </div>
              {(incident.owner || incident.rounds?.length > 0) && (
                <div className="font-mono text-[10px] text-violet-300">
                  {incident.owner
                    ? `owner: ${incident.owner.actor} (${incident.owner.role}) · `
                    : ""}
                  escalations: {incident.escalations?.length ?? 0} · earlier
                  rounds:{" "}
                  {incident.rounds.map((r) => r.endedBy).join(", ") || "none"}
                  {incident.reopened ? ` · reopened ×${incident.reopened}` : ""}
                </div>
              )}

              <div className="space-y-2 rounded border border-amber-700/40 bg-amber-950/20 p-2">
                <div className="flex items-center gap-2 font-mono text-[11px] text-amber-300">
                  Phase 7 · bounded agent (observe → propose; guardrails in
                  code)
                  <button
                    className="rounded bg-amber-700 px-2 py-0.5 text-white disabled:opacity-40"
                    disabled={busy}
                    onClick={() =>
                      void run("run agent", () => runAgent(incident.id, op))
                    }
                  >
                    Run agent
                  </button>
                </div>
                {incident.agent?.runs.slice(-1).map((r) => (
                  <div
                    key={r.runId}
                    className="font-mono text-[10px] text-amber-200"
                  >
                    {r.runId} · {r.reasoner} · {r.outcome} · steps {r.steps} ·
                    rejections {r.rejections} · injections {r.injections}
                    {r.stop
                      ? ` · stopped by ${r.stop.layer}/${r.stop.guard}`
                      : ""}
                    {r.fallbacks?.length
                      ? ` · fallback: ${r.fallbacks.join("; ")}`
                      : ""}
                  </div>
                ))}
                {incident.agent && incident.agent.injections.length > 0 && (
                  <div className="font-mono text-[10px] text-rose-300">
                    injection flagged (treated as data):{" "}
                    {incident.agent.injections
                      .map((f) => `${f.source}:${f.id}`)
                      .join(", ")}
                  </div>
                )}
                {incident.agent && incident.agent.trajectory.length > 0 && (
                  <ol className="list-decimal pl-5 font-mono text-[10px] text-amber-100/80">
                    {incident.agent.trajectory
                      .filter(
                        (s) => s.runId === incident.agent?.runs.at(-1)?.runId,
                      )
                      .map((s) => (
                        <li key={`${s.runId}-${s.step}`}>
                          {s.tool ?? "—"}: {s.reflection}{" "}
                          {s.guardrails
                            .filter((g) => g.verdict !== "pass")
                            .map((g) => `[${g.verdict} ${g.layer}/${g.guard}]`)
                            .join(" ")}
                        </li>
                      ))}
                  </ol>
                )}
              </div>

              <div className="space-y-2 rounded border border-sky-700/40 bg-sky-950/20 p-2">
                <div className="font-mono text-[11px] text-sky-300">
                  Phase 6 · GitOps saga & verification
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    className="rounded bg-sky-700 px-2 py-1 text-white disabled:opacity-40"
                    disabled={busy}
                    title="Runs the dispatched action; the worker may already have"
                    onClick={() => {
                      const key = `exec-${incident.id}-${Date.now().toString(36)}`;
                      setLastExecKey(key);
                      void run("execute action", () =>
                        executeIncidentAction(incident.id, op, key),
                      );
                    }}
                  >
                    Execute
                  </button>
                  <button
                    className="rounded border border-zinc-600 px-2 py-1 disabled:opacity-40"
                    disabled={busy || !lastExecKey}
                    title="Same Idempotency-Key: one effect, action_replayed recorded"
                    onClick={() =>
                      lastExecKey &&
                      void run("replay execute (same key)", () =>
                        executeIncidentAction(incident.id, op, lastExecKey),
                      )
                    }
                  >
                    Replay execute
                  </button>
                  <select
                    className="rounded border border-zinc-700 bg-zinc-950 px-2 py-1 font-mono text-xs"
                    value={after}
                    onChange={(e) => setAfter(e.target.value)}
                  >
                    <option value="A-after">after: healthy</option>
                    <option value="H-after">after: outage (H)</option>
                    <option value="M-after">after: retry storm (M)</option>
                    <option value="M-after-shed">
                      after: shed drained (M)
                    </option>
                  </select>
                  <button
                    className="rounded bg-sky-800 px-2 py-1 text-white disabled:opacity-40"
                    disabled={busy}
                    onClick={() =>
                      void run(`verify with demo-${after}`, () =>
                        verifyWith(incident.id, after),
                      )
                    }
                  >
                    Verify
                  </button>
                </div>
                {incident.saga?.length > 0 && (
                  <ol className="space-y-0.5 font-mono text-[10px]">
                    {incident.saga.map((st, i) => (
                      <li
                        key={i}
                        className={
                          st.status === "failed"
                            ? "text-rose-300"
                            : st.status === "compensated"
                              ? "text-amber-300"
                              : "text-emerald-300"
                        }
                      >
                        {st.status === "compensated" ? "↩ " : "→ "}
                        {st.name}: {st.status}
                        {typeof st.detail.url === "string"
                          ? ` (${st.detail.url})`
                          : ""}
                        {typeof st.detail.reason === "string"
                          ? ` — ${st.detail.reason}`
                          : ""}
                      </li>
                    ))}
                  </ol>
                )}
                {incident.prediction && (
                  <div className="text-[11px] text-amber-300">
                    Regression predicted: {incident.prediction.reason}
                  </div>
                )}
                {incident.verification && (
                  <div className="space-y-0.5 text-[11px]">
                    <div>
                      verdict <b>{incident.verification.verdict}</b>
                      {incident.replays
                        ? ` · action_replayed ×${incident.replays}`
                        : ""}
                    </div>
                    <div
                      className={
                        incident.verification.causeRemoved?.value
                          ? "text-emerald-300"
                          : "text-rose-300"
                      }
                    >
                      cause_removed=
                      {String(incident.verification.causeRemoved?.value)} —{" "}
                      {incident.verification.causeRemoved?.reason}
                    </div>
                    <div
                      className={
                        incident.verification.symptomResolved?.value
                          ? "text-emerald-300"
                          : "text-rose-300"
                      }
                    >
                      symptom_resolved=
                      {String(
                        incident.verification.symptomResolved?.value,
                      )} — {incident.verification.symptomResolved?.reason}
                    </div>
                    <div className="text-zinc-400">
                      hold: {incident.verification.hold?.reason}
                    </div>
                    {incident.verification.retryStorm?.detected && (
                      <div className="text-amber-300">
                        {incident.verification.retryStorm.reason}
                      </div>
                    )}
                  </div>
                )}
                {incident.budget && (
                  <div className="text-[11px] text-zinc-300">
                    Closed · error budget consumed:{" "}
                    {((incident.budget.consumedFraction ?? 0) * 100).toFixed(2)}
                    % ({incident.budget.consumedBadRequests} bad requests)
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div>
              <div className="font-mono text-[11px] text-zinc-400">
                API responses (newest first)
              </div>
              <ul className="mt-1 space-y-1">
                {responses.map((r, i) => (
                  <li
                    key={i}
                    className="rounded border border-zinc-800 px-2 py-1 font-mono text-[10px]"
                  >
                    <span
                      className={
                        r.status >= 400 || r.status === 0
                          ? "text-rose-300"
                          : "text-emerald-300"
                      }
                    >
                      {r.status || "ERR"}
                    </span>{" "}
                    {r.label}
                    <div className="break-all text-zinc-500">
                      {JSON.stringify(r.body)}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <div className="font-mono text-[11px] text-zinc-400">
                Audit timeline (event store)
              </div>
              <ul className="mt-1 max-h-64 space-y-0.5 overflow-y-auto">
                {incident.timeline.map((t) => (
                  <li
                    key={t.version}
                    className="font-mono text-[10px] text-zinc-400"
                  >
                    <span className="text-zinc-600">#{t.version}</span> {t.type}
                    : {t.summary}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </>
      )}
      {!incident && responses.length > 0 && (
        <pre className="whitespace-pre-wrap font-mono text-[10px] text-rose-300">
          {JSON.stringify(responses[0], null, 1)}
        </pre>
      )}
    </section>
  );
}
