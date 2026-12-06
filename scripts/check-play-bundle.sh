#!/usr/bin/env bash
# Fails when the web bundle of the Google Play edition of the Android app can
# still call the GitHub updater. Google Play updates the app itself, so that
# bundle must not contain the update commands at all (not even unused).
#
#   TAURI_ENV_PLATFORM=android VITE_TERMRU_DISTRIBUTION=play npm run build
#   scripts/check-play-bundle.sh [dist-dir]
set -euo pipefail

DIST="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/apps/desktop/dist}"
[[ -d "$DIST" ]] || { echo "check-play-bundle: no build output at $DIST" >&2; exit 1; }

commands=(update_check update_download update_cancel update_install update_open_release update_save_package)

status=0
for command in "${commands[@]}"; do
  # Source maps included: a module that is not in the bundle is not in them.
  if grep -rIl -F -- "$command" "$DIST"; then
    echo "check-play-bundle: '$command' found in the Play bundle" >&2
    status=1
  fi
done

# The bundle must be the touch app (the desktop shell has its own updater).
grep -rIlq -F -- 'delivered by Google Play' "$DIST" \
  || { echo "check-play-bundle: the Play notice is missing: is this the Play build?" >&2; status=1; }

((status == 0)) && echo "check-play-bundle: ok ($DIST)"
exit "$status"
