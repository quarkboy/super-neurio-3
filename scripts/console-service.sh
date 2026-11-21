#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
systemd-run --user --unit=neuro-mario-console --collect --working-directory="$PWD" \
  --setenv=DISPLAY="${DISPLAY:-}" --setenv=WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-}" \
  --setenv=PULSE_SERVER="${PULSE_SERVER:-}" \
  "$(readlink -f "$(command -v node)")" --env-file-if-exists=.env service/server.ts
