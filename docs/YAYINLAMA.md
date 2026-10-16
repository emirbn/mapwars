# Map Wars'ı mapwars.online'da yayınlama

Sunucuda üç parça Docker ile çalışır (hepsi `docker-compose.yml` içinde):

| Parça | Ne yapar |
|---|---|
| **caddy** | 80/443 portlarını dinler, Let's Encrypt HTTPS sertifikasını kendisi alıp yeniler, istekleri ve WebSocket'i oyun sunucusuna iletir, `www.` adresini ana adrese yönlendirir |
| **app** | Oyun sunucusu (Node.js). Açılışta `schema.sql`'i uygular (veri silmez) |
| **db** | MySQL 8.4. İnternete kapalı, sadece oyun sunucusu bağlanır. Veriler `db-data` volume'unda |

## 1. Gerekenler

- **Linux sunucu (VPS):** Ubuntu 24.04, en az 2 GB RAM, 1–2 çekirdek. Örnek: Hetzner CX22, DigitalOcean 2 GB droplet.
  Terminal (SSH) erişimin olmalı. Sadece PHP çalıştıran paylaşımlı hosting yetmez.
- **Alan adı:** `mapwars.online`. Alan adı panelinde (DNS) iki kayıt:
  | Tür | Ad | Değer |
  |---|---|---|
  | A | `@` | sunucunun IP adresi |
  | A | `www` | sunucunun IP adresi |
  DNS'in yayılması birkaç dakika ile birkaç saat sürebilir. `ping mapwars.online` sunucunun IP'sini gösterince hazırdır.
- **GitHub hesabı:** Kod sunucuya git ile gider. Repo **özel (private)** olmalı.

## 2. Kodu GitHub'a koy (bir kez, bilgisayarında)

```bash
cd ~/Desktop/map-wars
git init
git add .
git commit -m "İlk sürüm"
```
GitHub'da boş, **private** bir repo oluştur (ör. `map-wars`), sonra:
```bash
git remote add origin git@github.com:KULLANICI_ADIN/map-wars.git
git branch -M main
git push -u origin main
```
`.env`, `backups/`, `data/` ve `node_modules/` `.gitignore`'da; şifreler ve yedekler GitHub'a gitmez.

## 3. Sunucuyu kur (bir kez)

```bash
ssh root@SUNUCU_IP
git clone git@github.com:KULLANICI_ADIN/map-wars.git   # özel repo için sunucuya GitHub "deploy key" ekle
cd map-wars
sudo bash deploy/setup-server.sh
```
`setup-server.sh`: Docker'ı kurar, güvenlik duvarında sadece 22/80/443'ü açar, RAM azsa takas alanı ekler, her gece 04:00'te veritabanı yedeği alır.

Ayarlar:
```bash
cp .env.production.example .env
openssl rand -base64 24    # iki kez çalıştır: DB_PASS ve MYSQL_ROOT_PASSWORD için
nano .env                  # şifreleri yapıştır, kaydet
```

Başlat:
```bash
docker compose up -d --build
docker compose logs -f app     # "Map Wars sunucusu" yazısını görünce Ctrl+C
```
Birkaç saniye sonra **https://mapwars.online** açılır (sertifika ilk istekte otomatik alınır).

### Bilgisayarındaki verileri taşımak (isteğe bağlı)
```bash
# bilgisayarında: yedeği sunucuya kopyala
scp backups/mapwars-20261016-0202.sql root@SUNUCU_IP:~/map-wars/backups/
# sunucuda:
./deploy/restore.sh backups/mapwars-20261016-0202.sql
```

## 4. Günlük çalışma: önce yerelde, sonra yayına

1. **Bilgisayarında geliştir ve dene** (her zamanki gibi):
   ```bash
   docker start mapwars-mysql
   npm start            # http://localhost:3000
   ```
2. **Yayından önce üretim düzenini yerelde dene** (isteğe bağlı ama önerilir; gerçek HTTPS ile https://localhost):
   ```bash
   printf 'DOMAIN=localhost\nDB_PASS=test123\nMYSQL_ROOT_PASSWORD=test456\n' > /tmp/test.env
   docker compose -p mapwars-test --env-file /tmp/test.env up -d --build
   # tarayıcıda https://localhost (sertifika uyarısını geç) — bitince:
   docker compose -p mapwars-test --env-file /tmp/test.env down -v
   ```
   Bu deneme geliştirme veritabanına dokunmaz. 80/443 portları boş olmalı.
3. **Kaydet ve gönder:**
   ```bash
   git add . && git commit -m "Ne değişti" && git push
   ```
4. **Sunucuda yayınla:**
   ```bash
   ssh root@SUNUCU_IP
   cd map-wars && ./deploy/update.sh
   ```
   `update.sh`: kodu çeker, **önce yedek alır**, imajı derleyip yeniden başlatır. Yayın sırasında süren maçlar kesilir (yaklaşık 10–20 saniye); oyuncu az olduğunda yayınla.

## 5. Sık kullanılan komutlar (sunucuda, `map-wars` klasöründe)

| İş | Komut |
|---|---|
| Durum | `docker compose ps` |
| Oyun logları | `docker compose logs -f app` |
| Yeniden başlat | `docker compose restart app` |
| Durdur / başlat | `docker compose down` / `docker compose up -d` |
| Elle yedek | `./deploy/backup.sh` (son 14 yedek `backups/`'ta tutulur) |
| Yedeği bilgisayara al | `scp root@SUNUCU_IP:~/map-wars/backups/DOSYA.sql .` |
| MySQL'e gir | `docker compose exec db sh -c 'mysql -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE"'` |

`docker compose down -v` **verileri siler** (`-v` volume'ları kaldırır); onu kullanma.

## 6. Güvenlik notları

- SSH'a şifreyle değil **anahtarla** gir, root şifre girişini kapat.
- `.env` sadece sunucuda dursun; şifreleri kimseyle paylaşma.
- MySQL portu (3306) dışarı açık değil; böyle kalsın.
- Yedekler e-posta ve şifre hash'leri içerir; bilgisayarına indirdiklerini güvenli tut.

## 7. Sonra eklenebilecekler

- **Otomatik yayın:** GitHub'a `main` dalına push edince GitHub Actions sunucuda `update.sh`'ı çalıştırır.
- **Test sunucusu:** `test.mapwars.online` adresinde ayrı bir kopya; yeni özellikler önce orada denenir.
- **Kesintisiz güncelleme:** Maç sürerken yayın yapılabilsin diye sunucuyu iki kopya çalıştırıp sırayla yenilemek.
