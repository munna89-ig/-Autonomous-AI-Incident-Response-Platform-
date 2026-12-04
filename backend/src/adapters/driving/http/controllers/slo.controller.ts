import {
  BadRequestException,
  Controller,
  Get,
  Header,
  Inject,
  NotFoundException,
  Query,
} from '@nestjs/common';
import { stringify } from 'yaml';
import type { AuditStore } from '../../../../domain/ports/driven/audit-store.port.js';
import type { CatalogQuery } from '../../../../domain/ports/driven/catalog-query.port.js';
import { TOKENS } from '../../../../domain/ports/tokens.js';
import { openSlo, prometheusRules } from '../../../../domain/slo/export.js';
import {
  StreamNotFoundError,
  evaluateStream,
} from '../../../../domain/use-cases/slo-evaluation.js';
import { resolveSloPolicy } from '../catalog-policy.js';

@Controller('slo')
export class SloController {
  constructor(
    @Inject(TOKENS.auditStore) private readonly store: AuditStore,
    @Inject(TOKENS.catalog) private readonly catalog: CatalogQuery,
  ) {}

  private policy(service: string | undefined) {
    return resolveSloPolicy(this.catalog, service);
  }

  @Get('evaluate') async evaluate(
    @Query('stream') stream?: string,
    @Query('service') service?: string,
  ) {
    if (!stream?.trim())
      throw new BadRequestException('Expected a stream query parameter');
    const policy = await this.policy(service);
    return evaluateStream(this.store, stream, policy).catch((err: unknown) => {
      if (err instanceof StreamNotFoundError)
        throw new NotFoundException(err.message);
      throw err;
    });
  }

  @Get('export')
  @Header('Content-Type', 'application/yaml; charset=utf-8')
  async export(
    @Query('service') service?: string,
    @Query('format') format = 'openslo',
  ) {
    if (format !== 'openslo' && format !== 'prometheus')
      throw new BadRequestException('Expected format openslo or prometheus');
    const policy = await this.policy(service);
    return stringify(
      format === 'openslo' ? openSlo(policy) : prometheusRules(policy),
    );
  }
}
