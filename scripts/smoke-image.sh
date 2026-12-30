#!/usr/bin/env bash
# Starts a Kiste image and uses each native dependency once, so an image whose binaries are missing or broken on its
# platform fails here and not at a user's: better-sqlite3 (migrations on start), sharp (thumbnail of an uploaded image)
# and argon2 (hash and check a password). Needs docker, curl, jq and openssl.
#
#   scripts/smoke-image.sh <image>
set -euo pipefail

image="${1:?usage: scripts/smoke-image.sh <image>}"
name="kiste-smoke-$$"
KISTE_ADMIN_TOKEN="$(openssl rand -hex 32)"
export KISTE_ADMIN_TOKEN

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "smoke test failed; server log without requests:" >&2
    docker logs "$name" 2>&1 | grep -v '"msg":"request"' | tail -n 50 >&2 || true
  fi
  docker rm -f -v "$name" >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT

# A free port on the loopback address only.
docker run -d --name "$name" -p 127.0.0.1::3000 -e KISTE_ADMIN_TOKEN "$image" >/dev/null
api="http://$(docker port "$name" 3000)/api/v1"
curl -fsS --retry 30 --retry-delay 1 --retry-all-errors "$api/health" 2>/dev/null
echo
echo "platform: $(docker exec "$name" node -p 'process.platform + "/" + process.arch')"

# The demo data uploads images without thumbnails, so every thumbnail there is comes from the server.
docker exec -e KISTE_ADMIN_TOKEN "$name" node src/seed.ts
get() { curl -fsS -H "Authorization: Bearer $KISTE_ADMIN_TOKEN" "$api/$1"; }
version="$(get "assets?project=moonbase&type=image&limit=1" | jq -r '.items[0] | "\(.id)/versions/\(.currentVersion)"')"
tries=0
until get "assets/$version/renditions" | jq -e 'any(.items[]; .kind == "thumb-256")' >/dev/null; do
  tries=$((tries + 1))
  if [ "$tries" -ge 20 ]; then
    echo "no thumbnail after 20 s" >&2
    exit 1
  fi
  sleep 1
done
echo "thumbnail: ok"

password="$(openssl rand -hex 16)"
curl -fsS -o /dev/null -H "Authorization: Bearer $KISTE_ADMIN_TOKEN" --json \
  "{\"handle\":\"smoke\",\"name\":\"Smoke\",\"password\":\"$password\"}" "$api/setup"
curl -fsS -o /dev/null --json "{\"handle\":\"smoke\",\"password\":\"$password\"}" "$api/auth/login"
echo "setup and sign-in: ok"

# The setup command next to the running server (ADR 0038): a token for an agent, and nothing left to set up.
token="$(docker exec "$name" node src/setup.ts token "Smoke Agent")"
curl -fsS -H "Authorization: Bearer $token" "$api/auth/me" | jq -e '.user.handle == "smoke-agent"' >/dev/null
docker exec "$name" node src/setup.ts --url http://localhost:3000 | grep -q "already set up"
echo "setup command: ok"
