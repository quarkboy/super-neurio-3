#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
revision=344b607bb40fcbc021d7d965d25661d4885858f5
if [[ ! -d vendor/tetanes/.git ]]; then
  git clone https://github.com/lukexor/tetanes.git vendor/tetanes
  git -C vendor/tetanes checkout -b neuro-integration "$revision"
fi
cargo build --locked
npm ci
npm run practice
