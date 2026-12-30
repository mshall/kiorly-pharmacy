#!/usr/bin/env bash
# Resolve the exact commit sha of the most recent CLEAN deploy run that built and released on main.
# Prints one line `sha=<40 hex>` or `sha=` (empty means fail open to deploy in deploy-kx-test.yml). Always exits 0.
# Only runs that actually reached build-push (build-push job present and not skipped) can be a baseline or force fail-open.
# If a listed run's jobs cannot be fetched or parsed (empty, non-array or empty jobs array) OR the newest run reaching
# build-push (ordered by updatedAt, so re-runs are considered at re-run time) is not a completed, successful workflow_run
# with green build-push AND release AND a valid 40-hex deploy-built-sha artifact — e.g. release or build failed, cancelled
# or still running, manual workflow_dispatch deploy (rollback/branch ref), or missing/corrupt artifact — it fails OPEN
# immediately (sha=) and NEVER bridges back to an older baseline over an unreadable or uncertain deploy state.
# Never uses the deploy run's outer headSha (default-branch tip at run creation); only the artifact built-sha is read.
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ -z "${GITHUB_REPOSITORY:-}" ] || ! command -v gh >/dev/null 2>&1 || ! command -v jq >/dev/null 2>&1; then
  printf 'sha=\n'
  exit 0
fi

RUNS_JSON="$(gh run list --repo "$GITHUB_REPOSITORY" --workflow deploy-kx-test.yml --branch main --limit 25 --json databaseId,event,status,conclusion,updatedAt 2>/dev/null || true)"
ORDERED_IDS="$(printf '%s' "$RUNS_JSON" | jq -r 'if type == "array" then (sort_by(.updatedAt) | reverse | .[].databaseId) else empty end' 2>/dev/null || true)"

while IFS= read -r RUN_ID; do
  case "$RUN_ID" in
    ''|*[!0-9]*) continue ;;
  esac
  JOBS="$(gh run view "$RUN_ID" --repo "$GITHUB_REPOSITORY" --json jobs 2>/dev/null || true)"
  if [ -z "$JOBS" ] || ! printf '%s' "$JOBS" | jq -e '(.jobs | type == "array") and (.jobs | length > 0)' >/dev/null 2>&1; then
    printf 'sha=\n'
    exit 0
  fi

  REACHED_BUILD="$(printf '%s' "$JOBS" | jq -r '([.jobs[]? | select(.name == "build-push" and ((.conclusion // "") != "skipped"))] | length > 0)' 2>/dev/null || printf 'false\n')"
  [ "$REACHED_BUILD" = "true" ] || continue

  # Newest run reaching build-push: require clean workflow_run completion AND green build-push + release jobs.
  META_LINE="$(printf '%s' "$RUNS_JSON" | jq -r --argjson id "$RUN_ID" '.[] | select(.databaseId == $id) | "\(.event)\t\(.status)\t\(.conclusion)"' 2>/dev/null | head -n 1)"
  if [ "$META_LINE" != $'workflow_run\tcompleted\tsuccess' ]; then
    printf 'sha=\n'
    exit 0
  fi
  if ! printf '%s' "$JOBS" | jq -e -f "$SCRIPT_DIR/last-deployed-filter.jq" >/dev/null 2>&1; then
    printf 'sha=\n'
    exit 0
  fi

  TMPD="$(mktemp -d 2>/dev/null || true)"
  [ -n "$TMPD" ] || { printf 'sha=\n'; exit 0; }
  BUILT=""
  if gh run download "$RUN_ID" --repo "$GITHUB_REPOSITORY" --name deploy-built-sha --dir "$TMPD" >/dev/null 2>&1 && [ -f "$TMPD/built-sha.txt" ]; then
    BUILT="$(tr -d ' \t\r\n' < "$TMPD/built-sha.txt" 2>/dev/null || true)"
  fi
  rm -rf "$TMPD"
  case "$BUILT" in
    ''|*[!0-9a-fA-F]*) printf 'sha=\n'; exit 0 ;;
  esac
  if [ "${#BUILT}" -eq 40 ]; then
    printf 'sha=%s\n' "$BUILT"
    exit 0
  fi
  printf 'sha=\n'
  exit 0
done <<EOF_ORDERED
$ORDERED_IDS
EOF_ORDERED

printf 'sha=\n'
exit 0
