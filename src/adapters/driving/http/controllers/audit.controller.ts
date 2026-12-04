import {
  Controller,
  Get,
  Inject,
  Param,
  NotFoundException,
} from '@nestjs/common';
import type { AuditStore } from '../../../../domain/ports/driven/audit-store.port.js';
import { TOKENS } from '../../../../domain/ports/tokens.js';
@Controller('history')
export class AuditController {
  constructor(@Inject(TOKENS.auditStore) private readonly store: AuditStore) {}
  @Get(':entityId') async history(@Param('entityId') id: string) {
    const events = await this.store.read(id);
    if (!events.length) throw new NotFoundException('Unknown history stream');
    return events;
  }
}
