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
# Sunucu /version'da hangi commit'le çalıştığını bu dosyadan okur (git'e erişemese bile).
git rev-parse --short HEAD > dist/commit.txt 2>/dev/null || true
# Kaynak haritaları canlıda yayınlanmaz.
rm -f public/*.map

echo "==> Yeniden başlatılıyor"
cloudlinux-selector restart --json --interpreter=nodejs --app-root="$(basename "$PWD")" || true
# Passenger'ın standart yeniden başlatma işareti: selector süreci yenilemese bile bir sonraki istekte yeniden başlar.
mkdir -p tmp && touch tmp/restart.txt

# Selector ve restart.txt çalışan işlemi her zaman yenilemiyor; eskisini kapat, LiteSpeed ilk istekte yeni kodla açar.
pkill -f "lsnode:$PWD/" || true
sleep 1
curl -s -o /dev/null --max-time 30 https://mapwars.online/ || true

# Sunucunun gerçekten yeni kodla açıldığını doğrula: /version'daki commit, çekilen commit'le aynı olmalı.
WANT="$(git rev-parse --short HEAD 2>/dev/null || echo bilinmiyor)"
echo "==> Doğrulanıyor (beklenen sürüm: $WANT)"
for i in $(seq 1 15); do
  GOT="$(curl -s --max-time 10 https://mapwars.online/version | sed -n 's/.*"commit":"\([^"]*\)".*/\1/p' || true)"
  [ "$GOT" = "$WANT" ] && break
  sleep 2
done
if [ "$GOT" = "$WANT" ]; then
  echo "Tamam: sunucu $GOT sürümüyle çalışıyor."
else
  echo "UYARI: sunucu hâlâ eski sürümde görünüyor (yanıt: ${GOT:-yok})."
  echo "cPanel > Setup Node.js App > RESTART'a bas, sonra: curl https://mapwars.online/version"
fi
echo "Hata olursa: tail -50 stderr.log"
