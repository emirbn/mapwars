// Gerçek dünya haritaları: Natural Earth kara sınırları (world-atlas paketi) ızgaraya taranır.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { feature } from "topojson-client";
import type { Topology } from "topojson-specification";
import type { MultiPolygon, Polygon, Position } from "geojson";
import { MIN_ISLAND, SEA_HOP, Terrain } from "../shared/protocol.js";

export interface GeoBounds {
  /** Boylam aralığı [batı, doğu] ve enlem aralığı [güney, kuzey], derece. */
  lon: [number, number];
  lat: [number, number];
}

let rings: Position[][] | undefined;

/** 1:50m ölçekli kara poligonlarının bütün halkaları (dış sınırlar ve göller). */
function landRings(): Position[][] {
  if (rings) return rings;
  const path = createRequire(import.meta.url).resolve("world-atlas/land-50m.json");
  const topo = JSON.parse(readFileSync(path, "utf8")) as Topology;
  const land = feature(topo, topo.objects.land) as unknown as { features: { geometry: Polygon | MultiPolygon }[] };
  rings = [];
  for (const f of land.features) {
    const g = f.geometry;
    const polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
    for (const poly of polys) for (const ring of poly) rings.push(...unwrapRing(ring));
  }
  return rings;
}

/**
 * 180. boylamı aşan halkalar (ör. Rusya'nın Çukotka ucu) kesintisiz açılır; böylece her halka düzlemde
 * kapalı kalır. Kutbu çevreleyen halkalar (Antarktika) atlanır.
 */
function unwrapRing(ring: Position[]): Position[][] {
  const out: Position[] = [];
  let shift = 0;
  for (let k = 0; k < ring.length; k++) {
    if (k > 0) {
      const d = ring[k][0] - ring[k - 1][0];
      if (d > 180) shift -= 360;
      else if (d < -180) shift += 360;
    }
    out.push([ring[k][0] + shift, ring[k][1]]);
  }
  return shift === 0 ? [out] : [];
}

/**
 * Eşdikdörtgen izdüşümle karaları w×h ızgaraya tarar (satır tarama, çift-tek kuralı).
 * Kare kara ise 1, su ise 0.
 */
export function rasterizeLand(b: GeoBounds, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  const [lon0, lon1] = b.lon, [lat0, lat1] = b.lat;
  const xs: number[] = [];
  // Her halka, pencereyle kesişiyorsa -360/0/+360 kaydırılarak eklenir; böylece pencere 180. boylamı
  // aşabilir (ör. Pasifik merkezli dünya haritası). Pencerenin tamamen dışındaki halkalar paritenin
  // pencere içindeki kısmını etkilemez, atlanabilir.
  const all: Position[][] = [];
  for (const ring of landRings()) {
    let min = Infinity, max = -Infinity;
    for (const [x] of ring) { if (x < min) min = x; if (x > max) max = x; }
    for (const off of [-360, 0, 360]) {
      if (max + off >= lon0 && min + off <= lon1) all.push(off ? ring.map(([x, y]) => [x + off, y]) : ring);
    }
  }
  for (let y = 0; y < h; y++) {
    const lat = lat1 - ((y + 0.5) / h) * (lat1 - lat0);
    xs.length = 0;
    for (const ring of all) {
      for (let k = 0, j = ring.length - 1; k < ring.length; j = k++) {
        const [ax, ay] = ring[j], [bx, by] = ring[k];
        if ((ay > lat) === (by > lat)) continue;
        const lon = ax + ((lat - ay) / (by - ay)) * (bx - ax);
        xs.push(((lon - lon0) / (lon1 - lon0)) * w - 0.5);
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const from = Math.max(0, Math.ceil(xs[k])), to = Math.min(w - 1, Math.floor(xs[k + 1]));
      for (let x = from; x <= to; x++) out[y * w + x] = 1;
    }
  }
  return out;
}

/**
 * Deniz geçişleri: kıyıdaki her kareden 4 yönde en fazla SEA_HOP su karesi aşılarak varılan ilk kara karesi.
 * Böylece Cebelitarık, Bering, Manş gibi dar boğazlardan karşıya saldırılabilir.
 * Dönüş: kare -> [ulaşılan kareler] (sadece kıyı kareleri için dolu).
 */
export function computeHops(terrain: Uint8Array, w: number, h: number, hop = SEA_HOP): Map<number, number[]> {
  const out = new Map<number, number[]>();
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (let i = 0; i < terrain.length; i++) {
    if (terrain[i] === Terrain.Water) continue;
    const x = i % w, y = (i / w) | 0;
    for (const [dx, dy] of dirs) {
      let nx = x + dx, ny = y + dy, steps = 0;
      while (nx >= 0 && ny >= 0 && nx < w && ny < h && terrain[ny * w + nx] === Terrain.Water && steps < hop) {
        nx += dx; ny += dy; steps++;
      }
      if (steps === 0 || nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const j = ny * w + nx;
      if (terrain[j] === Terrain.Water) continue;
      let list = out.get(i);
      if (!list) out.set(i, (list = []));
      list.push(j);
    }
  }
  return out;
}

/**
 * Çok küçük adaları (MIN_ISLAND kareden az) siler. Diğer adalar kalır: oraya liman ve gemiyle gidilir.
 * Kara bağlantısı SEA_HOP'lu dar kanalları da sayar.
 */
export function removeTinyIslands(terrain: Uint8Array, w: number, h: number, minSize = MIN_ISLAND) {
  const hops = computeHops(terrain, w, h, SEA_HOP);
  const comp = new Int32Array(w * h).fill(-1);
  const sizes: number[] = [];
  const stack: number[] = [];
  for (let s = 0; s < terrain.length; s++) {
    if (terrain[s] === Terrain.Water || comp[s] !== -1) continue;
    const id = sizes.length;
    let size = 0;
    comp[s] = id;
    stack.push(s);
    while (stack.length) {
      const c = stack.pop()!;
      size++;
      const cx = c % w;
      const next = [cx > 0 ? c - 1 : -1, cx < w - 1 ? c + 1 : -1, c - w, c + w, ...(hops.get(c) ?? [])];
      for (const n of next) {
        if (n < 0 || n >= terrain.length || terrain[n] === Terrain.Water || comp[n] !== -1) continue;
        comp[n] = id;
        stack.push(n);
      }
    }
    sizes.push(size);
  }
  for (let i = 0; i < terrain.length; i++) if (comp[i] >= 0 && sizes[comp[i]] < minSize) terrain[i] = Terrain.Water;
}
