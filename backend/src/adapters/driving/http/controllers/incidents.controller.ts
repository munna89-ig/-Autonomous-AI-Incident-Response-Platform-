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
import { evidenceLink } from './attribution.controller.js';

const COMMANDS: readonly CommandName[] = [
  'attribution-decision',
  'plan-decision',
  'escalate',
  'closure',
  'autonomy',
];

function rethrow(err: unknown): never {
  if (err instanceof CommandError)
    throw new HttpException(err.body(), err.status);
  throw err;
}

type H = Record<string, string | undefined>;
const request = (headers: H, body: unknown) => {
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
  ) {}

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
          detail: { commands: [...COMMANDS] },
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
