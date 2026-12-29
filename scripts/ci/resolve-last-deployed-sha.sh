#!/usr/bin/env bash
# Resolve the exact commit sha of the most recent deploy run that both built and released on main.
# Prints one line `sha=<40 hex>` or `sha=` (empty means fail open to deploy in deploy-kx-test.yml). Always exits 0.
# Never uses the deploy run's outer headSha (the default-branch tip when the run was created); reads the built sha
# recorded from `git rev-parse HEAD` inside build-push and uploaded as the `deploy-built-sha` artifact. Missing or
# malformed artifacts are skipped in favour of an older verified run, or yield empty sha (fail open).
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ -z "${GITHUB_REPOSITORY:-}" ] || ! command -v gh >/dev/null 2>&1 || ! command -v jq >/dev/null 2>&1; then
  printf 'sha=\n'
  exit 0
fi

RUN_IDS="$(gh run list --repo "$GITHUB_REPOSITORY" --workflow deploy-kx-test.yml --branch main --event workflow_run --status success --limit 20 --json databaseId 2>/dev/null | jq -r '.[] | .databaseId' 2>/dev/null || true)"

while IFS= read -r RUN_ID; do
  case "$RUN_ID" in
    ''|*[!0-9]*) continue ;;
  esac
  JOBS="$(gh run view "$RUN_ID" --repo "$GITHUB_REPOSITORY" --json jobs 2>/dev/null || true)"
  [ -n "$JOBS" ] || continue
  if ! printf '%s' "$JOBS" | jq -e -f "$SCRIPT_DIR/last-deployed-filter.jq" >/dev/null 2>&1; then
    continue
  fi
  TMPD="$(mktemp -d 2>/dev/null || true)"
  [ -n "$TMPD" ] || continue
  BUILT=""
  if gh run download "$RUN_ID" --repo "$GITHUB_REPOSITORY" --name deploy-built-sha --dir "$TMPD" >/dev/null 2>&1 && [ -f "$TMPD/built-sha.txt" ]; then
    BUILT="$(tr -d ' \t\r\n' < "$TMPD/built-sha.txt" 2>/dev/null || true)"
  fi
  rm -rf "$TMPD"
  case "$BUILT" in
    ''|*[!0-9a-fA-F]*) continue ;;
  esac
  if [ "${#BUILT}" -eq 40 ]; then
    printf 'sha=%s\n' "$BUILT"
    exit 0
  fi
done <<EOF_RUN_IDS
$RUN_IDS
EOF_RUN_IDS

printf 'sha=\n'
exit 0
