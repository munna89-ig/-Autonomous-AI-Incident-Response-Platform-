import {
  Catch,
  HttpException,
  HttpStatus,
  Inject,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { SelfObservabilityPort } from '../../../../domain/ports/driven/observability.port.js';
import { TOKENS } from '../../../../domain/ports/tokens.js';
import { SelfHealCoordinator } from '../self-heal.coordinator.js';

/**
 * Global NestJS Exception Filter.
 * - Preserves all 4xx client/auth/validation HttpExceptions verbatim.
 * - Captures ANY unhandled 5xx or runtime Error anywhere in the backend, redacts secrets,
 *   triggers the Bounded Self-Healing Agent asynchronously (deduplicated by fingerprint),
 *   and returns a structured 500 response carrying the self-heal caseId.
 */
@Catch()
export class GlobalBackendSelfHealFilter implements ExceptionFilter {
  constructor(
    private readonly coordinator: SelfHealCoordinator,
    @Inject(TOKENS.observability)
    private readonly meta: SelfObservabilityPort,
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      if (status < 500) {
        const body = exception.getResponse();
        if (typeof body === 'string') {
          res.status(status).json({ statusCode: status, message: body });
        } else {
          res.status(status).json(body);
        }
        return;
      }
    }

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;
    const errObj =
      exception instanceof Error
        ? exception
        : new Error(typeof exception === 'string' ? exception : 'Unknown error');

    const faultTagHeader =
      typeof req?.headers?.['x-self-heal-fault'] === 'string'
        ? req.headers['x-self-heal-fault']
        : undefined;
    const faultTag =
      faultTagHeader ??
      (errObj as Error & { faultTag?: string }).faultTag ??
      undefined;

    const nowIso = new Date().toISOString();
    const preview = this.coordinator.captureAsync(
      {
        occurredAt: nowIso,
        method: req?.method ?? 'GET',
        route: req?.path ?? req?.url ?? '/',
        statusCode: status,
        errorName: errObj.name || 'Error',
        message: errObj.message || 'Unhandled backend exception',
        stack: errObj.stack ?? '',
        faultTag,
        requestId:
          typeof req?.headers?.['x-request-id'] === 'string'
            ? req.headers['x-request-id']
            : undefined,
      },
      'L3',
      { autoApplyVerifiedPatch: true },
    );

    this.meta.recordSpan({
      kind: 'http',
      name: `self-heal.capture ${req?.method ?? 'GET'} ${req?.path ?? '/'}`,
      status: 'ERROR',
      durationMs: 1,
      startedAt: nowIso,
      endedAt: nowIso,
      attributes: {
        caseId: preview.caseId,
        category: preview.category,
        fingerprint: preview.fingerprint,
        statusCode: status,
      },
    });

    res.status(status).json({
      statusCode: status,
      error: 'INTERNAL_SERVER_ERROR',
      message: preview.message,
      selfHeal: {
        caseId: preview.caseId,
        fingerprint: preview.fingerprint,
        category: preview.category,
        severity: preview.severity,
        status: 'TRIGGERED',
      },
    });
  }
}
