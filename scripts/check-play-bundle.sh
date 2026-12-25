#!/usr/bin/env bash
# Fails when the web bundle of the Google Play edition of the Android app can
# still call the GitHub updater. Google Play updates the app itself, so that
# bundle must not contain the update commands at all (not even unused).
#
#   TAURI_ENV_PLATFORM=android VITE_TERMRU_DISTRIBUTION=play npm run build
#   scripts/check-play-bundle.sh [dist-dir] [play|myket]
set -euo pipefail

DIST="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/apps/desktop/dist}"
STORE="${2:-play}"
case "$STORE" in
  play) notice='delivered by Google Play' ;;
  myket) notice='به‌روزرسانی‌ها توسط مایکت ارائه می‌شوند' ;;
  *) echo "check-play-bundle: unsupported store '$STORE'" >&2; exit 1 ;;
esac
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
grep -rIlq -F -- "$notice" "$DIST" \
  || { echo "check-play-bundle: the $STORE notice is missing: is this the $STORE build?" >&2; status=1; }

((status == 0)) && echo "check-play-bundle: ok ($DIST)"
exit "$status"
