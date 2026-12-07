#!/usr/bin/env bash
# Copy freshly exported data from the analysis project's website/ folder into this repo.
# Usage: ./update-assets.sh /path/to/analysis-project/website
set -euo pipefail

src="${1:?usage: ./update-assets.sh /path/to/analysis-project/website}"
if [ ! -f "$src/assets/manifest.json" ]; then
  echo "No assets/manifest.json in $src. Run export_assets.py there first." >&2
  exit 1
fi

cd "$(dirname "$0")"
# The cache and the unassigned-points file are not used by the site.
rsync -a --delete --exclude '.cache/' --exclude 'unassigned_points.ply' "$src/assets/" assets/

big=$(find assets -type f -size +95M)
if [ -n "$big" ]; then
  echo "Warning: GitHub rejects files over 100 MB:" >&2
  echo "$big" >&2
fi
echo "Updated assets/ from $src. Check with 'git status', then commit and push."
