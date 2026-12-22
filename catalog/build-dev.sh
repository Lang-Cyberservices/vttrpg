#!/usr/bin/env bash
# Monta o catálogo de desenvolvimento em catalog/dist/: empacota os pacotes
# embutidos e os de catalog/packages/ e gera o index.json (make catalog).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/catalog/dist"
rm -rf "$out"
mkdir -p "$out"
date="2026-01-01T00:00:00Z"
for dir in "$root"/systems/*/ "$root"/modules/*/ "$root"/packs/*/ "$root"/catalog/packages/*/; do
  [ -f "$dir/system.json" ] || [ -f "$dir/module.json" ] || [ -f "$dir/pack.json" ] || continue
  npm run -s vttrpg -- pack "$dir" --out "$out" --date "$date"
done
npm run -s vttrpg -- catalog build "$out" --out "$out/index.json" --name "Catálogo de desenvolvimento"
echo "Use CATALOG_URLS=file://$out/index.json"
