#!/usr/bin/env bash
# cPanel (Setup Node.js App) üzerinde yeni sürümü yayınlar: kodu çeker, derler, uygulamayı yeniden başlatır.
#   bash deploy/cpanel-update.sh
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -d .git ]; then
  echo "==> Kod güncelleniyor"
  git pull --ff-only
fi

# package.json değiştiyse önce cPanel > Setup Node.js App > "Run NPM Install".

echo "==> Derleniyor"
set +u # cPanel'in activate betiği tanımsız değişken kullanıyor
source ~/nodevenv/"$(basename "$PWD")"/22/bin/activate
set -u
# Paylaşımlı hosting thread sınırına takılmasın diye esbuild az çekirdek kullanır.
export GOMAXPROCS=2
npm run build
npm run build:server
# Kaynak haritaları canlıda yayınlanmaz.
rm -f public/*.map

echo "==> Yeniden başlatılıyor"
cloudlinux-selector restart --json --interpreter=nodejs --app-root="$(basename "$PWD")"
curl -s -o /dev/null -w "Site: %{http_code}\n" --max-time 30 https://mapwars.online/
echo "Hata olursa: tail -50 stderr.log"
