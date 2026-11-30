#!/usr/bin/env bash
# Starts the relay, AI service and Caddy; exits if any of them stops so Render restarts the container.
set -euo pipefail

missing=0
for name in JWT_SECRET AI_SHARED_SECRET GEMINI_API_KEY API_UPSTREAM; do
  if [ -z "${!name:-}" ]; then echo "Missing required environment variable: $name" >&2; missing=1; fi
done
[ "$missing" -eq 0 ] || exit 1
if [ "${#AI_SHARED_SECRET}" -lt 32 ]; then echo "AI_SHARED_SECRET must be at least 32 characters" >&2; exit 1; fi

export API_UPSTREAM="${API_UPSTREAM%/}"
export API_BASE_URL="${API_UPSTREAM}/api"
export REALTIME_TLS_ENABLED=false REALTIME_HOST=127.0.0.1 REALTIME_PORT=1234
export AI_HOST=127.0.0.1 AI_PORT=8000
export PORT="${PORT:-10000}"

node /srv/app/ws-server.js &
python3 /srv/ai/gemini_copilot.py &
caddy run --config /etc/caddy/Caddyfile --adapter caddyfile &

wait -n
echo "A CodeLock process exited; stopping so Render restarts the service." >&2
exit 1
