#!/usr/bin/env bash
# Bir .sql yedeğini veritabanına yükler (mevcut tabloların ÜZERİNE yazar).
# Örneğin bilgisayarındaki verileri sunucuya taşımak için:
#   ./deploy/restore.sh backups/mapwars-20261016-0202.sql
set -euo pipefail
cd "$(dirname "$0")/.."
FILE="${1:?Kullanım: ./deploy/restore.sh yedek.sql}"
read -r -p "$FILE yüklenecek ve mevcut veriler silinecek. Emin misin? (evet/hayır) " ok
[ "$ok" = "evet" ] || { echo "İptal edildi."; exit 1; }
docker compose exec -T db sh -c 'mysql -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE"' < "$FILE"
echo "Yüklendi. Oyun sunucusu yeniden başlatılıyor."
docker compose restart app
