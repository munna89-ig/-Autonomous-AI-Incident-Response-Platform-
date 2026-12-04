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
  Post,
  Query,
} from '@nestjs/common';
import type { AuditStore } from '../../../../domain/ports/driven/audit-store.port.js';
import type { TokenService } from '../../../../domain/ports/driven/auth-tokens.port.js';
import type { CatalogQuery } from '../../../../domain/ports/driven/catalog-query.port.js';
import type { FixtureSource } from '../../../../domain/ports/driven/fixture-source.port.js';
import type { UserRepository } from '../../../../domain/ports/driven/user-repository.port.js';
import { TOKENS } from '../../../../domain/ports/tokens.js';
import { persistFixture } from '../../../../domain/use-cases/fixture-history.js';
import {
  type HttpHeaders,
  requireMutatingIdentity,
} from '../auth-context.js';
import { pagination } from '../dto/pagination.js';

@Controller()
export class TelemetryController {
  constructor(
    @Inject(TOKENS.fixtures) private readonly fixtures: FixtureSource,
    @Inject(TOKENS.auditStore) private readonly store: AuditStore,
    @Inject(TOKENS.catalog) private readonly catalog: CatalogQuery,
    @Optional() @Inject(TOKENS.users) private readonly users?: UserRepository,
    @Optional() @Inject(TOKENS.tokens) private readonly tokens?: TokenService,
  ) {}
  @Post('fixtures/load') @HttpCode(200) async load(
    @Headers() headers: HttpHeaders,
    @Body() body: { path?: unknown } | undefined,
  ) {
    const identity = await requireMutatingIdentity(
      headers,
      this.users,
      this.tokens,
    );
    if (identity.operatorRole === 'Manager') {
      throw new ForbiddenException('Role Manager may not ingest fixtures');
    }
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
