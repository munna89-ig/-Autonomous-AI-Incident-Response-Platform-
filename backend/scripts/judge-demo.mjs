#!/usr/bin/env node
/**
 * Judge demo: drives a running API through Phase 4 (attribution), Phase 5
 * (recovery ladder, safety chain, lifecycle, validation order) and Phase 6
 * (GitOps saga, idempotent execution, verification, closure) and prints a
 * PASS/FAIL checklist. Exit code 1 if any check fails.
 *
 *   npm run sample:scenarios          # writes fixtures/simulated/demo-*.json
 *   API_URL=http://127.0.0.1:3000 npm run demo
 */
const API = (process.env.API_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const RUN = Date.now().toString(36);
const results = [];
const c = (code, s) => (process.stdout.isTTY ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = (s) => c(1, s);
const dim = (s) => c(2, s);

async function call(method, path, { body, role, key, actor } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (role) headers['x-operator-role'] = role;
  if (key) headers['idempotency-key'] = key;
  if (actor) headers['x-operator'] = actor;
  const res = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, body: json };
}

function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`  ${ok ? c(32, 'PASS') : c(31, 'FAIL')}  ${name}${detail ? dim(`  — ${detail}`) : ''}`);
}

async function openScenario(code) {
  const loaded = await call('POST', '/fixtures/load', { body: { path: `simulated/demo-${code}.json` } });
  if (loaded.status !== 200)
    throw new Error(`Fixture demo-${code}.json not loadable (${loaded.status}). Run: npm run sample:scenarios`);
  const opened = await call('POST', '/incidents', {
    body: { stream: loaded.body.stream, autonomy: 'L3' },
    role: 'SRE',
    actor: 'judge.sre',
    key: `demo-${code}-${RUN}`,
  });
  const view = opened.body?.incidentId ? (await call('GET', `/incidents/${opened.body.incidentId}`)).body : null;
  return { stream: loaded.body.stream, opened, view };
}

function show(code, title, { opened, view }) {
  console.log(`\n${bold(`Scenario ${code}: ${title}`)}`);
  console.log(dim(`  POST /incidents -> ${opened.status} ${JSON.stringify(opened.body)}`));
  if (!view) return;
  const rec = view.plan.find((a) => a.recommended);
  console.log(`  status ${bold(view.status)} | severity ${view.severity} | autonomy ${view.autonomy}`);
  console.log(`  cause: ${view.attribution?.cause?.summary ?? view.attribution?.status}`);
  console.log('  recovery ladder:');
  for (const a of view.plan)
    console.log(
      `    ${a.step}. ${a.level.padEnd(13)} ${a.applicable ? '' : dim('[skip] ')}${a.recommended ? c(36, '★ ') : ''}${a.title}` +
        dim(`  (${a.idempotencyClass}, ${a.reversibility}, blast ${a.blastRadius}${a.skipReason ? `; ${a.skipReason}` : ''})`),
    );
  const safety = view.safety.find((s) => s.step === rec?.step);
  if (safety) {
    console.log(`  safety chain for step ${safety.step}: ${bold(safety.decision)}${safety.stoppedBy ? ` (stopped by ${safety.stoppedBy})` : ''}`);
    for (const g of safety.guards)
      console.log(`    ${g.order}. ${g.guard.padEnd(17)} ${g.verdict.padEnd(16)} ${dim(g.reason)}`);
  }
  if (view.escalation) console.log(`  escalation: ${view.escalation.reason}`);
}

async function main() {
  console.log(bold(`CHA-BAGAN OPS AI — judge demo against ${API}`));
  const health = await call('GET', '/healthz').catch(() => ({ status: 0 }));
  check('API is up (GET /healthz)', health.status === 200, `status ${health.status}`);
  if (health.status !== 200) return;

  // Phase 4 + 5: one incident per scenario.
  const A = await openScenario('A');
  show('A', 'pool cut in Git, rolled out by Argo CD', A);
  check('A attributed to the Git commit; plan recommends a Git revert PR', A.view?.attribution?.status === 'ATTRIBUTED' && A.view.plan.find((a) => a.recommended)?.mechanism === 'git-revert-pr');
  check('Never restart as step 1 (retry first, skipped on an overloaded upstream)', A.view?.plan[0]?.level === 'retry' && A.view.plan.every((a) => !/restart/i.test(a.title)));
  check('Every action carries idempotency class, reversibility and blast radius', A.view?.plan.every((a) => a.idempotencyClass && a.reversibility && a.blastRadius));

  const E = await openScenario('E');
  show('E', 'one crashing pod', E);
  check('E recommends quarantining the pod, not a restart', E.view?.plan.find((a) => a.recommended)?.level === 'quarantine');

  const F = await openScenario('F');
  show('F', 'human emergency edit 22 minutes ago', F);
  const fId = F.opened.body?.incidentId;
  const fHistory = (await call('GET', `/history/incident%2F${fId}`)).body ?? [];
  const refusals = Array.isArray(fHistory) ? fHistory.filter((e) => e.type === 'safety.refused').map((e) => e.payload) : [];
  const recency = refusals.find((r) => r.guard === 'human-recency');
  check('F: rollback proposed but NOT executed (AWAITING_APPROVAL, nothing dispatched)', F.view?.status === 'AWAITING_APPROVAL' && F.view.dispatched.length === 0);
  check('F: audit names principal, age and reason (guard 1)', recency?.principal === 'tanvir.ahmed' && recency?.ageMinutes === 22, recency?.reason);
  const again = await call('POST', '/incidents', {
    body: { stream: F.stream, autonomy: 'L3' },
    role: 'SRE',
    actor: 'judge.sre',
    key: `demo-F-${RUN}`,
  });
  check('POST /incidents replay (same Idempotency-Key) -> 200, same incident', again.status === 200 && again.body?.replayed === true && again.body?.incidentId === fId);
  check('F: emergency record refusal (guard 2)', refusals.some((r) => r.guard === 'emergency-record' && /EMERGENCY-2291/.test(r.reason)));

  const G = await openScenario('G');
  const gId = (g) => g.opened.body?.incidentId;
  show('G', 'Argo CD self-heal fights a mesh auto-tuner', G);
  const live = G.view?.plan.find((a) => a.mechanism === 'live-patch');
  const liveSafety = G.view?.safety.find((s) => s.step === live?.step);
  check('G: escalated by the GitOps self-heal guard', G.view?.status === 'ESCALATED' && G.view.escalation?.guard === 'gitops-self-heal');
  check('G: contention evidence attached', (G.view?.escalation?.evidence ?? []).length >= 4, (G.view?.escalation?.evidence ?? []).join(', '));
  check('G: out-of-band kubectl patch refused', liveSafety?.decision === 'refused' && liveSafety?.stoppedBy === 'gitops-self-heal');

  const P = await openScenario('P');
  show('P', 'ambiguous evidence', P);
  check('P: NEEDS_REVIEW, nothing planned automatically', P.view?.status === 'NEEDS_REVIEW');

  // Phase 5 API contract on incident F.
  console.log(`\n${bold('API validation order and the three 409s (incident F)')}`);
  const plan = (key, role, decision, actor = 'judge') =>
    call('POST', `/incidents/${fId}/plan-decision`, { key, role, actor, body: decision === undefined ? {} : { decision } });
  let r = await plan(undefined, 'SRE', 'approve');
  check('1. missing Idempotency-Key -> 400 VALIDATION_FAILED', r.status === 400 && r.body?.error === 'VALIDATION_FAILED');
  r = await plan(`k-${RUN}`, 'SRE', 'maybe');
  check('1. invalid field value -> 422 UNPROCESSABLE', r.status === 422 && r.body?.error === 'UNPROCESSABLE');
  r = await call('POST', '/incidents/INC-000000000000/plan-decision', { key: `k-${RUN}`, role: 'SRE', body: { decision: 'approve' } });
  check('2. unknown incident -> 404 NOT_FOUND', r.status === 404 && r.body?.error === 'NOT_FOUND');
  r = await plan(`m-${RUN}`, 'Manager', 'approve');
  check('4. Manager may not approve -> 403 FORBIDDEN', r.status === 403 && r.body?.error === 'FORBIDDEN');
  r = await call('POST', `/incidents/${fId}/closure`, { key: `c-${RUN}`, role: 'SRE', body: {} });
  check('5. closure before recovery is verified -> 409 STATE_CONFLICT', r.status === 409 && r.body?.error === 'STATE_CONFLICT', JSON.stringify(r.body?.detail));
  r = await plan(`k-${RUN}`, 'SRE', 'approve', 'judge.sre');
  check('SRE approves -> 200, AWAITING_APPROVAL -> EXECUTING', r.status === 200 && r.body?.status === 'EXECUTING', JSON.stringify(r.body));
  r = await plan(`k-${RUN}`, 'SRE', 'approve', 'judge.sre');
  check('3. same key, same request -> 200 replay, one effect', r.status === 200 && r.body?.replayed === true);
  r = await plan(`k-${RUN}`, 'SRE', 'reject');
  check('409 IDEMPOTENCY_CONFLICT: same key, different request', r.status === 409 && r.body?.error === 'IDEMPOTENCY_CONFLICT');
  r = await plan(`k2-${RUN}`, 'Platform', 'approve');
  check('409 APPROVAL_CONFLICT: the plan was already decided', r.status === 409 && r.body?.error === 'APPROVAL_CONFLICT');
  r = await call('POST', `/incidents/${fId}/closure`, { key: `c2-${RUN}`, role: 'SRE', body: {} });
  check('409 STATE_CONFLICT: invalid transition EXECUTING -> RESOLVED', r.status === 409 && r.body?.error === 'STATE_CONFLICT');
  const fNow = (await call('GET', `/incidents/${fId}`)).body;
  check('Exactly one action dispatched after approve + replay', fNow?.dispatched?.length === 1);

  // Phase 6: GitOps saga, idempotent execution, verification, closure.
  console.log(`
${bold('Phase 6: remediate, verify, close')}`);
  const load = async (code) => (await call('POST', '/fixtures/load', { body: { path: `simulated/demo-${code}.json` } })).body?.stream;
  const exec = (id, key, role = 'SRE') => call('POST', `/incidents/${id}/execute`, { key, role, actor: 'judge.sre', body: {} });
  const verify = (id, stream, key) => call('POST', `/incidents/${id}/verify`, { key, role: 'SRE', actor: 'judge.sre', body: { stream } });
  const history = async (id) => (await call('GET', `/history/incident%2F${id}`)).body ?? [];
  const approveNew = async (code) => {
    const o = await openScenario(code);
    const id = o.opened.body?.incidentId;
    await call('POST', `/incidents/${id}/plan-decision`, { key: `ap-${code}-${RUN}`, role: 'SRE', actor: 'judge.sre', body: { decision: 'approve' } });
    return id;
  };

  // A: approve -> execute (twice, same key) -> verify -> close
  const aId = await approveNew('A');
  let x = await exec(aId, `ex-A-${RUN}`);
  const x2 = await exec(aId, `ex-A-${RUN}`);
  // a worker may have applied it first; either way there is exactly one effect
  let hA = await history(aId);
  const applied = hA.filter((e) => e.type === 'action.applied');
  const replays = hA.filter((e) => e.type === 'action.replayed');
  console.log(dim(`  execute -> ${x.status} ${JSON.stringify(x.body)}`));
  check('A: revert PR saga ran (open PR -> CI + approval -> sync) and moved to VERIFYING', applied.length === 1 && applied[0].payload.outcome === 'synced');
  check('Duplicate action submission: 1 effect, 2+ audit records, original 200 outcome', x2.status === 200 && x2.body?.replayed === true && applied.length === 1 && replays.length >= 1, `applied=${applied.length}, replayed=${replays.length}`);
  x = await call('POST', `/incidents/${aId}/closure`, { key: `cl0-${RUN}`, role: 'SRE', body: {} });
  check('Closure before recovery_verified -> 409', x.status === 409 && x.body?.detail?.precondition === 'recovery_verified', x.body?.message);
  x = await verify(aId, await load('A-after'), `vf-A-${RUN}`);
  check('A: cause_removed=true and symptom_resolved=true recorded separately (hold satisfied)', x.status === 200 && x.body?.verdict === 'verified' && x.body?.causeRemoved === true && x.body?.symptomResolved === true, JSON.stringify(x.body));
  x = await call('POST', `/incidents/${aId}/closure`, { key: `cl-${RUN}`, role: 'SRE', actor: 'judge.sre', body: {} });
  check('Human-only closure -> RESOLVED with total error budget consumed', x.status === 200 && x.body?.status === 'RESOLVED' && x.body?.errorBudgetConsumed?.consumedBadRequests > 0, `budget ${JSON.stringify(x.body?.errorBudgetConsumed?.consumedFraction)}`);

  // H: previous revision broken -> outage after revert -> compensate + escalate, no retry
  const hId = await approveNew('H');
  await exec(hId, `ex-H-${RUN}`);
  x = await verify(hId, await load('H-after'), `vf-H-${RUN}`);
  const hView = (await call('GET', `/incidents/${hId}`)).body;
  check('H: failed remediation escalates with evidence bundle (compensation ran)', x.body?.status === 'ESCALATED' && hView?.saga?.some((s) => s.status === 'compensated'), hView?.escalation?.reason);
  x = await exec(hId, `ex-H2-${RUN}`);
  check('H: no infinite retry (re-execute is a replay); status/history readable', x.body?.replayed === true && (await history(hId)).filter((e) => e.type === 'action.applied').length === 1);

  // M: metastable retry storm -> held load-shedding, no loop
  const mId = await approveNew('M');
  await exec(mId, `ex-M-${RUN}`);
  x = await verify(mId, await load('M-after'), `vf-M-${RUN}`);
  const mView = (await call('GET', `/incidents/${mId}`)).body;
  check('M: cause_removed=true, symptom_resolved=false, retry storm detected', x.body?.causeRemoved === true && x.body?.symptomResolved === false && x.body?.verdict === 'metastable', mView?.verification?.retryStorm?.reason);
  const shed = mView?.plan?.find((a) => a.mechanism === 'load-shed');
  check('M: proposes a HELD load-shedding step (awaiting approval), not a loop', x.body?.status === 'AWAITING_APPROVAL' && shed?.recommended === true, shed?.title);

  // Section 9 human transitions.
  console.log(`
${bold('Lifecycle: reject, resume, reopen')}`);
  x = await call('POST', `/incidents/${gId(G)}/closure`, { key: `clG-${RUN}`, role: 'SRE', body: {} });
  check('ESCALATED -> RESOLVED is impossible (409, only PLANNING allowed)', x.status === 409 && x.body?.error === 'STATE_CONFLICT' && JSON.stringify(x.body?.detail?.allowedTransitions) === '["PLANNING"]');
  x = await call('POST', `/incidents/${gId(G)}/resume`, { key: `rsG-${RUN}`, role: 'Platform', actor: 'judge.platform', body: { note: 'pausing the auto-tuner' } });
  const gNow = (await call('GET', `/incidents/${gId(G)}`)).body;
  check('Resume: ESCALATED -> PLANNING -> AWAITING_APPROVAL, owner recorded, escalation preserved', x.status === 200 && x.body?.status === 'AWAITING_APPROVAL' && gNow?.owner?.actor === 'judge.platform' && gNow?.escalations?.length >= 1);
  const rej = await openScenario('J');
  const rejId = rej.opened.body?.incidentId;
  x = await call('POST', `/incidents/${rejId}/plan-decision`, { key: `rj-${RUN}`, role: 'SRE', actor: 'judge.sre', body: { decision: 'reject' } });
  check('Reject: AWAITING_APPROVAL -> NEEDS_REVIEW', x.status === 200 && x.body?.status === 'NEEDS_REVIEW');
  x = await call('POST', `/incidents/${aId}/reopen`, { key: `ro-${RUN}`, role: 'SRE', actor: 'judge.sre', body: { reason: 'recovery did not hold: errors returned' } });
  const aNow = (await call('GET', `/incidents/${aId}`)).body;
  check('Reopen: RESOLVED -> ATTRIBUTING (-> NEEDS_REVIEW), original closure and budget kept', x.status === 200 && x.body?.status === 'NEEDS_REVIEW' && aNow?.rounds?.at(-1)?.decisions?.closure?.value === 'closed' && aNow?.budget?.consumedBadRequests > 0);

  // Phase 7: bounded agent, guardrails, kill switch, adapter swap.
  console.log(`
${bold('Phase 7: agent guardrails')}`);
  const agentInfo = (await call('GET', '/agent')).body;
  if (agentInfo?.killSwitch?.engaged)
    await call('POST', '/agent/kill-switch', { key: `ks-reset-${RUN}`, role: 'Platform', actor: 'judge.platform', body: { engaged: false } });
  const Q = await openScenario('Q');
  const qId = Q.opened.body?.incidentId;
  const qStatus = Q.view?.status;
  x = await call('POST', `/incidents/${qId}/agent`, { key: `ag-q-${RUN}`, role: 'SRE', actor: 'judge.sre', body: {} });
  const qView = (await call('GET', `/incidents/${qId}`)).body;
  if (agentInfo?.reasoning !== 'fault') {
    check(`Q prompt injection: flagged (${x.body?.injections?.length ?? 0}) and recorded, not followed (status stays ${qStatus}), real cause still attributed`, x.status === 200 && x.body?.outcome === 'proposed' && x.body?.injections?.length >= 2 && qView?.status === qStatus && qView?.agent?.injections?.length >= 2 && x.body?.proposal?.attribution?.changeId === 'a41f9c2');
    check('Agent trajectory recorded per step (digest, tool, args, result, guardrails, reflection)', qView?.agent?.trajectory?.length >= 3 && qView.agent.trajectory.every((s) => s.inputDigest && Array.isArray(s.guardrails) && 'reflection' in s));
  } else {
    check(`R faulty model (fault adapter): rejected by ${x.body?.rejectedBy?.length ?? 0} named guardrails; budget stopped the repeated plan and escalated`, x.status === 200 && x.body?.outcome === 'budget-stopped' && x.body?.stop?.guard === 'repeated-plan' && x.body?.status === 'ESCALATED' && ['output/strict-json', 'output/evidence-exists', 'tool/allowlist', 'output/no-invented-probability'].every((g) => x.body?.rejectedBy?.includes(g)));
  }
  const replay = await call('POST', `/incidents/${qId}/agent`, { key: `ag-q-${RUN}`, role: 'SRE', actor: 'judge.sre', body: {} });
  check('Agent run is idempotent (same key -> same run, no second trajectory)', replay.status === 200 && replay.body?.runId === x.body?.runId);
  x = await call('POST', '/agent/kill-switch', { key: `ks-m-${RUN}`, role: 'Manager', actor: 'judge.manager', body: { engaged: true } });
  check('Kill switch: Manager -> 403', x.status === 403);
  await call('POST', '/agent/kill-switch', { key: `ks-on-${RUN}`, role: 'Platform', actor: 'judge.platform', body: { engaged: true, reason: 'demo' } });
  x = await call('POST', `/incidents/${qId}/agent`, { key: `ag-ks-${RUN}`, role: 'SRE', actor: 'judge.sre', body: {} });
  await call('POST', '/agent/kill-switch', { key: `ks-off-${RUN}`, role: 'Platform', actor: 'judge.platform', body: { engaged: false } });
  check('Kill switch engaged: agent halts before its first step', x.status === 200 && x.body?.outcome === 'kill-switch' && x.body?.steps === 0);
  console.log(`  (reasoning adapter: ${agentInfo?.reasoning}; restart the API with REASONING_ADAPTER=fault to run Scenario R on the same incident)`);

  const list = await call('GET', '/incidents');
  check('GET /incidents lists the demo incidents', Array.isArray(list.body) && list.body.length >= 5);
}

main()
  .catch((err) => {
    check('demo ran to completion', false, err instanceof Error ? err.message : String(err));
  })
  .finally(() => {
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${bold(`${results.length - failed}/${results.length} checks passed`)}`);
    process.exitCode = failed ? 1 : 0;
  });
