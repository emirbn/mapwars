# Map Wars — Oyun Tasarım Dokümanı (v0.1)

Roblox "Conquest"tan ilham alan, tarayıcıda oynanan çok oyunculu bölge fethi oyunu.
Harita piksel karelerden oluşur; her oyuncu bir noktadan başlar, asker biriktirir ve
asker göndererek sınırını genişletir. Haritanın büyük kısmını alan veya son ayakta kalan kazanır.

## 1. Ekranlar

### 1.1 Kullanıcı adı / Kayıt
- İlk girişte kullanıcı adı seçilir (3–16 karakter, harf/rakam/_).
- Prototip: sadece kullanıcı adı, sunucu `data/users.json` içinde altın ve RR tutar.
- Sonraki aşama: şifre veya e-posta ile kayıt, oturum token'ı.

### 1.2 Ana menü (Lobi listesi)
- Üst bar: klan etiketi, kullanıcı adı, altın (💵), oyun logosu, etkinlik banner'ı.
- Öne çıkan büyük harita kartı (oklarla gezilir) + sağda 2 küçük kart.
- Her kartta: **KATIL** butonu, başlamaya kalan süre (ör. `49s`), oyuncu sayısı (`4 / 6`),
  harita adı, mod etiketi (`8 Takımlar 3`, `TARİHSEL`, `HERKES İÇİN ÜCRETSİZ`).
- **TÜM OYUNLARI GÖR**: tüm açık lobilerin listesi (küçük harita resmi, ad, mod, x/y, sayaç), **GERİ** butonu.
- Alt bar: **DÜKKAN**, **LOBİ OLUŞTUR**, **LOBİYE KATIL** (kodla), **SIRALANDI** (ranked).

### 1.3 Lobi oluştur / katıl
- Oluştur: lobi adı, harita, maks. oyuncu (2–24), mod (Herkes için / Takımlar), bot sayısı, özel/açık.
- Özel lobiler 5 haneli kodla katılır.
- Lobi dolunca veya sayaç bitince "HARİTA HAZIRLANIYOR — Komutanlar geliyor (3/4)" ekranı.

### 1.4 Dereceli (Sıralandı)
- Mod sekmeleri: **1v1 / 2v2 / 4v4**. Parti (1/4), "Arkadaşları Davet Et".
- Eşleşme arama: `SEARCHING 0:08 – 1/2 – CANCEL`.
- Sol panel: mevcut rütbe rozeti, RR, ilerleme çubuğu, maç geçmişi.
- Rütbe merdiveni (RR eşiği → ödül):

| Rütbe | RR | Ödül |
|---|---|---|
| Yeni Asker | 0 | – |
| Asker | 100 | $2K |
| Onbaşı (Teğmen I) | 200 | $3K + Kontrolör Kostümü |
| Teğmen | 300 | $5K |
| Kaptan | 450 | $7.5K + Dağıtma Atışı |
| Binbaşı | 600 | $10K |
| Albay | 750 | $15K + Dalga Kostümü |
| General | 900 | $25K |
| Hükümdar | 1100 | $50K + Airbase |
| OVERLORD | İlk 25 | – |

- RR: galibiyet +25…+45 (rakip ortalamasına göre), mağlubiyet −15…−30. Basit Elo türevi.

### 1.5 Dükkan
- Altınla alınır: harita renkleri/desenleri, isim efektleri, kostümler, zafer animasyonları.
- Maç içi güçlendirmeler (sonraki aşama): savunma kalesi, liman, hava üssü.
- Kural: dükkan **kozmetik + hafif taktik**; pay-to-win yok.

### 1.6 Maç içi HUD
- Üst orta: takım/oyuncu adı şeridi + maç ilerleme çubuğu.
- Sağ üst: **Sıralama** tablosu (#, ad, kazanmalar/asker, toprak %).
- Alt orta panel: ⚔ asker sayısı / kapasite (`0 / 5.00K`), artış (`+10 / saniye`), 🪙 altın,
  **Saldırı Boyutu** butonları **10% 20% 30% 50% 75%**, seçili boyutun asker karşılığı.
- Sağ alt: sayaç (`0:06 BAŞLIYOR`, sonra maç süresi).
- Fare ile üzerine gelince kare bilgisi: sahibi, asker, kare sayısı, arazi tipi (Düz Alanlar, Tepeler, Dağlar).
- Sol: Dükkan ve İttifak (Alliance) kısayolları.

### 1.7 Zafer ekranı
- "VICTORY / DEFEAT", "Conquered the map in 1:57".
- İstatistik kartları: sıra (`#1 / 2`), zirve toprak %, maks. asker, ele geçirilen ulus.
- Kazanılan altın (+275), RR değişimi (`0 -> 45 RR`), **KEEP WATCHING** ve **LOBİ** butonları, konfeti.

## 2. Temel mekanikler

### 2.1 Harita
- Izgara: W×H kare (prototip 220×140). Her kare: arazi (su, düz, tepe, dağ) + sahip (yok / oyuncu id).
- Su geçilemez. Arazi saldırı maliyetini etkiler: düz 1×, tepe 1.6×, dağ 2.5×.
- Prototip haritaları seed ile prosedürel üretilir (Pangea, Takımadalar, İkiz Kıtalar).
  Sonraki aşama: gerçek dünya haritaları (Birleşik Krallık, Güney Amerika...) PNG'den okunur.

### 2.2 Başlangıç
- Başlangıç fazı (10 sn): oyuncu bir kareye tıklar, o noktanın çevresindeki küçük bir daire onun olur.
- Tıklamayan oyuncu rastgele yere yerleştirilir.

### 2.3 Asker ve ekonomi
- Asker artışı/sn = `10 + kare sayısı / 4`, kapasite = `5000 + kare sayısı × 30`.
- Kapasiteye yaklaştıkça artış yavaşlar (dolu %'ye göre azalır) → stoklamak yerine saldırmak teşvik edilir.
- Altın/sn = `1 + kare sayısı / 50`. (Sonraki aşama: binalar.)

### 2.4 Saldırı / genişleme
- Oyuncu Saldırı Boyutu (%) seçer, haritada hedef kareye tıklar.
- Hedef boş araziyse: tarafsız alana genişleme. Hedef rakipse: o rakibe saldırı.
- Gönderilen asker = mevcut asker × %. Saldırı her tick'te sınırdaki (cephe) hedef karelerden
  tıklanan noktaya en yakın olanları alır; her kare asker harcar:
  - Tarafsız: `2 × arazi çarpanı`
  - Rakip: `(2 + savunanın asker yoğunluğu × 0.8) × arazi çarpanı`; savunan da kayıp verir.
- Asker bitince veya cephe kalmayınca saldırı biter, kalan asker geri döner.
- Rakibin bütün kareleri alınırsa elenir ("NATIONS TAKEN" +1).

### 2.5 Kazanma
- Karaların %80'ini alan veya son ayakta kalan kazanır. Süre sınırı (10 dk) dolarsa en çok toprağı olan kazanır.
- Ödül: sıra ve toprak %'ye göre altın; dereceli maçta RR.

## 3. Teknik mimari
- **İstemci:** TypeScript, Canvas 2D (harita bir ImageData'ya piksel piksel çizilir, sonra ölçeklenir).
- **Sunucu:** Node.js + `ws`. Sunucu otoriter: oyun mantığı sunucuda 10 tick/sn çalışır.
- **Ağ:** başlangıçta arazi bir kere gönderilir, sonra her tick sadece değişen kareler (delta) + oyuncu istatistikleri.
- **Kalıcılık:** prototipte JSON dosyası; sonra PostgreSQL/Redis.
- **Botlar:** test için basit botlar (en zayıf komşuya veya boş alana saldırır).

## 4. Yol haritası
1. ✅ Prototip: kullanıcı adı, lobi oluştur/katıl, prosedürel harita, genişleme/saldırı, botlar, zafer ekranı.
2. Gerçek haritalar (PNG maske), zoom/pan, takım modu.
3. Hesap sistemi, altın kalıcılığı, dükkan + kozmetikler.
4. Dereceli eşleşme (1v1/2v2/4v4), RR, liderlik tablosu.
5. İttifaklar, binalar, mobil uyum, deploy (Fly.io / Railway).
