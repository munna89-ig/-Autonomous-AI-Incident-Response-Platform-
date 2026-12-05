import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Post,
} from '@nestjs/common';
import type { Evidence } from '../../../../domain/entities/observation.entity.js';
import type { AuditStore } from '../../../../domain/ports/driven/audit-store.port.js';
import type { CatalogQuery } from '../../../../domain/ports/driven/catalog-query.port.js';
import type { Clock } from '../../../../domain/ports/driven/clock.port.js';
import type { SelfObservabilityPort } from '../../../../domain/ports/driven/observability.port.js';
import type { Reasoning } from '../../../../domain/ports/driven/reasoning.port.js';
import type { TokenService } from '../../../../domain/ports/driven/auth-tokens.port.js';
import type { UserRepository } from '../../../../domain/ports/driven/user-repository.port.js';
import { readIncident } from '../../../../domain/use-cases/incidents.js';
import {
  assertIdentityPermission,
  requireMutatingIdentity,
} from '../auth-context.js';
import { TOKENS } from '../../../../domain/ports/tokens.js';
import {
  AUTONOMY_LEVELS,
  type AutonomyLevel,
} from '../../../../domain/safety-chain/guards.js';
import {
  buildIncidentPir,
  editIncidentPlan,
  enforceApprovalTimeout,
  getCalibrationReport,
  getKillSwitchState,
  readAgentTrajectory,
  recordOperatorCorrection,
  runAgentAndPersist,
  setKillSwitch,
  takeOverIncidentAgent,
} from '../../../../domain/use-cases/agent.js';
import { agentConfig } from '../../../../config/config.loader.js';
import { buildReasoningAdapter } from '../../../../reasoning.module.js';
import { CriticalAlertDispatcher } from '../critical-alert-dispatcher.service.js';

@Controller('agent')
export class AgentController {
  constructor(
    @Inject(TOKENS.auditStore) private readonly store: AuditStore,
    @Inject(TOKENS.catalog) private readonly catalog: CatalogQuery,
    @Inject(TOKENS.clock) private readonly clock: Clock,
    @Inject(TOKENS.reasoning) private readonly reasoning: Reasoning,
    @Inject(TOKENS.observability)
    private readonly meta: SelfObservabilityPort,
    @Inject(TOKENS.users) private readonly users: UserRepository,
    @Inject(TOKENS.tokens) private readonly tokens: TokenService,
    @Optional() private readonly alerts?: CriticalAlertDispatcher,
  ) {}

  private async serviceTeams(serviceId: string): Promise<string[]> {
    const services = await this.catalog.services();
    const match = services.find((s) => s.id === serviceId);
    return match?.team ? [match.team] : [];
  }

  private async incidentTeams(incidentId: string): Promise<string[]> {
    const view = await readIncident(this.store, incidentId).catch(() => null);
    if (!view?.service) return [];
    return this.serviceTeams(view.service);
  }

  @Get('status') async status() {
    const cfg = agentConfig();
    const active = buildReasoningAdapter();
    const killSwitch = await getKillSwitchState(this.store);
    return {
      configuredAdapter: cfg.reasoning,
      adapterStatus: active.status
        ? active.status()
        : (this.reasoning.status?.() ?? { adapter: cfg.reasoning }),
      killSwitch,
      budget: cfg.budget,
    };
  }

  @Post('run')
  @HttpCode(200)
  async run(
    @Headers() headers: Record<string, string | undefined>,
    @Body() body: Record<string, unknown>,
  ) {
    const identity = await requireMutatingIdentity(
      headers,
      this.users,
      this.tokens,
    );
    if (identity.operatorRole === 'Manager') {
      throw new ForbiddenException('Role Manager may not trigger agent runs');
    }
    if (!body || typeof body !== 'object') {
      throw new BadRequestException('Expected JSON body');
    }
    const incidentId =
      typeof body.incidentId === 'string' && body.incidentId.trim()
        ? body.incidentId.trim().slice(0, 64)
        : 'INC-adhoc';
    const service =
      typeof body.service === 'string' && body.service.trim()
        ? body.service.trim().slice(0, 64)
        : 'payments-api';
    const autonomy =
      typeof body.autonomy === 'string' &&
      AUTONOMY_LEVELS.includes(body.autonomy as AutonomyLevel)
        ? (body.autonomy as AutonomyLevel)
        : 'L1';

    if (Array.isArray(body.evidence) && body.evidence.length > 100) {
      throw new BadRequestException('Evidence batch exceeds maximum of 100 items');
    }
    const evidence: Evidence[] = Array.isArray(body.evidence)
      ? body.evidence
          .filter((item): item is Record<string, unknown> =>
            Boolean(item && typeof item === 'object' && !Array.isArray(item)),
          )
          .map((item, idx) => {
            const rawAttrs =
              item.attributes &&
              typeof item.attributes === 'object' &&
              !Array.isArray(item.attributes)
                ? { ...(item.attributes as Evidence['attributes']) }
                : {};
            if (typeof item.summary === 'string' && rawAttrs.summary === undefined) {
              rawAttrs.summary = item.summary;
            }
            if (typeof item.kind === 'string' && rawAttrs.kind === undefined) {
              rawAttrs.kind = item.kind;
            }
            return {
              id:
                typeof item.id === 'string' && item.id.trim()
                  ? item.id.trim()
                  : `ev:${idx + 1}`,
              source: typeof item.source === 'string' ? item.source : 'api',
              timestamp:
                typeof item.timestamp === 'string'
                  ? item.timestamp
                  : this.clock.now().toISOString(),
              attributes: rawAttrs,
              ...(typeof item.link === 'string' ? { link: item.link } : {}),
            };
          })
      : [];

    const cfg = agentConfig();
    const requestedAdapter =
      typeof body.adapter === 'string' &&
      ['rules', 'llm', 'fault'].includes(body.adapter)
        ? (body.adapter as 'rules' | 'llm' | 'fault')
        : undefined;
    const adapter = buildReasoningAdapter(requestedAdapter);
    const startMs = Date.now();
    const out = await runAgentAndPersist(
      { store: this.store, clock: this.clock, reasoning: adapter },
      {
        incidentId,
        service,
        autonomy,
        evidence,
        budgetLimits: cfg.budget,
        blindSpotCase: Boolean(body.blindSpotCase),
        expectedObject:
          typeof body.expectedObject === 'string'
            ? body.expectedObject
            : undefined,
        idempotencyKey:
          typeof headers['idempotency-key'] === 'string' &&
          headers['idempotency-key'].trim()
            ? headers['idempotency-key'].trim()
            : typeof body.idempotencyKey === 'string'
              ? body.idempotencyKey
              : undefined,
      },
    );
    const endMs = Date.now();
    this.meta.recordSpan({
      kind: 'stage',
      name: 'AgentLoop',
      status: out.outcome === 'COMPLETED' ? 'OK' : 'ERROR',
      durationMs: Math.max(1, endMs - startMs),
      startedAt: new Date(startMs).toISOString(),
      endedAt: new Date(endMs).toISOString(),
      attributes: {
        runId: out.runId,
        outcome: out.outcome,
        steps: out.trajectory.length,
        adapter: out.adapter.adapter,
      },
    });
    for (const s of out.trajectory) {
      this.meta.recordSpan({
        kind: 'tool',
        name: s.tool,
        status: s.blocked ? 'ERROR' : 'OK',
        durationMs: Math.max(1, s.durationMs),
        startedAt: s.timestamp,
        endedAt: s.timestamp,
        attributes: { step: s.step, phase: s.phase, blocked: s.blocked },
      });
    }
    this.meta.recordLlmCall({
      durationMs: Math.max(1, endMs - startMs),
      tokens: out.budget.tokens,
      fallback: Boolean(out.adapter.fallbackActive),
      ok: out.outcome === 'COMPLETED',
      model: out.adapter.model ?? out.adapter.adapter,
    });
    return out;
  }

  @Get('trajectories/:runId') async trajectory(@Param('runId') runId: string) {
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(runId)) {
      throw new BadRequestException('Invalid runId format');
    }
    const found = await readAgentTrajectory(this.store, runId);
    if (!found) throw new NotFoundException(`Trajectory ${runId} not found`);
    return found;
  }

  @Post('takeover/:incidentId')
  @HttpCode(200)
  async takeover(
    @Param('incidentId') incidentId: string,
    @Headers() headers: Record<string, string | undefined>,
    @Body() body: Record<string, unknown>,
  ) {
    const identity = await requireMutatingIdentity(
      headers,
      this.users,
      this.tokens,
    );
    assertIdentityPermission(identity, 'autonomy:control');
    const takenOver =
      typeof body?.takenOver === 'boolean' ? body.takenOver : true;
    return takeOverIncidentAgent(this.store, this.clock, {
      incidentId,
      takenOver,
      actor: identity.actor ?? 'operator',
      role: identity.operatorRole!,
      reason:
        typeof body?.reason === 'string' && body.reason.trim()
          ? body.reason.trim()
          : takenOver
            ? 'Human operator took over agent'
            : 'Human operator released takeover',
    });
  }

  @Get('kill-switch') getKillSwitch() {
    return getKillSwitchState(this.store);
  }

  @Post('kill-switch')
  @HttpCode(200)
  async toggleKillSwitch(
    @Headers() headers: Record<string, string | undefined>,
    @Body() body: Record<string, unknown>,
  ) {
    const identity = await requireMutatingIdentity(
      headers,
      this.users,
      this.tokens,
    );
    assertIdentityPermission(identity, 'kill_switch:activate');
    const role = identity.operatorRole!;
    const active =
      typeof body?.active === 'boolean'
        ? body.active
        : typeof body?.engaged === 'boolean'
          ? body.engaged
          : null;
    if (active === null) {
      throw new BadRequestException('Expected boolean field "active"');
    }
    const actor = identity.authenticated
      ? (identity.actor ?? 'operator')
      : typeof body.actor === 'string' && body.actor.trim()
        ? body.actor.trim()
        : (headers['x-operator'] ?? 'operator');
    const reason =
      typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim()
        : active
          ? 'Emergency Kill Switch engaged'
          : 'Kill Switch released';

    const openIncidentIds = active
      ? (await this.catalog.incidents(200)).map((r) =>
          r.stream.startsWith('incident/')
            ? r.stream.slice('incident/'.length)
            : r.stream,
        )
      : [];

    const out = await setKillSwitch(this.store, this.clock, {
      active,
      actor,
      actorUserId: identity.actorUserId,
      actorRole: role ?? undefined,
      reason,
      openIncidentIds,
      idempotencyKey:
        typeof body.idempotencyKey === 'string'
          ? body.idempotencyKey
          : headers['idempotency-key'],
    });
    this.alerts?.notifyEvent({
      stream: 'system/kill-switch',
      type: active ? 'kill_switch.engaged' : 'kill_switch.released',
      payload: {
        actor,
        role: role ?? 'SRE',
        reason,
        affectedIncidents: openIncidentIds.length,
      },
    });
    return out;
  }

  @Post('approval-timeout/:incidentId')
  @HttpCode(200)
  async checkApprovalTimeout(
    @Param('incidentId') incidentId: string,
    @Headers() headers: Record<string, string | undefined>,
    @Body() body: Record<string, unknown>,
  ) {
    const identity = await requireMutatingIdentity(
      headers,
      this.users,
      this.tokens,
    );
    const teams =
      identity.operatorRole === 'Service Owner'
        ? await this.incidentTeams(incidentId)
        : [];
    assertIdentityPermission(identity, 'remediation:decide', teams);
    const timeoutMinutes =
      typeof body?.timeoutMinutes === 'number' && body.timeoutMinutes > 0
        ? body.timeoutMinutes
        : 15;
    try {
      return await enforceApprovalTimeout(this.store, this.clock, {
        incidentId,
        timeoutMinutes,
      });
    } catch (err) {
      throw new NotFoundException(
        err instanceof Error ? err.message : 'Incident not found',
      );
    }
  }

  @Post('plan-edit/:incidentId')
  @HttpCode(200)
  async editPlan(
    @Param('incidentId') incidentId: string,
    @Headers() headers: Record<string, string | undefined>,
    @Body() body: Record<string, unknown>,
  ) {
    const identity = await requireMutatingIdentity(
      headers,
      this.users,
      this.tokens,
    );
    assertIdentityPermission(identity, 'plan:edit');
    const role = identity.operatorRole!;
    if (typeof body?.step !== 'number' || !Number.isInteger(body.step)) {
      throw new BadRequestException('Expected integer field "step"');
    }
    try {
      return await editIncidentPlan(this.store, this.clock, {
        incidentId,
        step: body.step,
        title: typeof body.title === 'string' ? body.title : undefined,
        target: typeof body.target === 'string' ? body.target : undefined,
        actor: identity.actor ?? 'operator',
        actorUserId: identity.actorUserId,
        role,
      });
    } catch (err) {
      throw new BadRequestException(
        err instanceof Error ? err.message : 'Plan edit failed',
      );
    }
  }

  @Get('learn/calibration') calibration() {
    return getCalibrationReport(this.store);
  }

  @Post('learn/corrections')
  @HttpCode(201)
  async createCorrection(
    @Headers() headers: Record<string, string | undefined>,
    @Body() body: Record<string, unknown>,
  ) {
    const identity = await requireMutatingIdentity(
      headers,
      this.users,
      this.tokens,
    );
    const reqFields = [
      'incidentId',
      'service',
      'wrongCause',
      'correctedObject',
      'correctedField',
      'note',
    ] as const;
    for (const f of reqFields) {
      if (typeof body?.[f] !== 'string' || !(body[f] as string).trim()) {
        throw new BadRequestException(`Expected non-empty string field "${f}"`);
      }
    }
    const service = (body.service as string).trim();
    const teams =
      identity.operatorRole === 'Service Owner'
        ? await this.serviceTeams(service)
        : [];
    assertIdentityPermission(identity, 'attribution:decide', teams);
    return recordOperatorCorrection(this.store, this.clock, {
      incidentId: (body.incidentId as string).trim(),
      service,
      wrongCause: (body.wrongCause as string).trim(),
      correctedObject: (body.correctedObject as string).trim(),
      correctedField: (body.correctedField as string).trim(),
      note: (body.note as string).trim(),
      actor: identity.actor ?? 'operator',
      role: identity.operatorRole!,
    });
  }

  @Get('learn/pir/:incidentId') async pir(
    @Param('incidentId') incidentId: string,
  ) {
    const report = await buildIncidentPir(this.store, this.clock, incidentId);
    if (!report) throw new NotFoundException(`Incident ${incidentId} not found`);
    return report;
  }
}
