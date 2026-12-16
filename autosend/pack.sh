#!/bin/sh
# Packs the automatic sender: release/sormas-connector-autosend.tar.gz
# It holds the sender and the app code it shares (counting, mappings, DHIS2 routes).
#
#   sh autosend/pack.sh
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORK=$(mktemp -d)
OUT=$WORK/sormas-autosend
trap 'rm -rf "$WORK"' EXIT

mkdir -p "$OUT/autosend" "$OUT/app/src/api" "$OUT/app/src/lib"
cp "$ROOT/autosend/autosend.mjs" "$ROOT/autosend/dhis2.mjs" "$OUT/autosend/"
cp "$ROOT/autosend/install.sh" "$OUT/"
for f in datastore routes sormas; do cp "$ROOT/app/src/api/$f.js" "$OUT/app/src/api/"; done
for f in autoSend countCases counts dataValues diseases sendSetup; do cp "$ROOT/app/src/lib/$f.js" "$OUT/app/src/lib/"; done
# The app's .js files are ES modules; say so, so that every Node.js 18+ reads them as such.
printf '{ "private": true, "type": "module" }\n' > "$OUT/package.json"

mkdir -p "$ROOT/release"
tar -czf "$ROOT/release/sormas-connector-autosend.tar.gz" -C "$WORK" sormas-autosend
echo "release/sormas-connector-autosend.tar.gz"
