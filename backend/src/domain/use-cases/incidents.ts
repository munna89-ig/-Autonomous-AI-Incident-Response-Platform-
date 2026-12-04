import type {
  DomainEvent,
  Fields,
  Json,
} from '../entities/audit-event.entity.js';
import type { AttributionPolicy } from '../attribution/analyze.js';
import type { Citation } from '../attribution/attribute.js';
import {
  CommandError,
  decideOutcome,
  handleCommand,
  type CommandName,
  type CommandRequest,
} from '../incident/commands.js';
import {
  canonical,
  ev,
  fnv1a,
  incidentStream,
  OPERATOR_ROLES,
  project,
  type Actor,
  type OperatorRole,
} from '../incident/incident.js';
import type { AuditStore } from '../ports/driven/audit-store.port.js';
import type { ChangeEventQuery } from '../ports/driven/change-event.port.js';
import type { Clock } from '../ports/driven/clock.port.js';
import type { Reasoning } from '../ports/driven/reasoning.port.js';
import type { Evidence } from '../entities/observation.entity.js';
import { runAgentAndPersist } from './agent.js';
import { safetyFacts } from '../safety-chain/facts.js';
import {
  AUTONOMY_LEVELS,
  type AutonomyLevel,
  type SafetyPolicy,
} from '../safety-chain/guards.js';
import { planRecovery } from '../safety-chain/recovery-ladder.js';
import type { SloPolicy } from '../slo/policy.js';
import type { IncidentStatus } from '../state-machine/incident-status.enum.js';
import { attributeStream, type AttributionCatalog } from './attribution.js';
import { StreamNotFoundError } from './slo-evaluation.js';

export interface IncidentDeps {
  store: AuditStore;
  clock: Clock;
  changes?: ChangeEventQuery;
  reasoning?: Reasoning;
  /**
   * When given, the automatic first agent run is handed to this scheduler and
   * the incident is returned as soon as it is persisted, so opening never
   * waits on a remote model. Without it the run happens inline.
   */
  defer?: (task: () => Promise<unknown>) => void;
}

export interface IncidentOptions {
  sloPolicy: (service: string | undefined) => Promise<SloPolicy>;
  catalog: AttributionCatalog;
  attribution: AttributionPolicy & { lookbackHours: number };
  safety: SafetyPolicy;
  levels: readonly string[];
  defaultAutonomy: AutonomyLevel;
  link: (
    stream: string,
    kind: Citation['kind'],
    id: string,
  ) => string | undefined;
}

const OPENERS: readonly OperatorRole[] = ['SRE', 'Platform', 'Service Owner'];
const PLATFORM: Actor = { name: 'cha-bagan-ops', role: 'platform' };

function openRequest(req: CommandRequest) {
  const body: Fields =
    req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body as Fields)
      : {};
  const missing: string[] = [];
  const wrongType: string[] = [];
  if (typeof req.idempotencyKey !== 'string' || !req.idempotencyKey)
    missing.push('Idempotency-Key');
  if (typeof req.role !== 'string' || !req.role)
    missing.push('X-Operator-Role');
  if (body.stream === undefined) missing.push('stream');
  else if (typeof body.stream !== 'string' || !body.stream.trim())
    wrongType.push('stream');
  for (const f of ['service', 'autonomy'])
    if (body[f] !== undefined && typeof body[f] !== 'string') wrongType.push(f);
  if (missing.length || wrongType.length)
    throw new CommandError('VALIDATION_FAILED', 'Missing or mistyped fields', {
      missing,
      wrongType,
    });
  const invalid: Fields = {};
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(req.idempotencyKey as string))
    invalid['Idempotency-Key'] = { got: req.idempotencyKey as string };
  if (!OPERATOR_ROLES.includes(req.role as OperatorRole))
    invalid['X-Operator-Role'] = {
      got: req.role as string,
      allowed: [...OPERATOR_ROLES],
    };
  if (
    body.autonomy !== undefined &&
    !AUTONOMY_LEVELS.includes(body.autonomy as AutonomyLevel)
  )
    invalid.autonomy = { got: body.autonomy, allowed: [...AUTONOMY_LEVELS] };
  if (Object.keys(invalid).length)
    throw new CommandError(
      'UNPROCESSABLE',
      'Field values are not allowed',
      invalid,
    );
  return {
    key: req.idempotencyKey as string,
    stream: (body.stream as string).trim(),
    service: body.service as string | undefined,
    autonomy: body.autonomy as AutonomyLevel | undefined,
    actor: {
      name:
        typeof req.actor === 'string' && req.actor.trim()
          ? req.actor.trim().slice(0, 64)
          : 'anonymous',
      role: req.role as OperatorRole,
      ...(typeof req.actorUserId === 'string' && req.actorUserId.trim()
        ? { userId: req.actorUserId.trim().slice(0, 128) }
        : {}),
      ...(typeof req.teamId === 'string' && req.teamId.trim()
        ? { teamId: req.teamId.trim().slice(0, 64) }
        : {}),
    } satisfies Actor,
    fingerprint: canonical({
      command: 'open',
      body: {
        stream: body.stream,
        service: body.service ?? null,
        autonomy: body.autonomy ?? null,
      },
    }),
  };
}

/**
 * Detect -> Attribute -> Decide for a stored fixture stream, written to the
 * incident stream in one transaction with its outbox messages. Validation
 * follows the same order as every other command.
 */
export async function openIncident(
  deps: IncidentDeps,
  req: CommandRequest,
  o: IncidentOptions,
) {
  const r = openRequest(req);
  const firstEvent = (await deps.store.read(r.stream))[0];
  if (firstEvent?.type !== 'fixture.loaded')
    throw new CommandError('NOT_FOUND', 'Fixture stream not found', {
      stream: r.stream,
    });
  const id = `INC-${fnv1a(`${r.stream}|${r.key}`).slice(0, 12)}`;
  const existing = project(id, await deps.store.read(incidentStream(id)));
  if (existing) {
    const prior = existing.commands[r.key];
    if (prior && prior.fingerprint === r.fingerprint)
      return {
        replayed: true,
        created: false,
        result: { ...prior.result, replayed: true },
      };
    throw new CommandError(
      'IDEMPOTENCY_CONFLICT',
      'Idempotency-Key was already used with a different request',
      { idempotencyKey: r.key, incidentId: id },
    );
  }
  if (!OPENERS.includes(r.actor.role))
    throw new CommandError(
      'FORBIDDEN',
      `Role ${r.actor.role} may not open incidents`,
      { role: r.actor.role, allowedRoles: [...OPENERS] },
    );

  let sloPolicy: SloPolicy;
  try {
    sloPolicy = await o.sloPolicy(r.service);
  } catch {
    throw new CommandError('NOT_FOUND', 'Unknown service', {
      service: r.service ?? null,
    });
  }
  const analysis = await attributeStream(
    { store: deps.store, changes: deps.changes },
    r.stream,
    {
      sloPolicy,
      catalog: o.catalog,
      policy: o.attribution,
      link: o.link,
    },
  ).catch((err: unknown) => {
    if (err instanceof StreamNotFoundError)
      throw new CommandError('NOT_FOUND', 'Fixture stream not found', {
        stream: r.stream,
      });
    throw err;
  });

  if (
    analysis.attribution.status === 'NO_FAILURES' &&
    analysis.severity.level === 'SEV-3'
  )
    return {
      replayed: false,
      created: false,
      result: {
        incidentId: null,
        stream: r.stream,
        stopped: 'Detect',
        reason: 'nothing user-visible: no incident opened',
        severity: analysis.severity.level,
      } as Fields,
    };

  const end = analysis.changeWindow?.end
    ? Date.parse(analysis.changeWindow.end)
    : NaN;
  const incidentClock = Number.isFinite(end) ? end : deps.clock.now().getTime();
  const autonomy = r.autonomy ?? o.defaultAutonomy;
  const facts = safetyFacts(
    (await deps.store.read(r.stream))[0].payload.evidence ?? null,
    analysis.changeHistory.events,
    incidentClock,
  );
  const teams = Object.fromEntries(
    [...o.catalog.services].map(([s, info]) => [s, info.team]),
  );
  const plan = planRecovery(id, analysis, {
    apps: facts.apps,
    teams,
    levels: o.levels,
  });

  const events: DomainEvent[] = [];
  let status: IncidentStatus = 'DETECTED';
  const move = (to: IncidentStatus, reason: string) => {
    events.push(ev.transitioned(status, to, reason, PLATFORM));
    status = to;
  };
  events.push(
    ev.detected({
      incidentId: id,
      fixtureStream: r.stream,
      service: analysis.blastRadius.origin ?? sloPolicy.service,
      severity: analysis.severity.level,
      autonomy,
      detectedAt: new Date(incidentClock).toISOString(),
      incidentClock,
      actor: r.actor,
    }),
  );
  move('ATTRIBUTING', `opened by ${r.actor.name} (${r.actor.role})`);
  events.push(
    ev.attribution(
      JSON.parse(
        JSON.stringify({
          ...analysis.attribution,
          candidates: analysis.candidates.slice(0, 5),
          searched: analysis.changeHistory.searched,
          severity: analysis.severity,
        }),
      ) as Json,
      JSON.parse(JSON.stringify(analysis.blastRadius)) as Json,
    ),
  );
  const attributed = analysis.attribution.status === 'ATTRIBUTED';
  move(
    attributed ? 'ATTRIBUTED' : 'NEEDS_REVIEW',
    attributed
      ? (analysis.attribution.cause?.summary ?? 'attributed')
      : `declined: ${analysis.attribution.declineReasons.join('; ') || 'insufficient evidence'}`,
  );
  events.push(ev.plan(plan, facts));
  const messages: DomainEvent[] = [];
  let decision: string | null = null;
  if (attributed) {
    move('PLANNING', 'recovery ladder proposed');
    const out = decideOutcome({
      from: status,
      plan,
      facts,
      autonomy,
      approval: 'none',
      executedKeys: [],
      policy: o.safety,
    });
    events.push(...out.events);
    messages.push(...out.messages);
    status = out.status;
    decision = out.decision;
  } else
    messages.push({
      type: 'review.requested',
      payload: { incidentId: id, reasons: analysis.attribution.declineReasons },
    });

  const recommended = plan.find((a) => a.recommended);
  const result: Fields = {
    incidentId: id,
    status,
    decision,
    severity: analysis.severity.level,
    attribution: analysis.attribution.status,
    cause: analysis.attribution.cause?.summary ?? null,
    recommendedStep: recommended
      ? `${recommended.step}. ${recommended.level}: ${recommended.title}`
      : null,
  };
  events.push(ev.accepted('open', r.key, r.fingerprint, result));
  messages.push({ type: 'incident.opened', payload: result });
  const stored = await deps.store.append({
    stream: incidentStream(id),
    expectedVersion: 0,
    key: r.key,
    fingerprint: r.fingerprint,
    events,
    messages,
    result,
  });

  // Automatic bounded agent run when a Reasoning adapter is wired (respects Kill Switch & all 5 guardrails).
  if (deps.reasoning) {
    const agentEvidence: Evidence[] = [];
    for (const c of analysis.attribution.evidence.slice(0, 12)) {
      agentEvidence.push({
        id: c.id,
        source: c.kind,
        timestamp: new Date(incidentClock).toISOString(),
        attributes: {
          detail: c.detail,
          ...(c.link ? { link: c.link } : {}),
        },
      });
    }
    for (const ch of analysis.changeHistory.events.slice(0, 8)) {
      agentEvidence.push({
        id: ch.id,
        source: ch.source,
        timestamp: new Date(incidentClock).toISOString(),
        attributes: {
          controlPlaneObject: ch.object,
          commit: ch.id,
          message: ch.message ?? '',
        },
      });
    }
    const runAgent = () =>
      runAgentAndPersist(
        { store: deps.store, clock: deps.clock, reasoning: deps.reasoning! },
        {
          incidentId: id,
          service: analysis.blastRadius.origin ?? sloPolicy.service,
          autonomy,
          evidence: agentEvidence,
          idempotencyKey: `auto-${id}`,
        },
      );
    if (deps.defer) {
      deps.defer(runAgent);
      return {
        replayed: false,
        created: true,
        result: {
          ...stored,
          agentRun: { runId: `auto-${id}`, status: 'started' },
        } as Fields,
      };
    }
    const agentRes = await runAgent();
    return {
      replayed: false,
      created: true,
      result: {
        ...stored,
        agentRun: {
          runId: agentRes.runId,
          adapter: agentRes.adapter.adapter,
          outcome: agentRes.outcome,
          steps: agentRes.trajectory.length,
          promptInjectionsFlagged: agentRes.promptInjections.length,
          reusedCorrectionIds: agentRes.reusedCorrectionIds,
        },
      } as Fields,
    };
  }

  return { replayed: false, created: true, result: stored };
}

export async function readIncident(store: AuditStore, id: string) {
  if (!/^INC-[0-9a-f]{12}$/.test(id))
    throw new CommandError('NOT_FOUND', `Incident ${id} not found`, {
      incidentId: id,
    });
  const view = project(id, await store.read(incidentStream(id)));
  if (!view)
    throw new CommandError('NOT_FOUND', `Incident ${id} not found`, {
      incidentId: id,
    });
  const { commands: _commands, ...rest } = view;
  return rest;
}

export async function commandIncident(
  deps: IncidentDeps,
  command: CommandName,
  id: string,
  req: CommandRequest,
  policy: SafetyPolicy,
) {
  const view = /^INC-[0-9a-f]{12}$/.test(id)
    ? project(id, await deps.store.read(incidentStream(id)))
    : undefined;
  const out = handleCommand(command, id, view, req, {
    now: deps.clock.now(),
    policy,
  });
  if (out.replayed) return out;
  try {
    const result = await deps.store.append({
      stream: incidentStream(id),
      expectedVersion: out.expectedVersion,
      key: out.key,
      fingerprint: out.fingerprint,
      events: out.events,
      messages: out.messages,
      result: out.result,
    });
    return { replayed: false, result };
  } catch (err) {
    if (err instanceof Error && /version conflict/i.test(err.message))
      throw new CommandError(
        'STATE_CONFLICT',
        'The incident changed concurrently; re-read and retry',
        { incidentId: id },
      );
    if (err instanceof Error && /Idempotency key reused/i.test(err.message))
      throw new CommandError(
        'IDEMPOTENCY_CONFLICT',
        'Idempotency-Key was already used with a different request',
        { idempotencyKey: out.key },
      );
    throw err;
  }
}
