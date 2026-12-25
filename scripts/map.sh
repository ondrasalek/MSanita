#!/bin/sh
# Stáhne mapový podklad (výřez OpenStreetMap od Protomaps) do data/map/<RRRRMMDD>.pmtiles.
# Použití: scripts/map.sh 20261224 [bbox] [maxzoom]
set -eu
cd "$(dirname "$0")/.."
mkdir -p data/map
# Přípona .tmp: server nesmí nabídnout nedostažený soubor.
docker run --rm -v "$PWD/data/map:/out" protomaps/go-pmtiles extract \
  "https://build.protomaps.com/$1.pmtiles" "/out/$1.tmp" --bbox="${2:-16.45,49.05,18.05,49.70}" --maxzoom="${3:-15}"
mv "data/map/$1.tmp" "data/map/$1.pmtiles"
