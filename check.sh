#!/usr/bin/env bash
# The gate: typecheck, lint, unit tests, build. e2e is separate (npm run e2e).
# Lint and tsconfig.core.json also fail if src/core imports Node, Electron or src/node.
set -euo pipefail
cd "$(dirname "$0")"

npm run typecheck
npm run lint

# Prove that rule still bites: this import must be refused.
for bad in "node:fs" "fs" "electron" "../node/desk"; do
  if echo "import '$bad';" | npx eslint --stdin --stdin-filename src/core/probe.js >/dev/null 2>&1; then
    echo "check.sh: src/core may import '$bad' - the purity rule in eslint.config.mjs is broken" >&2
    exit 1
  fi
done

npm test
npm run build
echo "check.sh: ok"
