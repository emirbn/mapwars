#!/usr/bin/env bash
# Yeni bir Ubuntu/Debian sunucuyu Map Wars için hazırlar (bir kez, root veya sudo ile çalıştır):
#   curl -fsSL ... | bash   ya da   sudo bash deploy/setup-server.sh
# Yaptıkları: Docker kurulumu, güvenlik duvarı (22/80/443), küçük sunucularda 2 GB takas alanı,
# günlük veritabanı yedeği için cron.
set -euo pipefail

if ! command -v docker >/dev/null; then
  echo "==> Docker kuruluyor"
  curl -fsSL https://get.docker.com | sh
fi

if command -v ufw >/dev/null; then
  echo "==> Güvenlik duvarı: sadece SSH, HTTP, HTTPS"
  ufw allow OpenSSH
  ufw allow 80/tcp
  ufw allow 443/tcp
  ufw allow 443/udp
  ufw --force enable
fi

# 2 GB'tan az RAM'li sunucularda derleme sırasında bellek yetmeyebilir.
if [ "$(free -m | awk '/Mem:/ {print $2}')" -lt 2000 ] && ! swapon --show | grep -q /swapfile; then
  echo "==> 2 GB takas alanı ekleniyor"
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo "/swapfile none swap sw 0 0" >> /etc/fstab
fi

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CRON="0 4 * * * cd $APP_DIR && ./deploy/backup.sh >> $APP_DIR/backups/backup.log 2>&1"
if ! crontab -l 2>/dev/null | grep -qF "deploy/backup.sh"; then
  echo "==> Her gece 04:00'te veritabanı yedeği"
  mkdir -p "$APP_DIR/backups"
  (crontab -l 2>/dev/null; echo "$CRON") | crontab -
fi

echo
echo "Hazır. Sıradaki adımlar:"
echo "  cd $APP_DIR"
echo "  cp .env.production.example .env && nano .env   # şifreleri değiştir"
echo "  docker compose up -d --build"
