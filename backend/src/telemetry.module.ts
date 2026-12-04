import { Module } from '@nestjs/common';
import { TOKENS } from './domain/ports/tokens.js';
import type { LogQuery } from './domain/ports/driven/log-query.port.js';
import type { MetricsQuery } from './domain/ports/driven/metrics-query.port.js';
import type { TraceQuery } from './domain/ports/driven/trace-query.port.js';
import type { TelemetryProbe } from './domain/ports/driven/telemetry-probe.port.js';
import { adapterConfig, liveTelemetryConfig } from './config/config.loader.js';
import { BoundedHttp } from './adapters/driven/telemetry/live/bounded-http.js';
import {
  CollectorExportMetrics,
  FailoverMetrics,
  PrometheusMetrics,
} from './adapters/driven/telemetry/live/metrics.adapters.js';
import {
  HttpTelemetryProbe,
  LokiLogs,
  TempoTraces,
} from './adapters/driven/telemetry/live/logs-traces.adapters.js';

const disabled = () =>
  Promise.reject(
    new Error(
      'live telemetry disabled (adapters.config.yaml telemetry: fixture)',
    ),
  );

/** Fixture mode: live ports answer with an explicit evidence gap. */
const offline = {
  metrics: { queryMetrics: disabled } satisfies MetricsQuery,
  logs: { queryLogs: disabled } satisfies LogQuery,
  traces: { getTrace: disabled, searchTraces: disabled } satisfies TraceQuery,
  probe: { probe: async () => [] } satisfies TelemetryProbe,
};

function build() {
  if (adapterConfig().telemetry !== 'live') return offline;
  const c = liveTelemetryConfig();
  const http = (name: string, url: string) =>
    new BoundedHttp(name, url, c.http);
  return {
    metrics: new FailoverMetrics(
      new PrometheusMetrics(
        http('prometheus', c.endpoints.prometheus),
        c.publicLinks.prometheus,
      ),
      new CollectorExportMetrics(
        http('collector-export', c.endpoints.collectorExport),
      ),
    ),
    logs: new LokiLogs(http('loki', c.endpoints.loki), c.publicLinks.loki),
    traces: new TempoTraces(
      http('tempo', c.endpoints.tempo),
      c.publicLinks.tempo,
    ),
    probe: new HttpTelemetryProbe({
      prometheus: new URL('/-/ready', c.endpoints.prometheus).toString(),
      collector: c.endpoints.collectorHealth,
      loki: new URL('/ready', c.endpoints.loki).toString(),
      tempo: new URL('/ready', c.endpoints.tempo).toString(),
    }),
  };
}

const PORTS = Symbol('TelemetryPorts');

@Module({
  providers: [
    { provide: PORTS, useFactory: build },
    {
      provide: TOKENS.metrics,
      inject: [PORTS],
      useFactory: (p: ReturnType<typeof build>) => p.metrics,
    },
    {
      provide: TOKENS.logs,
      inject: [PORTS],
      useFactory: (p: ReturnType<typeof build>) => p.logs,
    },
    {
      provide: TOKENS.traces,
      inject: [PORTS],
      useFactory: (p: ReturnType<typeof build>) => p.traces,
    },
    {
      provide: TOKENS.probe,
      inject: [PORTS],
      useFactory: (p: ReturnType<typeof build>) => p.probe,
    },
  ],
  exports: [TOKENS.metrics, TOKENS.logs, TOKENS.traces, TOKENS.probe],
})
export class TelemetryModule {}
