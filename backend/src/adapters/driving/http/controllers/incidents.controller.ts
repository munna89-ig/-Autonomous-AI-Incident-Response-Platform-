import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Inject,
  Logger,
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
import { flightKey, singleFlight } from '../single-flight.js';
import { LatencyBudgetReasoning } from '../../../driven/reasoning/latency-budget.adapter.js';
import { CriticalAlertDispatcher } from '../critical-alert-dispatcher.service.js';

/** Same route, key, caller and body: safe to share one in-flight execution. */
const dedupeKey = (
  route: string,
  headers: H,
  body: unknown,
  identity: RequestIdentity,
) => {
  const key = headers['idempotency-key'];
  return typeof key === 'string' && key
    ? flightKey([
        route,
        key,
        identity.actorUserId ?? identity.actor ?? null,
        identity.operatorRole ?? null,
        body ?? null,
      ])
    : null;
};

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
    @Optional() private readonly alerts?: CriticalAlertDispatcher,
  ) {}

  private async notifyIncidentFallback(
    incidentId: string,
    type: string,
    payload: Record<string, string | number | boolean | null>,
  ): Promise<void> {
    if (!this.alerts) return;
    // When the background outbox worker is live, InAppNotifier delivers durable outbox alerts.
    const workerLive = await this.catalog.ready().catch(() => false);
    if (workerLive) return;
    this.alerts.notifyEvent({
      stream: `${INCIDENT_PREFIX}${incidentId}`,
      type,
      payload: { incidentId, ...payload },
    });
  }

  private deps() {
    return {
      store: this.store,
      clock: this.clock,
      changes: this.changes,
      // Opening an incident waits for the first agent run, so cap model wait time.
      reasoning: new LatencyBudgetReasoning(
        buildReasoningAdapter(),
        Number(process.env.OPEN_AGENT_LLM_BUDGET_MS) || 6000,
      ),
      // The first agent run is persisted in its own stream; don't hold the response for it.
      defer: (task: () => Promise<unknown>) => {
        void task().catch((err: unknown) =>
          Logger.error(
            `Automatic agent run failed: ${err instanceof Error ? err.message : String(err)}`,
            'IncidentsController',
          ),
        );
      },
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
    const { value: out, joined } = await singleFlight(
      dedupeKey('open', headers, body, identity),
      async () =>
        openIncident(this.deps(), request(headers, body, identity), {
          sloPolicy: (service) => resolveSloPolicy(this.catalog, service),
          catalog: await attributionCatalog(this.catalog),
          attribution: attributionConfig(),
          safety: recovery.safety,
          levels: recovery.levels,
          defaultAutonomy: recovery.defaultAutonomy,
          link: evidenceLink,
        }),
    ).catch(rethrow);
    // A duplicate that joined the first request is a replay of it.
    res.status(out.created && !joined ? 201 : 200);
    if (out.created && !joined && out.result && typeof out.result === 'object') {
      const r = out.result as {
        incidentId?: string;
        severity?: string;
        status?: string;
        service?: string;
      };
      if (r.incidentId) {
        if (r.severity === 'SEV-1') {
          void this.notifyIncidentFallback(r.incidentId, 'incident.opened', {
            severity: r.severity,
            status: r.status ?? 'DETECTED',
            service: r.service ?? 'unknown',
          });
        }
        if (r.status === 'AWAITING_APPROVAL') {
          void this.notifyIncidentFallback(r.incidentId, 'approval.requested', {
            severity: r.severity ?? 'SEV-2',
            service: r.service ?? 'unknown',
          });
        } else if (r.status === 'NEEDS_REVIEW') {
          void this.notifyIncidentFallback(r.incidentId, 'review.requested', {
            severity: r.severity ?? 'SEV-2',
            service: r.service ?? 'unknown',
          });
        }
      }
    }
    return joined && out.result && typeof out.result === 'object'
      ? { ...out.result, replayed: true }
      : out.result;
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
          return (
            project(r.stream.slice(INCIDENT_PREFIX.length), events) ?? null
          );
        } catch {
          return null;
        }
      });
    } else {
      views = await Promise.all(
        rows.map((r) =>
          readIncident(
            this.store,
            r.stream.slice(INCIDENT_PREFIX.length),
          ).catch(() => null),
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
      if (obj.severity.toUpperCase() === 'SEV-1') {
        void this.notifyIncidentFallback(id, 'severity.changed', {
          to: 'SEV-1',
          actor: identity.actor ?? 'operator',
        });
      }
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
          : {
              decision: 'reject',
              note: reason,
              idempotencyKey: obj.idempotencyKey,
            };
      const out = await commandIncident(
        this.deps(),
        cmd,
        id,
        request(headers, mappedBody, identity, teams),
        recoveryConfig().safety,
      ).catch(rethrow);
      if (cmd === 'reopen') {
        void this.notifyIncidentFallback(id, 'incident.reopened', {
          reason,
          actor: identity.actor ?? 'operator',
        });
      }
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
    const { value: out, joined } = await singleFlight(
      dedupeKey(`execute:${id}`, headers, body, identity),
      () =>
        executeAction(
          { store: this.store, clock: this.clock, gateway: this.gateway },
          id,
          request(headers, body, identity),
        ),
    ).catch(rethrow);
    return joined && out.result && typeof out.result === 'object'
      ? { ...out.result, replayed: true }
      : out.result;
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
    if (command === 'escalate' || command === 'reopen') {
      void this.notifyIncidentFallback(
        id,
        command === 'escalate' ? 'incident.escalated' : 'incident.reopened',
        { actor: identity.actor ?? 'operator', role: identity.operatorRole ?? 'SRE' },
      );
    }
    return out.result;
  }
}
