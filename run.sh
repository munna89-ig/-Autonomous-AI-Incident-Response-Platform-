#!/usr/bin/env bash
# ==============================================================================
# CHA-BAGAN OPS AI — One-Command Project Runner & Mentor Demo Launcher
# ==============================================================================
# Usage:
#   ./run.sh            Start full Docker HA backend (:8080) + Frontend (:3001)
#   ./run.sh ha         Same as above (2 APIs + Nginx + Worker + Postgres + OTel)
#   ./run.sh local      Start local single-node API (:3000) + Worker + UI (:3001)
#                       using backend/.env (Supabase + Gemini API + Gmail OAuth)
#   ./run.sh check      Run all backend & frontend builds, lint, unit & e2e tests
#   ./run.sh demo       Run 38-check Judge Demo against running API
#   ./run.sh load       Run 4-stage 50-VU HA Load & 14D Replay Test
#   ./run.sh failover   Prove live zero-downtime api-1 kill failover via Nginx
#   ./run.sh stop       Stop all Docker Compose containers
#   ./run.sh help       Show this help message
# ==============================================================================
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"
FRONTEND_PORT="${FRONTEND_PORT:-3001}"
CMD="${1:-ha}"

banner() {
  echo ""
  echo "======================================================================"
  echo "  $1"
  echo "======================================================================"
}

wait_ready() {
  local url="$1"
  local label="$2"
  echo "Waiting for $label ($url)..."
  for _ in $(seq 1 60); do
    if curl -sf "$url" >/dev/null 2>&1; then
      echo "  [OK] $label is ready."
      return 0
    fi
    sleep 0.5
  done
  echo "  [ERROR] Timed out waiting for $label ($url)" >&2
  return 1
}

print_urls() {
  local api_url="$1"
  echo ""
  echo "  Operator Dashboard : http://127.0.0.1:${FRONTEND_PORT}"
  echo "  Backend API        : ${api_url}"
  echo "  Health / Ready     : ${api_url}/healthz  |  ${api_url}/readyz"
  echo "  Meta-Observability : ${api_url}/meta/status  |  ${api_url}/metrics"
  if [[ "$api_url" == *":8080"* ]]; then
    echo "  Prometheus / Tempo : http://127.0.0.1:9090  |  http://127.0.0.1:3200"
  fi
  echo ""
  echo "  Demo Login Accounts (Password: ChaBaganDemo!2026):"
  echo "    - SRE              : sre@chabagan.ops"
  echo "    - Platform         : platform@chabagan.ops"
  echo "    - Service Owner    : ledger.owner@chabagan.ops"
  echo "    - Manager (RO)     : manager@chabagan.ops"
  echo ""
  echo "  In another terminal you can run:"
  echo "    ./run.sh demo      (38-check full workflow verification)"
  echo "    ./run.sh load      (50-VU HA load + 14D idempotent replay test)"
  echo "    ./run.sh failover  (live api-1 kill failover via Nginx)"
  echo ""
  echo "  Press Ctrl+C to stop the frontend."
}

run_ha() {
  banner "CHA-BAGAN OPS AI — Starting Docker Compose HA Stack + Frontend"
  if ! command -v docker >/dev/null 2>&1; then
    echo "Error: Docker is required for HA mode. Use './run.sh local' instead." >&2
    exit 1
  fi
  cd "$BACKEND_DIR"
  docker compose up -d --build
  docker compose ps
  wait_ready "http://127.0.0.1:8080/readyz" "Nginx HA API (:8080)"
  print_urls "http://127.0.0.1:8080"

  cd "$FRONTEND_DIR"
  BACKEND_URL="http://127.0.0.1:8080" PORT="$FRONTEND_PORT" npm run dev
}

run_local() {
  banner "CHA-BAGAN OPS AI — Starting Local Single-Node Mode (backend/.env)"
  if [[ ! -f "$BACKEND_DIR/.env" ]]; then
    echo "Error: $BACKEND_DIR/.env not found. Copy backend/.env.example and set DATABASE_URL." >&2
    exit 1
  fi

  cd "$BACKEND_DIR"
  echo "Building backend..."
  npm run build

  local api_pid=""
  local worker_pid=""
  cleanup() {
    echo ""
    echo "Shutting down local API and worker..."
    [[ -n "$api_pid" ]] && kill "$api_pid" 2>/dev/null || true
    [[ -n "$worker_pid" ]] && kill "$worker_pid" 2>/dev/null || true
  }
  trap cleanup EXIT INT TERM

  echo "Starting standalone worker..."
  npm run worker >/tmp/cha-bagan-worker.log 2>&1 &
  worker_pid=$!

  echo "Starting NestJS API on :3000..."
  PORT=3000 npm run start:prod >/tmp/cha-bagan-api.log 2>&1 &
  api_pid=$!

  wait_ready "http://127.0.0.1:3000/readyz" "Local API + Worker (:3000)"
  print_urls "http://127.0.0.1:3000"
  echo "  Logs: /tmp/cha-bagan-api.log  |  /tmp/cha-bagan-worker.log"
  echo ""

  cd "$FRONTEND_DIR"
  BACKEND_URL="http://127.0.0.1:3000" PORT="$FRONTEND_PORT" npm run dev
}

run_check() {
  banner "CHA-BAGAN OPS AI — Full Quality Verification"
  cd "$BACKEND_DIR"
  docker compose config --quiet
  npm run build
  npm run lint
  npm test
  npm run test:e2e

  cd "$FRONTEND_DIR"
  npm run lint
  npm run build
  echo ""
  echo "[PASS] All backend and frontend builds, lint, unit, architecture & e2e checks succeeded."
}

run_demo() {
  local api_url="${API_URL:-http://127.0.0.1:8080}"
  banner "CHA-BAGAN OPS AI — 38-Check Judge Demo ($api_url)"
  cd "$BACKEND_DIR"
  API_URL="$api_url" npm run demo
}

run_load() {
  local api_url="${API_URL:-http://127.0.0.1:8080}"
  local concurrency="${CONCURRENCY:-50}"
  local duration="${DURATION_SEC:-10}"
  banner "CHA-BAGAN OPS AI — HA Load & 14D Replay Test ($api_url, ${concurrency} VUs, ${duration}s)"
  cd "$BACKEND_DIR"
  API_URL="$api_url" CONCURRENCY="$concurrency" DURATION_SEC="$duration" npm run load-test
}

run_failover() {
  banner "CHA-BAGAN OPS AI — Live Zero-Downtime API Failover (Section 14A / R17)"
  cd "$BACKEND_DIR"
  echo "Stopping api-1 while sending 20 continuous requests to Nginx (:8080)..."
  docker compose stop api-1 >/dev/null
  local ok=0
  local fail=0
  for _ in $(seq 1 20); do
    local code
    code="$(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:8080/services)"
    printf "%s " "$code"
    if [[ "$code" == "200" ]]; then ok=$((ok + 1)); else fail=$((fail + 1)); fi
  done
  echo ""
  echo "Result while api-1 stopped: 200 OK = $ok / 20, non-200 = $fail"
  echo "Restarting api-1..."
  docker compose start api-1 >/dev/null
  for _ in $(seq 1 25); do
    if docker compose ps api-1 | grep -q healthy; then break; fi
    sleep 1
  done
  docker compose ps --format '{{.Service}}\t{{.Status}}' api-1 api-2
  if [[ "$fail" -ne 0 ]]; then
    echo "[FAIL] Observed $fail non-200 response(s) during failover." >&2
    exit 1
  fi
  echo "[PASS] Zero-downtime failover verified (20/20 HTTP 200 via api-2)."
}

run_stop() {
  banner "CHA-BAGAN OPS AI — Stopping Docker Compose Stack"
  cd "$BACKEND_DIR"
  docker compose down
}

show_help() {
  sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'
}

case "$CMD" in
  ha)       run_ha ;;
  local)    run_local ;;
  check)    run_check ;;
  demo)     run_demo ;;
  load)     run_load ;;
  failover) run_failover ;;
  stop)     run_stop ;;
  help|-h|--help) show_help ;;
  *)
    echo "Unknown command: $CMD" >&2
    show_help
    exit 1
    ;;
esac
