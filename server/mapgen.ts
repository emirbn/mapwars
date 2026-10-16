// Harita üretimi: seed'li prosedürel kıtalar ve Natural Earth verisinden gerçek dünya haritaları.
import { MapInfo, Terrain } from "../shared/protocol.js";
import { GeoBounds, rasterizeLand, removeTinyIslands } from "./worldmap.js";

interface MapDef extends MapInfo {
  seed: number;
  /** (nx, ny) [-1,1] aralığında; kara olma eğilimini döndürür. Gerçek haritalarda kullanılmaz. */
  shape?: (nx: number, ny: number) => number;
  roughness?: number;
  /** Gerçek dünya haritası: bu enlem/boylam aralığı taranır. */
  geo?: GeoBounds;
}

/** Gerçek harita tanımı; yükseklik, enlemdeki daralmaya göre (cos) en-boy oranından hesaplanır. */
function geoMap(
  id: string, name: string, tag: string, width: number, lon: [number, number], lat: [number, number], seed: number,
): MapDef {
  const mid = ((lat[0] + lat[1]) / 2) * (Math.PI / 180);
  const height = Math.round((width * (lat[1] - lat[0])) / ((lon[1] - lon[0]) * Math.cos(mid)));
  return { id, name, tag, width, height, seed, geo: { lon, lat } };
}

const W = 220;
const H = 140;

export const MAPS: MapDef[] = [
  // Dünya Pasifik merkezli: Bering Boğazı harita içinde kalır, Amerika ile Asya arasında kısa bir deniz yolu olur.
  geoMap("dunya", "Dünya", "GERÇEK HARİTA", 360, [-20, 340], [-56, 76], 101),
  geoMap("avrupa", "Avrupa", "GERÇEK HARİTA", 250, [-25, 45], [34, 71], 102),
  geoMap("avrasya", "Avrasya", "GERÇEK HARİTA", 330, [-12, 150], [0, 75], 103),
  geoMap("abd", "ABD", "GERÇEK HARİTA", 280, [-126, -65], [23, 50], 104),
  geoMap("afrika", "Afrika", "GERÇEK HARİTA", 220, [-20, 55], [-36, 38], 105),
  {
    id: "pangea",
    name: "Pangea",
    tag: "HERKES İÇİN",
    width: W,
    height: H,
    seed: 1337,
    roughness: 0.55,
    shape: (x, y) => 1 - Math.hypot(x * 1.05, y * 1.15),
  },
  {
    id: "fiyort",
    name: "Fiyort Kıtası",
    tag: "ZORLU ARAZİ",
    width: W,
    height: H,
    seed: 4242,
    roughness: 0.9,
    shape: (x, y) => 0.9 - Math.hypot(x * 0.95, y * 1.05),
  },
  {
    id: "ikiz",
    name: "İkiz Kıtalar",
    tag: "KÖPRÜ SAVAŞI",
    width: W,
    height: H,
    seed: 777,
    roughness: 0.5,
    shape: (x, y) => {
      const left = 0.75 - Math.hypot((x + 0.48) * 1.6, y * 1.25);
      const right = 0.75 - Math.hypot((x - 0.48) * 1.6, y * 1.25);
      const bridge = 0.35 - Math.abs(y + 0.1) * 3 - Math.max(0, Math.abs(x) - 0.5);
      return Math.max(left, right, bridge);
    },
  },
  {
    id: "halka",
    name: "Halka Denizi",
    tag: "İÇ DENİZ",
    width: W,
    height: H,
    seed: 9001,
    roughness: 0.45,
    // Ortada bir iç deniz, çevresinde halka şeklinde kara.
    shape: (x, y) => 0.6 - Math.abs(Math.hypot(x * 1.05, y * 1.15) - 0.62) * 2.4,
  },
  {
    id: "yarimada",
    name: "Üç Yarımada",
    tag: "KIYI SAVAŞI",
    width: W,
    height: H,
    seed: 2024,
    roughness: 0.5,
    // Kuzeyde ana kara, güneye uzanan üç yarımada.
    shape: (x, y) => {
      const main = 0.6 - Math.abs(y + 0.5) * 1.8 - Math.max(0, Math.abs(x) - 0.82) * 3;
      const fingers = [-0.58, 0, 0.58].map((fx) => 0.55 - Math.abs(x - fx) * 3 - Math.max(0, y - 0.7) * 3);
      return Math.max(main, ...fingers);
    },
  },
  {
    id: "dagli",
    name: "Dağlık Geçit",
    tag: "ZOR SAVUNMA",
    width: W,
    height: H,
    seed: 31337,
    roughness: 1.1,
    shape: (x, y) => 0.95 - Math.hypot(x * 0.9, y * 1.1),
  },
  {
    id: "buyuk",
    name: "Büyük Kıta",
    tag: "KALABALIK",
    width: 300,
    height: 190,
    seed: 777777,
    roughness: 0.6,
    shape: (x, y) => 1 - Math.hypot(x * 1.0, y * 1.1) + 0.15 * Math.sin(x * 6) * Math.cos(y * 5),
  },
];

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function valueNoise(seed: number, size = 256) {
  const r = rng(seed);
  const grid = new Float32Array(size * size).map(() => r() * 2 - 1);
  const smooth = (t: number) => t * t * (3 - 2 * t);
  return (x: number, y: number) => {
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const fx = smooth(x - x0), fy = smooth(y - y0);
    const g = (i: number, j: number) => grid[((j & (size - 1)) * size) + (i & (size - 1))];
    const a = g(x0, y0) + (g(x0 + 1, y0) - g(x0, y0)) * fx;
    const b = g(x0, y0 + 1) + (g(x0 + 1, y0 + 1) - g(x0, y0 + 1)) * fx;
    return a + (b - a) * fy;
  };
}

function fbm(noise: (x: number, y: number) => number, x: number, y: number, octaves = 5) {
  let sum = 0, amp = 1, freq = 1, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += noise(x * freq, y * freq) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

/** Sadece en büyük kara parçasını bırakır; böylece her yere karadan ulaşılabilir. */
function keepLargestLandmass(terrain: Uint8Array, w: number, h: number) {
  const comp = new Int32Array(w * h).fill(-1);
  let best = -1, bestSize = 0, id = 0;
  const stack: number[] = [];
  for (let i = 0; i < terrain.length; i++) {
    if (terrain[i] === Terrain.Water || comp[i] !== -1) continue;
    let size = 0;
    comp[i] = id;
    stack.push(i);
    while (stack.length) {
      const c = stack.pop()!;
      size++;
      const cx = c % w, cy = (c / w) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const n = ny * w + nx;
        if (terrain[n] !== Terrain.Water && comp[n] === -1) {
          comp[n] = id;
          stack.push(n);
        }
      }
    }
    if (size > bestSize) { bestSize = size; best = id; }
    id++;
  }
  for (let i = 0; i < terrain.length; i++) if (comp[i] !== best) terrain[i] = Terrain.Water;
}

export function generateMap(def: MapDef): Uint8Array {
  const { width: w, height: h } = def;
  const terrain = new Uint8Array(w * h);
  const coast = valueNoise(def.seed);
  const relief = valueNoise(def.seed * 31 + 7);
  const real = def.geo ? rasterizeLand(def.geo, w, h) : undefined;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x / w) * 2 - 1, ny = (y / h) * 2 - 1;
      const n = fbm(coast, x / 22, y / 22);
      // Gerçek haritada kara/su veriden gelir; tepe ve dağlar yine gürültüyle dağıtılır.
      const land = real ? (real[y * w + x] ? 0.3 : -1) : def.shape!(nx, ny) + n * def.roughness!;
      let t = Terrain.Water;
      if (land > 0.12) {
        const r = fbm(relief, x / 18, y / 18, 4) + (land - 0.12) * 0.6;
        t = r > 0.42 ? Terrain.Mountains : r > 0.2 ? Terrain.Hills : Terrain.Plains;
      }
      terrain[y * w + x] = t;
    }
  }
  if (real) removeTinyIslands(terrain, w, h);
  else keepLargestLandmass(terrain, w, h);
  return terrain;
}

const cache = new Map<string, Uint8Array>();
export function getMap(id: string) {
  const def = MAPS.find((m) => m.id === id) ?? MAPS[0];
  if (!cache.has(def.id)) cache.set(def.id, generateMap(def));
  return { def, terrain: cache.get(def.id)! };
}

export const mapInfos = (): MapInfo[] =>
  MAPS.map(({ id, name, tag, width, height }) => ({ id, name, tag, width, height }));
