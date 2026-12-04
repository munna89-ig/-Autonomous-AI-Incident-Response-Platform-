import { Module } from '@nestjs/common';
import { TOKENS } from './domain/ports/tokens.js';
import { OtelSelfTelemetryAdapter } from './adapters/driven/observability/otel-self-telemetry.adapter.js';

@Module({
  providers: [
    {
      provide: TOKENS.observability,
      useFactory: () => new OtelSelfTelemetryAdapter(),
    },
  ],
  exports: [TOKENS.observability],
})
export class ObservabilityModule {}
