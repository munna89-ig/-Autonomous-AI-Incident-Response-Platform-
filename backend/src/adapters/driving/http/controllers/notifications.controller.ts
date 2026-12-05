import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Inject,
  Post,
} from '@nestjs/common';
import type { TokenService } from '../../../../domain/ports/driven/auth-tokens.port.js';
import type { UserRepository } from '../../../../domain/ports/driven/user-repository.port.js';
import { TOKENS } from '../../../../domain/ports/tokens.js';
import { requireMutatingIdentity } from '../auth-context.js';
import { CriticalAlertDispatcher } from '../critical-alert-dispatcher.service.js';

@Controller('notifications')
export class NotificationsController {
  constructor(
    @Inject(TOKENS.users) private readonly users: UserRepository,
    @Inject(TOKENS.tokens) private readonly tokens: TokenService,
    private readonly alerts: CriticalAlertDispatcher,
  ) {}

  @Get('email/status')
  emailStatus() {
    return this.alerts.getStatus();
  }

  @Post('email/test')
  @HttpCode(200)
  async sendTestEmail(
    @Headers() headers: Record<string, string | undefined>,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    const identity = await requireMutatingIdentity(
      headers,
      this.users,
      this.tokens,
    );
    if (
      identity.operatorRole !== 'SRE' &&
      identity.operatorRole !== 'Platform'
    ) {
      throw new ForbiddenException(
        'Only SRE or Platform engineers may trigger test alert emails',
      );
    }
    const recipient =
      typeof body?.to === 'string' && body.to.trim()
        ? body.to.trim()
        : undefined;
    try {
      const delivery = await this.alerts.sendTestAlert({
        actor: identity.actor ?? 'operator',
        recipient,
      });
      return {
        ok: delivery.status === 'sent' || delivery.status === 'logged',
        delivery,
      };
    } catch (err) {
      throw new BadRequestException(
        err instanceof Error ? err.message : 'Failed to send test email',
      );
    }
  }
}
