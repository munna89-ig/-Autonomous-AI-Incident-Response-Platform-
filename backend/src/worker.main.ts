import './config/local-env.js';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PersistenceModule } from './persistence.module.js';
import { OutboxPoller } from './adapters/driving/worker/outbox-poller.worker.js';
import { RemediationPoller } from './adapters/driving/worker/remediation.worker.js';
import { TelemetryHealthPoller } from './adapters/driving/worker/telemetry-health.worker.js';
import { TelemetryModule } from './telemetry.module.js';
@Module({
  imports: [PersistenceModule, TelemetryModule],
  providers: [OutboxPoller, TelemetryHealthPoller, RemediationPoller],
})
class WorkerModule {}
const app = await NestFactory.createApplicationContext(WorkerModule);
app.enableShutdownHooks();
