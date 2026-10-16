#!/usr/bin/env bash
# Sunucuda yeni sürümü yayınlar: kodu çeker, önce yedek alır, imajı yeniden derleyip başlatır.
#   ./deploy/update.sh
set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> Kod güncelleniyor"
git pull --ff-only

echo "==> Güncelleme öncesi yedek"
./deploy/backup.sh

echo "==> Derleniyor ve yeniden başlatılıyor"
docker compose up -d --build
docker image prune -f >/dev/null

echo "==> Durum"
docker compose ps
echo "Loglar için: docker compose logs -f app"
