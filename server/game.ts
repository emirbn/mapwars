// Sunucu otoriter maç simülasyonu: başlangıç fazı, asker artışı, saldırılar, botlar, kazanma.
import {
  AIR_INTERCEPT, AIR_RELOAD_MS, AIR_SITE_CHANCE, AbilityId, airRadius, MIN_FLIGHT_MS, FLIGHT_SPEED, Flight, airUpgradeCost, MATCH_LIMIT_MS, MatchResult, NO_OWNER, PlayerStat, SPAWN_PHASE_MS, ServerMsg,
  StrikeEvent, TERRAIN_COST, TICK_MS, TURRET_FIRE_MS, Terrain, WALL_BONUS, WALL_BREAK, WALL_SHIELD, WALL_SLOW, WIN_LAND_RATIO,
  ALLY_REQUEST_MS, AllyAction, FRONT_GAP, MAX_FRONTS, BOAT_SPEED, BOT_LEVELS, Boat, BotDifficulty, BotLevel, MAX_ALLIES, FORT_COST, FORT_SLOW, RAIL_MAX, SEA_HOP, SHIP_DAMAGE, Ship,
  TRAIN_EVERY_MS, TRAIN_SPEED, Train, abilityCost, trainGold, abilityDef, isLocked,
} from "../shared/protocol.js";
import { getMap } from "./mapgen.js";
import { computeHops } from "./worldmap.js";

const COLORS = [
  "#e74c3c", "#3498db", "#2ecc71", "#f1c40f", "#9b59b6", "#e67e22", "#1abc9c", "#ff6fb5",
  "#7f8c8d", "#c0392b", "#16a085", "#8e44ad", "#d35400", "#27ae60", "#2980b9", "#f39c12",
  "#6c5ce7", "#00cec9", "#fd79a8", "#a29bfe", "#55efc4", "#fab1a0", "#74b9ff", "#ffeaa7",
];
const BOT_NAMES = [
  "Kral Bot", "Sultan.exe", "Paşa_42", "Komutan Kedi", "General Simit", "Baron Çay",
  "Kaptan Lahmacun", "Mareşal Pide", "Bey Börek", "Hanım Ayran", "Ağa Kebap", "Vezir Baklava",
];
const START_TROOPS = 1000;
const SPAWN_RADIUS = 4;
/** Şehirler arası en az mesafe (kare). */
const CITY_SPACING = 4;

export interface Participant {
  name: string;
  isBot: boolean;
  send?: (msg: ServerMsg) => void;
  /** Dükkandan açılmış yetenekler (botlar hepsini kullanabilir). */
  unlocks?: string[];
}

interface Player extends PlayerStat {
  send?: (msg: ServerMsg) => void;
  spawned: boolean;
  peakTiles: number;
  peakTroops: number;
  goldEarned: number;
  nextBotThink: number;
  unlocks: string[];
}

interface Attack {
  attacker: number;
  target: number; // NO_OWNER = tarafsız topraklar
  troops: number;
  cx: number;
  cy: number;
  /** Cephe: son tick'te alınan karelerin ortası (ekranda asker sayısı burada yazar). */
  fx: number;
  fy: number;
  /** Ortak sınır boyunca birbirinden uzak en fazla MAX_FRONTS cephe noktası; saniyede bir yenilenir. */
  fronts: { x: number; y: number }[];
  frontsAt: number;
}

type BoatState = Boat & { path: number[]; pos: number; target: number; land: number; cx: number; cy: number };
type ShipState = Ship & { port: number; gx: number; gy: number };
type TrainState = Train & { dest: number; gold: number };

export class Match {
  readonly map;
  readonly terrain: Uint8Array;
  readonly owner: Uint16Array;
  readonly landTiles: number;
  private players: Player[] = []; // index = id - 1
  private attacks: Attack[] = [];
  private changes: number[] = [];
  private startedAt = Date.now();
  private spawnEndsAt = this.startedAt + SPAWN_PHASE_MS;
  private timer?: NodeJS.Timeout;
  private stamp: Uint32Array;
  private stampId = 0;
  ended = false;

  private terrainChanges: number[] = [];
  private events: StrikeEvent[] = [];
  /** kare indeksi -> sahip */
  private cities = new Map<number, number>();
  /** Kıyı karesi -> dar boğazın karşısındaki kara kareleri (deniz geçişi). */
  private hops: Map<number, number[]>;
  /** Botların zorluk ayarları. */
  private bot: BotLevel;
  /** İttifaklar "küçükId-büyükId" anahtarıyla; öneriler "kimden>kime" -> son geçerlilik zamanı. */
  private alliances = new Set<string>();
  private allyRequests = new Map<string, number>();
  /** kare indeksi -> sahip: limanlar ve savunma kuleleri */
  private ports = new Map<number, number>();
  private forts = new Map<number, number>();
  /** Her kare için onu koruyan savunma kulesinin sahibi (0 = yok); her tick yeniden hesaplanır. */
  private fortCover: Uint16Array;
  private ships: ShipState[] = [];
  private boats: BoatState[] = [];
  /** Demiryolu: düğüm (şehir/liman karesi) -> komşu düğümler; saniyede bir yeniden kurulur. */
  private railAdj = new Map<number, number[]>();
  private rails: number[] = [];
  private nextRailAt = 0;
  private trains: TrainState[] = [];
  private portTrainAt = new Map<number, number>();
  private incomes: number[] = [];
  private nextObjId = 1;
  /** kare indeksi -> hava savunması bataryası */
  private airSites = new Map<number, { owner: number; lvl: number; readyAt: number }>();
  /** Havadaki füzeler; `tried`: bu füzeyi düşürmeyi zaten denemiş bataryalar. */
  private flights: (Flight & { tried: Set<number> })[] = [];
  private nextFlightId = 1;
  /** kare indeksi -> topçu kulesi */
  private turrets = new Map<number, { owner: number; nextFire: number }>();
  /** Elenen oyuncular, elenme sırasıyla. */
  private outOrder: number[] = [];
  /** Ödülü maç bitmeden (elendiğinde) verilmiş oyuncular. */
  readonly settled = new Set<number>();

  constructor(
    mapId: string,
    participants: Participant[],
    private onEnd: (m: Match) => void,
    private onOut: (m: Match, pid: number) => void = () => {},
    difficulty: BotDifficulty = "normal",
  ) {
    this.bot = BOT_LEVELS[difficulty] ?? BOT_LEVELS.normal;
    const { def, terrain } = getMap(mapId);
    this.map = { id: def.id, name: def.name, tag: def.tag, width: def.width, height: def.height };
    // Önbellekteki harita paylaşılıyor; çayırlık araziyi değiştirdiği için kopyalanır.
    this.terrain = terrain.slice();
    this.hops = computeHops(this.terrain, def.width, def.height, SEA_HOP);
    this.fortCover = new Uint16Array(terrain.length);
    this.owner = new Uint16Array(terrain.length);
    this.stamp = new Uint32Array(terrain.length);
    this.landTiles = terrain.reduce((n, t) => n + (t !== Terrain.Water ? 1 : 0), 0);
    let botIdx = Math.floor(Math.random() * BOT_NAMES.length);
    participants.forEach((p, i) => {
      this.players.push({
        id: i + 1,
        name: p.isBot ? BOT_NAMES[botIdx++ % BOT_NAMES.length] : p.name,
        color: COLORS[i % COLORS.length],
        isBot: p.isBot,
        send: p.send,
        troops: START_TROOPS,
        maxTroops: 5000,
        troopRate: 10,
        gold: 0,
        tiles: 0,
        alive: true,
        kills: 0,
        wallLvl: 0,
        airSites: 0,
        ports: 0,
        forts: 0,
        cities: 0,
        turrets: 0,
        boosts: 0,
        unlocks: p.unlocks ?? [],
        spawned: false,
        peakTiles: 0,
        peakTroops: START_TROOPS,
        goldEarned: 0,
        nextBotThink: 0,
      });
    });
  }

  start() {
    // Botlar hemen rastgele yere yerleşir.
    for (const p of this.players) if (p.isBot) this.randomSpawn(p);
    const terrain = Buffer.from(this.terrain).toString("base64");
    for (const p of this.players) {
      p.send?.({
        t: "matchStart",
        youId: p.id,
        map: this.map,
        terrain,
        players: this.stats(),
        spawnEndsAt: this.spawnEndsAt,
        serverNow: Date.now(),
        unlocks: p.unlocks as AbilityId[],
      });
    }
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  get phase(): "spawn" | "battle" {
    return Date.now() < this.spawnEndsAt ? "spawn" : "battle";
  }

  // ---------- Oyuncu girdileri ----------

  spawn(pid: number, x: number, y: number) {
    const p = this.players[pid - 1];
    if (!p || this.phase !== "spawn") return;
    const i = this.idx(x, y);
    if (i < 0 || this.terrain[i] === Terrain.Water || (this.owner[i] !== NO_OWNER && this.owner[i] !== pid)) return;
    this.clearPlayer(p);
    this.claimCircle(p, x, y);
  }

  attack(pid: number, x: number, y: number, ratio: number) {
    const p = this.players[pid - 1];
    if (!p || !p.alive || this.phase !== "battle" || p.tiles === 0) return;
    const i = this.idx(x, y);
    if (i < 0 || this.terrain[i] === Terrain.Water) return;
    const target = this.owner[i];
    if (target === pid) return;
    if (this.allied(pid, target)) return void p.send?.({ t: "error", message: "Müttefikine saldıramazsın 🤝" });
    // Sayı olmayan oran NaN'a dönüşür; NaN askerle saldırı hiç asker harcamadan kare alır (sonsuz ordu).
    if (!Number.isFinite(ratio)) return;
    const r = Math.min(1, Math.max(0.01, ratio));
    const troops = Math.floor(p.troops * r);
    if (troops < 1) return;
    // Hedef bölgeye karadan (veya dar boğazdan) ulaşılamıyorsa limandan gemiyle gidilir.
    const reach = this.landReach(pid, i);
    if (reach !== true) {
      if (!this.launchBoat(p, reach, x, y, troops))
        p.send?.({ t: "error", message: p.ports ? "Gemiyle oraya bir yol bulunamadı." : "Oraya karadan ulaşamazsın — önce kıyıya bir liman kur ⚓" });
      return;
    }
    if (!this.addAttack(pid, target, troops, x, y))
      return void p.send?.({ t: "error", message: `Aynı anda en fazla ${MAX_FRONTS} hedefe saldırabilirsin` });
    p.troops -= troops;
  }

  /** Aynı hedefe süren saldırıya eklenir; yeni hedefse ve MAX_FRONTS hedefe zaten saldırılıyorsa false. */
  private addAttack(pid: number, target: number, troops: number, x: number, y: number): boolean {
    const existing = this.attacks.find((a) => a.attacker === pid && a.target === target);
    if (existing) {
      existing.troops += troops;
      existing.cx = x;
      existing.cy = y;
      existing.frontsAt = 0; // cepheler yeni tıklanan noktaya göre yeniden seçilsin
      return true;
    }
    if (this.attacks.filter((a) => a.attacker === pid).length >= MAX_FRONTS) return false;
    this.attacks.push({ attacker: pid, target, troops, cx: x, cy: y, fx: x, fy: y, fronts: [], frontsAt: 0 });
    return true;
  }

  /**
   * Tıklanan karenin bölgesi (aynı sahipli bitişik kareler) oyuncunun toprağına karadan/boğazdan değiyor mu?
   * Değiyorsa true, değmiyorsa bölgenin kareleri (gemiyle çıkarma için).
   */
  private landReach(pid: number, start: number): true | number[] {
    const w = this.map.width;
    const target = this.owner[start];
    const s = ++this.stampId;
    const comp = [start];
    this.stamp[start] = s;
    for (let k = 0; k < comp.length; k++) {
      const c = comp[k];
      const cx = c % w;
      const near = [cx > 0 ? c - 1 : -1, cx < w - 1 ? c + 1 : -1, c - w, c + w, ...(this.hops.get(c) ?? [])];
      for (const n of near) {
        if (n < 0 || n >= this.owner.length || this.terrain[n] === Terrain.Water) continue;
        if (this.owner[n] === pid) return true;
        if (this.owner[n] !== target || this.stamp[n] === s) continue;
        this.stamp[n] = s;
        comp.push(n);
      }
    }
    return comp;
  }

  /** Limanlardan suda en kısa yolu bulur, hedef bölgenin tıklanan noktaya en yakın kıyısına gemi yollar. */
  private launchBoat(p: Player, comp: number[], cx: number, cy: number, troops: number): boolean {
    const w = this.map.width, n = this.terrain.length;
    const prev = new Int32Array(n).fill(-2);
    const queue: number[] = [];
    for (const [pi, o] of this.ports) {
      if (o !== p.id) continue;
      for (const nb of this.neighbors4(pi)) {
        if (this.terrain[nb] === Terrain.Water && prev[nb] === -2) { prev[nb] = -1; queue.push(nb); }
      }
    }
    if (!queue.length) return false;
    for (let k = 0; k < queue.length; k++) {
      for (const nb of this.neighbors4(queue[k])) {
        if (this.terrain[nb] === Terrain.Water && prev[nb] === -2) { prev[nb] = queue[k]; queue.push(nb); }
      }
    }
    let best = -1, bestWater = -1, bestD = Infinity;
    for (const t of comp) {
      for (const nb of this.neighbors4(t)) {
        if (this.terrain[nb] !== Terrain.Water || prev[nb] === -2) continue;
        const d = Math.hypot((t % w) - cx, ((t / w) | 0) - cy);
        if (d < bestD) { bestD = d; best = t; bestWater = nb; }
      }
    }
    if (best < 0) return false;
    const path: number[] = [];
    for (let c = bestWater; c !== -1; c = prev[c]) path.push(c);
    path.reverse();
    path.push(best);
    p.troops -= troops;
    this.boats.push({
      id: this.nextObjId++, owner: p.id, x: path[0] % w, y: (path[0] / w) | 0, tx: best % w, ty: (best / w) | 0,
      troops, path, pos: 0, target: this.owner[best], land: best, cx, cy,
    });
    return true;
  }

  private neighbors4(i: number): number[] {
    const w = this.map.width, x = i % w, out: number[] = [];
    if (x > 0) out.push(i - 1);
    if (x < w - 1) out.push(i + 1);
    if (i >= w) out.push(i - w);
    if (i + w < this.terrain.length) out.push(i + w);
    return out;
  }

  private isCoast(i: number) {
    return this.neighbors4(i).some((n) => this.terrain[n] === Terrain.Water);
  }

  /** Gemiler ilerler; düşman limanının devriye alanında hasar alır; kıyıya varınca çıkarma yapar. */
  private runBoats(dt: number) {
    const w = this.map.width;
    const zone = abilityDef("port").radius!;
    this.boats = this.boats.filter((b) => {
      for (const s of this.ships) {
        if (s.owner !== b.owner && !this.allied(s.owner, b.owner) && Math.hypot(b.x - s.px, b.y - s.py) <= zone)
          b.troops -= b.troops * SHIP_DAMAGE + 2;
      }
      if (b.troops < 1) {
        this.events.push({ weapon: "artillery", x: Math.round(b.x), y: Math.round(b.y), radius: 1, by: b.owner, target: 0, intercepted: true });
        return false;
      }
      b.pos = Math.min(b.path.length - 1, b.pos + BOAT_SPEED * dt);
      const k = Math.floor(b.pos), f = b.pos - k;
      const a = b.path[k], c = b.path[Math.min(k + 1, b.path.length - 1)];
      b.x = (a % w) + ((c % w) - (a % w)) * f;
      b.y = ((a / w) | 0) + (((c / w) | 0) - ((a / w) | 0)) * f;
      if (b.pos < b.path.length - 1) return true;
      const att = this.players[b.owner - 1];
      if (!att.alive) return false;
      const o = this.owner[b.land];
      if (o === b.owner || this.allied(o, b.owner)) { att.troops += b.troops; return false; }
      const def = o === NO_OWNER ? undefined : this.players[o - 1];
      const mult = TERRAIN_COST[this.terrain[b.land] as Terrain];
      const cost = def ? (2 + (def.troops / Math.max(1, def.tiles)) * 0.8) * mult * (1 + WALL_BONUS * def.wallLvl) : 2 * mult;
      if (b.troops < cost) return false; // çıkarma püskürtüldü
      this.setOwner(b.land, b.owner);
      // Çıkarmadan sonra kalan askerler hedef bölgeye saldırmaya devam eder.
      if (!this.addAttack(b.owner, b.target, b.troops - cost, b.cx, b.cy)) att.troops += b.troops - cost;
      return false;
    });
  }

  /** Her limanın savaş gemisi limanın etrafındaki sularda dolaşır; liman yıkılırsa gemi de batar. */
  private runShips(dt: number) {
    const w = this.map.width;
    const zone = abilityDef("port").radius!;
    for (const [pi, o] of this.ports) {
      if (!this.ships.some((s) => s.port === pi)) {
        const water = this.neighbors4(pi).find((n) => this.terrain[n] === Terrain.Water);
        if (water !== undefined) {
          const x = water % w, y = (water / w) | 0;
          this.ships.push({ id: this.nextObjId++, owner: o, x, y, px: pi % w, py: (pi / w) | 0, port: pi, gx: x, gy: y });
        }
      }
    }
    this.ships = this.ships.filter((s) => {
      const o = this.ports.get(s.port);
      if (o === undefined) return false;
      s.owner = o;
      const d = Math.hypot(s.gx - s.x, s.gy - s.y);
      if (d < 0.5) {
        for (let t = 0; t < 15; t++) {
          const x = Math.round(s.px + (Math.random() * 2 - 1) * zone * 0.8), y = Math.round(s.py + (Math.random() * 2 - 1) * zone * 0.8);
          const i = this.idx(x, y);
          if (i >= 0 && this.terrain[i] === Terrain.Water && Math.hypot(x - s.px, y - s.py) <= zone * 0.8) { s.gx = x; s.gy = y; break; }
        }
      } else {
        const step = Math.min(d, 3 * dt);
        s.x += ((s.gx - s.x) / d) * step;
        s.y += ((s.gy - s.y) / d) * step;
      }
      return true;
    });
  }

  /** Savunma kulelerinin koruduğu kareler (kulenin sahibine ait olanlar için geçerli). */
  private updateFortCover() {
    this.fortCover.fill(0);
    const w = this.map.width, r = abilityDef("fort").radius!;
    for (const [fi, o] of this.forts) {
      const fx = fi % w, fy = (fi / w) | 0;
      for (let dy = -r; dy <= r; dy++)
        for (let dx = -r; dx <= r; dx++) {
          if (dx * dx + dy * dy > r * r) continue;
          const i = this.idx(fx + dx, fy + dy);
          if (i >= 0) this.fortCover[i] = o;
        }
    }
  }

  /**
   * Demiryolu: her oyuncunun şehir ve limanları, RAIL_MAX'tan yakın olanlar arasında en kısa bağlantılarla
   * (Prim) ağ olur. Her liman TRAIN_EVERY_MS'de bir, ağındaki rastgele bir şehre kredi taşıyan tren yollar.
   */
  private runRails(now: number) {
    const w = this.map.width;
    if (now >= this.nextRailAt) {
      this.nextRailAt = now + 1000;
      this.railAdj.clear();
      this.rails = [];
      const byOwner = new Map<number, number[]>();
      for (const [i, o] of [...this.cities, ...this.ports]) {
        if (!byOwner.has(o)) byOwner.set(o, []);
        byOwner.get(o)!.push(i);
      }
      for (const [o, nodes] of byOwner) {
        const inTree = new Set<number>();
        for (const start of nodes) {
          if (inTree.has(start)) continue;
          inTree.add(start);
          for (;;) {
            let best: [number, number] | undefined, bestD = RAIL_MAX;
            for (const a of inTree) for (const b of nodes) {
              if (inTree.has(b)) continue;
              const d = Math.hypot((a % w) - (b % w), ((a / w) | 0) - ((b / w) | 0));
              if (d <= bestD) { bestD = d; best = [a, b]; }
            }
            if (!best) break;
            const [a, b] = best;
            inTree.add(b);
            for (const [u, v] of [[a, b], [b, a]]) {
              if (!this.railAdj.has(u)) this.railAdj.set(u, []);
              this.railAdj.get(u)!.push(v);
            }
            this.rails.push(a % w, (a / w) | 0, b % w, (b / w) | 0, o);
          }
        }
      }
    }
    for (const [pi, o] of this.ports) {
      const at = this.portTrainAt.get(pi) ?? now + TRAIN_EVERY_MS;
      this.portTrainAt.set(pi, at);
      if (now < at) continue;
      this.portTrainAt.set(pi, now + TRAIN_EVERY_MS);
      // Limanın ağındaki şehirler (BFS, ebeveynlerle yol çıkarılır).
      const parent = new Map<number, number>([[pi, -1]]);
      const q = [pi];
      for (let k = 0; k < q.length; k++) for (const v of this.railAdj.get(q[k]) ?? []) if (!parent.has(v)) { parent.set(v, q[k]); q.push(v); }
      const cities = q.filter((v) => this.cities.get(v) === o);
      if (!cities.length) continue;
      const dest = cities[Math.floor(Math.random() * cities.length)];
      const nodes: number[] = [];
      for (let v = dest; v !== -1; v = parent.get(v)!) nodes.push(v);
      nodes.reverse();
      // Raylar L şeklinde: önce yatay, sonra dikey.
      const pts: number[] = [nodes[0] % w, (nodes[0] / w) | 0];
      let len = 0;
      for (let k = 1; k < nodes.length; k++) {
        const ax = nodes[k - 1] % w, ay = (nodes[k - 1] / w) | 0, bx = nodes[k] % w, by = (nodes[k] / w) | 0;
        pts.push(bx, ay, bx, by);
        len += Math.abs(bx - ax) + Math.abs(by - ay);
      }
      this.trains.push({
        id: this.nextObjId++, owner: o, pts, t0: now, t1: now + Math.max(500, (len / TRAIN_SPEED) * 1000),
        dest, gold: trainGold(cities.length),
      });
    }
    this.trains = this.trains.filter((t) => {
      if (now < t.t1) return true;
      const p = this.players[t.owner - 1];
      if (this.cities.get(t.dest) === t.owner && p.alive) {
        p.gold += t.gold;
        p.goldEarned += t.gold;
        this.incomes.push(t.dest % w, (t.dest / w) | 0, t.gold, t.owner);
      }
      return false;
    });
  }

  /** Yetenek kullanımı: şehir kur, duvar/hava savunması yükselt veya saldırı silahı at. */
  ability(pid: number, id: AbilityId, x = 0, y = 0): boolean {
    const p = this.players[pid - 1];
    const a = abilityDef(id);
    if (!p || !a || !p.alive || this.phase !== "battle") return false;
    if (!p.isBot && isLocked(id, p.unlocks)) return false;
    if (id === "air") return this.buildAir(p, this.idx(x, y));
    const cost = abilityCost(id, p);
    if (p.gold < cost) return false;
    if (a.kind === "upgrade") {
      p.wallLvl++;
    } else if (a.kind === "boost") {
      // Takviye kapasiteyi %25'e kadar aşabilir; aşınca doğal artış durur.
      p.troops = Math.min(p.maxTroops * 1.25, p.troops + p.maxTroops * 0.35);
      p.boosts++;
    } else if (a.kind === "build") {
      const i = this.idx(x, y);
      if (i < 0 || this.owner[i] !== pid || this.cityNear(i, CITY_SPACING)) return false;
      if (id === "port" && !this.isCoast(i)) return false;
      if (id === "artillery") this.turrets.set(i, { owner: pid, nextFire: Date.now() + TURRET_FIRE_MS });
      else if (id === "port") this.ports.set(i, pid);
      else if (id === "fort") this.forts.set(i, pid);
      else this.cities.set(i, pid);
    } else {
      const from = this.nearestOwned(pid, x, y, a.range!);
      if (this.idx(x, y) < 0 || from < 0 || this.allied(pid, this.owner[this.idx(x, y)])) return false;
      this.launch(p, id, from, Math.floor(x), Math.floor(y));
    }
    p.gold -= cost;
    return true;
  }

  /** Hava savunması: kendi karesine yeni batarya kurar, var olan kendi bataryasına tıklanırsa yükseltir. */
  private buildAir(p: Player, i: number): boolean {
    if (i < 0 || this.owner[i] !== p.id) return false;
    const site = this.airSites.get(i);
    if (site) {
      const cost = airUpgradeCost(site.lvl);
      if (p.gold < cost) return false;
      site.lvl++;
      p.gold -= cost;
      return true;
    }
    const cost = abilityCost("air", p);
    if (p.gold < cost || this.cityNear(i, CITY_SPACING)) return false;
    this.airSites.set(i, { owner: p.id, lvl: 1, readyAt: 0 });
    p.airSites++;
    p.gold -= cost;
    return true;
  }

  /** Füzeyi `from` karesinden hedefe fırlatır; varış süresi mesafe / uçuş hızı. */
  private launch(p: Player, id: AbilityId, from: number, tx: number, ty: number) {
    const w = this.map.width;
    const fx = from % w, fy = (from / w) | 0;
    const now = Date.now();
    const dur = (Math.hypot(tx - fx, ty - fy) / (FLIGHT_SPEED[id] ?? 20)) * 1000;
    // Topçu mermisi hızlıdır; füzeler yakına atılsa da en az MIN_FLIGHT_MS havada kalır.
    const min = id === "artillery" ? 200 : MIN_FLIGHT_MS;
    this.flights.push({ id: this.nextFlightId++, weapon: id, by: p.id, fx, fy, tx, ty, t0: now, t1: now + Math.max(min, dur), tried: new Set() });
  }

  /**
   * Füzeleri ilerletir. Bir füze düşman bataryasının çemberine girdiğinde o batarya bir kez düşürmeyi dener;
   * düşürülemezse hedefe varınca patlar.
   */
  private runFlights(now: number) {
    const w = this.map.width;
    this.flights = this.flights.filter((f) => {
      const k = Math.min(1, (now - f.t0) / (f.t1 - f.t0));
      const x = f.fx + (f.tx - f.fx) * k, y = f.fy + (f.ty - f.fy) * k;
      const factor = AIR_INTERCEPT[f.weapon] ?? 0;
      if (factor > 0) {
        for (const [i, s] of this.airSites) {
          // Dolmakta olan batarya ateş edemez; füze alanda kalırsa dolunca yine dener.
          if (s.owner === f.by || this.allied(s.owner, f.by) || f.tried.has(i) || now < s.readyAt) continue;
          if (Math.hypot((i % w) - x, ((i / w) | 0) - y) > airRadius(s.lvl)) continue;
          f.tried.add(i);
          s.readyAt = now + AIR_RELOAD_MS[s.lvl];
          const sx = i % w, sy = (i / w) | 0;
          const ev = { weapon: f.weapon, x: Math.round(x), y: Math.round(y), by: f.by, target: s.owner, sx, sy };
          if (Math.random() < AIR_SITE_CHANCE[s.lvl] * factor) {
            this.events.push({ ...ev, radius: 2, intercepted: true });
            return false;
          }
          this.events.push({ ...ev, radius: 0, intercepted: false, miss: true });
        }
      }
      if (now < f.t1) return true;
      this.strike(this.players[f.by - 1], f.weapon, f.tx, f.ty);
      return false;
    });
  }

  private strike(p: Player, id: AbilityId, x: number, y: number) {
    const a = abilityDef(id);
    const r = a.radius!;
    const target = this.owner[this.idx(x, y)];
    const def = target !== NO_OWNER && target !== p.id ? this.players[target - 1] : undefined;
    this.events.push({ weapon: id, x, y, radius: r, by: p.id, target: def?.id ?? 0, intercepted: false });
    const lost = new Map<number, number>();
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const i = this.idx(x + dx, y + dy);
        if (i < 0 || this.terrain[i] === Terrain.Water) continue;
        const o = this.owner[i];
        if (o === p.id || this.allied(p.id, o)) continue; // kendi ve müttefik toprağına zarar vermez
        this.cities.delete(i);
        this.turrets.delete(i);
        this.airSites.delete(i);
        this.ports.delete(i);
        this.forts.delete(i);
        if (o !== NO_OWNER) {
          lost.set(o, (lost.get(o) ?? 0) + 1);
          this.setOwner(i, NO_OWNER);
        }
        if (a.meadow && this.terrain[i] !== Terrain.Meadow) this.setTerrain(i, Terrain.Meadow);
      }
    }
    // Vurulan ülkeler kaybettikleri kare kadar asker de kaybeder (+ şok kaybı).
    for (const [o, n] of lost) {
      const e = this.players[o - 1];
      const density = e.troops / Math.max(1, e.tiles + n);
      e.troops = Math.max(0, e.troops - density * n * 1.5);
    }
    if (def) def.wallLvl = Math.max(0, def.wallLvl - (WALL_BREAK[id] ?? 0));
  }

  /** Topçu kuleleri menzildeki düşman binasına, yoksa rastgele bir düşman karesine ateş eder. */
  private runTurrets(now: number) {
    const w = this.map.width;
    const r = abilityDef("artillery").range!;
    for (const [ti, t] of this.turrets) {
      if (now < t.nextFire) continue;
      t.nextFire = now + TURRET_FIRE_MS;
      const p = this.players[t.owner - 1];
      if (!p.alive) continue;
      const tx = ti % w, ty = (ti / w) | 0;
      let building = -1, enemy = -1, seen = 0;
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (dx * dx + dy * dy > r * r) continue;
          const i = this.idx(tx + dx, ty + dy);
          const o = i < 0 ? NO_OWNER : this.owner[i];
          if (o === NO_OWNER || o === t.owner || this.allied(o, t.owner)) continue;
          if (this.cities.has(i) || this.turrets.has(i)) building = i;
          if (Math.random() * ++seen < 1) enemy = i; // rastgele örnekleme
        }
      }
      const target = building >= 0 ? building : enemy;
      if (target >= 0) this.launch(p, "artillery", ti, target % w, (target / w) | 0);
    }
  }

  /** Hedefe `range` kare içinde oyuncunun bir karesi var mı? */
  private inRange(pid: number, x: number, y: number, range: number) {
    return this.nearestOwned(pid, x, y, range) >= 0;
  }

  /** Hedefe en yakın, `range` içindeki kendi karesi (füzenin fırlatıldığı yer); yoksa -1. */
  private nearestOwned(pid: number, x: number, y: number, range: number) {
    x = Math.floor(x); y = Math.floor(y);
    let best = -1, bestD = Infinity;
    for (let dy = -range; dy <= range; dy++) {
      for (let dx = -range; dx <= range; dx++) {
        const d = dx * dx + dy * dy;
        if (d > range * range || d >= bestD) continue;
        const i = this.idx(x + dx, y + dy);
        if (i >= 0 && this.owner[i] === pid) { best = i; bestD = d; }
      }
    }
    return best;
  }

  private cityNear(i: number, r: number) {
    const w = this.map.width;
    const x = i % w, y = (i / w) | 0;
    for (const c of [...this.cities.keys(), ...this.turrets.keys(), ...this.airSites.keys(), ...this.ports.keys(), ...this.forts.keys()]) {
      if (Math.abs((c % w) - x) <= r && Math.abs(((c / w) | 0) - y) <= r) return true;
    }
    return false;
  }

  // ---------- İttifak ----------

  allied(a: number, b: number) {
    return a !== b && a !== NO_OWNER && b !== NO_OWNER && this.alliances.has(a < b ? `${a}-${b}` : `${b}-${a}`);
  }

  private allyCount(pid: number) {
    let n = 0;
    for (const k of this.alliances) if (k.split("-").map(Number).includes(pid)) n++;
    return n;
  }

  private notice(pid: number, message: string) {
    this.players[pid - 1]?.send?.({ t: "notice", message });
  }

  /** Öneri / kabul / ret / bozma. Botlara öneri gelirse hemen kendi kurallarına göre karar verirler. */
  ally(pid: number, target: number, action: AllyAction) {
    const p = this.players[pid - 1], t = this.players[target - 1];
    if (!p || !t || p === t || !p.alive || !t.alive || this.phase !== "battle") return;
    const key = pid < target ? `${pid}-${target}` : `${target}-${pid}`;
    if (action === "break") {
      if (!this.alliances.delete(key)) return;
      this.notice(target, `${p.name} ittifakı bozdu! ⚔`);
      this.notice(pid, `${t.name} ile ittifak bozuldu`);
      return;
    }
    if (action === "propose") {
      if (this.alliances.has(key)) return;
      if (this.allyCount(pid) >= MAX_ALLIES) return this.notice(pid, `En fazla ${MAX_ALLIES} müttefikin olabilir`);
      // Karşı taraf da bana önermişse bu bir kabul sayılır.
      if ((this.allyRequests.get(`${target}>${pid}`) ?? 0) > Date.now()) return this.formAlliance(target, pid);
      if (t.isBot) {
        if (this.botAccepts(t, p)) this.formAlliance(pid, target);
        else this.notice(pid, `${t.name} ittifak teklifini reddetti`);
        return;
      }
      this.allyRequests.set(`${pid}>${target}`, Date.now() + ALLY_REQUEST_MS);
      t.send?.({ t: "allyRequest", from: pid, name: p.name });
      this.notice(pid, `${t.name} oyuncusuna ittifak teklif edildi`);
      return;
    }
    // accept / reject: pid, target'ın önerisine yanıt veriyor.
    const req = `${target}>${pid}`;
    const valid = (this.allyRequests.get(req) ?? 0) > Date.now();
    this.allyRequests.delete(req);
    if (!valid) return this.notice(pid, "Teklifin süresi dolmuş");
    if (action === "accept") this.formAlliance(target, pid);
    else this.notice(target, `${p.name} ittifak teklifini reddetti`);
  }

  private formAlliance(a: number, b: number) {
    if (this.allyCount(a) >= MAX_ALLIES || this.allyCount(b) >= MAX_ALLIES) return;
    this.alliances.add(a < b ? `${a}-${b}` : `${b}-${a}`);
    // Aralarındaki süren saldırılar biter, askerler geri döner.
    this.attacks = this.attacks.filter((x) => {
      const between = (x.attacker === a && x.target === b) || (x.attacker === b && x.target === a);
      if (between) this.players[x.attacker - 1].troops += x.troops;
      return !between;
    });
    const [pa, pb] = [this.players[a - 1], this.players[b - 1]];
    this.notice(a, `${pb.name} ile ittifak kuruldu 🤝`);
    this.notice(b, `${pa.name} ile ittifak kuruldu 🤝`);
  }

  /**
   * Bot kararı: kendisine saldıran ya da saldırdığı biriyle zor anlaşır; güçlü bir oyuncuya daha kolay
   * "evet" der. Çok Zor botlar insanlarla nadiren anlaşır.
   */
  private botAccepts(bot: Player, from: Player) {
    if (this.allyCount(bot.id) >= Math.min(MAX_ALLIES, 2)) return false;
    let chance = 0.45;
    if (from.tiles > bot.tiles * 1.5) chance += 0.3;
    if (from.tiles < bot.tiles * 0.4) chance -= 0.25;
    const fighting = this.attacks.some((x) => (x.attacker === bot.id && x.target === from.id) || (x.attacker === from.id && x.target === bot.id));
    if (fighting) chance -= 0.3;
    if (this.bot.huntsHumans && !from.isBot) chance -= 0.3;
    return Math.random() < Math.max(0.05, chance);
  }

  /** Botlar ara sıra ittifak önerir; sadece müttefikleri kaldıysa en zayıfıyla ittifakı bozar (ihanet). */
  private botDiplomacy(p: Player) {
    const alive = this.players.filter((q) => q.alive && q !== p);
    if (alive.length && alive.every((q) => this.allied(p.id, q.id))) {
      const victim = [...alive].sort((a, b) => a.tiles - b.tiles)[0];
      return this.ally(p.id, victim.id, "break");
    }
    if (Math.random() < 0.03 && this.allyCount(p.id) < 2) {
      const cand = alive.filter((q) => !this.allied(p.id, q.id) && q.tiles > p.tiles * 0.5 && q.tiles < p.tiles * 2.5);
      const q = cand[Math.floor(Math.random() * cand.length)];
      if (q && !((this.allyRequests.get(`${p.id}>${q.id}`) ?? 0) > Date.now())) this.ally(p.id, q.id, "propose");
    }
  }

  /** Oyuncu çıkarsa ülkesini bir bot yönetmeye devam eder; elendiyse sadece izlemeyi bırakır. */
  leave(pid: number) {
    const p = this.players[pid - 1];
    if (!p) return;
    p.send = undefined;
    if (p.alive) {
      p.isBot = true;
      p.name += " (bot)";
    }
    if (this.players.every((q) => !q.send)) this.finish();
  }

  // ---------- Simülasyon ----------

  /** Bir adımda hata olursa sunucu çökmesin: hata loglanır, maç bir sonraki tick'te devam eder. */
  private tick() {
    try {
      this.step();
    } catch (e) {
      this.tickErrors++;
      console.error(`Maç adımı hatası (${this.map.id}, ${this.tickErrors}. kez):`, e);
      // Sürekli hata veren maç sonsuza kadar log basmasın.
      if (this.tickErrors >= 50) this.finish();
    }
  }
  private tickErrors = 0;

  /** Tick sayacı (cephelerin saniyede bir yenilenmesi için). */
  private tickNo = 0;

  private step() {
    this.tickNo++;
    const now = Date.now();
    const battle = now >= this.spawnEndsAt;
    if (battle) {
      for (const p of this.players) if (!p.spawned) this.randomSpawn(p);
      this.grow();
      this.updateFortCover();
      this.runAttacks();
      this.runTurrets(now);
      this.runFlights(now);
      this.runShips(TICK_MS / 1000);
      this.runBoats(TICK_MS / 1000);
      this.runRails(now);
      this.runBots(now);
      this.checkEliminations();
    }
    for (const p of this.players) {
      p.peakTiles = Math.max(p.peakTiles, p.tiles);
      p.peakTroops = Math.max(p.peakTroops, p.troops);
    }
    const cities: number[] = [];
    for (const [i, o] of this.cities) cities.push(i, o);
    const turrets: number[] = [];
    for (const [i, t] of this.turrets) turrets.push(i, t.owner);
    const airSites: number[] = [];
    for (const [i, s] of this.airSites) airSites.push(i, s.owner, s.lvl, Math.max(0, s.readyAt - now));
    const msg: ServerMsg = {
      t: "tick",
      changes: this.changes,
      terrainChanges: this.terrainChanges,
      cities,
      turrets,
      airSites,
      flights: this.flights.map(({ tried, ...f }) => f),
      // Her cephe için ayrı etiket: asker sayısı cephelere eşit bölünmüş gösterilir.
      attacks: this.attacks.flatMap((a) => (a.fronts.length ? a.fronts : [{ x: a.fx, y: a.fy }])
        .flatMap((f, _, all) => [a.attacker, Math.round(a.troops / all.length), f.x, f.y])),
      ports: [...this.ports].flat(),
      forts: [...this.forts].flat(),
      ships: this.ships.map(({ id, owner, x, y, px, py }) => ({ id, owner, x: +x.toFixed(2), y: +y.toFixed(2), px, py })),
      boats: this.boats.map(({ id, owner, x, y, tx, ty, troops }) => ({ id, owner, x: +x.toFixed(2), y: +y.toFixed(2), tx, ty, troops: Math.round(troops) })),
      rails: this.rails,
      trains: this.trains.map(({ id, owner, pts, t0, t1 }) => ({ id, owner, pts, t0, t1 })),
      incomes: this.incomes,
      alliances: [...this.alliances].flatMap((k) => k.split("-").map(Number)),
      serverNow: now,
      events: this.events,
      players: this.stats(),
      phase: battle ? "battle" : "spawn",
      elapsedMs: now - this.spawnEndsAt,
    };
    for (const p of this.players) p.send?.(msg);
    this.changes = [];
    this.terrainChanges = [];
    this.events = [];
    this.incomes = [];
    if (battle) this.checkWin(now);
  }

  private grow() {
    const dt = TICK_MS / 1000;
    for (const p of this.players) p.cities = p.turrets = p.airSites = p.ports = p.forts = 0;
    for (const o of this.ports.values()) this.players[o - 1].ports++;
    for (const o of this.forts.values()) this.players[o - 1].forts++;
    for (const s of this.airSites.values()) this.players[s.owner - 1].airSites++;
    for (const o of this.cities.values()) this.players[o - 1].cities++;
    for (const t of this.turrets.values()) this.players[t.owner - 1].turrets++;
    for (const p of this.players) {
      if (!p.alive) continue;
      p.maxTroops = 5000 + p.tiles * 30 + p.cities * 3000;
      p.troopRate = 10 + p.tiles / 4 + p.cities * 12;
      const fill = Math.min(1, p.troops / p.maxTroops);
      // Botların ekonomisi zorluğa göre ölçeklenir (Kolay %80, Çok Zor %125).
      const eco = p.isBot ? this.bot.economy : 1;
      if (p.troops < p.maxTroops) p.troops = Math.min(p.maxTroops, p.troops + p.troopRate * eco * (1 - 0.8 * fill) * dt);
      // Maç kredisi: büyüdükçe daha hızlı dolar.
      const g = (2 + p.tiles / 40 + p.cities * 1.5) * eco * dt;
      p.gold += g;
      p.goldEarned += g;
    }
  }

  private runAttacks() {
    const done = new Set<Attack>();
    for (const a of this.attacks) {
      const att = this.players[a.attacker - 1];
      const def = a.target === NO_OWNER ? undefined : this.players[a.target - 1];
      if (!att.alive || (def && !def.alive)) {
        if (att.alive) att.troops += a.troops;
        done.add(a);
        continue;
      }
      const frontier = this.frontier(a.attacker, a.target);
      if (frontier.length === 0) {
        att.troops += a.troops;
        done.add(a);
        continue;
      }
      const w = this.map.width;
      // Cepheler: tıklanan noktaya en yakın sınır + ortak sınır boyunca birbirinden uzak en fazla 3 nokta daha.
      if (this.tickNo >= a.frontsAt) {
        a.fronts = this.pickFronts(frontier, a.cx, a.cy, w);
        a.frontsAt = this.tickNo + 10;
      }
      // Her kare en yakın cepheye olan uzaklığıyla sıralanır; biraz rastgelelik sınırı doğal gösterir.
      const score = new Map<number, number>();
      for (const i of frontier) {
        const x = i % w, y = (i / w) | 0;
        let d = Infinity;
        for (const f of a.fronts) d = Math.min(d, Math.hypot(x - f.x, y - f.y));
        score.set(i, d + Math.random() * 6);
      }
      frontier.sort((i, j) => score.get(i)! - score.get(j)!);
      // Duvar cephenin ilerleme hızını düşürür: her tick daha az kare alınır. Her ek cephe hızı biraz artırır.
      const slow = def ? 1 + WALL_SLOW * def.wallLvl : 1;
      const cap = 30 + 10 * (a.fronts.length - 1);
      const take = Math.max(1, Math.round(Math.min(frontier.length, Math.max(2, Math.ceil(frontier.length * 0.12)), cap) / slow));
      let sx = 0, sy = 0, taken = 0;
      for (let k = 0; k < take; k++) {
        const i = frontier[k];
        // Savunma kulesi alanı: kareler çoğu tick atlanır (yavaş) ve alınması pahalıdır.
        const fortified = def !== undefined && this.fortCover[i] === def.id;
        if (fortified && Math.random() < FORT_SLOW) continue;
        const mult = TERRAIN_COST[this.terrain[i] as Terrain] * (fortified ? FORT_COST : 1);
        let cost: number;
        if (def) {
          // Savunan, kaybettiği kare kadar askerini de kaybeder; duvar saldırıyı pahalılaştırır.
          const density = def.troops / Math.max(1, def.tiles);
          cost = (2 + density * 0.8) * mult * (1 + WALL_BONUS * def.wallLvl);
          def.troops = Math.max(0, def.troops - density / (1 + WALL_SHIELD * def.wallLvl));
        } else {
          cost = 2 * mult;
        }
        if (a.troops < cost) {
          att.troops += a.troops;
          a.troops = 0;
          done.add(a);
          break;
        }
        a.troops -= cost;
        this.setOwner(i, a.attacker);
        if (this.terrain[i] === Terrain.Meadow) this.setTerrain(i, Terrain.Plains);
        sx += i % w; sy += (i / w) | 0; taken++;
      }
      if (taken) { a.fx = Math.round(sx / taken); a.fy = Math.round(sy / taken); }
    }
    this.attacks = this.attacks.filter((a) => !done.has(a));
  }

  /**
   * Cephe noktaları: ilki tıklanan noktaya en yakın sınır karesi; sonra, var olanlara en uzak sınır karesi
   * FRONT_GAP'ten uzaksa yeni cephe olur (en fazla MAX_FRONTS). Büyük sınırlarda örneklem kullanılır.
   */
  private pickFronts(frontier: number[], cx: number, cy: number, w: number) {
    const sample = frontier.length > 400 ? Array.from({ length: 400 }, () => frontier[Math.floor(Math.random() * frontier.length)]) : frontier;
    const pts = sample.map((i) => ({ x: i % w, y: (i / w) | 0 }));
    let first = pts[0];
    for (const p of pts) if (Math.hypot(p.x - cx, p.y - cy) < Math.hypot(first.x - cx, first.y - cy)) first = p;
    const fronts = [first];
    while (fronts.length < MAX_FRONTS) {
      let best = first, bestD = -1;
      for (const p of pts) {
        const d = Math.min(...fronts.map((f) => Math.hypot(p.x - f.x, p.y - f.y)));
        if (d > bestD) { bestD = d; best = p; }
      }
      if (bestD < FRONT_GAP) break;
      fronts.push(best);
    }
    return fronts;
  }


  /** Saldıranın topraklarına komşu olan hedef kareleri. */
  private frontier(attacker: number, target: number): number[] {
    const { width: w, height: h } = this.map;
    const out: number[] = [];
    const s = ++this.stampId;
    for (let i = 0; i < this.owner.length; i++) {
      if (this.owner[i] !== attacker) continue;
      const x = i % w, y = (i / w) | 0;
      if (x > 0) this.addFrontier(i - 1, target, s, out);
      if (x < w - 1) this.addFrontier(i + 1, target, s, out);
      if (y > 0) this.addFrontier(i - w, target, s, out);
      if (y < h - 1) this.addFrontier(i + w, target, s, out);
      const hop = this.hops.get(i);
      if (hop) for (const n of hop) this.addFrontier(n, target, s, out);
    }
    return out;
  }

  private addFrontier(n: number, target: number, s: number, out: number[]) {
    if (this.stamp[n] === s || this.owner[n] !== target || this.terrain[n] === Terrain.Water) return;
    this.stamp[n] = s;
    out.push(n);
  }

  /** Oyuncunun komşu olduğu sahipler (tarafsız dahil) ve her biri için örnek bir kare. */
  private neighbours(pid: number): Map<number, number> {
    const { width: w, height: h } = this.map;
    const out = new Map<number, number>();
    for (let i = 0; i < this.owner.length; i++) {
      if (this.owner[i] !== pid) continue;
      const x = i % w, y = (i / w) | 0;
      const near = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
      for (const n of [...near, ...(this.hops.get(i) ?? [])]) {
        if (n < 0 || this.terrain[n] === Terrain.Water || this.owner[n] === pid || this.allied(pid, this.owner[n])) continue;
        if (!out.has(this.owner[n]) || Math.random() < 0.02) out.set(this.owner[n], n);
      }
    }
    return out;
  }

  private runBots(now: number) {
    const w = this.map.width;
    for (const p of this.players) {
      if (!p.isBot || !p.alive || now < p.nextBotThink) continue;
      const L = this.bot;
      p.nextBotThink = now + L.thinkMs[0] + Math.random() * (L.thinkMs[1] - L.thinkMs[0]);
      const nb = this.neighbours(p.id);
      this.botDiplomacy(p);
      if (Math.random() < L.abilityChance) this.botAbilities(p, nb);
      if (p.troops < Math.min(600, p.maxTroops * L.reserve)) continue;
      const neutral = nb.get(NO_OWNER);
      // Denizden çıkarma: limanı varsa ara sıra (karada komşusu yoksa her zaman) başka bir kıyıya.
      if (p.ports > 0 && (nb.size === 0 || Math.random() < 0.08)) {
        // Limanlarından birine en yakın, başkasına ait (ya da sahipsiz) kıyı karesine çıkarma.
        const myPorts = [...this.ports].filter(([, o]) => o === p.id).map(([pi]) => pi);
        let best = -1, bestD = Infinity;
        for (let t = 0; t < 80; t++) {
          const i = Math.floor(Math.random() * this.owner.length);
          if (this.terrain[i] === Terrain.Water || this.owner[i] === p.id || this.allied(p.id, this.owner[i]) || !this.isCoast(i)) continue;
          for (const pi of myPorts) {
            const d = Math.hypot((i % w) - (pi % w), ((i / w) | 0) - ((pi / w) | 0));
            if (d < bestD) { bestD = d; best = i; }
          }
        }
        if (best >= 0) this.attack(p.id, best % w, (best / w) | 0, nb.size === 0 ? 0.6 : L.enemyRatio);
        continue;
      }
      if (neutral !== undefined && Math.random() > L.enemyChance) {
        this.attack(p.id, neutral % w, (neutral / w) | 0, L.neutralRatio);
        continue;
      }
      // Hedef: en zayıf komşu; Çok Zor'da komşu bir insan oyuncu varsa o.
      let best: { tile: number; troops: number; human: boolean } | undefined;
      for (const [owner, tile] of nb) {
        if (owner === NO_OWNER) continue;
        const e = this.players[owner - 1];
        const human = L.huntsHumans && !e.isBot;
        if (!best || (human && !best.human) || (human === best.human && e.troops < best.troops))
          best = { tile, troops: e.troops, human };
      }
      // Rakip yeterince zayıfsa ya da depo dolmak üzereyse saldır; yoksa beklemek tıkanmaya yol açar.
      if (best && (p.troops * L.courage > best.troops || p.troops > p.maxTroops * L.stallFill || best.human)) {
        this.attack(p.id, best.tile % w, (best.tile / w) | 0, L.enemyRatio);
      } else if (neutral !== undefined) {
        this.attack(p.id, neutral % w, (neutral / w) | 0, L.neutralRatio * 0.7);
      }
    }
  }

  /** Botlar krediyle şehir kurar, savunma yükseltir ve ara sıra silah atar. */
  private botAbilities(p: Player, nb: Map<number, number>) {
    const w = this.map.width;
    const can = (id: AbilityId, spare = 0) => p.gold >= abilityCost(id, p) + spare;
    const underAttack = this.attacks.some((a) => a.target === p.id);
    if (p.cities < 1 + p.tiles / 150 && can("city")) {
      for (let t = 0; t < 30; t++) {
        const i = Math.floor(Math.random() * this.owner.length);
        if (this.owner[i] === p.id && this.ability(p.id, "city", i % w, (i / w) | 0)) return;
      }
    }
    const L = this.bot;
    // Savunma kulesi: saldırı altındaysa, saldırının cephesine yakın kendi karesine.
    const incoming = this.attacks.find((a) => a.target === p.id);
    if (incoming && p.forts < 1 + p.tiles / 300 && can("fort", 50)) {
      for (let t = 0; t < 20; t++) {
        const x = incoming.fx + Math.round((Math.random() - 0.5) * 12), y = incoming.fy + Math.round((Math.random() - 0.5) * 12);
        const i = this.idx(x, y);
        if (i >= 0 && this.owner[i] === p.id && this.ability(p.id, "fort", x, y)) return;
      }
    }
    // Liman: kıyısı varsa ara sıra; karada genişleyecek yeri kalmadıysa (ada) hemen.
    const landlocked = nb.size === 0;
    if ((landlocked && p.ports === 0 && can("port")) || (p.ports < 1 + p.tiles / 800 && can("port", 100) && Math.random() < 0.25)) {
      for (let t = 0; t < 60; t++) {
        const i = Math.floor(Math.random() * this.owner.length);
        if (this.owner[i] === p.id && this.isCoast(i) && this.ability(p.id, "port", i % w, (i / w) | 0)) return;
      }
    }
    if (underAttack && p.wallLvl < L.maxWall && can("wall")) return void this.ability(p.id, "wall");
    if (underAttack && p.troops < p.maxTroops * 0.3 && can("reinforce")) return void this.ability(p.id, "reinforce");
    // Hava savunması: önce şehirlerin yanına batarya kurar, sonra var olanları yükseltir.
    if (Math.random() < 0.15) {
      if (p.airSites < L.maxAir && can("air", 200)) {
        const spots = [...this.cities].filter(([, o]) => o === p.id).map(([c]) => c);
        for (let t = 0; t < 20; t++) {
          const base = spots.length ? spots[Math.floor(Math.random() * spots.length)] : Math.floor(Math.random() * this.owner.length);
          const x = (base % w) + Math.round((Math.random() - 0.5) * 12), y = ((base / w) | 0) + Math.round((Math.random() - 0.5) * 12);
          const i = this.idx(x, y);
          if (i >= 0 && this.owner[i] === p.id && this.ability(p.id, "air", x, y)) return;
        }
      }
      const weakest = [...this.airSites].filter(([, s]) => s.owner === p.id && s.lvl < L.maxAir).sort((a, b) => a[1].lvl - b[1].lvl)[0];
      if (weakest && p.gold >= airUpgradeCost(weakest[1].lvl) + 300) return void this.ability(p.id, "air", weakest[0] % w, (weakest[0] / w) | 0);
    }
    // Hedef: menzildeki düşman şehri, yoksa komşu düşmanın sınır karesi.
    const enemyTile = [...nb].find(([o]) => o !== NO_OWNER)?.[1];
    if (enemyTile === undefined) return;
    // Cepheye topçu kulesi: düşmana komşu karenin yakınındaki kendi karesine.
    const may = (id: AbilityId) => L.weapons.includes(id);
    if (may("artillery") && p.turrets < 1 + p.tiles / 400 && can("artillery", 100) && Math.random() < 0.3) {
      const ex = enemyTile % w, ey = (enemyTile / w) | 0;
      for (let t = 0; t < 20; t++) {
        const x = ex + Math.round((Math.random() - 0.5) * 10), y = ey + Math.round((Math.random() - 0.5) * 10);
        const i = this.idx(x, y);
        if (i >= 0 && this.owner[i] === p.id && this.ability(p.id, "artillery", x, y)) return;
      }
    }
    const weapon: AbilityId | undefined =
      may("hydrogen") && can("hydrogen", 500) && Math.random() < 0.3 ? "hydrogen"
      : may("mega") && can("mega", 400) && Math.random() < 0.3 ? "mega"
      : may("nuke") && can("nuke", 300) && Math.random() < 0.3 ? "nuke"
      : may("missile") && can("missile", 150) && Math.random() < 0.25 ? "missile" : undefined;
    if (!weapon) return;
    const range = abilityDef(weapon).range!;
    for (const [c, o] of this.cities) {
      if (o !== p.id && !this.allied(p.id, o) && this.inRange(p.id, c % w, (c / w) | 0, range)) {
        this.ability(p.id, weapon, c % w, (c / w) | 0);
        return;
      }
    }
    this.ability(p.id, weapon, enemyTile % w, (enemyTile / w) | 0);
  }

  private checkEliminations() {
    for (const p of this.players) {
      if (p.alive && p.spawned && p.tiles === 0) {
        p.alive = false;
        p.troops = 0;
        this.outOrder.push(p.id);
        // Son karesini alan oyuncu "ulus" ele geçirmiş sayılır.
        const killer = this.lastTakerOf.get(p.id);
        if (killer) this.players[killer - 1].kills++;
        if (p.send) this.onOut(this, p.id);
      }
    }
  }

  private lastTakerOf = new Map<number, number>();

  private setOwner(i: number, pid: number) {
    const prev = this.owner[i];
    if (prev === pid) return;
    if (prev !== NO_OWNER) {
      this.players[prev - 1].tiles--;
      this.lastTakerOf.set(prev, pid);
    }
    if (pid !== NO_OWNER) this.players[pid - 1].tiles++;
    this.owner[i] = pid;
    this.changes.push(i, pid);
    // Şehirler kareyle birlikte el değiştirir; tarafsızlaşan karedeki şehir yıkılır.
    if (this.cities.has(i)) {
      if (pid === NO_OWNER) this.cities.delete(i);
      else this.cities.set(i, pid);
    }
    const turret = this.turrets.get(i);
    if (turret) {
      if (pid === NO_OWNER) this.turrets.delete(i);
      else turret.owner = pid;
    }
    const site = this.airSites.get(i);
    if (site) {
      if (pid === NO_OWNER) this.airSites.delete(i);
      else site.owner = pid;
    }
    for (const m of [this.ports, this.forts]) {
      if (!m.has(i)) continue;
      if (pid === NO_OWNER) m.delete(i);
      else m.set(i, pid);
    }
  }

  private setTerrain(i: number, t: Terrain) {
    this.terrain[i] = t;
    this.terrainChanges.push(i, t);
  }

  private checkWin(now: number) {
    const alive = this.players.filter((p) => p.alive);
    const top = [...alive].sort((a, b) => b.tiles - a.tiles)[0];
    const timeUp = now - this.spawnEndsAt >= MATCH_LIMIT_MS;
    // Hayatta kalan herkes birbiriyle müttefikse savaş biter; en çok toprağı olan kazanır.
    const allAllied = alive.every((a) => alive.every((b) => a === b || this.allied(a.id, b.id)));
    if (alive.length <= 1 || allAllied || (top && top.tiles >= this.landTiles * WIN_LAND_RATIO) || timeUp) {
      this.winnerId = top?.id ?? 0;
      this.finish();
    }
  }

  winnerId = 0;

  private finish() {
    if (this.ended) return;
    this.ended = true;
    clearInterval(this.timer);
    this.onEnd(this);
  }

  /** Maç sonu sonuçları; sunucu bunu kişiye özel olarak gönderir. */
  resultFor(pid: number): MatchResult {
    // Hayatta olanlar (kazanan önce) topraklarına göre, elenenler ters elenme sırasıyla.
    const alive = this.players
      .filter((p) => p.alive)
      .sort((a, b) => (b.id === this.winnerId ? 1 : 0) - (a.id === this.winnerId ? 1 : 0) || b.tiles - a.tiles);
    const out = [...this.outOrder].reverse().map((id) => this.players[id - 1]);
    const ranking = [...alive, ...out].map((p) => ({ id: p.id, name: p.name, landPct: (p.tiles / this.landTiles) * 100 }));
    const p = this.players[pid - 1];
    const place = ranking.findIndex((r) => r.id === pid) + 1;
    const won = pid === this.winnerId;
    const killer = this.lastTakerOf.get(pid);
    // Sadece ilk 3 ödül alır: kazanan büyük ödül, 2. ve 3. küçük bir miktar.
    const reward = won ? 250 + p.goldEarned / 20 : place === 2 ? 80 : place === 3 ? 40 : 0;
    return {
      ended: this.ended,
      winnerId: this.winnerId,
      durationMs: Date.now() - this.spawnEndsAt,
      ranking,
      you: {
        place,
        of: ranking.length,
        peakLandPct: (p.peakTiles / this.landTiles) * 100,
        maxTroops: Math.round(p.peakTroops),
        nationsTaken: p.kills,
        goldEarned: Math.round(reward),
        won,
        killedBy: !p.alive && killer ? this.players[killer - 1].name : undefined,
      },
    };
  }

  humans() {
    return this.players.filter((p) => !p.isBot && p.send);
  }

  // ---------- Yardımcılar ----------

  private idx(x: number, y: number) {
    const { width: w, height: h } = this.map;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return -1; // istemciden gelen geçersiz koordinat
    x = Math.floor(x); y = Math.floor(y);
    return x < 0 || y < 0 || x >= w || y >= h ? -1 : y * w + x;
  }

  private clearPlayer(p: Player) {
    for (let i = 0; i < this.owner.length; i++) if (this.owner[i] === p.id) this.setOwner(i, NO_OWNER);
  }

  private claimCircle(p: Player, cx: number, cy: number) {
    for (let dy = -SPAWN_RADIUS; dy <= SPAWN_RADIUS; dy++) {
      for (let dx = -SPAWN_RADIUS; dx <= SPAWN_RADIUS; dx++) {
        if (dx * dx + dy * dy > SPAWN_RADIUS * SPAWN_RADIUS) continue;
        const i = this.idx(cx + dx, cy + dy);
        if (i >= 0 && this.terrain[i] !== Terrain.Water && this.owner[i] === NO_OWNER) this.setOwner(i, p.id);
      }
    }
    p.spawned = p.tiles > 0;
  }

  private randomSpawn(p: Player) {
    const { width: w } = this.map;
    for (let tries = 0; tries < 2000; tries++) {
      const i = Math.floor(Math.random() * this.terrain.length);
      if (this.terrain[i] === Terrain.Water || this.owner[i] !== NO_OWNER) continue;
      // Diğer oyunculardan biraz uzak dur.
      if (tries < 1500 && this.nearOthers(i, 14)) continue;
      this.claimCircle(p, i % w, (i / w) | 0);
      if (p.spawned) return;
    }
    p.spawned = true; // yer bulunamadıysa elenmiş sayılır
  }

  private nearOthers(i: number, r: number) {
    const w = this.map.width;
    const x = i % w, y = (i / w) | 0;
    for (let dy = -r; dy <= r; dy += 2)
      for (let dx = -r; dx <= r; dx += 2) {
        const j = this.idx(x + dx, y + dy);
        if (j >= 0 && this.owner[j] !== NO_OWNER) return true;
      }
    return false;
  }

  private stats(): PlayerStat[] {
    return this.players.map(({ id, name, color, isBot, troops, maxTroops, troopRate, gold, tiles, alive, kills, wallLvl, airSites, cities, turrets, boosts, ports, forts }) => ({
      id, name, color, isBot, troops: Math.floor(troops), maxTroops, troopRate: Math.round(troopRate),
      gold: Math.floor(gold), tiles, alive, kills, wallLvl, airSites, cities, turrets, boosts, ports, forts,
    }));
  }
}
