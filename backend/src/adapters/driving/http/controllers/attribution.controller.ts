import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Query,
} from '@nestjs/common';
import type { AuditStore } from '../../../../domain/ports/driven/audit-store.port.js';
import type { CatalogQuery } from '../../../../domain/ports/driven/catalog-query.port.js';
import type { ChangeEventQuery } from '../../../../domain/ports/driven/change-event.port.js';
import { TOKENS } from '../../../../domain/ports/tokens.js';
import {
  attributeStream,
  evidenceRecord,
} from '../../../../domain/use-cases/attribution.js';
import { StreamNotFoundError } from '../../../../domain/use-cases/slo-evaluation.js';
import { attributionConfig } from '../../../../config/config.loader.js';
import { attributionCatalog, resolveSloPolicy } from '../catalog-policy.js';

const ID = /^[A-Za-z0-9._:/-]{1,128}$/;

function notFound(err: unknown): never {
  if (err instanceof StreamNotFoundError)
    throw new NotFoundException(err.message);
  throw err;
}

/** Evidence links resolve to the stored record behind every citation. */
export function evidenceLink(stream: string, _kind: string, id: string) {
  return `/attribution/evidence?stream=${encodeURIComponent(stream)}&id=${encodeURIComponent(id)}`;
}

@Controller('attribution')
export class AttributionController {
  constructor(
    @Inject(TOKENS.auditStore) private readonly store: AuditStore,
    @Inject(TOKENS.catalog) private readonly catalog: CatalogQuery,
    @Inject(TOKENS.changes) private readonly changes: ChangeEventQuery,
  ) {}

  @Get() async attribute(
    @Query('stream') stream?: string,
    @Query('service') service?: string,
  ) {
    if (!stream?.trim())
      throw new BadRequestException('Expected a stream query parameter');
    const [sloPolicy, catalog] = await Promise.all([
      resolveSloPolicy(this.catalog, service),
      attributionCatalog(this.catalog),
    ]);
    return attributeStream(
      { store: this.store, changes: this.changes },
      stream,
      {
        sloPolicy,
        catalog,
        policy: attributionConfig(),
        link: evidenceLink,
      },
    ).catch(notFound);
  }

  @Get('evidence') async evidence(
    @Query('stream') stream?: string,
    @Query('id') id?: string,
  ) {
    if (!stream?.trim() || !id || !ID.test(id))
      throw new BadRequestException('Expected stream and a valid evidence id');
    const found = await evidenceRecord(this.store, stream, id).catch(notFound);
    if (!found) throw new NotFoundException('Evidence not found in stream');
    return { stream, id, ...found };
  }
}
