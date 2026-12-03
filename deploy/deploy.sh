#!/bin/bash
# ═══════════════════════════════════════════════════════════════════════════
# GUIDEON resilient deploy  (lives at /opt/deploy.sh on the ODP VPS)
# ---------------------------------------------------------------------------
# Called by the deploy webhook and by manual `bash /opt/deploy.sh`.
#
# Why this exists: the old one-liner `docker compose up -d --build` failed
# SILENTLY when `npm ci` hit a transient registry hiccup (exit 146) — git pull
# had already succeeded, the build aborted, the OLD container kept running, and
# nobody was told. Deploys looked green but served stale code.
#
# This version:
#   0. Runs the full test suite first; a failure blocks the deploy (old code stays live).
#   1. Retries the image build up to 3x (rides out transient npm/network fails).
#   2. Recreates the container from the fresh image and verifies the site is
#      actually serving HTTP 200 afterwards.
#   3. Emails ADMIN_EMAIL via Resend on ANY failure — never fails silently.
# Keep a copy in the repo (deploy/deploy.sh) in sync with /opt/deploy.sh.
# ═══════════════════════════════════════════════════════════════════════════
set -uo pipefail   # deliberately NOT -e: we handle each failure and alert.

REPO=/opt/guideon
TAG='== Guideon Deploy =='

# Load ONLY the Resend creds we need. We do NOT `source` .env: bash chokes on
# unquoted values that contain spaces or <> — e.g. EMAIL_FROM=Guideon
# <noreply@guideon.om> is a syntax error that aborts sourcing and would leave
# RESEND_API_KEY unset, silently breaking the very alerts we rely on.
_env() { grep -E "^$1=" "$REPO/deploy/.env" 2>/dev/null | head -1 | cut -d= -f2-; }
RESEND_API_KEY=$(_env RESEND_API_KEY)
EMAIL_FROM=$(_env EMAIL_FROM)
ADMIN_EMAIL=$(_env ADMIN_EMAIL)
# Alert recipients: prefer ADMIN_ALERT_EMAIL (comma-separated list, matches the
# app's emailService convention) so deploy alerts can fan out to several inboxes
# (e.g. a reliable hotmail + the official admin@guideon.om). Falls back to
# ADMIN_EMAIL, then a hard default.
ADMIN_ALERT_EMAIL=$(_env ADMIN_ALERT_EMAIL)

# alert "subject" "body"  — best-effort email; never blocks the deploy.
# Sends ONE message PER recipient. Critical: Resend suppresses the ENTIRE
# message if ANY single "to" address is on its suppression list — so bundling a
# suppressed address (e.g. admin@guideon.om) together with a good one (hotmail)
# would silently drop the alert for BOTH. Separate sends isolate each address so
# a healthy inbox always gets the alert regardless of the others.
alert() {
  [ -z "${RESEND_API_KEY:-}" ] && { echo "!! alert (no RESEND key): $1"; return 0; }
  local from="${EMAIL_FROM:-Guideon <noreply@guideon.om>}"
  local recips="${ADMIN_ALERT_EMAIL:-${ADMIN_EMAIL:-admin@guideon.om}}"
  local addr payload oldIFS="$IFS"
  IFS=','
  for addr in $recips; do
    addr="$(printf '%s' "$addr" | tr -d '[:space:]')"   # trim
    [ -z "$addr" ] && continue
    if command -v jq >/dev/null 2>&1; then
      payload=$(jq -n --arg f "$from" --arg t "$addr" --arg s "$1" --arg b "$2" \
        '{from:$f,to:[$t],subject:$s,text:$b}')
    else
      payload=$(printf '{"from":"%s","to":"%s","subject":"%s","text":"%s"}' \
        "$from" "$addr" "$1" "$2")
    fi
    curl -s --max-time 15 -X POST https://api.resend.com/emails \
      -H "Authorization: Bearer $RESEND_API_KEY" \
      -H "Content-Type: application/json" -d "$payload" >/dev/null 2>&1 || true
  done
  IFS="$oldIFS"
}

echo "$TAG start $(date -u +%FT%TZ)"

# Serialize deploys: the push webhook and a manual `bash /opt/deploy.sh` can
# fire at once and race on git/docker (transient "git pull"/"up -d" failures
# that triggered false-alarm alerts). Take an exclusive lock; if another deploy
# already holds it, exit cleanly (0) — the running one covers this commit.
exec 9>/tmp/guideon-deploy.lock
if ! flock -n 9; then
  echo "$TAG another deploy is already running — skipping this one."
  exit 0
fi

cd "$REPO" || { echo "FATAL: $REPO missing"; exit 1; }

BEFORE=$(git rev-parse --short HEAD 2>/dev/null || echo '?')
if ! git pull origin main; then
  alert "🔴 Guideon deploy FAILED (git pull)" "git pull origin main failed on the VPS. Site unchanged (was $BEFORE)."
  echo "$TAG git pull FAILED"; exit 1
fi
AFTER=$(git rev-parse --short HEAD 2>/dev/null || echo '?')
echo "commit $BEFORE -> $AFTER"

# ── 0. Test gate: nothing ships unless the whole suite passes ──
# The GitHub CI runs in parallel with this webhook, so a red CI never stopped a
# deploy — a syntax error in gd-navbar.js shipped and blanked the navigation
# bar on every page while CI was still running. The suite now runs HERE, in a
# throwaway container from the same Node image the app is built on, before
# anything is built. On failure the old container keeps serving and the admins
# get an email. Named volumes cache node_modules and the npm cache, so a normal
# run costs well under a minute.
echo ">> test gate: running the suite for $AFTER"
TEST_LOG=/tmp/guideon-test-gate.log
if ! docker run --rm \
      -v "$REPO":/src -v guideon-test-modules:/src/node_modules -v guideon-npm-cache:/root/.npm \
      -w /src -e NODE_ENV=test \
      -e SUPABASE_URL=https://placeholder.supabase.co -e SUPABASE_ANON_KEY=placeholder \
      node:22.20-slim sh -c 'npm ci --no-audit --no-fund --ignore-scripts >/dev/null 2>&1 && npm test' \
      > "$TEST_LOG" 2>&1; then
  FAILS=$(grep -E '^✖|not ok' "$TEST_LOG" | head -8)
  alert "🔴 Guideon deploy BLOCKED (tests failed)" \
        "Commit $AFTER was NOT deployed: the test suite failed. The previous version ($BEFORE) is still live.

Failing tests:
$FAILS

Full log on the VPS: $TEST_LOG"
  echo "$TAG TESTS FAILED — deploy blocked, $BEFORE still live"; tail -30 "$TEST_LOG"; exit 1
fi
# Node prints "ℹ pass N" on a terminal and TAP "# pass N" when piped — match both.
echo ">> test gate passed: $(grep -E '^(ℹ|#) (tests|pass) ' "$TEST_LOG" | paste -sd' ')"

cd "$REPO/deploy" || { echo "FATAL: deploy dir missing"; exit 1; }

# ── 1. Build the image, retrying transient failures (npm ci exit 146 etc.) ──
BUILD_OK=0
for i in 1 2 3; do
  echo ">> build attempt $i/3"
  if docker compose build app; then BUILD_OK=1; break; fi
  echo ">> build attempt $i failed"
  [ "$i" -lt 3 ] && { echo ">> retrying in 15s..."; sleep 15; }
done
if [ "$BUILD_OK" -ne 1 ]; then
  alert "🔴 Guideon deploy FAILED (build ×3)" \
        "docker compose build failed 3 times for commit $AFTER. The OLD container is still running (stale code live). Manual rebuild needed: ssh in, cd /opt/guideon/deploy, docker compose build app."
  echo "$TAG BUILD FAILED after 3 attempts"; exit 1
fi

# ── 2. Recreate the container from the freshly built image ──
# Retry: overlapping deploys can leave a stale container ref, so `up -d` throws
# a transient "No such container" that resolves on a second attempt.
#
# --force-recreate is NOT belt-and-braces, it is the fix for a real silent
# stale deploy: on 2026-12-04 a build succeeded, the image was tagged
# deploy-app:latest, and `docker compose up -d` printed "Container guideon-app
# Running" and left the OLD container in place. The site returned HTTP 200, the
# deploy reported success, and the new code was not being served at all. With
# BuildKit writing an attestation manifest list, the image digest compose
# compares does not always change the way it expects, so "no config change" is
# the wrong conclusion. Recreating unconditionally costs a few seconds of
# downtime per deploy and removes a failure mode that cannot be noticed.
UP_OK=0
for i in 1 2 3; do
  if docker compose up -d --force-recreate app && docker compose up -d; then UP_OK=1; break; fi
  echo ">> up -d attempt $i failed"
  [ "$i" -lt 3 ] && { echo ">> retrying in 8s..."; sleep 8; }
done
if [ "$UP_OK" -ne 1 ]; then
  alert "🔴 Guideon deploy FAILED (up -d ×3)" "docker compose up -d failed 3 times for commit $AFTER after a successful build."
  echo "$TAG up -d FAILED"; exit 1
fi

# The running container must be the image we just built. This is the check that
# would have caught the stale deploy above, where everything else was green.
WANT=$(docker image inspect deploy-app:latest --format '{{.Id}}' 2>/dev/null || echo want-unknown)
GOT=$(docker inspect guideon-app --format '{{.Image}}' 2>/dev/null || echo got-unknown)
if [ "$WANT" != "$GOT" ]; then
  alert "🔴 Guideon deploy SERVING STALE CODE" \
        "Commit $AFTER was built and the site is up, but guideon-app is running image $GOT while the fresh image is $WANT. The old code is live. Fix: cd /opt/guideon/deploy && docker compose up -d --force-recreate app"
  echo "$TAG STALE: container image $GOT != built $WANT"; exit 1
fi
echo ">> container is running the freshly built image"
# git pull creates new inodes nginx must remount.
docker restart guideon-nginx >/dev/null 2>&1 || true
sleep 6

# ── 3. Verify the site actually serves, or shout about it ──
CODE=$(curl -sS -o /dev/null -w '%{http_code}' https://guideon.om --max-time 15 || echo 000)
if [ "$CODE" != "200" ]; then
  alert "🔴 Guideon deploy UNHEALTHY" "After deploying commit $AFTER the site returned HTTP $CODE (expected 200). Check: docker ps, docker logs guideon-app."
  echo "$TAG UNHEALTHY: HTTP $CODE"; exit 1
fi

# ── 4. Housekeeping: stop Docker build-cache bloat that once starved the host
# (a 57GB cache drove load to 45, 170MB free RAM, and every build timed out).
# Prune layers/images unused for a week. Runs only AFTER a healthy deploy, in
# the background, and never fails the deploy.
( docker builder prune -af --filter until=168h >/dev/null 2>&1 || true
  docker image   prune -af --filter until=168h >/dev/null 2>&1 || true ) &

echo "$TAG Done — commit $AFTER live, site HTTP $CODE"
