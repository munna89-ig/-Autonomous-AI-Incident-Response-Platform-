import './config/local-env.js';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PersistenceModule } from './persistence.module.js';
import { OutboxPoller } from './adapters/driving/worker/outbox-poller.worker.js';
@Module({ imports: [PersistenceModule], providers: [OutboxPoller] })
class WorkerModule {}
const app = await NestFactory.createApplicationContext(WorkerModule);
app.enableShutdownHooks();
