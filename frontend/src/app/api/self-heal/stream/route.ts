export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const backendUrl = process.env.BACKEND_URL ?? "http://127.0.0.1:3000";

export async function GET(request: Request) {
  const upstream = await fetch(`${backendUrl}/self-heal/stream`, {
    headers: { Accept: "text/event-stream" },
    cache: "no-store",
    signal: request.signal,
  });

  if (!upstream.ok || !upstream.body) {
    return new Response(
      `event: error\ndata: ${JSON.stringify({ status: upstream.status })}\n\n`,
      {
        status: 502,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      },
    );
  }

  return new Response(upstream.body, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
