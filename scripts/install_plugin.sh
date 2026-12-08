#!/usr/bin/env bash
# Install the copperline-router extension into the pinned Pi version, for interactive use.
#   scripts/install_plugin.sh            # Pi 1.8.0
# Afterwards, inside Pi: /model copperline/auto ; /route ; /route off
# Run this only inside a container: Pi has no permission prompts and extensions run with full access.
set -euo pipefail
PI_VERSION="${PI_VERSION:-1.8.0}"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
npm install -g --ignore-scripts "@earendil-works/pi-coding-agent@${PI_VERSION}"
(cd "$REPO/plugin" && npm install --ignore-scripts --omit=dev --no-audit --no-fund)
mkdir -p "$HOME/.pi/agent/extensions/copperline-router"
cat > "$HOME/.pi/agent/extensions/copperline-router/index.ts" <<EOF
export { default } from "$REPO/plugin/src/index.ts";
EOF
echo "Installed. Pi $(pi --version). Policy: $REPO/policy.yaml. Select the model copperline/auto."
