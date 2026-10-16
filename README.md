# Map Wars

Roblox "Conquest"tan ilham alan, tarayıcıda oynanan çok oyunculu piksel harita fetih oyunu. Şu an **oynanabilir prototip** aşamasında.

## Kurulum

Node.js 20.12+ ve MySQL 8+ gerekli.

1. Bağımlılıklar:

   ```bash
   npm install
   ```

2. MySQL'de veritabanı ve kullanıcı oluştur (root ile bir kez):

   ```sql
   CREATE DATABASE mapwars CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
   CREATE USER 'mapwars'@'localhost' IDENTIFIED BY 'guclu-bir-sifre';
   GRANT ALL PRIVILEGES ON mapwars.* TO 'mapwars'@'localhost';
   ```

   Yerelde MySQL kurmak istemezsen Docker ile:

   ```bash
   docker run -d --name mapwars-mysql -p 3306:3306 -e MYSQL_ROOT_PASSWORD=rootpw -e MYSQL_DATABASE=mapwars -e MYSQL_USER=mapwars -e MYSQL_PASSWORD=guclu-bir-sifre mysql:8.4
   ```

3. `.env.example` dosyasını `.env` olarak kopyala ve `DB_HOST`, `DB_USER`, `DB_PASS`, `DB_NAME` (isteğe bağlı `DB_PORT`, `PORT`) değerlerini doldur. `.env` git'e girmez.

4. Tabloları oluştur (`schema.sql`; tekrar çalıştırmak güvenli):

   ```bash
   npm run db:init
   ```

5. Sunucuyu başlat:

   ```bash
   npm start
   ```

Sunucu açılışta veritabanına bağlanamazsa veya tablolar yoksa hata verip kapanır.

Sonra tarayıcıda http://localhost:3000 aç. Aynı ağdaki arkadaşların `http://<bilgisayarının-IP'si>:3000` ile katılabilir.

## Yayınlama (mapwars.online)

Sunucuda Docker ile çalışır: `docker-compose.yml` (MySQL + oyun + Caddy ile otomatik HTTPS), `Dockerfile`, `deploy/` betikleri.
Adım adım rehber: [docs/YAYINLAMA.md](docs/YAYINLAMA.md). Kısaca: sunucuda `deploy/setup-server.sh` bir kez,
`.env.production.example` → `.env`, sonra `docker compose up -d --build`; her güncellemede `./deploy/update.sh`.

## Prototipte neler var

- Hesaplar: kayıt (kullanıcı adı, e-posta, bcrypt ile şifre) ve kullanıcı adı/e-posta ile giriş; 30 günlük oturum token'ı tarayıcıda saklanır, yenileyince otomatik giriş. Hesap başına tek bağlantı (başka yerden girilince eski oturum düşer)
- Profil: zafer, elenme, maç sayısı, toplam para ve son 20 maçın geçmişi (sıra, zirve toprak, kazanılan para); arkadaşların profili de açılabilir
- Arkadaşlar: kullanıcı adıyla istek gönder, kabul et/reddet/sil, çevrimiçi/maçta durumu canlı güncellenir
- Maç sonuçları MySQL'e yazılır: elenen oyuncu anında, diğerleri maç bitince; maçtan elenmeden çıkmak kayıp sayılır (ödül yok)
- Ana menü: öne çıkan lobi kartı + yan kartlar, sayaçlar, oyuncu sayıları, **Tüm Oyunlar** listesi
- **Lobi Oluştur** (harita, maks. oyuncu, bot sayısı, özel lobi) ve **Lobiye Katıl** (5 haneli kod)
- Her harita için hazır açık lobi (boş yerleri botlar doldurur, tek başına da oynanır)
- Maç: 10 sn başlangıç noktası seçimi, asker artışı, Saldırı Boyutu (%10–75, klavyede 1–5), tarafsız alana genişleme ve rakibe saldırı, arazi maliyeti (düz/tepe/dağ)
- HUD: asker/kapasite, artış hızı, altın, sıralama tablosu, kare bilgisi, sayaç, zoom/pan
- Zafer/Yenilgi ekranı: sıra, zirve toprak, maks. asker, ele geçirilen ulus, kazanılan para, konfeti
- Sıralandı (rütbe merdiveni) ve Dükkan şimdilik vitrin; eşleşme sonraki aşamada

## Klasörler

```
shared/protocol.ts   istemci–sunucu mesajları ve oyun sabitleri
server/index.ts      HTTP + WebSocket, hesap/oturum, arkadaşlar, lobiler
server/db.ts         MySQL (mysql2) sorguları; .env'yi okur
server/dbinit.ts     schema.sql'i uygular (npm run db:init)
schema.sql           tablolar: users, sessions, matches, match_players, friendships
server/game.ts       maç simülasyonu (10 tick/sn), botlar, kazanma
server/mapgen.ts     seed'li prosedürel haritalar
client/main.ts       ekranlar ve arayüz akışı
client/mapview.ts    canvas harita çizimi, zoom/pan
public/              index.html, style.css (derlenen app.js buraya gelir)
docs/TASARIM.md      oyun tasarım dokümanı
```

Denge ayarları (asker artışı, saldırı maliyeti, kazanma oranı) `server/game.ts` ve `shared/protocol.ts` içinde.

## Veritabanı

- `users`: kullanıcı adı, e-posta, şifre hash'i (bcrypt), `gold`, `rr`, `wins`, `losses` (kazanılmayan maçlar), `deaths` (elenmeler), `created_at`
- `sessions`: oturum token'larının SHA-256 özeti ve bitiş tarihi (düz token sadece istemcide durur)
- `matches` / `match_players`: her maç ve her insan oyuncunun sırası, zirve toprak %'si, kazandığı para, sonucu (`won`/`survived`/`eliminated`/`left`)
- `friendships`: istek gönderen → alan, `pending`/`accepted`

Eski prototipteki `data/users.json` artık kullanılmıyor (şifresiz olduğu için taşınmadı).
