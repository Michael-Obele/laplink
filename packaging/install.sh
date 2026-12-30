#!/usr/bin/env bash
# Laplink user-level install. This script runs entirely as the logged-in
# user: no elevation is used anywhere in it.
set -euo pipefail

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
BIN_SRC="${1:-$SCRIPT_DIR/dist/laplink}"
UNIT_SRC="$SCRIPT_DIR/laplink.service"
BIN_DEST="$HOME/.local/bin/laplink"
STATIC_SRC="$SCRIPT_DIR/../agent/static"
STATIC_DEST="$HOME/.local/static"
UNIT_DEST="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/laplink.service"

if [ -z "${XDG_RUNTIME_DIR:-}" ] || ! systemctl --user show-environment >/dev/null 2>&1; then
  echo "error: no systemd user session found; log in on this machine and retry" >&2
  exit 1
fi
if [ ! -f "$BIN_SRC" ]; then
  echo "error: agent binary not found: $BIN_SRC" >&2
  echo "build it first (see packaging/README.md)" >&2
  exit 1
fi
if [ ! -f "$UNIT_SRC" ]; then
  echo "error: systemd unit not found: $UNIT_SRC" >&2
  exit 1
fi
if [ ! -f "$STATIC_SRC/index.html" ]; then
  echo "error: agent static app not found: $STATIC_SRC/index.html" >&2
  echo "build it first: cd controller && bun run build:agent" >&2
  exit 1
fi

mkdir -p "$(dirname "$BIN_DEST")" "$(dirname "$UNIT_DEST")"
cp "$BIN_SRC" "$BIN_DEST"
chmod 0755 "$BIN_DEST"
cp "$UNIT_SRC" "$UNIT_DEST"
rm -rf "$STATIC_DEST"
mkdir -p "$STATIC_DEST"
cp -R "$STATIC_SRC/." "$STATIC_DEST/"
if [ ! -f "$STATIC_DEST/index.html" ]; then
  echo "error: static app copy missing index.html: $STATIC_DEST/index.html" >&2
  exit 1
fi

systemctl --user daemon-reload
systemctl --user enable --now laplink.service

echo "installed: $BIN_DEST"
echo "static:    $STATIC_DEST"
echo "service:   systemctl --user status laplink.service"
echo "logs:      journalctl --user -u laplink.service"