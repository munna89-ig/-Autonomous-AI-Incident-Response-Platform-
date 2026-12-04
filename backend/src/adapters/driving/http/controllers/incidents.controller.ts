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
import type { Reasoner } from '../../../../domain/ports/driven/reasoning.port.js';
import { runAgent } from '../../../../domain/use-cases/agent.js';
import { RulesReasoner } from '../../../driven/reasoning/rules.reasoner.js';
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
  agentConfig,
  recoveryConfig,
} from '../../../../config/config.loader.js';
import { attributionCatalog, resolveSloPolicy } from '../catalog-policy.js';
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

export function rethrow(err: unknown): never {
  if (err instanceof CommandError)
    throw new HttpException(err.body(), err.status);
  throw err;
}

export type H = Record<string, string | undefined>;
export const request = (headers: H, body: unknown) => {
  const fromBody =
    body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>).idempotencyKey
      : undefined;
  return {
    idempotencyKey: headers['idempotency-key'] ?? fromBody,
    actor: headers['x-operator'],
    role: headers['x-operator-role'],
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
    @Inject(TOKENS.reasoner) private readonly reasoner: Reasoner,
  ) {}

  /** Phase 7: run the bounded agent (observe/propose only; never changes state except a budget escalation). */
  @Post(':id/agent') @HttpCode(200) async agent(
    @Param('id') id: string,
    @Headers() headers: H,
    @Body() body: unknown,
  ) {
    const out = await runAgent(
      {
        store: this.store,
        clock: this.clock,
        reasoner: this.reasoner,
        fallback: new RulesReasoner(),
      },
      id,
      request(headers, body),
      { policy: agentConfig(), safety: recoveryConfig().safety },
    ).catch(rethrow);
    return out.result;
  }

  private deps() {
    return { store: this.store, clock: this.clock, changes: this.changes };
  }

  @Post() async open(
    @Headers() headers: H,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const recovery = recoveryConfig();
    const out = await openIncident(this.deps(), request(headers, body), {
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
    const out = await executeAction(
      { store: this.store, clock: this.clock, gateway: this.gateway },
      id,
      request(headers, body),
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
    const out = await verifyIncident(
      { store: this.store, clock: this.clock, gateway: this.gateway },
      id,
      request(headers, body),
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
          detail: { commands: [...COMMANDS, 'execute', 'verify', 'agent'] },
        },
        404,
      );
    const out = await commandIncident(
      this.deps(),
      command as CommandName,
      id,
      request(headers, body),
      recoveryConfig().safety,
    ).catch(rethrow);
    return out.result;
  }
}
