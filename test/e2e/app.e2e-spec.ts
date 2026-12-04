import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import { TOKENS } from '../../src/domain/ports/tokens.js';
import { AppModule } from '../../src/app.module.js';

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DataSource)
      .useValue({ isInitialized: false })
      .overrideProvider(TOKENS.catalog)
      .useValue({ ready: async () => false })
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  it('/ (GET)', () => {
    return request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect('Hello World!');
  });

  it('reports liveness and refuses readiness without a worker', async () => {
    await request(app.getHttpServer())
      .get('/healthz')
      .expect(200, { status: 'alive' });
    await request(app.getHttpServer()).get('/readyz').expect(503);
  });

  afterEach(async () => {
    await app.close();
  });
});
