import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

function document(path: string) {
  const value = parse(readFileSync(path, 'utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a configuration mapping in ' + path);
  return value;
}

// Read on use. Operators can atomically replace mounted YAML files on either replica.
export function adapterConfig() {
  const v = document(
    process.env.ADAPTER_CONFIG_PATH ?? 'config/adapters.config.yaml',
  );
  const telemetry = process.env.TELEMETRY_ADAPTER ?? v.telemetry;
  if (
    telemetry !== 'fixture' ||
    v.persistence !== 'typeorm' ||
    v.notifications !== 'in-app'
  )
    throw new Error(
      'Phase 1 requires fixture telemetry, TypeORM and in-app notifications',
    );
  const fixtureDirectory = process.env.FIXTURE_DIRECTORY ?? v.fixtureDirectory;
  if (typeof fixtureDirectory !== 'string' || !fixtureDirectory.trim())
    throw new Error('Missing fixtureDirectory');
  return {
    fixtureDirectory,
    telemetry,
    persistence: v.persistence,
    notifications: v.notifications,
    reasoning: process.env.REASONING_ADAPTER ?? v.reasoning,
    changeEvents: v.changeEvents,
    remediation: v.remediation,
  };
}

export function sloConfig() {
  const v = document(process.env.SLO_CONFIG_PATH ?? 'config/slo.config.yaml');
  if (
    !Number.isInteger(v.windowDays) ||
    v.windowDays < 1 ||
    typeof v.measurementPoint !== 'string' ||
    !v.services ||
    typeof v.services !== 'object' ||
    Array.isArray(v.services) ||
    !Object.values(v.services).every(
      (n) => typeof n === 'number' && n > 0 && n <= 1,
    ) ||
    !v.exclusions ||
    !['activeCanary', 'localRateLimit', 'retries'].every(
      (k) => typeof v.exclusions[k] === 'boolean',
    ) ||
    !Array.isArray(v.tiers) ||
    !v.tiers.length ||
    !v.tiers.every(
      (t: Record<string, number>) =>
        t &&
        t.longMinutes >= t.shortMinutes &&
        t.shortMinutes > 0 &&
        t.threshold > 0,
    )
  )
    throw new Error('Invalid SLO configuration');
  return {
    services: v.services as Record<string, number>,
    windowDays: v.windowDays as number,
    measurementPoint: v.measurementPoint as string,
    exclusions: v.exclusions as Record<string, boolean>,
    tiers: v.tiers as {
      longMinutes: number;
      shortMinutes: number;
      threshold: number;
    }[],
  };
}

export function recoveryConfig() {
  const v = document(
    process.env.RECOVERY_CONFIG_PATH ?? 'config/recovery-ladder.yaml',
  );
  if (
    !Array.isArray(v.levels) ||
    v.levels.at(-1) !== 'escalate' ||
    typeof v.emergencyCommitPattern !== 'string'
  )
    throw new Error('Invalid recovery ladder');
  return {
    levels: v.levels as string[],
    emergencyCommit: new RegExp(v.emergencyCommitPattern),
    humanRecencyMinutes: v.humanRecencyMinutes as number,
  };
}
