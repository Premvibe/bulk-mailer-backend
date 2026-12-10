#!/usr/bin/env bash
# Weekly backup of the Atlas database to ./backups/<date>. Needs mongodump
# (MongoDB Database Tools) and MONGODB_URI in the environment or .env.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -z "${MONGODB_URI:-}" ] && [ -f .env ]; then
  MONGODB_URI=$(grep -E '^MONGODB_URI=' .env | cut -d= -f2-)
fi
: "${MONGODB_URI:?Set MONGODB_URI}"
out="backups/$(date +%Y-%m-%d)"
mongodump --uri="$MONGODB_URI" --gzip --out="$out"
echo "Backup written to $out"
