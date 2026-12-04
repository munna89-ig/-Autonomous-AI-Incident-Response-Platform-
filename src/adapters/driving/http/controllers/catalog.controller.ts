import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Query,
} from '@nestjs/common';
import type { CatalogQuery } from '../../../../domain/ports/driven/catalog-query.port.js';
import { TOKENS } from '../../../../domain/ports/tokens.js';
import { sloConfig } from '../../../../config/config.loader.js';
import { pagination } from '../dto/pagination.js';

@Controller()
export class CatalogController {
  constructor(@Inject(TOKENS.catalog) private readonly catalog: CatalogQuery) {}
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
    @Body() body: { objective?: unknown } | undefined,
  ) {
    const target = body?.objective;
    if (typeof target !== 'number' || !(target > 0 && target <= 1))
      throw new BadRequestException('Expected objective in (0, 1]');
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
