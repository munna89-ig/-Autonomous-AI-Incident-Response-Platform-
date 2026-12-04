import type { ProbeResult } from '../../correlation/collect-health.js';
/** Dependency-aware readiness of each telemetry backend. */
export interface TelemetryProbe {
  probe(): Promise<ProbeResult[]>;
}
