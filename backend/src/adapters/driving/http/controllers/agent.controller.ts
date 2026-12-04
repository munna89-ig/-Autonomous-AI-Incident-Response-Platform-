import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Post,
} from '@nestjs/common';
import type { AuditStore } from '../../../../domain/ports/driven/audit-store.port.js';
import { TOKENS } from '../../../../domain/ports/tokens.js';
import {
  killSwitchState,
  setKillSwitch,
} from '../../../../domain/use-cases/agent.js';
import { adapterConfig } from '../../../../config/config.loader.js';
import { request, rethrow, type H } from './incidents.controller.js';

/** Phase 7: agent kill switch (audited in the agent/control stream). */
@Controller('agent')
export class AgentController {
  constructor(@Inject(TOKENS.auditStore) private readonly store: AuditStore) {}

  @Get() async status() {
    const k = await killSwitchState(this.store);
    return {
      reasoning: adapterConfig().reasoning,
      killSwitch: { engaged: k.engaged, last: k.last },
    };
  }

  @Post('kill-switch') @HttpCode(200) async killSwitch(
    @Headers() headers: H,
    @Body() body: unknown,
  ) {
    return setKillSwitch(this.store, request(headers, body)).catch(rethrow);
  }
}
