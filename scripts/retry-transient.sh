#!/usr/bin/env bash
# Run a command, retrying when Maven Central rate-limits the build (HTTP 429).
#
# Usage: scripts/retry-transient.sh <command> [arguments...]
#
# The Android Gradle builds resolve plugins from Maven Central. GitHub-hosted
# runners share their egress addresses, so Maven Central sometimes answers
# with HTTP 429 and Gradle stops before it builds anything. A short wait is
# enough; a real compile or configuration error is not retried.
#
# Environment:
#   TERMRU_RETRY_ATTEMPTS  number of attempts, default 3
#   TERMRU_RETRY_DELAY     seconds between attempts, default 60
set -uo pipefail

attempts="${TERMRU_RETRY_ATTEMPTS:-3}"
delay="${TERMRU_RETRY_DELAY:-60}"
log="$(mktemp)"
trap 'rm -f "$log"' EXIT

for ((attempt = 1; attempt <= attempts; attempt++)); do
  if "$@" 2>&1 | tee "$log"; then
    exit 0
  fi
  if ! grep -qE 'Received status code 429|Too Many Requests' "$log"; then
    exit 1
  fi
  if ((attempt == attempts)); then
    echo "Still rate-limited after $attempts attempts" >&2
    exit 1
  fi
  echo "Transient Maven Central rate limit; retrying in ${delay}s (attempt $((attempt + 1))/$attempts)" >&2
  sleep "$delay"
done
