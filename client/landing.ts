// Tanıtım sayfası: arka planda canlı harita demosu (sahte simülasyon), harita galerisi, canlı istatistikler,
// kaydırınca beliren bölümler ve giriş/kayıt modalı. Oyun kodunu (main.ts) yüklemez; sadece çizim motorunu kullanır.
import {
  AIR_INTERCEPT, AIR_SITE_CHANCE, AbilityId, BOAT_SPEED, BOT_LEVELS, BotDifficulty, Boat, ClientMsg, FLIGHT_SPEED, Flight,
  NO_OWNER, PlayerStat, RAIL_MAX, ServerMsg, Ship, SiteMaps, SiteStats, StrikeEvent, TRAIN_SPEED, Terrain, Train, abilityDef,
} from "../shared/protocol.js";
import { MapView, decodeTerrain, drawThumb, fmt } from "./mapview.js";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T>(arr: readonly T[]) => arr[Math.floor(Math.random() * arr.length)];

// ---------- Oturum / yönlendirme ----------

const TOKEN_KEY = "mapwars:token";
const getToken = () => { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } };
const setToken = (t: string) => { try { localStorage.setItem(TOKEN_KEY, t); } catch {} };
const GAME_URL = "/oyna";

/** "Oyna": oturum varsa doğrudan oyuna, yoksa giriş/kayıt modalı. */
function play() {
  if (getToken()) location.href = GAME_URL;
  else openAuth(true);
}
const playAsGuest = () => (location.href = `${GAME_URL}?misafir=1`);

document.querySelectorAll("[data-play]").forEach((b) => b.addEventListener("click", play));
document.querySelectorAll("[data-guest]").forEach((b) => b.addEventListener("click", playAsGuest));
document.querySelectorAll("[data-auth]").forEach((b) => b.addEventListener("click", () => (getToken() ? play() : openAuth(false))));

// ---------- Giriş / kayıt modalı (mevcut WebSocket register/login akışı) ----------

const dialog = $<HTMLDialogElement>("auth");
function openAuth(register: boolean) {
  authTab(register);
  dialog.showModal();
}
function authTab(register: boolean) {
  for (const [id, on] of [["tab-register", register], ["tab-login", !register]] as const) {
    $(id).classList.toggle("on", on);
    $(id).setAttribute("aria-selected", String(on));
  }
  $("register-form").hidden = !register;
  $("login-form").hidden = register;
  $("auth-error").textContent = "";
}
$("tab-register").addEventListener("click", () => authTab(true));
$("tab-login").addEventListener("click", () => authTab(false));
dialog.querySelector("[data-close]")!.addEventListener("click", () => dialog.close());
// Kutunun dışına (arka plana) tıklayınca kapanır. Kutunun kendi boşluğuna tıklamanın hedefi de dialog olduğundan
// konum kontrol edilir.
dialog.addEventListener("click", (e) => {
  const r = dialog.getBoundingClientRect();
  const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  if (e.target === dialog && !inside) dialog.close();
});

let sock: WebSocket | null = null;
function authSocket(): Promise<WebSocket> {
  if (sock?.readyState === WebSocket.OPEN) return Promise.resolve(sock);
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
    ws.onopen = () => resolve((sock = ws));
    ws.onerror = () => reject(new Error("Sunucuya bağlanılamadı, biraz sonra tekrar dene."));
    ws.onclose = () => { if (sock === ws) sock = null; };
  });
}

/** Giriş/kayıt isteğini gönderir; "welcome" gelince oturum token'ını döndürür. */
async function authenticate(msg: ClientMsg): Promise<string> {
  const ws = await authSocket();
  return new Promise((resolve, reject) => {
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data) as ServerMsg;
      if (m.t === "welcome") resolve(m.token);
      else if (m.t === "error" || m.t === "loggedOut") reject(new Error(m.message ?? "Giriş yapılamadı."));
    };
    ws.send(JSON.stringify(msg));
  });
}

function bindAuthForm(id: string, toMsg: (fd: FormData) => ClientMsg) {
  const form = $<HTMLFormElement>(id);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = form.querySelector("button")!;
    $("auth-error").textContent = "";
    btn.disabled = true;
    try {
      // Token yerel depoya yazılır; /oyna aynı adresten açıldığı için oturumu "resume" ile devralır.
      setToken(await authenticate(toMsg(new FormData(form))));
      sock?.close();
      location.href = GAME_URL;
    } catch (err) {
      $("auth-error").textContent = (err as Error).message;
      btn.disabled = false;
    }
  });
}
bindAuthForm("register-form", (fd) => ({
  t: "register", name: String(fd.get("name")).trim(), email: String(fd.get("email")).trim(), password: String(fd.get("password")),
}));
bindAuthForm("login-form", (fd) => ({ t: "login", login: String(fd.get("login")).trim(), password: String(fd.get("password")) }));

// ---------- Sayfa davranışları ----------

$("year").textContent = String(new Date().getFullYear());
const nav = $("nav");
const onScroll = () => nav.classList.toggle("solid", scrollY > 40);
addEventListener("scroll", onScroll, { passive: true });
onScroll();

// Kaydırınca beliren öğeler
const revealer = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) { e.target.classList.add("in"); revealer.unobserve(e.target); }
}, { rootMargin: "0px 0px -8% 0px" });
document.querySelectorAll(".reveal").forEach((el) => revealer.observe(el));

// Bot zorlukları kartı
$("bot-levels").innerHTML = (Object.entries(BOT_LEVELS) as [BotDifficulty, (typeof BOT_LEVELS)[BotDifficulty]][])
  .map(([id, b]) => `<li><b class="${id}">${esc(b.name)}</b>${esc(b.desc.split(",")[0])}</li>`).join("");

// ---------- Canlı istatistikler ----------

/** Sayıyı 0'dan hedefe doğru sayarak gösterir (hareket azaltmada direkt yazar). */
function countUp(el: HTMLElement, to: number) {
  const from = Number(el.dataset.value ?? 0);
  el.dataset.value = String(to);
  if (reduceMotion || from === to) return void (el.textContent = to.toLocaleString("tr-TR"));
  const t0 = performance.now(), dur = from ? 600 : 1400;
  const step = (now: number) => {
    const k = Math.min(1, (now - t0) / dur);
    el.textContent = Math.round(from + (to - from) * (1 - (1 - k) ** 3)).toLocaleString("tr-TR");
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

let statsVisible = false;
let lastStats: SiteStats | null = null;
function renderStats(s: SiteStats) {
  $("hero-online").textContent = s.online > 0 ? `${s.online} komutan çevrimiçi` : "Sunucu açık · hemen maç bul";
  if (!statsVisible) return;
  document.querySelectorAll<HTMLElement>("[data-count]").forEach((el) => countUp(el, s[el.dataset.count as "players"]));
  $("top-body").innerHTML = s.top.length
    ? s.top.map((p, i) => `<tr><td>${i + 1}</td><td>${esc(p.name)}</td><td class="num">${p.wins}</td>
        <td class="num">${p.played}</td><td class="num">💵 ${fmt(p.gold)}</td></tr>`).join("")
    : `<tr><td colspan="5" class="muted">Henüz kimse zafer kazanmadı. İlk sen ol!</td></tr>`;
}
async function loadStats() {
  try {
    const r = await fetch("/api/stats");
    if (!r.ok) throw new Error(String(r.status));
    renderStats((lastStats = await r.json()));
  } catch {
    if (!lastStats) $("top-body").innerHTML = `<tr><td colspan="5" class="muted">İstatistikler şu an alınamadı.</td></tr>`;
  }
}
new IntersectionObserver((entries, obs) => {
  if (!entries.some((e) => e.isIntersecting)) return;
  statsVisible = true;
  obs.disconnect();
  if (lastStats) renderStats(lastStats);
}).observe($("siralama"));
void loadStats();
setInterval(() => { if (!document.hidden) void loadStats(); }, 30_000);

// ---------- Harita galerisi + demo verisi ----------

async function loadMaps() {
  try {
    const r = await fetch("/api/maps");
    if (!r.ok) throw new Error(String(r.status));
    const data = (await r.json()) as SiteMaps;
    const gallery = $("gallery");
    gallery.innerHTML = "";
    for (const m of data.maps) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "map-card reveal";
      const c = document.createElement("canvas");
      drawThumb(c, decodeTerrain(data.thumbs[m.id]), m.width, m.height);
      card.append(c);
      card.insertAdjacentHTML("beforeend", `<div class="meta"><span class="size">${m.width}×${m.height}</span>
        <h3>${esc(m.name)}</h3><span class="tag ${m.tag.includes("GERÇEK") ? "real" : ""}">${esc(m.tag)}</span></div>`);
      card.setAttribute("aria-label", `${m.name} haritasında oyna`);
      card.addEventListener("click", play);
      gallery.append(card);
      revealer.observe(card);
    }
    const world = data.maps.find((m) => m.id === DEMO_MAP);
    if (world) startDemo(decodeTerrain(data.thumbs[world.id]), world.width, world.height);
  } catch {
    $("gallery").innerHTML = `<p class="muted">Haritalar şu an yüklenemedi.</p>`;
  }
}
void loadMaps();

// ---------- Hero: sahte simülasyonla canlı harita ----------

/** Demo haritası ve onun coğrafi sınırları (server/mapgen.ts'deki "dunya" tanımıyla aynı). */
const DEMO_MAP = "dunya";
const GEO = { lon: [-20, 340], lat: [-56, 76] };
/** Olası başlangıç noktaları [boylam, enlem] (Pasifik merkezli: Amerika 180°'nin doğusunda). */
const HOMES: [number, number][] = [
  [10, 50], [90, 60], [105, 32], [78, 22], [20, 5], [25, -28], [260, 42], [300, -12], [134, -25], [45, 28], [250, 60], [315, -8],
];
const NATION_NAMES = [
  "Kral Bot", "Sultan.exe", "Paşa_42", "Komutan Kedi", "General Simit", "Baron Çay", "Kaptan Lahmacun", "Mareşal Pide",
  "Bey Börek", "Hanım Ayran", "Ağa Kebap", "Vezir Baklava",
];
const COLORS = ["#e74c3c", "#3498db", "#2ecc71", "#f1c40f", "#9b59b6", "#e67e22", "#1abc9c", "#ff6fb5"];
const TICK = 100;
/** Bir tur bu süreden sonra (veya biri haritanın yarısını alınca) yavaşça kararıp baştan başlar. */
const ROUND_MS = 80_000;

interface Nation {
  stat: PlayerStat;
  /** Yayılma sırası (BFS benzeri): baştan rastgele seçilir ki sınır dalga gibi ama pürüzlü ilerlesin. */
  queue: number[];
  head: number;
  base: number;
  surgeUntil: number;
  front: { x: number; y: number; at: number } | null;
}

class Demo {
  readonly view: MapView;
  private readonly terrain0: Uint8Array;
  private readonly land: number;
  private nations: Nation[] = [];
  private t = 0;
  private epoch = Date.now();
  private nextId = 1;
  private changes: number[] = [];
  private terrainChanges: number[] = [];
  private events: StrikeEvent[] = [];
  private incomes: number[] = [];
  private flights: Flight[] = [];
  private boats: Boat[] = [];
  private ships = new Map<number, Ship & { a: number }>();
  private trains: (Train & { to: number })[] = [];
  private cities = new Map<number, number>();
  private ports = new Map<number, number>();
  private forts = new Map<number, number>();
  private air = new Map<number, { owner: number; lvl: number }>();
  private rails: number[] = [];
  private nextStrike = 9_000;
  private nextBoat = 11_000;
  private nextTrain = 9_000;

  constructor(canvas: HTMLCanvasElement, private terrain: Uint8Array, readonly w: number, readonly h: number) {
    this.terrain0 = terrain.slice();
    this.land = terrain.reduce((n, t) => n + (t !== Terrain.Water ? 1 : 0), 0);
    this.view = new MapView(canvas, terrain, w, h);
    this.view.focusOn(0, 0); // kamerayı biz yöneteceğiz; otomatik sığdırma kapansın
    this.start();
  }

  private get owner() { return this.view.owner; }
  get players() { return this.nations.map((n) => n.stat); }
  private now() { return this.epoch + this.t; }
  private xy(i: number) { return { x: i % this.w, y: (i / this.w) | 0 }; }
  private isLand(i: number) { return this.terrain[i] !== Terrain.Water; }

  private geoTile(lon: number, lat: number) {
    const x = Math.round(((lon - GEO.lon[0]) / (GEO.lon[1] - GEO.lon[0])) * this.w);
    const y = Math.round(((GEO.lat[1] - lat) / (GEO.lat[1] - GEO.lat[0])) * this.h);
    // En yakın kara karesi (spiral arama)
    for (let r = 0; r < 20; r++) {
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < this.w && ny < this.h && this.isLand(ny * this.w + nx)) return ny * this.w + nx;
      }
    }
    return -1;
  }

  private neighbors(i: number) {
    const x = i % this.w, out: number[] = [];
    if (x > 0) out.push(i - 1);
    if (x < this.w - 1) out.push(i + 1);
    if (i >= this.w) out.push(i - this.w);
    if (i + this.w < this.owner.length) out.push(i + this.w);
    return out;
  }

  private nation(id: number) { return this.nations[id - 1]; }

  private claim(i: number, id: number) {
    const prev = this.owner[i];
    if (prev === id) return;
    if (prev !== NO_OWNER) {
      const p = this.nation(prev);
      p.stat.tiles--;
      p.queue.push(i); // kaybeden geri almaya çalışabilsin
    }
    this.owner[i] = id;
    this.changes.push(i, id);
    const n = this.nation(id);
    n.stat.tiles++;
    for (const j of this.neighbors(i)) if (this.isLand(j) && this.owner[j] !== id) n.queue.push(j);
  }

  private disc(cx: number, cy: number, r: number, fn: (i: number) => void) {
    for (let y = Math.max(0, cy - r); y <= Math.min(this.h - 1, cy + r); y++) {
      for (let x = Math.max(0, cx - r); x <= Math.min(this.w - 1, cx + r); x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) fn(y * this.w + x);
      }
    }
  }

  /** Rastgele bir kare: koşulu sağlayana kadar en fazla `tries` deneme. */
  private sample(test: (i: number) => boolean, tries = 600, near?: { x: number; y: number; r: number }) {
    for (let k = 0; k < tries; k++) {
      const i = near
        ? Math.min(this.h - 1, Math.max(0, Math.round(near.y + rand(-near.r, near.r)))) * this.w
          + Math.min(this.w - 1, Math.max(0, Math.round(near.x + rand(-near.r, near.r))))
        : Math.floor(Math.random() * this.owner.length);
      if (test(i)) return i;
    }
    return -1;
  }

  /** Yeni tur: haritayı temizler, rastgele 8 başlangıç noktası seçer. */
  start() {
    for (let i = 0; i < this.owner.length; i++) {
      if (this.owner[i] !== NO_OWNER) { this.owner[i] = NO_OWNER; this.changes.push(i, NO_OWNER); }
      if (this.terrain[i] !== this.terrain0[i]) this.terrainChanges.push(i, this.terrain0[i]);
    }
    for (const m of [this.cities, this.ports, this.forts, this.air, this.ships]) m.clear();
    this.flights = []; this.boats = []; this.trains = []; this.rails = [];
    this.t = 0;
    this.epoch = Date.now();
    this.nextStrike = 9_000; this.nextBoat = 11_000; this.nextTrain = 9_000;
    const homes = [...HOMES].sort(() => Math.random() - 0.5).slice(0, COLORS.length);
    const names = [...NATION_NAMES].sort(() => Math.random() - 0.5);
    this.nations = homes.map((h, k) => ({
      stat: {
        id: k + 1, name: names[k], color: COLORS[k], isBot: true, troops: 1000, maxTroops: 5000, troopRate: 10, gold: 0, tiles: 0,
        alive: true, kills: 0, wallLvl: 0, airSites: 0, ports: 0, forts: 0, cities: 0, turrets: 0, boosts: 0,
      },
      queue: [], head: 0, base: rand(2.2, 4.2), surgeUntil: 0, front: null,
    }));
    this.nations.forEach((n, k) => {
      const home = this.geoTile(...homes[k]);
      if (home < 0) return;
      const { x, y } = this.xy(home);
      this.disc(x, y, 3, (i) => { if (this.isLand(i)) this.claim(i, n.stat.id); });
    });
    this.flush();
  }

  /** Haritanın "biri kazanmak üzere" veya süresi dolmuş hali: tur yenilenmeli mi? */
  get roundOver() {
    const top = Math.max(...this.nations.map((n) => n.stat.tiles));
    return this.t >= ROUND_MS || top >= this.land * 0.5 || this.nations.filter((n) => n.stat.alive).length <= 1;
  }

  /** 100 ms'lik bir simülasyon adımı. */
  tick() {
    this.t += TICK;
    // Başta herkes boş alana yayılır; zamanla düşman topraklarına saldırma isteği artar.
    const aggression = Math.min(0.5, Math.max(0.02, (this.t - 12_000) / 50_000));
    for (const n of this.nations) {
      if (!n.stat.alive) continue;
      if (this.t > n.surgeUntil + 3000 && Math.random() < 0.02) n.surgeUntil = this.t + rand(1500, 3000);
      const budget = (n.base + Math.sqrt(n.stat.tiles) / 14) * (this.t < n.surgeUntil ? 2.5 : 1);
      this.expand(n, Math.round(budget * rand(0.6, 1.4)), aggression);
    }
    this.buildings();
    this.strikes();
    this.naval();
    this.railways();
    for (const n of this.nations) {
      const s = n.stat;
      if (s.alive && s.tiles <= 0) s.alive = false;
      s.maxTroops = 2000 + s.tiles * 45;
      s.troops = Math.min(s.maxTroops, Math.round(500 + s.tiles * 30 * (0.9 + 0.1 * Math.sin(this.t / 900 + s.id))));
      s.cities = [...this.cities.values()].filter((o) => o === s.id).length;
    }
    this.flush();
  }

  private expand(n: Nation, budget: number, aggression: number) {
    const id = n.stat.id;
    let taken = 0;
    for (let tries = 0; taken < budget && n.head < n.queue.length && tries < budget * 6; tries++) {
      const span = Math.min(40, n.queue.length - n.head);
      const j = n.head + Math.floor(Math.random() * span);
      const i = n.queue[j];
      n.queue[j] = n.queue[n.head];
      n.head++;
      const o = this.owner[i];
      if (o === id || !this.isLand(i)) continue;
      // Komşu ülkenin karesi: saldırganlık kadar şansla alınır, yoksa sonra tekrar denenir.
      if (o !== NO_OWNER && Math.random() > aggression) { n.queue.push(i); continue; }
      // Çayırlık (nükleer sonrası) yavaş alınır.
      if (this.terrain[i] === Terrain.Meadow && Math.random() < 0.6) { n.queue.push(i); continue; }
      if (o !== NO_OWNER && (!n.front || this.t - n.front.at > 1500)) n.front = { ...this.xy(i), at: this.t };
      this.claim(i, id);
      taken++;
    }
    if (n.head > 4096) { n.queue = n.queue.slice(n.head); n.head = 0; }
  }

  private randomOwned(id: number, extra: (i: number) => boolean = () => true) {
    return this.sample((i) => this.owner[i] === id && extra(i), 1500);
  }

  /** Zamanla şehir, liman, hava savunması ve savunma kulesi kurulur; ele geçirilen binalar el değiştirir. */
  private buildings() {
    for (const m of [this.cities, this.ports, this.forts]) {
      for (const [i, o] of m) if (this.owner[i] !== o) this.owner[i] === NO_OWNER ? m.delete(i) : m.set(i, this.owner[i]);
    }
    for (const [i, s] of this.air) if (this.owner[i] !== s.owner) this.owner[i] === NO_OWNER ? this.air.delete(i) : (s.owner = this.owner[i]);
    if (this.t % 1000 !== 0 || this.t < 4000) return;
    const far = (m: Map<number, unknown>, i: number, d: number) => {
      const a = this.xy(i);
      return [...m.keys()].every((j) => { const b = this.xy(j); return Math.abs(a.x - b.x) + Math.abs(a.y - b.y) >= d; });
    };
    for (const n of this.nations) {
      const id = n.stat.id;
      if (!n.stat.alive) continue;
      const mine = (m: Map<number, number>) => [...m.values()].filter((o) => o === id).length;
      if (mine(this.cities) < Math.min(4, 1 + n.stat.tiles / 500) && Math.random() < 0.3) {
        const i = this.randomOwned(id, (j) => far(this.cities, j, 10));
        if (i >= 0) this.cities.set(i, id);
      }
      if (this.t > 7000 && mine(this.ports) < (n.stat.tiles > 900 ? 2 : 1) && Math.random() < 0.25) {
        const i = this.randomOwned(id, (j) => this.view.isCoast(j) && far(this.ports, j, 16));
        if (i >= 0) this.ports.set(i, id);
      }
      if (this.t > 13_000 && id % 2 === 0 && [...this.air.values()].filter((a) => a.owner === id).length < 2 && Math.random() < 0.1) {
        const i = this.randomOwned(id, (j) => far(this.air, j, 14));
        if (i >= 0) this.air.set(i, { owner: id, lvl: 1 + Math.floor(Math.random() * 3) });
      }
      if (this.t > 18_000 && id % 3 === 0 && mine(this.forts) < 1 && Math.random() < 0.08) {
        const i = this.randomOwned(id, (j) => far(this.forts, j, 12));
        if (i >= 0) this.forts.set(i, id);
      }
    }
  }

  /** Füze ve nükleerler: uçar, hava savunması düşürebilir, vurduğu yer çayırlığa döner. */
  private strikes() {
    const now = this.now();
    for (const f of this.flights) {
      if (f.t1 > now) continue;
      const target = this.owner[f.ty * this.w + f.tx];
      const def = abilityDef(f.weapon);
      const radius = def.radius ?? 3;
      let intercepted = false;
      for (const [i, s] of this.air) {
        const p = this.xy(i);
        if (s.owner !== f.by && Math.hypot(p.x - f.tx, p.y - f.ty) <= abilityDef("air").radius!
          && Math.random() < AIR_SITE_CHANCE[s.lvl] * (AIR_INTERCEPT[f.weapon] ?? 0)) intercepted = true;
      }
      this.events.push({ weapon: f.weapon, x: f.tx, y: f.ty, radius, by: f.by, target, intercepted });
      if (intercepted) continue;
      this.disc(f.tx, f.ty, radius, (i) => {
        if (!this.isLand(i)) return;
        const o = this.owner[i];
        if (o !== NO_OWNER) {
          this.nation(o).stat.tiles--;
          this.owner[i] = NO_OWNER;
          this.changes.push(i, NO_OWNER);
        }
        this.terrain[i] = Terrain.Meadow;
        this.terrainChanges.push(i, Terrain.Meadow);
        for (const n of this.nations) if (n.stat.id === f.by || n.stat.id === o) n.queue.push(i);
      });
    }
    this.flights = this.flights.filter((f) => f.t1 > now);
    if (this.t < this.nextStrike) return;
    this.nextStrike = this.t + rand(1400, 3200);
    const alive = this.nations.filter((n) => n.stat.alive && n.stat.tiles > 60);
    if (!alive.length) return;
    const n = pick(alive), id = n.stat.id;
    const from = [...this.cities].find(([, o]) => o === id)?.[0] ?? this.randomOwned(id);
    if (from < 0) return;
    const weapon: AbilityId = this.t > 35_000 && Math.random() < 0.12 ? "hydrogen" : Math.random() < 0.3 ? "nuke" : "missile";
    const range = abilityDef(weapon).range!;
    const f = this.xy(from);
    const to = this.sample((i) => this.owner[i] !== id && this.owner[i] !== NO_OWNER, 300, { ...f, r: range });
    if (to < 0) return;
    const t = this.xy(to);
    const dur = (Math.hypot(t.x - f.x, t.y - f.y) / FLIGHT_SPEED[weapon]!) * 1000;
    this.flights.push({ id: this.nextId++, weapon, by: id, fx: f.x, fy: f.y, tx: t.x, ty: t.y, t0: this.now(), t1: this.now() + dur });
  }

  /** Limanın etrafında devriye gezen savaş gemileri ve okyanusu aşan çıkarma gemileri. */
  private naval() {
    // Savaş gemisi: limanın çevresinde dönerken o açıdaki en yakın su karesine gider.
    for (const [port, owner] of this.ports) {
      let s = this.ships.get(port);
      const p = this.xy(port);
      if (!s) this.ships.set(port, (s = { id: this.nextId++, owner, x: p.x, y: p.y, px: p.x, py: p.y, a: Math.random() * 6.28 }));
      s.owner = owner;
      s.a += 0.05;
      for (const r of [7, 6, 8, 5, 9, 4, 10]) {
        const x = Math.round(p.x + Math.cos(s.a) * r), y = Math.round(p.y + Math.sin(s.a) * r * 0.8);
        if (x >= 0 && y >= 0 && x < this.w && y < this.h && !this.isLand(y * this.w + x)) { s.x = x; s.y = y; break; }
      }
    }
    for (const k of this.ships.keys()) if (!this.ports.has(k)) this.ships.delete(k);
    // Nakliye gemisi: hedefe düz gider, varınca kıyıya çıkarma yapar.
    const step = (BOAT_SPEED * TICK) / 1000;
    for (const b of this.boats) {
      const d = Math.hypot(b.tx - b.x, b.ty - b.y);
      if (d <= step) {
        b.x = b.tx; b.y = b.ty;
        if (this.nation(b.owner).stat.alive) {
          this.disc(b.tx, b.ty, 2, (i) => { if (this.isLand(i) && this.owner[i] !== b.owner) this.claim(i, b.owner); });
        }
      } else {
        b.x += ((b.tx - b.x) / d) * step;
        b.y += ((b.ty - b.y) / d) * step;
      }
    }
    this.boats = this.boats.filter((b) => b.x !== b.tx || b.y !== b.ty);
    if (this.t < this.nextBoat || !this.ports.size) return;
    this.nextBoat = this.t + rand(2500, 5000);
    const [port, owner] = pick([...this.ports]);
    const p = this.xy(port);
    // Karşı kıyıda, aradaki yolun çoğu deniz olan bir hedef ara.
    const to = this.sample((i) => {
      if (!this.isLand(i) || this.owner[i] === owner || !this.view.isCoast(i)) return false;
      const q = this.xy(i), dist = Math.hypot(q.x - p.x, q.y - p.y);
      if (dist < 20) return false;
      let water = 0;
      for (let k = 1; k < 20; k++) {
        const x = Math.round(p.x + ((q.x - p.x) * k) / 20), y = Math.round(p.y + ((q.y - p.y) * k) / 20);
        if (!this.isLand(y * this.w + x)) water++;
      }
      return water >= 16;
    }, 400, { ...p, r: 70 });
    if (to < 0) return;
    const q = this.xy(to);
    this.boats.push({ id: this.nextId++, owner, x: p.x, y: p.y, tx: q.x, ty: q.y, troops: Math.round(this.nation(owner).stat.troops * 0.3) });
  }

  /** Aynı ülkenin yakın şehir ve limanları raylarla bağlanır; limandan şehre kredi taşıyan trenler gider. */
  private railways() {
    const now = this.now();
    for (const tr of this.trains) {
      if (tr.t1 > now) continue;
      const c = this.xy(tr.to);
      this.incomes.push(c.x, c.y, 15 + 5 * this.nation(tr.owner).stat.cities, tr.owner);
    }
    this.trains = this.trains.filter((tr) => tr.t1 > now);
    if (this.t % 1000 === 0) {
      this.rails = [];
      const nodes = [...this.cities, ...this.ports];
      for (let a = 0; a < nodes.length; a++) for (let b = a + 1; b < nodes.length; b++) {
        if (nodes[a][1] !== nodes[b][1]) continue;
        const p = this.xy(nodes[a][0]), q = this.xy(nodes[b][0]);
        if (Math.abs(p.x - q.x) + Math.abs(p.y - q.y) <= RAIL_MAX) this.rails.push(p.x, p.y, q.x, q.y, nodes[a][1]);
      }
    }
    if (this.t < this.nextTrain) return;
    this.nextTrain = this.t + rand(1200, 2500);
    const links: number[][] = [];
    for (let k = 0; k < this.rails.length; k += 5) links.push(this.rails.slice(k, k + 5));
    if (!links.length) return;
    const [ax, ay, bx, by, owner] = pick(links);
    const len = Math.abs(bx - ax) + Math.abs(by - ay);
    this.trains.push({
      id: this.nextId++, owner, pts: [ax, ay, bx, ay, bx, by], t0: now, t1: now + (len / TRAIN_SPEED) * 1000, to: by * this.w + bx,
    });
  }

  /** Biriken değişiklikleri çizim motoruna aktarır. */
  private flush() {
    const v = this.view;
    v.applyTerrain(this.terrainChanges);
    v.applyChanges(this.changes);
    this.changes = []; this.terrainChanges = [];
    const players = this.nations.map((n) => ({ ...n.stat }));
    v.setPlayers(players);
    const flat = (m: Map<number, number>) => [...m].flat();
    v.setCities(flat(this.cities), [], [...this.air].flatMap(([i, s]) => [i, s.owner, s.lvl]));
    v.setFlights(this.flights, this.now());
    v.setNaval(flat(this.ports), flat(this.forts), [...this.ships.values()], this.boats);
    v.setRails(this.rails, this.trains);
    v.setAttacks(this.nations.flatMap((n) => n.stat.alive && n.front && this.t - n.front.at < 1500
      ? [n.stat.id, Math.round(n.stat.troops * 0.25), n.front.x, n.front.y] : []));
    v.addIncomes(this.incomes);
    v.addBlasts(this.events);
    this.incomes = []; this.events = [];
  }
}

/**
 * Kamera haritayı ekranı dolduracak kadar büyütür ve birkaç saniyede bir başka bir ülkenin üzerine yavaşça kayar
 * (dar/dikey ekranlarda da sürekli okyanus değil, savaşan ülkeler görünsün diye).
 */
class Camera {
  private x = -1;
  private y = -1;
  private target = { x: 0, y: 0 };
  private nextAt = 0;
  constructor(private demo: Demo, private canvas: HTMLCanvasElement) {}

  place(now: number) {
    const view = this.demo.view, cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    const s = Math.max(cw / view.w, ch / view.h) * 1.15;
    if (now >= this.nextAt) {
      this.nextAt = now + 9000;
      const alive = this.demo.players.filter((p) => p.alive && p.tiles > 0);
      const c = alive.length ? view.centroidOf(pick(alive).id) : null;
      this.target = c ?? { x: view.w / 2, y: view.h / 2 };
      if (this.x < 0 || reduceMotion) ({ x: this.x, y: this.y } = this.target);
    }
    this.x += (this.target.x - this.x) * 0.012;
    this.y += (this.target.y - this.y) * 0.012;
    view.scale = s;
    // Harita dışı görünmesin diye kenarlara sınırlanır.
    view.ox = Math.min(0, Math.max(cw - view.w * s, cw / 2 - this.x * s));
    view.oy = Math.min(0, Math.max(ch - view.h * s, ch / 2 - this.y * s));
  }
}

function startDemo(terrain: Uint8Array, w: number, h: number) {
  const canvas = $<HTMLCanvasElement>("demo");
  const demo = new Demo(canvas, terrain, w, h);
  const show = () => requestAnimationFrame(() => canvas.classList.add("on"));

  // Hareket azaltma: simülasyon ileri sarılır ve tek kare çizilir (pencere boyutu değişince yeniden).
  if (reduceMotion) {
    for (let k = 0; k < 350; k++) demo.tick();
    const cam = new Camera(demo, canvas);
    const draw = () => { cam.place(0); demo.view.render(); };
    draw();
    addEventListener("resize", draw);
    return show();
  }

  const cam = new Camera(demo, canvas);
  let visible = true;
  new IntersectionObserver((e) => (visible = e[0].isIntersecting)).observe(canvas);
  let last = performance.now(), acc = 0, fading = false;
  const frame = (now: number) => {
    requestAnimationFrame(frame);
    const dt = Math.min(250, now - last); // sekme arka plandayken birikme olmasın
    last = now;
    if (!visible) return;
    acc += dt;
    while (acc >= TICK) { demo.tick(); acc -= TICK; }
    if (demo.roundOver && !fading) {
      fading = true;
      canvas.classList.remove("on");
      setTimeout(() => { demo.start(); fading = false; show(); }, 1300);
    }
    cam.place(now);
    demo.view.render();
  };
  requestAnimationFrame(frame);
  show();
}
