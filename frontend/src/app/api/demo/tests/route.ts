import { createHash } from "node:crypto";
import { backendUrl, getRun, startRun, testRunnerEnabled, type TestKind } from "@/server/test-runner";

/**
 * Demo test runner: lets a signed-in operator run the backend unit suite and
 * load test from the dashboard. Enabled by default; set ENABLE_TEST_RUNNER=false to disable.
 */

const KINDS: readonly TestKind[] = ["unit", "load"];

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/** Tokens recently confirmed by the backend, so polling does not call /auth/me every second. */
const verified = new Map<string, number>();
const VERIFY_TTL_MS = 30_000;

async function authorise(req: Request): Promise<{ token: string } | Response> {
  if (!testRunnerEnabled()) {
    return json({ error: "DISABLED", message: "Test runner is disabled. Set ENABLE_TEST_RUNNER=true to allow it." }, 403);
  }
  const header = req.headers.get("authorization") ?? "";
  const token = /^Bearer\s+(.+)$/i.exec(header)?.[1]?.trim();
  if (!token) return json({ error: "UNAUTHORIZED", message: "Sign in first." }, 401);
  const key = createHash("sha256").update(token).digest("hex");
  const now = Date.now();
  if ((verified.get(key) ?? 0) > now) return { token };
  try {
    const me = await fetch(`${backendUrl()}/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (me.status === 401 || me.status === 403) {
      verified.delete(key);
      return json({ error: "UNAUTHORIZED", message: "Session expired. Sign in again." }, 401);
    }
    if (!me.ok) return json({ error: "BACKEND_ERROR", message: `Backend returned ${me.status}.` }, 502);
    for (const [k, exp] of verified) if (exp <= now) verified.delete(k);
    verified.set(key, now + VERIFY_TTL_MS);
  } catch {
    return json({ error: "BACKEND_OFFLINE", message: `Backend not reachable at ${backendUrl()}.` }, 503);
  }
  return { token };
}

function kindOf(value: unknown): TestKind | null {
  return KINDS.includes(value as TestKind) ? (value as TestKind) : null;
}

export async function GET(req: Request) {
  const auth = await authorise(req);
  if (auth instanceof Response) return auth;
  const kind = kindOf(new URL(req.url).searchParams.get("kind"));
  if (!kind) return json({ error: "BAD_REQUEST", message: "kind must be unit or load" }, 400);
  return json({ run: getRun(kind) });
}

export async function POST(req: Request) {
  const auth = await authorise(req);
  if (auth instanceof Response) return auth;
  const body = (await req.json().catch(() => ({}))) as { kind?: unknown; concurrency?: unknown; durationSec?: unknown };
  const kind = kindOf(body.kind);
  if (!kind) return json({ error: "BAD_REQUEST", message: "kind must be unit or load" }, 400);
  const clamp = (v: unknown, lo: number, hi: number, d: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
  };
  const run = startRun(kind, auth.token, {
    concurrency: clamp(body.concurrency, 1, 50, 10),
    durationSec: clamp(body.durationSec, 2, 30, 5),
  });
  return json({ run }, 202);
}
