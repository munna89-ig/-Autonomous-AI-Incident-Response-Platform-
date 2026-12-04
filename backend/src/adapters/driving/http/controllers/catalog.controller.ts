import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Patch,
  Query,
} from '@nestjs/common';
import type { TokenService } from '../../../../domain/ports/driven/auth-tokens.port.js';
import type { CatalogQuery } from '../../../../domain/ports/driven/catalog-query.port.js';
import type { UserRepository } from '../../../../domain/ports/driven/user-repository.port.js';
import { TOKENS } from '../../../../domain/ports/tokens.js';
import { sloConfig } from '../../../../config/config.loader.js';
import {
  assertIdentityPermission,
  type HttpHeaders,
  requireMutatingIdentity,
} from '../auth-context.js';
import { pagination } from '../dto/pagination.js';

@Controller()
export class CatalogController {
  constructor(
    @Inject(TOKENS.catalog) private readonly catalog: CatalogQuery,
    @Optional() @Inject(TOKENS.users) private readonly users?: UserRepository,
    @Optional() @Inject(TOKENS.tokens) private readonly tokens?: TokenService,
  ) {}
  @Get('services') async services() {
    return (await this.catalog.services()).map(
      ({ id, team, on_edge_path }) => ({ id, team, on_edge_path }),
    );
  }
  @Get('slo') async slo() {
    const { services, ...policy } = sloConfig();
    return (await this.catalog.services()).map((s) => ({
      service: s.id,
      objective: s.target_override ?? services[s.id] ?? s.initial_target,
      scope: s.on_edge_path ? 'edge-path' : 'internal',
      ...policy,
    }));
  }
  @Patch('slo/:service') async update(
    @Param('service') service: string,
    @Headers() headers: HttpHeaders,
    @Body() body: { objective?: unknown } | undefined,
  ) {
    const identity = await requireMutatingIdentity(
      headers,
      this.users,
      this.tokens,
    );
    if (identity.operatorRole === 'Manager') {
      throw new ForbiddenException('Role Manager may not modify SLO targets');
    }
    const target = body?.objective;
    if (typeof target !== 'number' || !(target > 0 && target <= 1))
      throw new BadRequestException('Expected objective in (0, 1]');

    const services = await this.catalog.services();
    const match = services.find((s) => s.id === service);
    if (!match) throw new NotFoundException('Unknown service');

    if (identity.operatorRole === 'Service Owner') {
      assertIdentityPermission(
        identity,
        'remediation:decide',
        match.team ? [match.team] : [],
      );
    }

    if (!(await this.catalog.setTarget(service, target)))
      throw new NotFoundException('Unknown service');
    return { service, objective: target };
  }
  @Get('revisions') revisions(
    @Query('limit') size?: string,
    @Query('offset') start?: string,
  ) {
    const { limit, offset } = pagination(size, start);
    return this.catalog.revisions(limit, offset);
  }
}
