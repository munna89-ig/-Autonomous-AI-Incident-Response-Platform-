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
  Param,
  Post,
} from '@nestjs/common';
import type { Evidence } from '../../../../domain/entities/observation.entity.js';
import type { AuditStore } from '../../../../domain/ports/driven/audit-store.port.js';
import type { CatalogQuery } from '../../../../domain/ports/driven/catalog-query.port.js';
import type { Clock } from '../../../../domain/ports/driven/clock.port.js';
import type { Reasoning } from '../../../../domain/ports/driven/reasoning.port.js';
import type { TokenService } from '../../../../domain/ports/driven/auth-tokens.port.js';
import type { UserRepository } from '../../../../domain/ports/driven/user-repository.port.js';
import { checkPermission } from '../../../../domain/auth/rbac.js';
import { resolveRequestIdentity } from '../auth-context.js';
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
} from '../../../../domain/use-cases/agent.js';
import { agentConfig } from '../../../../config/config.loader.js';
import { buildReasoningAdapter } from '../../../../reasoning.module.js';

@Controller('agent')
export class AgentController {
  constructor(
    @Inject(TOKENS.auditStore) private readonly store: AuditStore,
    @Inject(TOKENS.catalog) private readonly catalog: CatalogQuery,
    @Inject(TOKENS.clock) private readonly clock: Clock,
    @Inject(TOKENS.reasoning) private readonly reasoning: Reasoning,
    @Inject(TOKENS.users) private readonly users: UserRepository,
    @Inject(TOKENS.tokens) private readonly tokens: TokenService,
  ) {}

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
  async run(@Body() body: Record<string, unknown>) {
    if (!body || typeof body !== 'object') {
      throw new BadRequestException('Expected JSON body');
    }
    const incidentId =
      typeof body.incidentId === 'string' && body.incidentId.trim()
        ? body.incidentId.trim()
        : 'INC-adhoc';
    const service =
      typeof body.service === 'string' && body.service.trim()
        ? body.service.trim()
        : 'payments-api';
    const autonomy =
      typeof body.autonomy === 'string' &&
      AUTONOMY_LEVELS.includes(body.autonomy as AutonomyLevel)
        ? (body.autonomy as AutonomyLevel)
        : 'L1';

    const evidence: Evidence[] = Array.isArray(body.evidence)
      ? (body.evidence as Evidence[])
      : [];

    const cfg = agentConfig();
    const requestedAdapter =
      typeof body.adapter === 'string' &&
      ['rules', 'llm', 'fault'].includes(body.adapter)
        ? (body.adapter as 'rules' | 'llm' | 'fault')
        : undefined;
    const adapter = buildReasoningAdapter(requestedAdapter);
    return runAgentAndPersist(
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
          typeof body.idempotencyKey === 'string'
            ? body.idempotencyKey
            : undefined,
      },
    );
  }

  @Get('trajectories/:runId') async trajectory(@Param('runId') runId: string) {
    const found = await readAgentTrajectory(this.store, runId);
    if (!found) throw new NotFoundException(`Trajectory ${runId} not found`);
    return found;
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
    const identity = await resolveRequestIdentity(
      headers,
      this.users,
      this.tokens,
    );
    const role = identity.operatorRole;
    if (role) {
      const authz = checkPermission(
        { role, teamId: identity.teamId ?? null },
        'kill_switch:activate',
      );
      if (!authz.allowed) {
        throw new ForbiddenException(
          authz.reason ?? `Role ${role} may not toggle the Kill Switch`,
        );
      }
    }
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

    return setKillSwitch(this.store, this.clock, {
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
  }

  @Post('approval-timeout/:incidentId')
  @HttpCode(200)
  async checkApprovalTimeout(
    @Param('incidentId') incidentId: string,
    @Body() body: Record<string, unknown>,
  ) {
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
    const identity = await resolveRequestIdentity(
      headers,
      this.users,
      this.tokens,
    );
    const role = identity.operatorRole ?? 'SRE';
    const authz = checkPermission(
      { role, teamId: identity.teamId ?? null },
      'plan:edit',
    );
    if (!authz.allowed) {
      throw new ForbiddenException(
        authz.reason ?? `Role ${role} may not edit remediation plans`,
      );
    }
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
  createCorrection(@Body() body: Record<string, unknown>) {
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
    return recordOperatorCorrection(this.store, this.clock, {
      incidentId: (body.incidentId as string).trim(),
      service: (body.service as string).trim(),
      wrongCause: (body.wrongCause as string).trim(),
      correctedObject: (body.correctedObject as string).trim(),
      correctedField: (body.correctedField as string).trim(),
      note: (body.note as string).trim(),
      actor:
        typeof body.actor === 'string' && body.actor.trim()
          ? body.actor.trim()
          : 'sre-operator',
      role:
        typeof body.role === 'string' && body.role.trim()
          ? body.role.trim()
          : 'SRE',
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
