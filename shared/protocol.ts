// İstemci ile sunucu arasındaki mesaj tipleri ve ortak sabitler.

/**
 * İstemci–sunucu mesaj biçiminin sürümü. Mesajlara alan eklendiğinde/değiştiğinde artırılır; istemci
 * sunucuyla uyuşmazsa uyarı gösterir (ör. cPanel'de app.js yenilendi ama sunucu yeniden başlamadı).
 */
export const PROTOCOL_VERSION = 3;

export const TICK_MS = 100;
export const SPAWN_PHASE_MS = 10_000;
export const MATCH_LIMIT_MS = 10 * 60_000;
export const WIN_LAND_RATIO = 0.8;
export const ATTACK_SIZES = [0.1, 0.2, 0.3, 0.5, 0.75] as const;

export enum Terrain {
  Water = 0,
  Plains = 1,
  Hills = 2,
  Mountains = 3,
  /** Füze/nükleer sonrası kalan bağımsız çayırlık: sahipsiz, ele geçirmesi yavaş. */
  Meadow = 4,
}

export const TERRAIN_NAMES: Record<Terrain, string> = {
  [Terrain.Water]: "Su",
  [Terrain.Plains]: "Düz Alanlar",
  [Terrain.Hills]: "Tepeler",
  [Terrain.Mountains]: "Dağlar",
  [Terrain.Meadow]: "Çayırlık (bağımsız)",
};

export const TERRAIN_COST: Record<Terrain, number> = {
  [Terrain.Water]: Infinity,
  [Terrain.Plains]: 1,
  [Terrain.Hills]: 1.6,
  [Terrain.Mountains]: 2.5,
  [Terrain.Meadow]: 3.5,
};

// ---- Maç içi yetenekler (maç kredisi 🪙 ile alınır) ----

export type AbilityId =
  | "city" | "port" | "fort" | "wall" | "air" | "reinforce" | "artillery" | "missile" | "nuke" | "mega" | "hydrogen";

export interface AbilityDef {
  id: AbilityId;
  name: string;
  key: string;
  icon: string;
  /**
   * build: kendi toprağına koyulur, upgrade: anında seviye atlar, boost: anında asker verir,
   * strike: menzildeki bir noktaya atılır.
   */
  kind: "build" | "upgrade" | "boost" | "strike";
  /** Hesap parasıyla (💵) dükkandan açılması gerekiyorsa fiyatı; yoksa herkese açık. */
  price?: number;
  baseCost: number;
  /** Her alımda/seviyede maliyet çarpanı. */
  costGrowth: number;
  maxLevel?: number;
  /** Strike: kendi toprağından en fazla kaç kare uzağa atılabilir. Topçu kulesi: kuleden menzil. */
  range?: number;
  /** Strike: patlama yarıçapı (kare). */
  radius?: number;
  /** Strike: vurulan kareler çayırlığa döner mi? */
  meadow?: boolean;
  desc: string;
}

export const ABILITIES: AbilityDef[] = [
  { id: "city", name: "ŞEHİR", key: "C", icon: "🏠", kind: "build", baseCost: 120, costGrowth: 1.4,
    desc: "Kendi toprağına kur: +asker artışı, +kapasite, +kredi" },
  { id: "port", name: "LİMAN", key: "P", icon: "⚓", kind: "build", baseCost: 150, costGrowth: 1.6, radius: 12,
    desc: "Kıyıya kur: denizden başka kıtalara gemiyle asker gönderir, etrafında savaş gemisi devriye gezer, trenle kredi getirir" },
  { id: "fort", name: "SAVUNMA", key: "S", icon: "🏰", kind: "build", baseCost: 150, costGrowth: 1.5, radius: 9,
    desc: "Kendi toprağına kur: çemberinin içinde düşmanın toprak alması çok yavaşlar ve pahalılaşır" },
  { id: "wall", name: "DUVAR", key: "D", icon: "🧱", kind: "upgrade", baseCost: 150, costGrowth: 2, maxLevel: 5,
    desc: "Bütün sınırlarını kaplar; her seviye düşman saldırı maliyetini artırır" },
  { id: "air", name: "HAVA SAVUNMASI", key: "H", icon: "🛡", kind: "build", baseCost: 200, costGrowth: 1.5, radius: 14,
    desc: "Kendi toprağına kur: çemberinden geçen füzeyi vurur, sonra yeniden dolar (Sv.1 5 sn → Sv.5 2 sn). Art arda füzeler geçebilir. Bataryana tıklarsan yükseltir (Sv.5'e kadar, alan büyür)" },
  { id: "reinforce", name: "TAKVİYE", key: "R", icon: "🪖", kind: "boost", baseCost: 200, costGrowth: 1.5, price: 300,
    desc: "Anında kapasitenin %35'i kadar asker (kapasiteyi %25 aşabilir)" },
  { id: "artillery", name: "TOPÇU KULESİ", key: "T", icon: "💥", kind: "build", baseCost: 250, costGrowth: 1.5, price: 500,
    range: 12, radius: 2, desc: "Kendi toprağına kur; menzildeki düşmana 3 saniyede bir otomatik ateş eder" },
  { id: "missile", name: "FÜZE", key: "F", icon: "🚀", kind: "strike", baseCost: 350, costGrowth: 1,
    range: 28, radius: 5, meadow: true, desc: "Orta menzil; vurduğu yer bağımsız çayırlığa döner" },
  { id: "nuke", name: "NÜKLEER BOMBA", key: "N", icon: "☢", kind: "strike", baseCost: 800, costGrowth: 1, price: 800,
    range: 35, radius: 7, meadow: true, desc: "Küçük nükleer; duvarı 1 seviye yıkar" },
  { id: "mega", name: "MEGA NUKE", key: "M", icon: "☢", kind: "strike", baseCost: 2000, costGrowth: 1, price: 2000,
    range: 45, radius: 11, meadow: true, desc: "Büyük nükleer; duvarı 2 seviye yıkar" },
  { id: "hydrogen", name: "HİDROJEN BOMBASI", key: "B", icon: "☢", kind: "strike", baseCost: 4000, costGrowth: 1, price: 4000,
    range: 55, radius: 15, meadow: true, desc: "En büyük nükleer; duvarı tamamen yıkar" },
];

export const abilityDef = (id: AbilityId) => ABILITIES.find((a) => a.id === id)!;

/** Oyuncunun o yetenek için şu anki maliyeti; maks. seviyedeyse Infinity. */
export function abilityCost(
  id: AbilityId, p: Pick<PlayerStat, "wallLvl" | "airSites" | "cities" | "turrets" | "boosts" | "ports" | "forts">,
) {
  const a = abilityDef(id);
  const n = {
    city: p.cities, port: p.ports, fort: p.forts, wall: p.wallLvl, air: p.airSites, artillery: p.turrets, reinforce: p.boosts,
  }[id as string] ?? 0;
  if (a.maxLevel !== undefined && n >= a.maxLevel) return Infinity;
  return Math.round(a.baseCost * a.costGrowth ** n);
}

/** Duvar seviyesi başına düşmanın saldırı maliyetine eklenen oran. */
export const WALL_BONUS = 0.8;
/** Duvar seviyesi başına cephenin ilerleme hızındaki bölen (Sv.1 → ~1.6× yavaş, Sv.5 → 4× yavaş). */
export const WALL_SLOW = 0.6;
/** Duvar seviyesi başına savunanın kare başına asker kaybındaki bölen. */
export const WALL_SHIELD = 0.5;
/** Hava savunması bataryasının seviyesine göre (1–3) füzeyi düşürme şansı. */
export const AIR_SITE_CHANCE = [0, 0.9, 0.92, 0.94, 0.96, 0.98];
export const AIR_SITE_MAX_LVL = 5;
/**
 * Batarya bir önleme füzesi attıktan sonra yeniden dolana kadar (ms) yeni füzeye ateş edemez;
 * art arda gelen füzeler bu arada geçer. Seviye arttıkça dolum kısalır.
 */
export const AIR_RELOAD_MS = [0, 5000, 4000, 3000, 2500, 2000];
/** Bataryanın koruma yarıçapı: Sv.1'de 14 kare, her seviye +2. */
export const airRadius = (lvl: number) => abilityDef("air").radius! + (lvl - 1) * 2;
/** Bataryayı bir seviye yükseltme maliyeti: 300, 600, 1200, 2400. */
export const airUpgradeCost = (lvl: number) => (lvl >= AIR_SITE_MAX_LVL ? Infinity : 150 * 2 ** lvl);
/** Silaha göre düşürme şansı çarpanı: büyük bombaları düşürmek zor; topçu mermisi düşürülemez. */
export const AIR_INTERCEPT: Partial<Record<AbilityId, number>> = {
  missile: 1, nuke: 0.7, mega: 0.55, hydrogen: 0.4,
};
/** Füzelerin en kısa uçuş süresi: yakın atışlarda da hava savunmasının devreye girmesi görülsün. */
export const MIN_FLIGHT_MS = 1200;
/** Uçuş hızı (kare/saniye). */
export const FLIGHT_SPEED: Partial<Record<AbilityId, number>> = {
  artillery: 30, missile: 20, nuke: 15, mega: 13, hydrogen: 11,
};

// ---- Liman, gemiler, savunma kulesi, demiryolu ----

/** Nakliye gemisinin hızı (kare/saniye). */
export const BOAT_SPEED = 10;
/** Düşman limanının devriye alanındaki nakliye gemisi her tick askerinin bu oranını (+2) kaybeder. */
export const SHIP_DAMAGE = 0.04;
/** Savunma kulesi alanında saldırı maliyeti çarpanı ve kare atlama (yavaşlama) olasılığı. */
export const FORT_COST = 2.5;
export const FORT_SLOW = 0.65;
/** Demiryolu: en fazla bu uzaklıktaki şehir/limanlar birbirine bağlanır. */
export const RAIL_MAX = 30;
/** Her liman bu aralıkla bağlı bir şehre tren yollar. */
export const TRAIN_EVERY_MS = 6000;
export const TRAIN_SPEED = 8;
/** Trenin şehre vardığında getirdiği kredi: ağdaki şehir sayısıyla artar. */
export const trainGold = (citiesInNetwork: number) => 15 + 5 * citiesInNetwork;

/** Denizdeki nakliye gemisi (asker taşır). */
export interface Boat { id: number; owner: number; x: number; y: number; tx: number; ty: number; troops: number }
/** Limanın etrafında devriye gezen savaş gemisi; (px, py) liman, alan yarıçapı limanın `radius`'u. */
export interface Ship { id: number; owner: number; x: number; y: number; px: number; py: number }
/** Raylardaki tren: pts = [x0, y0, x1, y1, ...] köşe noktaları, zamanlar sunucu saati. */
export interface Train { id: number; owner: number; pts: number[]; t0: number; t1: number }

/** Uçmakta olan füze/mermi. Zamanlar sunucu saatine göre (ms). */
export interface Flight {
  id: number;
  weapon: AbilityId;
  by: number;
  fx: number;
  fy: number;
  tx: number;
  ty: number;
  t0: number;
  t1: number;
}
/** Nükleerlerin yıktığı duvar seviyesi. */
export const WALL_BREAK: Partial<Record<AbilityId, number>> = { nuke: 1, mega: 2, hydrogen: 5 };
/** Topçu kulesinin atış aralığı. */
export const TURRET_FIRE_MS = 3000;

/** Dükkandan açılması gereken ve henüz açılmamış yetenek mi? */
export const isLocked = (id: AbilityId, unlocks: readonly string[]) =>
  abilityDef(id).price !== undefined && !unlocks.includes(id);

export interface StrikeEvent {
  weapon: AbilityId;
  x: number;
  y: number;
  radius: number;
  by: number;
  /** Vurulan ülke (yoksa 0). */
  target: number;
  intercepted: boolean;
  /** Hava savunması önleme denemesi: bataryanın konumu; `miss` ise önleme füzesi ıskaladı. */
  sx?: number;
  sy?: number;
  miss?: boolean;
}

// ---- Bot zorluk seviyeleri ----

export type BotDifficulty = "easy" | "normal" | "hard" | "brutal";

export interface BotLevel {
  name: string;
  desc: string;
  /** İki karar arası bekleme (ms): [en az, en çok]. */
  thinkMs: [number, number];
  /** Saldırmadan önce elde tutulan asker (kapasitenin oranı). */
  reserve: number;
  /** Boş alana ve rakibe gönderilen asker oranı. */
  neutralRatio: number;
  enemyRatio: number;
  /** Boş alan varken bile rakibe saldırmayı seçme olasılığı. */
  enemyChance: number;
  /** Cesaret: kendi askeri × cesaret > rakibin askeri ise saldırır. */
  courage: number;
  /** Depo bu orana dolunca, rakip güçlü olsa da saldırır (tıkanmayı önler). */
  stallFill: number;
  /** Her kararda yetenek kullanmayı deneme olasılığı. */
  abilityChance: number;
  /** Kullanabileceği saldırı silahları. */
  weapons: AbilityId[];
  maxWall: number;
  maxAir: number;
  /** Asker ve kredi artış çarpanı (1 = oyuncuyla eşit). */
  economy: number;
  /** Komşularında insan oyuncu varsa önce ona yüklenir. */
  huntsHumans: boolean;
}

export const BOT_LEVELS: Record<BotDifficulty, BotLevel> = {
  easy: {
    name: "Kolay", desc: "Yavaş düşünür, çoğunlukla boş alana yayılır, nadiren saldırır, nükleer kullanmaz",
    thinkMs: [2500, 4500], reserve: 0.35, neutralRatio: 0.2, enemyRatio: 0.25, enemyChance: 0.05,
    courage: 0.5, stallFill: 0.85, abilityChance: 0.3, weapons: ["missile"], maxWall: 1, maxAir: 1,
    economy: 0.8, huntsHumans: false,
  },
  normal: {
    name: "Orta", desc: "Dengeli; kendinden zayıfa saldırır, küçük nükleere kadar silah kullanır",
    thinkMs: [1500, 3000], reserve: 0.25, neutralRatio: 0.25, enemyRatio: 0.4, enemyChance: 0.15,
    courage: 0.7, stallFill: 0.7, abilityChance: 0.6, weapons: ["artillery", "missile", "nuke"], maxWall: 2, maxAir: 2,
    economy: 1, huntsHumans: false,
  },
  hard: {
    name: "Zor", desc: "Hızlı ve saldırgan, bütün silahları kullanır",
    thinkMs: [800, 2300], reserve: 0.2, neutralRatio: 0.3, enemyRatio: 0.5, enemyChance: 0.2,
    courage: 0.83, stallFill: 0.6, abilityChance: 1, weapons: ["artillery", "missile", "nuke", "mega", "hydrogen"],
    maxWall: 3, maxAir: 2, economy: 1, huntsHumans: false,
  },
  brutal: {
    name: "Çok Zor", desc: "Çok hızlı, %25 ekonomi avantajı, önce insan oyunculara yüklenir",
    thinkMs: [500, 1200], reserve: 0.12, neutralRatio: 0.35, enemyRatio: 0.6, enemyChance: 0.35,
    courage: 1.1, stallFill: 0.5, abilityChance: 1, weapons: ["artillery", "missile", "nuke", "mega", "hydrogen"],
    maxWall: 5, maxAir: 4, economy: 1.25, huntsHumans: true,
  },
};

// ---- Cepheler ----
/** Bir saldırı ortak sınır boyunca en fazla bu kadar ayrı cephede ilerler; aynı anda en fazla bu kadar hedefe saldırılır. */
export const MAX_FRONTS = 4;
/** İki cephenin ayrı sayılması için aralarındaki en az uzaklık (kare). */
export const FRONT_GAP = 14;

// ---- İttifak ----
export type AllyAction = "propose" | "accept" | "reject" | "break";
/** İttifak önerisinin geçerlilik süresi. */
export const ALLY_REQUEST_MS = 20_000;
/** Bir oyuncunun en fazla müttefik sayısı. */
export const MAX_ALLIES = 3;

/**
 * Karadan yürüyerek aşılabilen en fazla su karesi: 1 karelik kanallar (nehir ağzı, İstanbul Boğazı) köprü gibi
 * geçilir; daha geniş her deniz için liman ve gemi gerekir.
 */
export const SEA_HOP = 1;
/** Gerçek haritalarda bundan küçük adalar (kayalıklar) silinir. */
export const MIN_ISLAND = 12;

/** Sahipsiz kare. Oyuncu id'leri 1'den başlar. */
export const NO_OWNER = 0;

export interface MapInfo {
  id: string;
  name: string;
  tag: string;
  width: number;
  height: number;
}

export interface LobbySummary {
  id: string;
  difficulty: BotDifficulty;
  code: string;
  name: string;
  mapId: string;
  mapName: string;
  mapTag: string;
  host: string;
  players: number;
  maxPlayers: number;
  bots: number;
  isPrivate: boolean;
  /** Başlamaya kalan ms; null ise sayaç henüz başlamadı. */
  startsInMs: number | null;
  state: "waiting" | "starting" | "playing";
  /** Süren maçlarda: kaç ms'dir oynanıyor (bu lobilere katılınamaz). */
  playingForMs?: number;
}

export interface PlayerStat {
  id: number;
  name: string;
  color: string;
  isBot: boolean;
  troops: number;
  maxTroops: number;
  troopRate: number;
  gold: number;
  tiles: number;
  alive: boolean;
  kills: number;
  wallLvl: number;
  /** Hava savunması bataryası sayısı. */
  airSites: number;
  ports: number;
  forts: number;
  cities: number;
  turrets: number;
  /** Bu maçta kaç kez takviye alındı (fiyatı artırır). */
  boosts: number;
}

export interface MatchResult {
  /** false: oyuncu elendi ama maç sürüyor. */
  ended: boolean;
  winnerId: number;
  durationMs: number;
  ranking: { id: number; name: string; landPct: number }[];
  /** Kişiye özel alanlar sunucu tarafından her oyuncu için doldurulur. */
  you: {
    place: number;
    of: number;
    peakLandPct: number;
    maxTroops: number;
    nationsTaken: number;
    goldEarned: number;
    won: boolean;
    /** Son karesini alan oyuncu (elendiyse). */
    killedBy?: string;
  };
}

// ---- Hesap, profil, arkadaşlar ----

export interface MatchHistoryRow {
  mapId: string;
  place: number;
  of: number;
  /** Zirve toprak yüzdesi. */
  landPct: number;
  goldEarned: number;
  outcome: "won" | "survived" | "eliminated" | "left";
  at: string;
}

export interface Profile {
  name: string;
  gold: number;
  rr: number;
  wins: number;
  losses: number;
  /** Kaç kez elendi. */
  deaths: number;
  createdAt: string;
  /** En yeni önce, en fazla 20. */
  matches: MatchHistoryRow[];
}

export interface FriendInfo {
  name: string;
  /** incoming: bana istek attı, outgoing: ben istek attım. */
  status: "friend" | "incoming" | "outgoing";
  online: boolean;
  inMatch: boolean;
}

// ---- İstemci -> Sunucu ----
export type ClientMsg =
  | { t: "register"; name: string; email: string; password: string }
  | { t: "login"; login: string; password: string }
  | { t: "resume"; token: string }
  /** Hesapsız misafir girişi: rastgele "Misafir_1234" adı, para/istatistik kaydedilmez. */
  | { t: "guest" }
  | { t: "logout" }
  | { t: "profile"; name?: string }
  | { t: "friends" }
  | { t: "friendAdd"; name: string }
  | { t: "friendAccept"; name: string }
  | { t: "friendRemove"; name: string }
  | { t: "listLobbies" }
  | { t: "createLobby"; name: string; mapId: string; maxPlayers: number; bots: number; isPrivate: boolean; difficulty?: BotDifficulty }
  | { t: "joinLobby"; id?: string; code?: string }
  | { t: "leaveLobby" }
  | { t: "startNow" }
  | { t: "spawn"; x: number; y: number }
  | { t: "attack"; x: number; y: number; ratio: number }
  | { t: "ability"; id: AbilityId; x?: number; y?: number }
  | { t: "leaveMatch" }
  | { t: "buyUnlock"; id: AbilityId }
  | { t: "ally"; target: number; action: AllyAction };

// ---- Sunucu -> İstemci ----
export type ServerMsg =
  | {
      t: "welcome";
      /** Sunucunun PROTOCOL_VERSION'ı (eski sunucularda yok). */
      protocol?: number;
      name: string;
      /** Oturum token'ı; istemci saklar ve yeniden bağlanınca "resume" ile gönderir. Misafirde boş. */
      token: string;
      /** Misafir girişi: dükkan/arkadaşlar/profil kapalı, tek maç oynanabilir. */
      guest?: boolean;
      /** Hesap parasıyla dükkandan açılmış eşya id'leri. */
      unlocks: string[];
      gold: number;
      rr: number;
      maps: MapInfo[];
      /** Harita id -> base64 arazi (lobi kartlarındaki küçük resimler için). */
      thumbs: Record<string, string>;
    }
  | { t: "error"; message: string }
  /** Maç içi bilgi mesajı (ör. ittifak kabul edildi). */
  | { t: "notice"; message: string }
  /** Başka bir oyuncu ittifak öneriyor; ALLY_REQUEST_MS içinde yanıtlanmazsa düşer. */
  | { t: "allyRequest"; from: number; name: string }
  | { t: "unlocked"; id: AbilityId; unlocks: string[]; gold: number }
  /** Oturum geçersiz/çıkış yapıldı: istemci giriş formuna döner. */
  | { t: "loggedOut"; message?: string }
  | { t: "profile"; profile: Profile }
  | { t: "friends"; friends: FriendInfo[] }
  | { t: "lobbies"; lobbies: LobbySummary[] }
  | { t: "lobby"; lobby: LobbySummary; members: string[] }
  | { t: "leftLobby" }
  | {
      t: "matchStart";
      youId: number;
      map: MapInfo;
      /** base64 kodlu Uint8Array (Terrain değerleri). */
      terrain: string;
      players: PlayerStat[];
      spawnEndsAt: number;
      serverNow: number;
      /** Bu oyuncunun dükkandan açtığı yetenekler. */
      unlocks: AbilityId[];
    }
  | {
      t: "tick";
      /** [kareIndeksi, sahip, kareIndeksi, sahip, ...] düz dizi. */
      changes: number[];
      /** [kareIndeksi, arazi, ...] (çayırlık oluşması/geri dönmesi). */
      terrainChanges: number[];
      /** [kareIndeksi, sahip, ...] bütün şehirler. */
      cities: number[];
      /** [kareIndeksi, sahip, ...] bütün topçu kuleleri. */
      turrets: number[];
      /** [kareIndeksi, sahip, seviye, dolumaKalanMs, ...] hava savunması bataryaları. */
      airSites: number[];
      /** Havadaki füzeler. */
      flights: Flight[];
      /** Süren saldırılar: [saldıran, asker, cepheX, cepheY, ...]. */
      attacks: number[];
      /** [kareIndeksi, sahip, ...] limanlar ve savunma kuleleri. */
      ports: number[];
      forts: number[];
      ships: Ship[];
      boats: Boat[];
      /** Raylar: [ax, ay, bx, by, sahip, ...]. */
      rails: number[];
      trains: Train[];
      /** Tren gelirleri: [x, y, miktar, sahip, ...] (ekranda "+N" yazısı için). */
      incomes: number[];
      /** İttifaklar: [oyuncuA, oyuncuB, ...] çiftler. */
      alliances: number[];
      serverNow: number;
      events: StrikeEvent[];
      players: PlayerStat[];
      phase: "spawn" | "battle";
      elapsedMs: number;
    }
  | { t: "matchEnd"; result: MatchResult; gold: number; rr: number };

// ---- Tanıtım sayfası (HTTP JSON uç noktaları) ----

/** GET /api/stats: veritabanından canlı istatistikler. */
export interface SiteStats {
  /** Kayıtlı oyuncu sayısı. */
  players: number;
  /** Oynanmış (başlamış) maç sayısı. */
  matches: number;
  /** Şu an sunucuya bağlı (giriş yapmış veya misafir) oyuncu sayısı. */
  online: number;
  /** En çok zafer kazanan 10 oyuncu. */
  top: { name: string; wins: number; played: number; gold: number }[];
}

/** GET /api/maps: haritalar ve base64 arazileri (galeri ve canlı demo için). */
export interface SiteMaps {
  maps: MapInfo[];
  thumbs: Record<string, string>;
}
