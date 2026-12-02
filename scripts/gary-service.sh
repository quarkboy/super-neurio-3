#!/usr/bin/env bash
# Starts (or restarts) this project's own Gary, the local stand-in for Neuro,
# as the user service neuro-mario-gary. It uses the "mario-3" Gary profile, so
# its port, engines and keys are the ones already set up for this project.
#
# Gary (https://github.com/Govorunb/gary) is a separate program and is not part
# of this repository. Put a checkout of it in vendor/gary, or point GARY_DIR at
# one, with a gary-instance.sh launcher beside it, and build it once with:
#   (cd vendor/gary && pnpm install && pnpm tauri build --no-bundle)
set -euo pipefail
cd "$(dirname "$0")/.."
gary="${GARY_DIR:-$PWD/vendor/gary}"
[ -x "$gary/src-tauri/target/release/gary" ] || { echo "No built Gary at $gary (see the top of this script)." >&2; exit 1; }
systemctl --user stop neuro-mario-gary.service 2>/dev/null || true
systemctl --user reset-failed neuro-mario-gary.service 2>/dev/null || true
systemd-run --user --unit=neuro-mario-gary --collect \
  --setenv=DISPLAY="${DISPLAY:-:0}" --setenv=WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-wayland-0}" \
  --setenv=WEBKIT_DISABLE_DMABUF_RENDERER=1 -p StandardOutput=null -p StandardError=null \
  /bin/sh "$gary/gary-instance.sh" mario-3 --start-server
