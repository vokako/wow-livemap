#!/bin/sh
# Build the vector maps from YOUR OWN WoW 1.12.1 client (the Data folder with the .MPQ files).
#   build/make_maps.sh <WoW Data dir> [cache dir]       # default cache dir: ./cache
# Needs: Rust (cargo) once, to build benilla-extract from https://github.com/DamonDeng/benilla ; Python 3 with numpy + opencv.
# Output: <cache>/vec/base_0.json, base_1.json, blk_*.json (continents), dng_<map>.json (dungeons and raids).
# Time: about 1 min for the continents, about 5 min for the dungeons. Work files go to <cache>/work (delete after).
set -e
DATA="$1"; CACHE="${2:-$(pwd)/cache}"
[ -d "$DATA" ] || { echo "usage: $0 <WoW 1.12.1 Data dir> [cache dir]"; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$CACHE/work"; mkdir -p "$WORK/adt" "$WORK/dng" "$CACHE/vec"
X="${BENILLA_EXTRACT:-}"
if [ -z "$X" ]; then
  if [ ! -d "$WORK/benilla" ]; then git clone --depth 1 https://github.com/DamonDeng/benilla "$WORK/benilla"; fi
  (cd "$WORK/benilla" && CARGO_TARGET_DIR="$WORK/target" cargo build --release -p benilla-formats --bin benilla-extract)
  X="$WORK/target/release/benilla-extract"
fi
"$X" "$DATA" list > "$WORK/list.txt"
for f in AreaTable TaxiNodes TaxiPathNode Map; do "$X" "$DATA" extract "DBFilesClient\\$f.dbc" "$WORK/$f.dbc" >/dev/null; done
grep -iE 'World\\Maps\\(Azeroth|Kalimdor)\\[^\\]*_[0-9]+_[0-9]+\.adt$' "$WORK/list.txt" | awk '{print $2}' | while read -r p; do
  n=${p##*\\}; [ -f "$WORK/adt/$n" ] || "$X" "$DATA" extract "$p" "$WORK/adt/$n" >/dev/null 2>&1 || echo "skip $p"
done
python3 "$HERE/grids.py" "$WORK/adt" "$CACHE/vec"
python3 "$HERE/vectorize.py" "$CACHE/vec" "$WORK"
python3 "$HERE/dungeons.py" "$X" "$DATA" "$WORK/dng" "$CACHE/vec"
rm -f "$CACHE"/vec/grid_*.npz
echo "done: $(ls "$CACHE/vec" | wc -l) files in $CACHE/vec ($(du -sh "$CACHE/vec" | cut -f1)). You may delete $WORK."
