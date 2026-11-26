#!/usr/bin/env bash
# Builds the CLI, bundles it into the Azure DevOps task, and packages the extension.
#   ./ado-extension/build.sh            -> build only
#   ./ado-extension/build.sh --package  -> also create the .vsix (needs: npm i -g tfx-cli)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
TASK="$HERE/FlakeForensicsV0"

echo "Building CLI..."
(cd "$ROOT" && npm ci && npm run build)

echo "Bundling CLI into task..."
rm -rf "$TASK/cli"
mkdir -p "$TASK/cli"
cp -r "$ROOT/dist" "$ROOT/package.json" "$ROOT/package-lock.json" "$TASK/cli/"
(cd "$TASK/cli" && npm ci --omit=dev)

echo "Building task..."
(cd "$TASK" && npm ci && npx tsc -p tsconfig.json && npm prune --omit=dev)

if [[ "${1:-}" == "--package" ]]; then
  (cd "$HERE" && tfx extension create --manifest-globs vss-extension.json --output-path "$ROOT/dist-extension")
  echo "Extension written to $ROOT/dist-extension"
fi
