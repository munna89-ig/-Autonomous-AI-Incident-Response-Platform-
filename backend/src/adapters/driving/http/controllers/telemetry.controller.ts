import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Post,
  Query,
} from '@nestjs/common';
import type { AuditStore } from '../../../../domain/ports/driven/audit-store.port.js';
import type { CatalogQuery } from '../../../../domain/ports/driven/catalog-query.port.js';
import type { FixtureSource } from '../../../../domain/ports/driven/fixture-source.port.js';
import { TOKENS } from '../../../../domain/ports/tokens.js';
import { persistFixture } from '../../../../domain/use-cases/fixture-history.js';
import { pagination } from '../dto/pagination.js';

@Controller()
export class TelemetryController {
  constructor(
    @Inject(TOKENS.fixtures) private readonly fixtures: FixtureSource,
    @Inject(TOKENS.auditStore) private readonly store: AuditStore,
    @Inject(TOKENS.catalog) private readonly catalog: CatalogQuery,
  ) {}
  @Post('fixtures/load') @HttpCode(200) async load(
    @Body() body: { path?: unknown } | undefined,
  ) {
    const path = body?.path;
    if (typeof path !== 'string' || !path.trim())
      throw new BadRequestException('Expected a fixture-relative path');
    const fixture = await this.fixtures
      .load(path)
      .catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT')
          throw new NotFoundException('Fixture not found');
        throw new BadRequestException('Invalid fixture file or path');
      });
    return persistFixture(fixture, this.store);
  }
  @Get('observations') observations(
    @Query('stream') stream?: string,
    @Query('limit') size?: string,
    @Query('offset') start?: string,
  ) {
    const { limit, offset } = pagination(size, start);
    return this.catalog.observations(stream, limit, offset);
  }
}
