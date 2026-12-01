#!/usr/bin/env bash
# Runs the end-to-end test against a real Supabase Realtime server in Docker.
# Needs: Docker, Node 20+, and Playwright with Chromium (npm i -g playwright && npx playwright install chromium).
set -euo pipefail
cd "$(dirname "$0")/.."

JWT_SECRET=local-test-jwt-secret-0123456789abcdef   # test-only, local containers
RT_IMAGE=supabase/realtime:v2.180.5
PG_IMAGE=supabase/postgres:15.20.0.006

cleanup() {
  kill "${PROXY_PID:-}" "${PREVIEW_PID:-}" 2>/dev/null || true
  docker rm -f tp-e2e-rt tp-e2e-db >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "Starting Postgres…"
docker rm -f tp-e2e-rt tp-e2e-db >/dev/null 2>&1 || true
docker run -d --name tp-e2e-db --network host -e POSTGRES_PASSWORD=postgres "$PG_IMAGE" >/dev/null
# The image restarts Postgres once during init, so retry until this works over TCP.
until docker exec -e PGPASSWORD=postgres tp-e2e-db psql -h 127.0.0.1 -U supabase_admin -d postgres -qc \
  'create schema if not exists _realtime; alter schema _realtime owner to supabase_admin;' >/dev/null 2>&1; do
  sleep 2
done

echo "Starting Realtime…"
docker run -d --name tp-e2e-rt --network host \
  -e PORT=4000 -e DB_HOST=127.0.0.1 -e DB_PORT=5432 -e DB_USER=supabase_admin -e DB_PASSWORD=postgres \
  -e DB_NAME=postgres -e DB_AFTER_CONNECT_QUERY='SET search_path TO _realtime' -e DB_ENC_KEY=supabaserealtime \
  -e API_JWT_SECRET="$JWT_SECRET" -e METRICS_JWT_SECRET="$JWT_SECRET" \
  -e SECRET_KEY_BASE="$(head -c 64 /dev/urandom | base64 | tr -dc 'a-zA-Z0-9' | head -c 64)" \
  -e ERL_AFLAGS='-proto_dist inet_tcp' -e DNS_NODES="''" -e RLIMIT_NOFILE=10000 -e APP_NAME=realtime \
  -e SEED_SELF_HOST=true -e RUN_JANITOR=true "$RT_IMAGE" >/dev/null
until curl -s -H 'Host: realtime-dev.localhost' localhost:4000/api/ping | grep -q Success; do sleep 2; done

node e2e/proxy.cjs & PROXY_PID=$!
ANON_KEY=$(node e2e/jwt.cjs "$JWT_SECRET")

echo "Building the app against the local server…"
VITE_SUPABASE_URL=http://localhost:8100 VITE_SUPABASE_ANON_KEY="$ANON_KEY" ./node_modules/.bin/vite build --outDir e2e/dist --emptyOutDir >/dev/null
./node_modules/.bin/vite preview --outDir e2e/dist --port 5199 --strictPort >/dev/null & PREVIEW_PID=$!
until curl -s -o /dev/null localhost:5199; do sleep 1; done

node e2e/e2e.cjs
