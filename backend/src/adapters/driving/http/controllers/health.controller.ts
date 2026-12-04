import {
  Controller,
  Get,
  Inject,
  ServiceUnavailableException,
} from '@nestjs/common';
import { TOKENS } from '../../../../domain/ports/tokens.js';
import type { CatalogQuery } from '../../../../domain/ports/driven/catalog-query.port.js';
@Controller()
export class HealthController {
  constructor(@Inject(TOKENS.catalog) private readonly catalog: CatalogQuery) {}
  @Get('healthz') health() {
    return { status: 'alive' };
  }
  @Get('health') healthAlias() {
    return { status: 'alive' };
  }
  @Get('readyz') async ready() {
    let ready = false;
    try {
      ready = await this.catalog.ready();
    } catch {
      /* The DB check failed. */
    }
    if (!ready)
      throw new ServiceUnavailableException(
        'Database or worker heartbeat unavailable',
      );
    return { status: 'ready' };
  }
  @Get('ready') readyAlias() {
    return this.ready();
  }
}
