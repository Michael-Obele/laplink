#!/usr/bin/env bash
# Laplink user-level uninstall. Runs entirely as the logged-in user.
# Config and database under ~/.config/laplink survive unless --purge-data
# is given.
set -euo pipefail

PURGE_DATA=0
for arg in "$@"; do
  case "$arg" in
    --purge-data) PURGE_DATA=1 ;;
    -h|--help)
      echo "usage: uninstall.sh [--purge-data]"
      echo "  --purge-data also removes ~/.config/laplink (config and database)"
      exit 0
      ;;
    *)
      echo "error: unknown argument: $arg" >&2
      exit 2
      ;;
  esac
done

BIN_DEST="$HOME/.local/bin/laplink"
STATIC_DEST="$HOME/.local/static"
UNIT_DEST="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/laplink.service"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/laplink"

# Always stop the service first, even when the unit file was deleted by
# hand: a missing file does not mean the service is not still running.
systemctl --user disable --now laplink.service || true
rm -f "$UNIT_DEST"
systemctl --user daemon-reload || true
rm -f "$BIN_DEST"
rm -rf "$STATIC_DEST"

if [ "$PURGE_DATA" -eq 1 ]; then
  rm -rf "$CONFIG_DIR"
  echo "purged: $CONFIG_DIR"
else
  echo "kept:   $CONFIG_DIR (pass --purge-data to remove it)"
fi
echo "uninstalled laplink user service"