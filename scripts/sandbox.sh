#!/usr/bin/env bash
# Run the same npm commands in a per-checkout sandbox. No host environment or credentials forwarded.
set -euo pipefail
cd "$(dirname "$0")/.."
export SANDBOX_NAME="crm-effect-$(pwd | sha256sum | cut -c1-10)"
if [[ ${1:-} == down ]]; then exec isb down; fi
isb up -d
exec isb exec -n dev -- bash -lc 'eval "$(mise activate bash --shims)"; exec "$@"' bash "$@"
