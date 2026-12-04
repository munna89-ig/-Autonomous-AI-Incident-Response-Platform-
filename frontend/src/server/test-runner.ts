import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Runs the backend's own test suites on demand so they can be shown live in
 * the dashboard. Local / demo only: see `testRunnerEnabled`.
 */

export type TestKind = "unit" | "load";

export interface UnitFileResult {
  file: string;
  passed: number;
  failed: number;
  skipped: number;
  durationMs: number;
}

export interface UnitResult {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  durationMs: number;
  files: UnitFileResult[];
  failures: { file: string; name: string; message: string }[];
}

export interface LoadStage {
  stage: string;
  concurrency: number;
  durationSec: number;
  totalRequests: number;
  rps?: number;
  errorCount: number;
  errorRatePct?: number;
  p50Ms?: number;
  p95Ms?: number;
  p99Ms?: number;
  statusCounts?: Record<string, number>;
  uniqueIncidentsCreated?: number;
  appliedSideEffects?: number | null;
  recordedReplays?: number | null;
  executeReplay?: string;
  approveHeldByRbac?: boolean;
  note?: string;
}

export interface LoadResult {
  target: string;
  concurrency?: number;
  durationSec?: number;
  passed: boolean;
  totalErrors: number;
  /** Set when requests could not reach the API at all (it stopped or restarted mid-run). */
  diagnosis?: string | null;
  unreachableRequests?: number;
  stages: LoadStage[];
  preflightError?: string;
  meta?: { platformSlo?: unknown; queueDepth?: number | null; alertsFiring?: string[] } | null;
}

export interface TestRun {
  id: string;
  kind: TestKind;
  status: "running" | "passed" | "failed" | "error";
  startedAt: string;
  finishedAt: string | null;
  log: string[];
  error: string | null;
  unit?: UnitResult;
  load?: LoadResult;
}

const MAX_LOG_LINES = 400;
const RUN_TIMEOUT_MS = 5 * 60_000;

interface State {
  runs: Partial<Record<TestKind, TestRun>>;
  procs: Partial<Record<TestKind, ChildProcess>>;
}
// Survives dev-server hot reloads.
const g = globalThis as typeof globalThis & { __opsTestRunner?: State };
const state: State = (g.__opsTestRunner ??= { runs: {}, procs: {} });

export function testRunnerEnabled(): boolean {
  if (process.env.ENABLE_TEST_RUNNER === "true") return true;
  if (process.env.ENABLE_TEST_RUNNER === "false") return false;
  return process.env.NODE_ENV !== "production";
}

export function backendDir(): string {
  return path.resolve(/*turbopackIgnore: true*/ process.env.BACKEND_DIR ?? path.join(/*turbopackIgnore: true*/ process.cwd(), "..", "backend"));
}

export function backendUrl(): string {
  return (process.env.BACKEND_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
}

export function getRun(kind: TestKind): TestRun | null {
  return state.runs[kind] ?? null;
}

function pushLog(run: TestRun, chunk: string) {
  // Strip ANSI colour codes so the log reads cleanly in the browser.
  const clean = chunk.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
  for (const line of clean.split(/\r?\n/)) {
    if (line.trim()) run.log.push(line);
  }
  if (run.log.length > MAX_LOG_LINES) run.log.splice(0, run.log.length - MAX_LOG_LINES);
}

interface VitestJson {
  numTotalTests: number;
  numPassedTests: number;
  numFailedTests: number;
  numPendingTests?: number;
  numTodoTests?: number;
  startTime?: number;
  testResults: {
    name: string;
    startTime?: number;
    endTime?: number;
    message?: string;
    assertionResults: {
      title: string;
      fullName?: string;
      status: string;
      duration?: number | null;
      failureMessages?: string[];
    }[];
  }[];
}

function firstUsefulLine(text: string): string {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  return (lines.find((l) => !/STACK_TRACE_ERROR/.test(l)) ?? lines[0] ?? "").slice(0, 300);
}

function summariseVitest(json: VitestJson, root: string): UnitResult {
  const files: UnitFileResult[] = json.testResults.map((f) => {
    const a = f.assertionResults;
    return {
      file: path.relative(root, f.name).replace(/\\/g, "/"),
      passed: a.filter((t) => t.status === "passed").length,
      failed: a.filter((t) => t.status === "failed").length,
      skipped: a.filter((t) => t.status !== "passed" && t.status !== "failed").length,
      durationMs: Math.max(0, Math.round((f.endTime ?? 0) - (f.startTime ?? 0))),
    };
  });
  const failures = json.testResults.flatMap((f) => {
    const file = path.relative(root, f.name).replace(/\\/g, "/");
    const failed = f.assertionResults
      .filter((t) => t.status === "failed")
      .map((t) => ({
        file,
        name: t.fullName ?? t.title,
        message: firstUsefulLine(t.failureMessages?.[0] ?? ""),
      }));
    // A file that fails to load has no assertions, only a message.
    if (!failed.length && f.message) failed.push({ file, name: "(suite failed to load)", message: f.message.slice(0, 300) });
    return failed;
  });
  return {
    total: json.numTotalTests,
    passed: json.numPassedTests,
    failed: json.numFailedTests,
    skipped: (json.numPendingTests ?? 0) + (json.numTodoTests ?? 0),
    durationMs: files.reduce((sum, f) => sum + f.durationMs, 0),
    files: files.sort((x, y) => x.file.localeCompare(y.file)),
    failures,
  };
}

export interface LoadOptions {
  concurrency: number;
  durationSec: number;
}

/** Starts a run unless one of the same kind is already running; returns the current run. */
export function startRun(kind: TestKind, accessToken: string, load?: LoadOptions): TestRun {
  const existing = state.runs[kind];
  if (existing?.status === "running") return existing;

  const root = backendDir();
  const id = `${kind}-${Date.now().toString(36)}`;
  const outFile = path.join(tmpdir(), `cha-bagan-${id}.json`);
  const run: TestRun = {
    id,
    kind,
    status: "running",
    startedAt: new Date().toISOString(),
    finishedAt: null,
    log: [],
    error: null,
  };
  state.runs[kind] = run;

  const vitestEntry = path.join(root, "node_modules", "vitest", "vitest.mjs");
  const loadScript = path.join(root, "scripts", "load-test.mjs");
  const entry = kind === "unit" ? vitestEntry : loadScript;
  if (!existsSync(entry)) {
    run.status = "error";
    run.error = `Not found: ${entry}. Set BACKEND_DIR to the backend folder${kind === "unit" ? " and run npm install there" : ""}.`;
    run.finishedAt = new Date().toISOString();
    return run;
  }

  const args =
    kind === "unit"
      ? [
          vitestEntry,
          "run",
          // Read vitest.config.ts in memory instead of bundling it into
          // node_modules/.vite-temp: that temp file is seen by the backend's
          // `nest start --watch` TypeScript watcher and can restart the API.
          "--configLoader",
          "runner",
          "test/unit",
          "test/architecture",
          "test/contracts",
          // Generous timeout: the demo may run while the machine is busy (agent checks, dev server).
          "--testTimeout=60000",
          "--reporter=default",
          "--reporter=json",
          `--outputFile.json=${outFile}`,
        ]
      : [loadScript];

  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" };
  if (kind === "load") {
    Object.assign(env, {
      API_URL: backendUrl(),
      AUTH_TOKEN: accessToken,
      CONCURRENCY: String(load?.concurrency ?? 10),
      DURATION_SEC: String(load?.durationSec ?? 5),
      LOAD_RESULT_FILE: outFile,
    });
  }

  const child = spawn(process.execPath, args, { cwd: root, env, windowsHide: true });
  state.procs[kind] = child;
  pushLog(run, `$ ${kind === "unit" ? "vitest run test/unit test/architecture test/contracts" : `load-test (${env.CONCURRENCY} VUs, ${env.DURATION_SEC}s) -> ${backendUrl()}`}`);
  child.stdout?.on("data", (d: Buffer) => pushLog(run, d.toString("utf8")));
  child.stderr?.on("data", (d: Buffer) => pushLog(run, d.toString("utf8")));

  const timer = setTimeout(() => {
    pushLog(run, `Timed out after ${RUN_TIMEOUT_MS / 1000}s, stopping.`);
    child.kill();
  }, RUN_TIMEOUT_MS);

  const finish = async (code: number | null, spawnError?: Error) => {
    clearTimeout(timer);
    state.procs[kind] = undefined;
    if (run.status !== "running") return;
    try {
      if (spawnError) throw spawnError;
      const raw = await readFile(outFile, "utf8").catch(() => null);
      if (raw) {
        if (kind === "unit") run.unit = summariseVitest(JSON.parse(raw) as VitestJson, root);
        else run.load = JSON.parse(raw) as LoadResult;
      }
      const passed = kind === "unit" ? code === 0 && !!run.unit && run.unit.failed === 0 : code === 0 && !!run.load?.passed;
      run.status = passed ? "passed" : raw ? "failed" : "error";
      if (!raw) run.error = `Runner exited with code ${code ?? "?"} before writing a result. See the log.`;
    } catch (err) {
      run.status = "error";
      run.error = err instanceof Error ? err.message : String(err);
    } finally {
      run.finishedAt = new Date().toISOString();
      await rm(outFile, { force: true }).catch(() => undefined);
    }
  };
  child.on("error", (err) => void finish(null, err));
  child.on("close", (code) => void finish(code));
  return run;
}
