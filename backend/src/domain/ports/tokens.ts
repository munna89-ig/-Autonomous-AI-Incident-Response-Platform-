export const TOKENS = {
  auditStore: Symbol('AuditStore'),
  fixtures: Symbol('FixtureSource'),
  queue: Symbol('NotificationQueue'),
  clock: Symbol('Clock'),
  catalog: Symbol('CatalogQuery'),
  metrics: Symbol('MetricsQuery'),
  logs: Symbol('LogQuery'),
  traces: Symbol('TraceQuery'),
  probe: Symbol('TelemetryProbe'),
  changes: Symbol('ChangeEventQuery'),
  remediation: Symbol('RemediationGateway'),
  reasoning: Symbol('ReasoningPort'),
} as const;
