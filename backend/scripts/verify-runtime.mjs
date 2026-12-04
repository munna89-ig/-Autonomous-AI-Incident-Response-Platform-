import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { database } from '../dist/src/adapters/driven/persistence/typeorm.service.js';

const url = process.env.TEST_DATABASE_URL;
if (!url)
  throw new Error('Set TEST_DATABASE_URL to a dedicated PostgreSQL database');
const folder = await mkdtemp(join(tmpdir(), 'cha-runtime-'));
const children = [];
const db = database(url);
async function eventually(probe) {
  const deadline = Date.now() + 30000;
  do {
    if (children.some((child) => child.exitCode !== null))
      throw new Error('Runtime process exited early');
    if (await probe()) return;
    await delay(250);
  } while (Date.now() < deadline);
  throw new Error('Runtime check timed out');
}
try {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  const env = {
    ...process.env,
    PORT: String(port),
    DATABASE_URL: url,
    FIXTURE_DIRECTORY: folder,
    AUTH_TOKEN_SECRET:
      process.env.AUTH_TOKEN_SECRET ?? 'verify-runtime-ci-secret-0123456789',
  };
  for (const cmd of ['migrate', 'seed'])
    execFileSync(process.execPath, ['dist/src/adapters/driving/cli.js', cmd], {
      env,
    });
  const path = 'corrected/sample.compact.json';
  await mkdir(join(folder, 'corrected'));
  await writeFile(
    join(folder, path),
    JSON.stringify({
      run: randomUUID(),
      window: { start: '2026-12-03T02:00:00+06:00' },
      request_observations: {
        columns: ['timestamp', 'outcome'],
        rows: [
          [0, 'success'],
          [1, 'error'],
        ],
      },
      config_revisions: [{ id: 'CFG-test' }],
    }),
  );
  await db.initialize();
  for (const file of ['main', 'worker.main'])
    children.push(
      spawn(process.execPath, ['dist/src/' + file + '.js'], {
        env,
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'inherit'],
      }),
    );
  const base = 'http://127.0.0.1:' + port;
  await eventually(async () => {
    try {
      return (await fetch(base + '/readyz')).ok;
    } catch {
      return false;
    }
  });
  assert.equal((await (await fetch(base + '/services')).json()).length, 8);
  assert.equal((await (await fetch(base + '/slo')).json()).length, 8);
  const loginRes = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'sre@chabagan.ops',
      password: process.env.DEMO_USER_PASSWORD ?? 'ChaBaganDemo!2026',
    }),
  });
  assert.equal(loginRes.status, 200);
  const { accessToken } = await loginRes.json();
  assert.ok(accessToken, 'Expected Bearer accessToken from POST /auth/login');
  const load = () =>
    fetch(base + '/fixtures/load', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ path }),
    });
  const [first, duplicate] = await Promise.all([load(), load()]);
  assert.equal(first.status, 200);
  assert.equal(duplicate.status, 200);
  const result = await first.json();
  assert.deepEqual(await duplicate.json(), result);
  const rows = await (
    await fetch(
      base + '/observations?stream=' + encodeURIComponent(result.stream),
    )
  ).json();
  assert.deepEqual(
    rows.map((r) => r.observation.id),
    ['REQ-00001', 'REQ-00002'],
  );
  assert.equal(rows[1].observation.timestamp, '2026-12-02T20:00:01.000Z');
  const history = await (
    await fetch(base + '/history/' + encodeURIComponent(result.stream))
  ).json();
  assert.deepEqual(
    history.map((e) => e.type),
    ['fixture.loaded', 'requests.observed'],
  );
  await eventually(async () => {
    const [r] = await db.query(
      'SELECT count(*)::int AS n FROM cha_bagan_ops.notifications WHERE stream=$1',
      [result.stream],
    );
    return r.n === 1;
  });
  console.log(
    'API and standalone worker passed readiness, catalog, concurrent import, observation replay and single delivery checks.',
  );
} finally {
  await Promise.all(
    children.map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }),
  );
  if (db.isInitialized) await db.destroy();
  await rm(folder, { recursive: true, force: true });
}
