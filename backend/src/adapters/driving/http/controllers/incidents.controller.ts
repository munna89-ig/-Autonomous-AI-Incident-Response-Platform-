import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Inject,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import type { AuditStore } from '../../../../domain/ports/driven/audit-store.port.js';
import type { CatalogQuery } from '../../../../domain/ports/driven/catalog-query.port.js';
import type { ChangeEventQuery } from '../../../../domain/ports/driven/change-event.port.js';
import type { Clock } from '../../../../domain/ports/driven/clock.port.js';
import type { Reasoning } from '../../../../domain/ports/driven/reasoning.port.js';
import type { RemediationGateway } from '../../../../domain/ports/driven/remediation.port.js';
import { buildReasoningAdapter } from '../../../../reasoning.module.js';
import type { TokenService } from '../../../../domain/ports/driven/auth-tokens.port.js';
import type { UserRepository } from '../../../../domain/ports/driven/user-repository.port.js';
import {
  executeAction,
  verifyIncident,
} from '../../../../domain/use-cases/remediation.js';
import { TOKENS } from '../../../../domain/ports/tokens.js';
import {
  CommandError,
  type CommandName,
} from '../../../../domain/incident/commands.js';
import {
  INCIDENT_PREFIX,
  project,
} from '../../../../domain/incident/incident.js';
import {
  commandIncident,
  openIncident,
  readIncident,
} from '../../../../domain/use-cases/incidents.js';
import {
  attributionConfig,
  recoveryConfig,
} from '../../../../config/config.loader.js';
import { attributionCatalog, resolveSloPolicy } from '../catalog-policy.js';
import {
  type HttpHeaders,
  requireMutatingIdentity,
  type RequestIdentity,
} from '../auth-context.js';
import { evidenceLink } from './attribution.controller.js';

const COMMANDS: readonly CommandName[] = [
  'attribution-decision',
  'plan-decision',
  'escalate',
  'closure',
  'autonomy',
  'resume',
  'reopen',
  'severity',
];

function rethrow(err: unknown): never {
  if (err instanceof CommandError)
    throw new HttpException(err.body(), err.status);
  throw err;
}

type H = HttpHeaders;
const request = (
  headers: H,
  body: unknown,
  identity?: RequestIdentity,
  incidentTeams?: readonly string[],
) => {
  const fromBody =
    body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>).idempotencyKey
      : undefined;
  return {
    idempotencyKey: headers['idempotency-key'] ?? fromBody,
    actor: identity ? identity.actor : headers['x-operator'],
    role: identity ? identity.operatorRole : headers['x-operator-role'],
    actorUserId: identity?.actorUserId,
    teamId: identity?.teamId,
    ...(incidentTeams ? { incidentTeams } : {}),
    body,
  };
};

/**
 * Incident command API (IncidentCommand driving port). Headers:
 * `Idempotency-Key`, `X-Operator-Role` (SRE | Platform | Service Owner |
 * Manager) and optional `X-Operator`. Errors are `{ error, message, detail }`.
 */
@Controller('incidents')
export class IncidentsController {
  constructor(
    @Inject(TOKENS.auditStore) private readonly store: AuditStore,
    @Inject(TOKENS.catalog) private readonly catalog: CatalogQuery,
    @Inject(TOKENS.changes) private readonly changes: ChangeEventQuery,
    @Inject(TOKENS.clock) private readonly clock: Clock,
    @Inject(TOKENS.remediation)
    private readonly gateway: RemediationGateway,
    @Inject(TOKENS.reasoning) private readonly reasoning: Reasoning,
    @Optional() @Inject(TOKENS.users) private readonly users?: UserRepository,
    @Optional() @Inject(TOKENS.tokens) private readonly tokens?: TokenService,
  ) {}

  private deps() {
    return {
      store: this.store,
      clock: this.clock,
      changes: this.changes,
      reasoning: buildReasoningAdapter() ?? this.reasoning,
    };
  }

  private async incidentTeams(id: string): Promise<string[] | undefined> {
    const view = await readIncident(this.store, id).catch(() => null);
    if (!view?.service) return undefined;
    const services = await this.catalog.services();
    const match = services.find((s) => s.id === view.service);
    return match?.team ? [match.team] : [];
  }

  @Post() async open(
    @Headers() headers: H,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const recovery = recoveryConfig();
    const identity = await requireMutatingIdentity(
      headers,
      this.users,
      this.tokens,
    );
    const out = await openIncident(
      this.deps(),
      request(headers, body, identity),
      {
      sloPolicy: (service) => resolveSloPolicy(this.catalog, service),
      catalog: await attributionCatalog(this.catalog),
      attribution: attributionConfig(),
      safety: recovery.safety,
      levels: recovery.levels,
      defaultAutonomy: recovery.defaultAutonomy,
      link: evidenceLink,
    }).catch(rethrow);
    res.status(out.created ? 201 : 200);
    return out.result;
  }

  @Get() async list(
    @Query('limit') limit?: string,
    @Query('severity') severityFilter?: string,
    @Query('status') statusFilter?: string,
    @Query('service') serviceFilter?: string,
  ) {
    const n = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const hasFilter = Boolean(severityFilter || statusFilter || serviceFilter);
    const fetchLimit = hasFilter ? Math.min(Math.max(n * 4, 100), 200) : n;
    const rows = await this.catalog.incidents(fetchLimit);
    if (!rows.length) return [];
    let views;
    if (this.catalog.eventsForStreams) {
      const grouped = await this.catalog.eventsForStreams(
        rows.map((r) => r.stream),
      );
      views = rows.map((r) => {
        const events = grouped.get(r.stream);
        if (!events?.length) return null;
        try {
          return project(r.stream.slice(INCIDENT_PREFIX.length), events) ?? null;
        } catch {
          return null;
        }
      });
    } else {
      views = await Promise.all(
        rows.map((r) =>
          readIncident(this.store, r.stream.slice(INCIDENT_PREFIX.length)).catch(
            () => null,
          ),
        ),
      );
    }
    const sev = severityFilter?.trim().toUpperCase();
    const stat = statusFilter?.trim().toUpperCase();
    const svc = serviceFilter?.trim();
    return views
      .flatMap((v) => {
        if (!v) return [];
        if (sev && v.severity.toUpperCase() !== sev) return [];
        if (stat && v.status.toUpperCase() !== stat) return [];
        if (svc && v.service !== svc) return [];
        return [
          {
            id: v.id,
            status: v.status,
            service: v.service,
            severity: v.severity,
            autonomy: v.autonomy,
            detectedAt: v.detectedAt,
            decision: v.decision,
            fixtureStream: v.fixtureStream,
          },
        ];
      })
      .slice(0, n);
  }

  @Get(':id') get(@Param('id') id: string) {
    return readIncident(this.store, id).catch(rethrow);
  }

  /** Section 11: Change severity with a reason (severity_changed), or move back to review. */
  @Patch(':id') @HttpCode(200) async patch(
    @Param('id') id: string,
    @Headers() headers: H,
    @Body() body: unknown,
  ) {
    const obj =
      body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};
    const identity = await requireMutatingIdentity(
      headers,
      this.users,
      this.tokens,
    );
    const teams =
      identity.operatorRole === 'Service Owner'
        ? await this.incidentTeams(id)
        : undefined;
    if (typeof obj.severity === 'string') {
      const out = await commandIncident(
        this.deps(),
        'severity',
        id,
        request(headers, body, identity, teams),
        recoveryConfig().safety,
      ).catch(rethrow);
      return out.result;
    }
    if (obj.status === 'NEEDS_REVIEW') {
      const current = await readIncident(this.store, id).catch(rethrow);
      const reason =
        typeof obj.reason === 'string' && obj.reason.trim()
          ? obj.reason.trim()
          : 'Returned to review via PATCH /incidents/:id';
      const cmd: CommandName =
        current.status === 'RESOLVED' ? 'reopen' : 'plan-decision';
      const mappedBody =
        cmd === 'reopen'
          ? { reason, idempotencyKey: obj.idempotencyKey }
          : { decision: 'reject', note: reason, idempotencyKey: obj.idempotencyKey };
      const out = await commandIncident(
        this.deps(),
        cmd,
        id,
        request(headers, mappedBody, identity, teams),
        recoveryConfig().safety,
      ).catch(rethrow);
      return out.result;
    }
    throw new HttpException(
      {
        error: 'BAD_REQUEST',
        message:
          'PATCH /incidents/:id requires { severity, reason } or { status: "NEEDS_REVIEW", reason }',
        detail: {},
      },
      400,
    );
  }

  /** Phase 6: run the dispatched action (GitOps saga). Replays record action.replayed. */
  @Post(':id/execute') @HttpCode(200) async execute(
    @Param('id') id: string,
    @Headers() headers: H,
    @Body() body: unknown,
  ) {
    const identity = await requireMutatingIdentity(
      headers,
      this.users,
      this.tokens,
    );
    const out = await executeAction(
      { store: this.store, clock: this.clock, gateway: this.gateway },
      id,
      request(headers, body, identity),
    ).catch(rethrow);
    return out.result;
  }

  /** Phase 6: verify recovery from a post-action telemetry stream (R12). */
  @Post(':id/verify') @HttpCode(200) async verify(
    @Param('id') id: string,
    @Headers() headers: H,
    @Body() body: unknown,
  ) {
    const recovery = recoveryConfig();
    const identity = await requireMutatingIdentity(
      headers,
      this.users,
      this.tokens,
    );
    const out = await verifyIncident(
      { store: this.store, clock: this.clock, gateway: this.gateway },
      id,
      request(headers, body, identity),
      {
        sloPolicy: (service) => resolveSloPolicy(this.catalog, service),
        verification: recovery.verification,
        safety: recovery.safety,
      },
    ).catch(rethrow);
    return out.result;
  }

  @Post(':id/:command') @HttpCode(200) async command(
    @Param('id') id: string,
    @Param('command') command: string,
    @Headers() headers: H,
    @Body() body: unknown,
  ) {
    if (!COMMANDS.includes(command as CommandName))
      throw new HttpException(
        {
          error: 'NOT_FOUND',
          message: `Unknown command ${command}`,
          detail: { commands: [...COMMANDS, 'execute', 'verify'] },
        },
        404,
      );
    const identity = await requireMutatingIdentity(
      headers,
      this.users,
      this.tokens,
    );
    const teams =
      identity.operatorRole === 'Service Owner'
        ? await this.incidentTeams(id)
        : undefined;
    const out = await commandIncident(
      this.deps(),
      command as CommandName,
      id,
      request(headers, body, identity, teams),
      recoveryConfig().safety,
    ).catch(rethrow);
    return out.result;
  }
}
