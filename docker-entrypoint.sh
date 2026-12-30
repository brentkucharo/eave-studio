#!/bin/sh
set -u

BASE_APP_DIR="/app"
DATA_DIR="${DATA_DIR:-/app/data}"
LIVE_APP_DIR="${DATA_DIR}/live-app"
UPDATE_EXIT_CODE=75
CHILD_PID=""

forward_signal() {
  if [ -n "$CHILD_PID" ]; then
    kill -TERM "$CHILD_PID" 2>/dev/null || true
    wait "$CHILD_PID" 2>/dev/null || true
  fi
  exit 0
}

trap forward_signal TERM INT

select_app_dir() {
  node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const baseDir = process.argv[1];
    const liveDir = process.argv[2];
    const readJson = (p) => {
      try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; }
    };
    const liveMeta = readJson(path.join(liveDir, ".eave-update.json"));
    const buildMeta = readJson(path.join(baseDir, ".eave-build.json"));
    const hasLiveFiles =
      fs.existsSync(path.join(liveDir, "server.ts")) &&
      fs.existsSync(path.join(liveDir, "dist", "index.html"));
    if (liveMeta && hasLiveFiles) {
      const liveTs = Number(liveMeta.installedAt) || 0;
      const buildTs = Number(buildMeta?.builtAt) || 0;
      const sameCommit =
        liveMeta.commit && buildMeta?.commit &&
        String(liveMeta.commit).toLowerCase() === String(buildMeta.commit).toLowerCase();
      if (liveTs > buildTs && !sameCommit) {
        process.stdout.write(liveDir);
        process.exit(0);
      }
    }
    process.stdout.write(baseDir);
  ' "$BASE_APP_DIR" "$LIVE_APP_DIR"
}

export EAVE_SUPERVISED=1

while true; do
  TARGET_DIR="$(select_app_dir)"
  START_TS="$(date +%s)"
  echo "[Eave Supervisor] Starting Eave Studio from ${TARGET_DIR}"

  (
    cd "$TARGET_DIR" || exit 1
    exec node server.ts
  ) &
  CHILD_PID=$!

  wait "$CHILD_PID"
  EXIT_CODE=$?
  CHILD_PID=""

  if [ "$EXIT_CODE" -eq "$UPDATE_EXIT_CODE" ]; then
    echo "[Eave Supervisor] Update installed — reloading server..."
    continue
  fi

  END_TS="$(date +%s)"
  UPTIME=$((END_TS - START_TS))

  # Automatic safety rollback if a live-updated build crashes immediately on startup
  if [ "$TARGET_DIR" = "$LIVE_APP_DIR" ] && [ "$EXIT_CODE" -ne 0 ] && [ "$UPTIME" -lt 8 ]; then
    echo "[Eave Supervisor] Live update crashed during startup (exit ${EXIT_CODE}); rolling back to baked image..."
    rm -f "${LIVE_APP_DIR}/.eave-update.json"
    continue
  fi

  exit "$EXIT_CODE"
done
