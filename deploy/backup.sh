#!/usr/bin/env bash
# Veritabanını backups/ klasörüne tarihli .sql olarak yedekler; son 14 yedeği tutar.
#   ./deploy/backup.sh
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p backups
FILE="backups/mapwars-$(date +%Y%m%d-%H%M).sql"
docker compose exec -T db sh -c \
  'mysqldump --no-tablespaces --single-transaction -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE" 2>/dev/null' > "$FILE"
echo "Yedek: $FILE ($(du -h "$FILE" | cut -f1))"
ls -1t backups/mapwars-*.sql | tail -n +15 | xargs -r rm --
