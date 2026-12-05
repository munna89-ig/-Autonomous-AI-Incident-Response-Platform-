import './config/local-env.js';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module.js';
import type { SelfObservabilityPort } from './domain/ports/driven/observability.port.js';
import { TOKENS } from './domain/ports/tokens.js';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });
  app.useBodyParser('json', { limit: '2mb' });
  app.useBodyParser('urlencoded', { limit: '2mb', extended: true });
  app.disable('x-powered-by');
  const meta = app.get<SelfObservabilityPort>(TOKENS.observability);
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const startedAtMs = Date.now();
    res.on('finish', () => {
      if (req.path === '/metrics' || req.path === '/meta/status') return;
      const endedAtMs = Date.now();
      meta.recordSpan({
        kind: 'http',
        name: `${req.method} ${req.path}`,
        status: res.statusCode >= 500 ? 'ERROR' : 'OK',
        durationMs: Math.max(0.1, endedAtMs - startedAtMs),
        startedAt: new Date(startedAtMs).toISOString(),
        endedAt: new Date(endedAtMs).toISOString(),
        attributes: {
          method: req.method,
          route: req.path,
          statusCode: res.statusCode,
        },
      });
    });
    next();
  });
  app.enableShutdownHooks();
  const server = (await app.listen(process.env.PORT ?? 3000)) as {
    keepAliveTimeout?: number;
    headersTimeout?: number;
  };
  // Align Node HTTP keep-alive above Nginx upstream keepalive to prevent ECONNRESET/502 under load.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
}
await bootstrap();
