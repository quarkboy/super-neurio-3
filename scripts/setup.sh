#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
revision=344b607bb40fcbc021d7d965d25661d4885858f5
if [[ ! -d vendor/tetanes/.git ]]; then
  git clone https://github.com/lukexor/tetanes.git vendor/tetanes
  git -C vendor/tetanes checkout -b neuro-integration "$revision"
fi
ppu_patch="$PWD/scripts/tetanes-prediction-ppu.patch"
sprite_patch="$PWD/scripts/tetanes-prediction-sprites.patch"
if ! git -C vendor/tetanes apply --reverse --check "$sprite_patch" 2>/dev/null; then
  if ! git -C vendor/tetanes apply --reverse --check "$ppu_patch" 2>/dev/null; then
    git -C vendor/tetanes apply "$ppu_patch"
  fi
  git -C vendor/tetanes apply "$sprite_patch"
fi
sync_patch="$PWD/scripts/tetanes-prediction-sync.patch"
if ! git -C vendor/tetanes apply --reverse --check "$sync_patch" 2>/dev/null; then
  git -C vendor/tetanes apply "$sync_patch"
fi
# SETUP_ONLY_SOURCES=1 stops here, for a build that drives cargo itself.
[[ "${SETUP_ONLY_SOURCES:-}" == 1 ]] && exit 0
cargo build --locked
npm ci
# The last step plays a short check on your ROM. SKIP_ROM_CHECK=1 leaves it out.
[[ "${SKIP_ROM_CHECK:-}" == 1 ]] || npm run practice
