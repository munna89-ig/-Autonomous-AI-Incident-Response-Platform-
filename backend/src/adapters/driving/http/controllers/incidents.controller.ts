import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Inject,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import type { AuditStore } from '../../../../domain/ports/driven/audit-store.port.js';
import type { CatalogQuery } from '../../../../domain/ports/driven/catalog-query.port.js';
import type { ChangeEventQuery } from '../../../../domain/ports/driven/change-event.port.js';
import type { Clock } from '../../../../domain/ports/driven/clock.port.js';
import type { RemediationGateway } from '../../../../domain/ports/driven/remediation.port.js';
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
  resolveRequestIdentity,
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
    @Inject(TOKENS.users) private readonly users: UserRepository,
    @Inject(TOKENS.tokens) private readonly tokens: TokenService,
  ) {}

  private deps() {
    return { store: this.store, clock: this.clock, changes: this.changes };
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
    const identity = await resolveRequestIdentity(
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

  @Get() async list(@Query('limit') limit?: string) {
    const n = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const rows = await this.catalog.incidents(n);
    const views = await Promise.all(
      rows.map((r) =>
        readIncident(this.store, r.stream.slice('incident/'.length)).catch(
          () => null,
        ),
      ),
    );
    return views.flatMap((v) =>
      v
        ? [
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
          ]
        : [],
    );
  }

  @Get(':id') get(@Param('id') id: string) {
    return readIncident(this.store, id).catch(rethrow);
  }

  /** Phase 6: run the dispatched action (GitOps saga). Replays record action.replayed. */
  @Post(':id/execute') @HttpCode(200) async execute(
    @Param('id') id: string,
    @Headers() headers: H,
    @Body() body: unknown,
  ) {
    const identity = await resolveRequestIdentity(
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
    const identity = await resolveRequestIdentity(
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
    const identity = await resolveRequestIdentity(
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
