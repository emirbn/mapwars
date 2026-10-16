// Piksel ızgara haritasını canvas'a çizer: dokulu arazi, sahiplik, sınırlar, binalar, gemiler, raylar, zoom/pan.
import { AIR_RELOAD_MS, airRadius, Boat, Flight, NO_OWNER, PlayerStat, Ship, StrikeEvent, Terrain, Train, abilityDef } from "../shared/protocol.js";


const PORT_ZONE = abilityDef("port").radius!;
const FORT_RADIUS = abilityDef("fort").radius!;
const FLIGHT_ICON: Record<string, string> = { missile: "🚀", nuke: "☢", mega: "☢", hydrogen: "☢" };
/** Her kare dokulu çizim için TILE×TILE piksel olarak işlenir; yakınlaşınca harita net görünür. */
const TILE = 8;

const TERRAIN_RGB: Record<number, [number, number, number]> = {
  [Terrain.Water]: [70, 124, 180],
  [Terrain.Plains]: [158, 199, 118],
  [Terrain.Hills]: [216, 198, 150],
  [Terrain.Mountains]: [230, 228, 222],
  [Terrain.Meadow]: [96, 214, 88],
};
const WALL_RGB: [number, number, number] = [205, 205, 215];
const BLAST_COLORS: Record<string, string> = {
  artillery: "#ffb347", missile: "#ff6a3d", nuke: "#fff36b", mega: "#ffe14d", hydrogen: "#ffffff",
};

// 8×8 desenler: '#' koyu, '+' açık, '.' taban rengi.
const GLYPHS: Record<number, string[]> = {
  [Terrain.Plains]: [
    "........", "........", ".#..#..#", ".##.##.#", "..#####.", "........", "........", "........",
  ],
  [Terrain.Hills]: [
    "........", "........", "...##...", "..#++#..", ".#++++#.", "........", "........", "........",
  ],
  [Terrain.Mountains]: [
    "........", "...++...", "..+##+..", "..####..", ".######.", "########", "........", "........",
  ],
  [Terrain.Meadow]: [
    "........", ".+...+..", ".+.+.+..", "...+....", "....+..+", "..+.+..+", "..+.....", "........",
  ],
};

export function decodeTerrain(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Lobi kartları için küçük harita resmi. */
export function drawThumb(canvas: HTMLCanvasElement, terrain: Uint8Array, w: number, h: number) {
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < terrain.length; i++) {
    const [r, g, b] = terrain[i] === Terrain.Water ? [14, 26, 52] : TERRAIN_RGB[terrain[i]];
    img.data.set([r, g, b, 255], i * 4);
  }
  ctx.putImageData(img, 0, 0);
}

const hexToRgb = (hex: string): [number, number, number] => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
/** Kareye göre sabit, rastgele görünen sayı (doku çeşitliliği için). */
const hash = (i: number, k = 0) => {
  let x = (i * 374761393 + k * 668265263) | 0;
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
};

/** Kirli bölge: sadece değişen kısmı GPU'ya göndermek için. */
class Layer {
  canvas = document.createElement("canvas");
  ctx: CanvasRenderingContext2D;
  img: ImageData;
  private x0 = Infinity; private y0 = Infinity; private x1 = -1; private y1 = -1;
  constructor(w: number, h: number) {
    this.canvas.width = w * TILE;
    this.canvas.height = h * TILE;
    this.ctx = this.canvas.getContext("2d")!;
    this.img = this.ctx.createImageData(w * TILE, h * TILE);
  }
  mark(x: number, y: number) {
    if (x < this.x0) this.x0 = x;
    if (y < this.y0) this.y0 = y;
    if (x > this.x1) this.x1 = x;
    if (y > this.y1) this.y1 = y;
  }
  flush() {
    if (this.x1 < 0) return;
    this.ctx.putImageData(this.img, 0, 0, this.x0 * TILE, this.y0 * TILE, (this.x1 - this.x0 + 1) * TILE, (this.y1 - this.y0 + 1) * TILE);
    this.x0 = this.y0 = Infinity;
    this.x1 = this.y1 = -1;
  }
}

/** Sunucudan 10 kez/sn gelen konumları ekranda akıcı göstermek için ara değer. */
class Smooth {
  private pos = new Map<number, { px: number; py: number; x: number; y: number; at: number }>();
  update(id: number, x: number, y: number) {
    const now = performance.now();
    const p = this.pos.get(id);
    if (!p) return void this.pos.set(id, { px: x, py: y, x, y, at: now });
    const cur = this.get(id)!;
    this.pos.set(id, { px: cur.x, py: cur.y, x, y, at: now });
  }
  get(id: number) {
    const p = this.pos.get(id);
    if (!p) return undefined;
    const k = Math.min(1, (performance.now() - p.at) / 100);
    return { x: p.px + (p.x - p.px) * k, y: p.py + (p.y - p.py) * k };
  }
  keep(ids: Set<number>) {
    for (const id of this.pos.keys()) if (!ids.has(id)) this.pos.delete(id);
  }
}

export class MapView {
  readonly owner: Uint16Array;
  private terrainLayer: Layer;
  private ownerLayer: Layer;
  private colors = new Map<number, [number, number, number]>();
  players: PlayerStat[] = [];
  /** Oyuncunun müttefikleri: haritada isimlerinin başında 🤝 görünür. */
  allies = new Set<number>();
  youId = 0;
  /** kare indeksi -> sahip */
  cities = new Map<number, number>();
  turrets = new Map<number, number>();
  ports = new Map<number, number>();
  forts = new Map<number, number>();
  /** readyAt: performance.now() zamanında dolumu biter (0 = dolu). */
  airSites = new Map<number, { owner: number; lvl: number; readyAt: number }>();
  private flights: Flight[] = [];
  private ships: Ship[] = [];
  private boats: Boat[] = [];
  private rails: number[] = [];
  private trains: Train[] = [];
  /** [saldıran, asker, x, y, ...] */
  private attacks: number[] = [];
  private incomes: { x: number; y: number; amount: number; owner: number; at: number }[] = [];
  private smooth = new Smooth();
  /** Sunucu saati - yerel saat (füze/tren konumlarını akıcı hesaplamak için). */
  private clockOffset = 0;
  /** Silah seçiliyken: menzil dışını karartır ve imleçte patlama alanını gösterir. */
  aim: { range: number; radius: number; x: number; y: number } | null = null;
  private walls = new Map<number, number>();
  private blasts: (StrikeEvent & { at: number })[] = [];
  private rangeCanvas = document.createElement("canvas");
  private rangeAt = 0;
  private rangeKey = "";

  // Kamera (CSS pikseli): ekran = harita * scale + offset
  scale = 1;
  ox = 0;
  oy = 0;
  private fitted = false;

  constructor(
    private canvas: HTMLCanvasElement,
    readonly terrain: Uint8Array,
    readonly w: number,
    readonly h: number,
  ) {
    this.owner = new Uint16Array(w * h);
    this.terrainLayer = new Layer(w, h);
    this.ownerLayer = new Layer(w, h);
    for (let i = 0; i < terrain.length; i++) {
      this.paintTerrain(i);
      this.paintOwner(i);
    }
    this.bindCamera();
  }

  // ---------- Sunucudan gelen durum ----------

  setPlayers(players: PlayerStat[]) {
    this.players = players;
    const repaint = new Set<number>();
    for (const p of players) {
      if (!this.colors.has(p.id)) this.colors.set(p.id, hexToRgb(p.color));
      if ((this.walls.get(p.id) ?? 0) !== p.wallLvl) {
        this.walls.set(p.id, p.wallLvl);
        repaint.add(p.id);
      }
    }
    // Duvar seviyesi değişen ülkelerin sınırları yeniden boyanır.
    if (repaint.size) for (let i = 0; i < this.owner.length; i++) if (repaint.has(this.owner[i])) this.paintOwner(i);
  }

  applyTerrain(changes: number[]) {
    for (let k = 0; k < changes.length; k += 2) {
      this.terrain[changes[k]] = changes[k + 1];
      this.paintTerrain(changes[k]);
    }
  }

  applyChanges(changes: number[]) {
    const dirty = new Set<number>();
    for (let k = 0; k < changes.length; k += 2) {
      const i = changes[k];
      this.owner[i] = changes[k + 1];
      dirty.add(i);
      // Komşuların sınır durumu da değişebilir.
      const x = i % this.w;
      if (x > 0) dirty.add(i - 1);
      if (x < this.w - 1) dirty.add(i + 1);
      if (i >= this.w) dirty.add(i - this.w);
      if (i + this.w < this.owner.length) dirty.add(i + this.w);
    }
    for (const i of dirty) this.paintOwner(i);
  }

  setFlights(flights: Flight[], serverNow: number) {
    this.flights = flights;
    this.clockOffset = serverNow - Date.now();
  }

  /** airSites: [kare, sahip, seviye, (dolumaKalanMs), ...]; `airStride` 4 ise dolum süresi de gelir. */
  setCities(flat: number[], turrets: number[] = [], airSites: number[] = [], airStride = 3) {
    this.airSites.clear();
    const now = performance.now();
    for (let k = 0; k < airSites.length; k += airStride) {
      const left = airStride > 3 ? airSites[k + 3] : 0;
      this.airSites.set(airSites[k], { owner: airSites[k + 1], lvl: airSites[k + 2], readyAt: left ? now + left : 0 });
    }
    this.cities.clear();
    for (let k = 0; k < flat.length; k += 2) this.cities.set(flat[k], flat[k + 1]);
    this.turrets.clear();
    for (let k = 0; k < turrets.length; k += 2) this.turrets.set(turrets[k], turrets[k + 1]);
  }

  setNaval(ports: number[], forts: number[], ships: Ship[], boats: Boat[]) {
    this.ports.clear();
    for (let k = 0; k < ports.length; k += 2) this.ports.set(ports[k], ports[k + 1]);
    this.forts.clear();
    for (let k = 0; k < forts.length; k += 2) this.forts.set(forts[k], forts[k + 1]);
    this.ships = ships;
    this.boats = boats;
    const ids = new Set<number>();
    for (const o of [...ships, ...boats]) {
      this.smooth.update(o.id, o.x, o.y);
      ids.add(o.id);
    }
    this.smooth.keep(ids);
  }

  setRails(rails: number[], trains: Train[]) {
    this.rails = rails;
    this.trains = trains;
  }

  setAttacks(flat: number[]) {
    this.attacks = flat;
  }

  addIncomes(flat: number[]) {
    const at = performance.now();
    for (let k = 0; k < flat.length; k += 4) this.incomes.push({ x: flat[k], y: flat[k + 1], amount: flat[k + 2], owner: flat[k + 3], at });
  }

  addBlasts(events: StrikeEvent[]) {
    const at = performance.now();
    for (const e of events) this.blasts.push({ ...e, at });
  }

  isCoast(i: number) {
    const x = i % this.w, W = Terrain.Water;
    return (x > 0 && this.terrain[i - 1] === W) || (x < this.w - 1 && this.terrain[i + 1] === W) ||
      (i >= this.w && this.terrain[i - this.w] === W) || (i + this.w < this.terrain.length && this.terrain[i + this.w] === W);
  }

  // ---------- Boyama (yüksek çözünürlüklü katmanlar) ----------

  private isBorder(i: number) {
    const o = this.owner[i];
    const x = i % this.w;
    return (
      (x > 0 && this.owner[i - 1] !== o) ||
      (x < this.w - 1 && this.owner[i + 1] !== o) ||
      (i >= this.w && this.owner[i - this.w] !== o) ||
      (i + this.w < this.owner.length && this.owner[i + this.w] !== o)
    );
  }

  /** Arazi dokusu: taban renk + kareye özel hafif ton farkı + desen (çimen, tepe, dağ). */
  private paintTerrain(i: number) {
    const t = this.terrain[i];
    const tx = i % this.w, ty = (i / this.w) | 0;
    let [r, g, b] = TERRAIN_RGB[t];
    if (t === Terrain.Water && this.isCoast(i)) [r, g, b] = [r + 22, g + 26, b + 20]; // sığ kıyı suyu
    const tone = (hash(i) - 0.5) * 12;
    const glyph = GLYPHS[t];
    // Desen her karede değil; aynı tip karelerde düzenli tekrar etmesin diye rastgele seçilir.
    const showGlyph = glyph && hash(i, 1) < (t === Terrain.Plains ? 0.45 : 0.8);
    const data = this.terrainLayer.img.data, stride = this.w * TILE;
    for (let py = 0; py < TILE; py++) {
      for (let px = 0; px < TILE; px++) {
        let cr = r + tone, cg = g + tone, cb = b + tone;
        const ch = showGlyph ? glyph[py][px] : ".";
        if (ch === "#") { cr *= 0.78; cg *= 0.8; cb *= 0.82; }
        else if (ch === "+") { cr = cr * 0.7 + 255 * 0.3; cg = cg * 0.7 + 255 * 0.3; cb = cb * 0.7 + 255 * 0.3; }
        else if (t === Terrain.Water && (py === 3 || py === 6) && hash(i, px + py * 8) < 0.12) { cr += 18; cg += 20; cb += 22; }
        const o = ((ty * TILE + py) * stride + tx * TILE + px) * 4;
        data[o] = cr; data[o + 1] = cg; data[o + 2] = cb; data[o + 3] = 255;
      }
    }
    this.terrainLayer.mark(tx, ty);
  }

  /** Sahiplik: içi yarı saydam ülke rengi, farklı sahiple komşu kenarlarda ince koyu sınır (duvarda taş rengi). */
  private paintOwner(i: number) {
    const o = this.owner[i];
    const tx = i % this.w, ty = (i / this.w) | 0;
    const data = this.ownerLayer.img.data, stride = this.w * TILE;
    const land = this.terrain[i] !== Terrain.Water;
    const [pr, pg, pb] = this.colors.get(o) ?? [255, 255, 255];
    const lvl = this.walls.get(o) ?? 0;
    const edge = lvl > 0 ? 3 : 2;
    let br = pr * 0.6, bg = pg * 0.6, bb = pb * 0.6;
    if (lvl > 0) {
      const k = 0.35 + lvl * 0.12;
      [br, bg, bb] = [br * (1 - k) + WALL_RGB[0] * k, bg * (1 - k) + WALL_RGB[1] * k, bb * (1 - k) + WALL_RGB[2] * k];
    }
    const x = i % this.w;
    const diff = (n: number, ok: boolean) => ok && this.owner[n] !== o;
    const L = diff(i - 1, x > 0), R = diff(i + 1, x < this.w - 1);
    const U = diff(i - this.w, i >= this.w), D = diff(i + this.w, i + this.w < this.owner.length);
    for (let py = 0; py < TILE; py++) {
      for (let px = 0; px < TILE; px++) {
        const off = ((ty * TILE + py) * stride + tx * TILE + px) * 4;
        if (o === NO_OWNER || !land) { data[off + 3] = 0; continue; }
        const border = (L && px < edge) || (R && px >= TILE - edge) || (U && py < edge) || (D && py >= TILE - edge);
        if (border) { data[off] = br; data[off + 1] = bg; data[off + 2] = bb; data[off + 3] = 255; }
        else { data[off] = pr; data[off + 1] = pg; data[off + 2] = pb; data[off + 3] = 120; }
      }
    }
    this.ownerLayer.mark(tx, ty);
  }

  // ---------- Kamera ----------

  /** Ekran koordinatını harita karesine çevirir. */
  toTile(clientX: number, clientY: number) {
    const rect = this.canvas.getBoundingClientRect();
    const x = Math.floor((clientX - rect.left - this.ox) / this.scale);
    const y = Math.floor((clientY - rect.top - this.oy) / this.scale);
    return x >= 0 && y >= 0 && x < this.w && y < this.h ? { x, y, i: y * this.w + x } : null;
  }

  private fit() {
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    this.scale = Math.min(cw / this.w, ch / this.h) * 0.92;
    this.ox = (cw - this.w * this.scale) / 2;
    this.oy = (ch - this.h * this.scale) / 2;
  }

  /** Kamerayı bir karenin üzerine yaklaştırır: ekran genişliğine `tilesAcross` kare sığar. */
  focusOn(x: number, y: number, tilesAcross = 60) {
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    this.scale = Math.min(48, Math.max(2, cw / tilesAcross));
    this.ox = cw / 2 - (x + 0.5) * this.scale;
    this.oy = ch / 2 - (y + 0.5) * this.scale;
    this.fitted = true;
  }

  private bindCamera() {
    this.canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left, my = e.clientY - rect.top;
      const k = Math.exp(-e.deltaY * 0.0015);
      const s = Math.min(48, Math.max(0.5, this.scale * k));
      this.ox = mx - ((mx - this.ox) * s) / this.scale;
      this.oy = my - ((my - this.oy) * s) / this.scale;
      this.scale = s;
    }, { passive: false });
    let drag: { x: number; y: number } | null = null;
    this.canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    this.canvas.addEventListener("mousedown", (e) => {
      if (e.button === 1 || e.button === 2) drag = { x: e.clientX, y: e.clientY };
    });
    window.addEventListener("mousemove", (e) => {
      if (!drag) return;
      this.ox += e.clientX - drag.x;
      this.oy += e.clientY - drag.y;
      drag = { x: e.clientX, y: e.clientY };
    });
    window.addEventListener("mouseup", () => (drag = null));
  }

  // ---------- Çizim ----------

  /** Harita karesinin ekrandaki merkezi. */
  private sx(x: number) { return this.ox + (x + 0.5) * this.scale; }
  private sy(y: number) { return this.oy + (y + 0.5) * this.scale; }
  private colorOf(id: number) { return this.players.find((p) => p.id === id)?.color ?? "#fff"; }

  render() {
    const c = this.canvas;
    // Retina ekranlarda net görünmesi için canvas, CSS boyutunun cihaz piksel oranı katı çözünürlükte çizilir.
    const dpr = window.devicePixelRatio || 1;
    const cw = c.clientWidth, ch = c.clientHeight;
    if (c.width !== Math.round(cw * dpr) || c.height !== Math.round(ch * dpr)) {
      c.width = Math.round(cw * dpr);
      c.height = Math.round(ch * dpr);
    }
    if (!this.fitted) { this.fit(); this.fitted = true; }
    this.terrainLayer.flush();
    this.ownerLayer.flush();
    const ctx = c.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#1c1612";
    ctx.fillRect(0, 0, cw, ch);
    ctx.fillStyle = "#e8dcc0";
    ctx.fillRect(this.ox - 4, this.oy - 4, this.w * this.scale + 8, this.h * this.scale + 8);
    // Uzaktan bakarken küçültülen doku yumuşatılır; yakından pikseller keskin kalır.
    ctx.imageSmoothingEnabled = this.scale * dpr < TILE;
    const W = this.w * this.scale, H = this.h * this.scale;
    ctx.drawImage(this.terrainLayer.canvas, this.ox, this.oy, W, H);
    ctx.drawImage(this.ownerLayer.canvas, this.ox, this.oy, W, H);
    ctx.imageSmoothingEnabled = false;
    if (this.aim && this.aim.range > 0) this.drawRange(ctx);
    this.drawZones(ctx);
    this.drawRails(ctx);
    this.drawTrains(ctx);
    this.drawBuildings(ctx);
    this.drawShipsAndBoats(ctx);
    this.drawLabels(ctx);
    this.drawAttacks(ctx);
    this.drawFlights(ctx);
    this.drawBlasts(ctx);
    this.drawIncomes(ctx);
    if (this.aim) this.drawAim(ctx);
  }

  /** Koruma alanları: hava savunması (mavi/kırmızı kesikli), savunma kulesi (düz çizgi), liman devriyesi (noktalı). */
  private drawZones(ctx: CanvasRenderingContext2D) {
    const circle = (i: number, r: number) => {
      ctx.beginPath();
      ctx.arc(this.sx(i % this.w), this.sy((i / this.w) | 0), r * this.scale, 0, Math.PI * 2);
    };
    ctx.lineWidth = 2;
    for (const [i, o] of this.forts) {
      circle(i, FORT_RADIUS);
      ctx.fillStyle = o === this.youId ? "rgba(255,255,255,.08)" : "rgba(255,90,90,.08)";
      ctx.fill();
      ctx.strokeStyle = this.colorOf(o);
      ctx.globalAlpha = 0.85;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.setLineDash([2, 6]);
    for (const [i, o] of this.ports) {
      circle(i, PORT_ZONE);
      ctx.strokeStyle = this.colorOf(o);
      ctx.globalAlpha = 0.6;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.setLineDash([8, 6]);
    for (const [i, s] of this.airSites) {
      const mine = s.owner === this.youId;
      circle(i, airRadius(s.lvl));
      if (mine) {
        ctx.fillStyle = "rgba(90,160,255,.07)";
        ctx.fill();
      }
      ctx.strokeStyle = mine ? "rgba(140,195,255,.75)" : "rgba(255,120,120,.5)";
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  /** Demiryolu: L şeklinde, traversli kahverengi çizgi. */
  private drawRails(ctx: CanvasRenderingContext2D) {
    if (!this.rails.length) return;
    const lw = Math.max(2, Math.min(6, this.scale * 0.45));
    ctx.beginPath();
    for (let k = 0; k < this.rails.length; k += 5) {
      const [ax, ay, bx, by] = [this.rails[k], this.rails[k + 1], this.rails[k + 2], this.rails[k + 3]];
      ctx.moveTo(this.sx(ax), this.sy(ay));
      ctx.lineTo(this.sx(bx), this.sy(ay));
      ctx.lineTo(this.sx(bx), this.sy(by));
    }
    ctx.lineCap = "butt";
    ctx.strokeStyle = "rgba(70,55,40,.85)";
    ctx.lineWidth = lw;
    ctx.setLineDash([lw * 0.9, lw * 0.7]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  /** Tren: raylar boyunca giden küçük dikdörtgen. */
  private drawTrains(ctx: CanvasRenderingContext2D) {
    const now = Date.now() + this.clockOffset;
    const size = Math.max(5, Math.min(14, this.scale * 1.1));
    for (const t of this.trains) {
      const k = Math.max(0, Math.min(1, (now - t.t0) / (t.t1 - t.t0)));
      // Çoklu çizgi üzerinde k oranındaki nokta
      const segs: [number, number, number, number, number][] = [];
      let total = 0;
      for (let j = 2; j < t.pts.length; j += 2) {
        const ax = t.pts[j - 2], ay = t.pts[j - 1], bx = t.pts[j], by = t.pts[j + 1];
        const len = Math.abs(bx - ax) + Math.abs(by - ay);
        segs.push([ax, ay, bx, by, len]);
        total += len;
      }
      let d = k * total, x = t.pts[0], y = t.pts[1], horizontal = true;
      for (const [ax, ay, bx, by, len] of segs) {
        if (d <= len || len === 0) {
          const f = len ? d / len : 0;
          x = ax + (bx - ax) * f;
          y = ay + (by - ay) * f;
          horizontal = ay === by;
          break;
        }
        d -= len;
        x = bx; y = by;
      }
      const wpx = horizontal ? size * 1.6 : size, hpx = horizontal ? size : size * 1.6;
      ctx.fillStyle = "#2b2f3a";
      ctx.fillRect(this.sx(x) - wpx / 2, this.sy(y) - hpx / 2, wpx, hpx);
      ctx.strokeStyle = this.colorOf(t.owner);
      ctx.lineWidth = 2;
      ctx.strokeRect(this.sx(x) - wpx / 2, this.sy(y) - hpx / 2, wpx, hpx);
      ctx.fillStyle = "#f2c96d";
      ctx.fillRect(this.sx(x) - 1.5, this.sy(y) - 1.5, 3, 3);
    }
  }

  private drawBuildings(ctx: CanvasRenderingContext2D) {
    const size = Math.max(12, Math.min(34, this.scale * 3));
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const all = [
      ...[...this.cities].map(([i, o]) => [i, o, "🏠", 0] as const),
      ...[...this.ports].map(([i, o]) => [i, o, "⚓", 0] as const),
      ...[...this.forts].map(([i, o]) => [i, o, "🏰", 0] as const),
      ...[...this.turrets].map(([i, o]) => [i, o, "💥", 0] as const),
      ...[...this.airSites].map(([i, s]) => [i, s.owner, "🛡", s.lvl] as const),
    ];
    const now = performance.now();
    for (const [i, o, icon, lvl] of all) {
      const cx = this.sx(i % this.w), cy = this.sy((i / this.w) | 0);
      ctx.beginPath();
      ctx.arc(cx, cy, size / 2, 0, Math.PI * 2);
      ctx.fillStyle = "#0d1220";
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = this.colorOf(o);
      ctx.stroke();
      ctx.font = `${size * 0.6}px sans-serif`;
      ctx.fillStyle = "#fff";
      ctx.fillText(icon, cx, cy + 1);
      if (lvl > 0) {
        ctx.font = `700 ${size * 0.42}px Montserrat, sans-serif`;
        ctx.fillStyle = "#f2c96d";
        ctx.fillText(String(lvl), cx + size * 0.48, cy - size * 0.42);
      }
      // Hava savunması dolum çubuğu: dolarken mavi çubuk ilerler, doluyken görünmez.
      const site = icon === "🛡" ? this.airSites.get(i) : undefined;
      if (site && site.readyAt > now) {
        const total = AIR_RELOAD_MS[site.lvl] || 5000;
        const k = 1 - Math.min(1, (site.readyAt - now) / total);
        const bw = size * 1.1, bh = Math.max(3, size * 0.14), bx = cx - bw / 2, by = cy + size * 0.62;
        ctx.fillStyle = "rgba(0,0,0,.7)";
        ctx.fillRect(bx, by, bw, bh);
        ctx.fillStyle = "#7cc4ff";
        ctx.fillRect(bx, by, bw * k, bh);
      }
    }
  }

  /** Savaş gemileri (limanın etrafında) ve nakliye gemileri (hedefe kesikli rota çizgisi + asker sayısı). */
  private drawShipsAndBoats(ctx: CanvasRenderingContext2D) {
    const size = Math.max(12, Math.min(28, this.scale * 2.4));
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const b of this.boats) {
      const p = this.smooth.get(b.id) ?? b;
      ctx.beginPath();
      ctx.moveTo(this.sx(p.x), this.sy(p.y));
      ctx.lineTo(this.sx(b.tx), this.sy(b.ty));
      ctx.strokeStyle = this.colorOf(b.owner);
      ctx.globalAlpha = 0.7;
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 5]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }
    const draw = (id: number, x: number, y: number, owner: number, icon: string, label?: string) => {
      const p = this.smooth.get(id) ?? { x, y };
      const cx = this.sx(p.x), cy = this.sy(p.y);
      ctx.beginPath();
      ctx.arc(cx, cy, size / 2, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(13,18,32,.8)";
      ctx.fill();
      ctx.strokeStyle = this.colorOf(owner);
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.font = `${size * 0.62}px sans-serif`;
      ctx.fillStyle = "#fff";
      ctx.fillText(icon, cx, cy + 1);
      if (label) this.pill(ctx, label, cx, cy - size * 0.95, this.colorOf(owner), 11);
    };
    for (const s of this.ships) draw(s.id, s.x, s.y, s.owner, "🚢");
    for (const b of this.boats) draw(b.id, b.x, b.y, b.owner, "⛵", `⚔ ${fmt(b.troops)}`);
  }

  /** Süren saldırılar: cephede gönderilen asker sayısı. */
  private drawAttacks(ctx: CanvasRenderingContext2D) {
    for (let k = 0; k < this.attacks.length; k += 4) {
      const [pid, troops, x, y] = [this.attacks[k], this.attacks[k + 1], this.attacks[k + 2], this.attacks[k + 3]];
      if (troops < 1) continue;
      const mine = pid === this.youId;
      this.pill(ctx, `⚔ ${fmt(troops)}`, this.sx(x), this.sy(y) - 14, this.colorOf(pid), mine ? 14 : 11);
    }
  }

  /** Yuvarlak köşeli küçük etiket. */
  private pill(ctx: CanvasRenderingContext2D, text: string, cx: number, cy: number, color: string, fontPx: number) {
    ctx.font = `800 ${fontPx}px Montserrat, sans-serif`;
    const tw = ctx.measureText(text).width + fontPx;
    const th = fontPx * 1.5;
    ctx.beginPath();
    ctx.roundRect(cx - tw / 2, cy - th / 2, tw, th, th / 2);
    ctx.fillStyle = "rgba(13,18,32,.85)";
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, cx, cy + 1);
  }

  /** Trenle gelen kredi: şehrin üstünde yükselip kaybolan "+N". */
  private drawIncomes(ctx: CanvasRenderingContext2D) {
    const now = performance.now();
    this.incomes = this.incomes.filter((g) => now - g.at < 1600);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const g of this.incomes) {
      const t = (now - g.at) / 1600;
      ctx.globalAlpha = 1 - t;
      ctx.font = `800 ${g.owner === this.youId ? 16 : 12}px Montserrat, sans-serif`;
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(0,0,0,.7)";
      ctx.fillStyle = "#f2c96d";
      const y = this.sy(g.y) - 18 - t * 26;
      ctx.strokeText(`+${g.amount} 🪙`, this.sx(g.x), y);
      ctx.fillText(`+${g.amount} 🪙`, this.sx(g.x), y);
      ctx.globalAlpha = 1;
    }
  }

  /** Havadaki füzeler: yay çizerek uçar, arkasında iz bırakır; hedefte patlama alanı işaretlenir. */
  private drawFlights(ctx: CanvasRenderingContext2D) {
    const now = Date.now() + this.clockOffset;
    for (const f of this.flights) {
      const k = Math.max(0, Math.min(1, (now - f.t0) / (f.t1 - f.t0)));
      const dist = Math.hypot(f.tx - f.fx, f.ty - f.fy);
      const arc = Math.min(dist * 0.25, 12); // yayın tepe yüksekliği (kare)
      const at = (t: number) => ({
        x: this.sx(f.fx + (f.tx - f.fx) * t),
        y: this.sy(f.fy + (f.ty - f.fy) * t - Math.sin(t * Math.PI) * arc),
      });
      const color = this.colorOf(f.by);
      // Hedef işareti
      const r = abilityDef(f.weapon).radius ?? 2;
      ctx.beginPath();
      ctx.arc(this.sx(f.tx), this.sy(f.ty), Math.max(4, r * this.scale), 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255,80,60,.55)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      // İz
      ctx.beginPath();
      const steps = 16;
      for (let s = 0; s <= steps; s++) {
        const p = at((k * s) / steps);
        if (s === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.6;
      ctx.lineWidth = f.weapon === "artillery" ? 1 : 2;
      ctx.stroke();
      ctx.globalAlpha = 1;
      // Füzenin kendisi
      const p = at(k), q = at(Math.min(1, k + 0.02));
      if (f.weapon === "artillery") {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
        ctx.fillStyle = "#ffd28a";
        ctx.fill();
        continue;
      }
      const size = f.weapon === "missile" ? 18 : f.weapon === "nuke" ? 22 : f.weapon === "mega" ? 26 : 30;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.beginPath();
      ctx.arc(0, 0, size * 0.55, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(13,18,32,.75)";
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.stroke();
      // 🚀 emojisi sağ üste baktığı için uçuş yönüne göre döndürülür.
      if (f.weapon === "missile") ctx.rotate(Math.atan2(q.y - p.y, q.x - p.x) + Math.PI / 4);
      ctx.font = `${size * 0.7}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#fff";
      ctx.fillText(FLIGHT_ICON[f.weapon] ?? "•", 0, 1);
      ctx.restore();
    }
  }

  /** Menzil dışı alanı karartır. Pahalı olduğu için en fazla yarım saniyede bir yeniden hesaplanır. */
  private drawRange(ctx: CanvasRenderingContext2D) {
    const aim = this.aim!;
    const now = performance.now();
    const key = `${aim.range}`;
    if (key !== this.rangeKey || now - this.rangeAt > 500) {
      this.rangeKey = key;
      this.rangeAt = now;
      const rc = this.rangeCanvas;
      rc.width = this.w;
      rc.height = this.h;
      const g = rc.getContext("2d")!;
      g.fillStyle = "rgba(0,0,0,0.5)";
      g.fillRect(0, 0, this.w, this.h);
      g.globalCompositeOperation = "destination-out";
      g.fillStyle = "#000";
      for (let i = 0; i < this.owner.length; i++) {
        if (this.owner[i] !== this.youId || !this.isBorder(i)) continue;
        g.beginPath();
        g.arc((i % this.w) + 0.5, ((i / this.w) | 0) + 0.5, aim.range, 0, Math.PI * 2);
        g.fill();
      }
      g.globalCompositeOperation = "source-over";
    }
    ctx.drawImage(this.rangeCanvas, this.ox, this.oy, this.w * this.scale, this.h * this.scale);
  }

  /** İmleçteki patlama/koruma alanı: geçerliyse beyaz, değilse kırmızı. */
  private drawAim(ctx: CanvasRenderingContext2D) {
    const { x, y, radius, range } = this.aim!;
    const ok = this.inRange(x, y, range);
    ctx.beginPath();
    ctx.arc(this.sx(x), this.sy(y), Math.max(4, radius * this.scale), 0, Math.PI * 2);
    ctx.fillStyle = ok ? "rgba(255,255,255,.18)" : "rgba(255,60,60,.18)";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = ok ? "#fff" : "#ff5a5a";
    ctx.stroke();
    ctx.setLineDash([]);
  }

  /** Sunucudaki menzil kuralının aynısı: hedefe `range` kare içinde kendi karen var mı? */
  inRange(x: number, y: number, range: number) {
    for (let dy = -range; dy <= range; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= this.h) continue;
      for (let dx = -range; dx <= range; dx++) {
        const xx = x + dx;
        if (xx < 0 || xx >= this.w || dx * dx + dy * dy > range * range) continue;
        if (this.owner[yy * this.w + xx] === this.youId) return true;
      }
    }
    return false;
  }

  private drawBlasts(ctx: CanvasRenderingContext2D) {
    const now = performance.now();
    this.blasts = this.blasts.filter((b) => now - b.at < 1200);
    ctx.textAlign = "center";
    for (const b of this.blasts) {
      const t = (now - b.at) / 1200;
      const cx = this.sx(b.x), cy = this.sy(b.y);
      // Hava savunması: bataryadan füzeye uzanan önleme füzesi izi.
      if (b.sx !== undefined && b.sy !== undefined) {
        const k = Math.min(1, t * 4); // iz ilk %25'te hedefe ulaşır
        const ax = this.sx(b.sx), ay = this.sy(b.sy);
        ctx.globalAlpha = 1 - t;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(ax + (cx - ax) * k, ay + (cy - ay) * k);
        ctx.strokeStyle = b.miss ? "#ffb4b4" : "#9cf0ff";
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      if (b.miss) {
        ctx.globalAlpha = 1 - t;
        ctx.font = "800 13px Montserrat, sans-serif";
        ctx.fillStyle = "#ffb4b4";
        ctx.fillText("ISKA", cx, cy - 16);
        ctx.globalAlpha = 1;
        continue;
      }
      const rad = Math.max(6, b.radius * this.scale) * (b.intercepted ? 0.5 : 0.4 + t * 0.8);
      ctx.globalAlpha = 1 - t;
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.fillStyle = b.intercepted ? "#9cd7ff" : BLAST_COLORS[b.weapon] ?? "#fff";
      ctx.fill();
      if (b.intercepted && b.radius > 1) {
        ctx.font = "700 14px Montserrat, sans-serif";
        ctx.fillStyle = "#fff";
        ctx.fillText("DÜŞÜRÜLDÜ!", cx, cy - rad - 10);
      }
      ctx.globalAlpha = 1;
    }
  }

  /** Her ülkenin ortasına isim + asker sayısı. */
  private drawLabels(ctx: CanvasRenderingContext2D) {
    const n = this.players.length + 1;
    const sx = new Float64Array(n), sy = new Float64Array(n), cnt = new Uint32Array(n);
    for (let i = 0; i < this.owner.length; i++) {
      const o = this.owner[i];
      if (o === NO_OWNER) continue;
      sx[o] += i % this.w;
      sy[o] += (i / this.w) | 0;
      cnt[o]++;
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const p of this.players) {
      if (!cnt[p.id]) continue;
      const cx = this.sx(sx[p.id] / cnt[p.id]);
      const cy = this.sy(sy[p.id] / cnt[p.id]);
      const size = Math.max(11, Math.min(54, Math.sqrt(cnt[p.id]) * this.scale * 0.22));
      ctx.font = `800 ${size}px Montserrat, sans-serif`;
      ctx.lineWidth = Math.max(3, size * 0.12);
      ctx.strokeStyle = "rgba(0,0,0,.55)";
      ctx.fillStyle = p.id === this.youId ? "#fff3a8" : "#fff";
      const label = this.allies.has(p.id) ? `🤝 ${p.name}` : p.name;
      ctx.strokeText(label, cx, cy - size * 0.55);
      ctx.fillText(label, cx, cy - size * 0.55);
      ctx.font = `700 ${size * 0.75}px Montserrat, sans-serif`;
      const t = `⚔ ${fmt(p.troops)}`;
      ctx.strokeText(t, cx, cy + size * 0.45);
      ctx.fillText(t, cx, cy + size * 0.45);
    }
  }

  /** Oyuncunun topraklarının ortası (kamerayı oraya yaklaştırmak için). */
  centroidOf(pid: number) {
    let x = 0, y = 0, n = 0;
    for (let i = 0; i < this.owner.length; i++) if (this.owner[i] === pid) { x += i % this.w; y += (i / this.w) | 0; n++; }
    return n ? { x: x / n, y: y / n } : null;
  }
}

export function fmt(n: number) {
  if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e5 ? 0 : n >= 1e4 ? 1 : 2) + "K";
  return String(Math.floor(n));
}
