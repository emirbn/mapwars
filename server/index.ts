// HTTP (statik dosyalar) + WebSocket sunucusu: kullanıcılar, lobiler ve maçlar.
import { IncomingMessage, ServerResponse, createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import { extname, join, normalize } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import bcrypt from "bcryptjs";
import { ABILITIES, BOT_LEVELS, BotDifficulty, ClientMsg, FriendInfo, LobbySummary, MatchResult, PROTOCOL_VERSION, SPAWN_PHASE_MS, ServerMsg, SiteMaps, SiteStats } from "../shared/protocol.js";
import { MAPS, getMap, mapInfos } from "./mapgen.js";
import { Match } from "./game.js";
import * as db from "./db.js";

const PORT = Number(process.env.PORT ?? 3000);
const PUBLIC = join(db.ROOT, "public");
const LOBBY_COUNTDOWN_MS = 30_000;
const SYSTEM_LOBBY_COUNTDOWN_MS = 20_000;

// ---------- Lobiler ----------

interface Client {
  ws: WebSocket;
  /** Giriş yapılmışsa dolu. */
  user?: { id: number; gold: number; rr: number };
  /** Hesapsız misafir: adı var ama user yok; hiçbir şey veritabanına yazılmaz. */
  guest?: boolean;
  /** Misafir bir maç oynadı mı (misafirler tek maç oynayabilir). */
  guestPlayed?: boolean;
  name?: string;
  token?: string;
  /** Dükkandan açılmış eşyalar (girişte veritabanından yüklenir). */
  unlocks: string[];
  failedLogins: number;
  lobby?: Lobby;
  match?: Match;
  pid?: number;
}

interface Lobby {
  id: string;
  code: string;
  name: string;
  mapId: string;
  maxPlayers: number;
  bots: number;
  difficulty: BotDifficulty;
  isPrivate: boolean;
  host: string;
  system: boolean;
  members: Set<Client>;
  startsAt: number | null;
  state: LobbySummary["state"];
}

const clients = new Set<Client>();
/** Kullanıcı id -> çevrimiçi bağlantı (hesap başına tek bağlantı). */
const online = new Map<number, Client>();
const lobbies = new Map<string, Lobby>();
let nextLobbyId = 1;

const send = (c: Client, msg: ServerMsg) => {
  if (c.ws.readyState === WebSocket.OPEN) c.ws.send(JSON.stringify(msg));
};

function newCode() {
  let code: string;
  do code = String(Math.floor(10000 + Math.random() * 90000));
  while ([...lobbies.values()].some((l) => l.code === code));
  return code;
}

function createLobby(opts: Omit<Lobby, "id" | "code" | "members" | "startsAt" | "state">): Lobby {
  const lobby: Lobby = { ...opts, id: String(nextLobbyId++), code: newCode(), members: new Set(), startsAt: null, state: "waiting" };
  lobbies.set(lobby.id, lobby);
  return lobby;
}

function ensureSystemLobbies() {
  for (const m of MAPS) {
    const has = [...lobbies.values()].some((l) => l.system && l.mapId === m.id && l.state !== "playing");
    if (!has) {
      createLobby({ name: m.name, mapId: m.id, maxPlayers: 8, bots: 0, difficulty: "normal", isPrivate: false, host: "Sunucu", system: true });
    }
  }
}

function summary(l: Lobby): LobbySummary {
  const map = MAPS.find((m) => m.id === l.mapId)!;
  return {
    id: l.id, difficulty: l.difficulty, code: l.code, name: l.name, mapId: l.mapId, mapName: map.name, mapTag: map.tag,
    host: l.host, players: l.members.size, maxPlayers: l.maxPlayers, bots: l.bots,
    isPrivate: l.isPrivate, startsInMs: l.startsAt === null ? null : Math.max(0, l.startsAt - Date.now()),
    state: l.state,
  };
}

/** Süren maçlar: oyun içindeki ve menüdeki listede "OYUNDA" olarak görünür, katılınamaz. */
const running = new Map<Match, { info: LobbySummary; startedAt: number }>();

/** Açık lobiler + süren maçlar herkese (maçta olanlar dahil) gönderilir. */
function broadcastLobbies() {
  const open = [...lobbies.values()].filter((l) => !l.isPrivate && l.state !== "playing").map(summary);
  const now = Date.now();
  const playing = [...running.values()].filter((r) => !r.info.isPrivate).map((r) => ({ ...r.info, playingForMs: now - r.startedAt }));
  const list = [...open, ...playing];
  for (const c of clients) if (c.name) send(c, { t: "lobbies", lobbies: list });
}

function sendLobbyState(l: Lobby) {
  const members = [...l.members].map((m) => m.name!);
  for (const m of l.members) send(m, { t: "lobby", lobby: summary(l), members });
}

/** Sayaç kuralları: en az 2 katılımcı (insan + bot) olunca sayaç başlar, dolunca kısalır. */
function updateCountdown(l: Lobby) {
  const total = l.members.size + (l.system ? 0 : l.bots);
  const ready = l.system ? l.members.size >= 1 : total >= 2;
  if (!ready) {
    l.startsAt = null;
    l.state = "waiting";
  } else {
    if (l.startsAt === null) l.startsAt = Date.now() + (l.system ? SYSTEM_LOBBY_COUNTDOWN_MS : LOBBY_COUNTDOWN_MS);
    if (total >= l.maxPlayers) l.startsAt = Math.min(l.startsAt, Date.now() + 3_000);
    l.state = "starting";
  }
}

function joinLobby(c: Client, l: Lobby) {
  if (c.guest && c.guestPlayed) return send(c, { t: "error", message: GUEST_LIMIT });
  if (c.lobby) leaveLobby(c);
  if (l.state === "playing") return send(c, { t: "error", message: "Bu maç zaten başladı." });
  if (l.members.size + (l.system ? 0 : l.bots) >= l.maxPlayers) return send(c, { t: "error", message: "Lobi dolu." });
  l.members.add(c);
  c.lobby = l;
  updateCountdown(l);
  sendLobbyState(l);
  broadcastLobbies();
}

function leaveLobby(c: Client) {
  const l = c.lobby;
  if (!l) return;
  l.members.delete(c);
  c.lobby = undefined;
  send(c, { t: "leftLobby" });
  if (l.members.size === 0 && !l.system) lobbies.delete(l.id);
  else {
    if (l.host === c.name && !l.system) l.host = [...l.members][0].name!;
    updateCountdown(l);
    sendLobbyState(l);
  }
  broadcastLobbies();
}

function startMatch(l: Lobby) {
  l.state = "playing";
  const humans = [...l.members];
  // Sistem lobileri boş yerleri botlarla doldurur ki tek başına da oynanabilsin.
  const bots = l.system ? Math.max(1, Math.min(l.maxPlayers, 6) - humans.length) : l.bots;
  const participants = [
    ...humans.map((c) => ({ name: c.name!, isBot: false, send: (m: ServerMsg) => send(c, m), unlocks: [...c.unlocks] })),
    ...Array.from({ length: bots }, () => ({ name: "", isBot: true })),
  ];
  const match = new Match(l.mapId, participants, (m) => endMatch(m, humans), (m, pid) => playerOut(m, humans, pid), l.difficulty);
  matchIds.set(match, db.createMatch(l.mapId, participants.length).catch((e) => {
    console.error("Maç kaydı oluşturulamadı:", e);
    return null;
  }));
  humans.forEach((c, i) => {
    c.match = match;
    c.pid = i + 1;
    c.lobby = undefined;
    if (c.guest) c.guestPlayed = true;
  });
  lobbies.delete(l.id);
  running.set(match, { info: { ...summary(l), state: "playing", players: humans.length, bots, startsInMs: null }, startedAt: Date.now() + SPAWN_PHASE_MS });
  ensureSystemLobbies();
  match.start();
  broadcastLobbies();
}

/** Maç -> veritabanındaki matches.id (kayıt başarısızsa null). */
const matchIds = new WeakMap<Match, Promise<number | null>>();

/** Oyuncunun sonucunu veritabanına yazar; hata maçı etkilemez, sadece loglanır. */
async function saveResult(m: Match, userId: number, result: MatchResult, outcome: db.Outcome) {
  const matchId = await matchIds.get(m);
  if (!matchId) return;
  const y = result.you;
  await db.recordResult(matchId, userId, {
    place: y.place, landPct: y.peakLandPct, maxTroops: y.maxTroops, nations: y.nationsTaken,
    goldEarned: y.goldEarned, outcome,
  }).catch((e) => console.error("Maç sonucu yazılamadı:", e));
}

/** Elenen oyuncu ödülünü hemen alır; maçı izlemeye devam edebilir veya lobiye dönebilir. */
function playerOut(m: Match, humans: Client[], pid: number) {
  const c = humans.find((h) => h.match === m && h.pid === pid);
  if (!c || (!c.user && !c.guest) || m.settled.has(pid)) return;
  m.settled.add(pid);
  const result = m.resultFor(pid);
  // Misafire sonuç ekranı yine gösterilir (kazanacağı para kayıt çağrısında kullanılır) ama hiçbir şey kaydedilmez.
  if (!c.user) return send(c, { t: "matchEnd", result, gold: 0, rr: 0 });
  c.user.gold += result.you.goldEarned;
  send(c, { t: "matchEnd", result, gold: c.user.gold, rr: c.user.rr });
  void saveResult(m, c.user.id, result, "eliminated");
}

/** Maç sürerken (elenmeden) çıkan oyuncu: ödül yok, kayıp sayılır; ülkesini bot devralır. */
function leaveMatch(c: Client) {
  const m = c.match;
  const pid = c.pid;
  if (!m || !pid) return;
  c.match = undefined;
  c.pid = undefined;
  if (c.user && !m.settled.has(pid) && !m.ended) {
    m.settled.add(pid);
    const result = m.resultFor(pid);
    result.you.goldEarned = 0;
    void saveResult(m, c.user.id, result, "left");
  }
  m.leave(pid);
}

function endMatch(m: Match, humans: Client[]) {
  running.delete(m);
  for (const c of humans) {
    if (c.match !== m || (!c.user && !c.guest)) continue;
    const result = m.resultFor(c.pid!);
    if (!c.user) {
      send(c, { t: "matchEnd", result, gold: 0, rr: 0 });
      c.match = undefined;
      c.pid = undefined;
      continue;
    }
    if (!m.settled.has(c.pid!)) {
      m.settled.add(c.pid!);
      c.user.gold += result.you.goldEarned;
      void saveResult(m, c.user.id, result, result.you.won ? "won" : "survived");
    } else result.you.goldEarned = 0; // ödül elendiğinde zaten verildi
    send(c, { t: "matchEnd", result, gold: c.user.gold, rr: c.user.rr });
    c.match = undefined;
    c.pid = undefined;
  }
  const r = m.resultFor(1);
  const winner = r.ranking.find((x) => x.id === r.winnerId)?.name ?? null;
  void matchIds.get(m)?.then((id) => (id ? db.finishMatch(id, winner, r.durationMs) : undefined))
    .catch((e) => console.error("Maç bitişi yazılamadı:", e));
  broadcastLobbies();
}

setInterval(() => {
  const now = Date.now();
  for (const l of [...lobbies.values()]) {
    if (l.state === "starting" && l.startsAt !== null && now >= l.startsAt) startMatch(l);
  }
}, 250);
setInterval(broadcastLobbies, 5_000);

let thumbCache: Record<string, string> | undefined;
const thumbs = () =>
  (thumbCache ??= Object.fromEntries(MAPS.map((m) => [m.id, Buffer.from(getMap(m.id).terrain).toString("base64")])));

// ---------- Hesap ----------

const NAME_RE = /^[\p{L}\p{N}_]{3,16}$/u;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
const MAX_FAILED_LOGINS = 8;
/** Kullanıcı yoksa da hash karşılaştırılır ki yanıt süresinden hesabın varlığı anlaşılmasın. */
const DUMMY_HASH = bcrypt.hashSync("map-wars-dummy", 10);

async function register(c: Client, msg: Extract<ClientMsg, { t: "register" }>) {
  const name = String(msg.name ?? "").trim();
  const email = String(msg.email ?? "").trim().toLowerCase();
  const password = String(msg.password ?? "");
  if (!NAME_RE.test(name)) return send(c, { t: "error", message: "Kullanıcı adı 3-16 karakter olmalı (harf, rakam, _)." });
  if (GUEST_RE.test(name)) return send(c, { t: "error", message: "\"Misafir_\" ile başlayan adlar misafirlere ayrıldı." });
  if (email.length > 254 || !EMAIL_RE.test(email)) return send(c, { t: "error", message: "Geçerli bir e-posta gir." });
  if (password.length < 6 || Buffer.byteLength(password) > 72)
    return send(c, { t: "error", message: "Şifre 6-72 karakter olmalı." });
  const hash = await bcrypt.hash(password, 10);
  try {
    const u = await db.createUser(name, email, hash);
    return loginAs(c, u, await db.createSession(u.id));
  } catch (e) {
    if (db.isDuplicate(e)) return send(c, { t: "error", message: "Bu kullanıcı adı veya e-posta zaten kayıtlı." });
    throw e;
  }
}

const GUEST_RE = /^misafir_/i;
const GUEST_LIMIT = "Misafir olarak bir maç oynayabilirsin. Devam etmek için ücretsiz kayıt ol!";

/** Hesapsız giriş: çevrimiçi kimseyle çakışmayan rastgele "Misafir_1234" adı verilir. */
function guestLogin(c: Client) {
  if (c.name) logout(c, false);
  const taken = new Set([...clients].map((x) => x.name));
  let name: string;
  do name = `Misafir_${Math.floor(1000 + Math.random() * 9000)}`;
  while (taken.has(name));
  c.guest = true;
  c.guestPlayed = false;
  c.name = name;
  send(c, { t: "welcome", protocol: PROTOCOL_VERSION, name, token: "", guest: true, unlocks: [], gold: 0, rr: 0, maps: mapInfos(), thumbs: thumbs() });
  broadcastLobbies();
}

async function login(c: Client, msg: Extract<ClientMsg, { t: "login" }>) {
  if (c.failedLogins >= MAX_FAILED_LOGINS) return send(c, { t: "error", message: "Çok fazla hatalı deneme. Sayfayı yenile." });
  const u = await db.findUser(String(msg.login ?? "").trim());
  const ok = await bcrypt.compare(String(msg.password ?? ""), u?.password_hash ?? DUMMY_HASH);
  if (!u || !ok) {
    c.failedLogins++;
    return send(c, { t: "error", message: "Kullanıcı adı/e-posta veya şifre hatalı." });
  }
  return loginAs(c, u, await db.createSession(u.id));
}

async function resume(c: Client, token: string) {
  const u = token ? await db.userBySession(token) : undefined;
  if (!u) return send(c, { t: "loggedOut", message: "Oturumun sona erdi, tekrar giriş yap." });
  return loginAs(c, u, token);
}

async function loginAs(c: Client, u: db.UserRow, token: string) {
  const unlocks = await db.getUnlocks(u.id);
  // Misafir de olsa önceki kimlik (lobi/maç dahil) bırakılır.
  if (c.name) logout(c, false);
  // Hesap başına tek bağlantı: eski oturum kapatılır (istemci 4001 kodunda yeniden bağlanmaz).
  const old = online.get(u.id);
  if (old && old !== c) {
    send(old, { t: "loggedOut", message: "Hesabına başka bir yerden giriş yapıldı." });
    old.ws.close(4001, "replaced");
    disconnect(old);
  }
  c.user = { id: u.id, gold: u.gold, rr: u.rr };
  c.name = u.username;
  c.token = token;
  c.unlocks = unlocks;
  online.set(u.id, c);
  send(c, { t: "welcome", protocol: PROTOCOL_VERSION, name: u.username, token, unlocks, gold: u.gold, rr: u.rr, maps: mapInfos(), thumbs: thumbs() });
  broadcastLobbies();
  void notifyFriends(u.id);
}

function logout(c: Client, endSession: boolean) {
  if (!c.name) return;
  if (c.lobby) leaveLobby(c);
  leaveMatch(c);
  const u = c.user, token = c.token;
  c.user = c.name = c.token = undefined;
  c.guest = false;
  c.unlocks = [];
  if (!u) return;
  if (endSession && token) void db.deleteSession(token).catch((e) => console.error("Oturum silinemedi:", e));
  if (online.get(u.id) === c) online.delete(u.id);
  void notifyFriends(u.id);
}

/** Bağlantı koptuğunda: lobiden/maçtan çık, arkadaşlara çevrimdışı bildir. */
function disconnect(c: Client) {
  if (!clients.delete(c)) return;
  logout(c, false);
}

// ---------- Arkadaşlar ----------

async function friendList(userId: number): Promise<FriendInfo[]> {
  return (await db.friendships(userId)).map(({ id, ...f }) => {
    const oc = f.status === "friend" ? online.get(id) : undefined;
    return { ...f, online: !!oc, inMatch: !!oc?.match };
  });
}

async function sendFriends(c: Client) {
  if (c.user) send(c, { t: "friends", friends: await friendList(c.user.id) });
}

/** Kullanıcının (ve çevrimiçi arkadaşlarının/isteklilerinin) listesini tazeler. */
async function notifyFriends(userId: number) {
  try {
    const self = online.get(userId);
    if (self) await sendFriends(self);
    for (const f of await db.friendships(userId)) {
      const oc = online.get(f.id);
      if (oc) await sendFriends(oc);
    }
  } catch (e) {
    console.error("Arkadaş listesi gönderilemedi:", e);
  }
}

async function friendAction(c: Client, msg: Extract<ClientMsg, { t: "friendAdd" | "friendAccept" | "friendRemove" }>) {
  const me = c.user!;
  const name = String(msg.name ?? "").trim();
  if (msg.t === "friendAdd") {
    const { result, targetId } = await db.friendRequest(me.id, name);
    const text: Record<db.FriendRequestResult, string> = {
      sent: `${name} kullanıcısına arkadaşlık isteği gönderildi.`,
      accepted: `${name} artık arkadaşın.`,
      already: "Zaten arkadaşsınız veya istek bekliyor.",
      notFound: "Bu adla bir oyuncu yok.",
      self: "Kendini arkadaş ekleyemezsin.",
    };
    send(c, { t: "error", message: text[result] });
    if (targetId) await notifyFriends(me.id);
    return;
  }
  const otherId = await db.userIdByName(name);
  if (!otherId) return send(c, { t: "error", message: "Bu adla bir oyuncu yok." });
  if (msg.t === "friendAccept") {
    if (!(await db.acceptFriend(me.id, otherId))) return send(c, { t: "error", message: "Bekleyen istek bulunamadı." });
  } else await db.removeFriend(me.id, otherId);
  await notifyFriends(me.id);
  // Silinen arkadaş artık listemizde olmadığından ona ayrıca haber verilir.
  const oc = online.get(otherId);
  if (oc) await sendFriends(oc);
}

// ---------- Mesaj işleme ----------

async function handle(c: Client, msg: ClientMsg) {
  switch (msg.t) {
    case "register":
      return register(c, msg);
    case "login":
      return login(c, msg);
    case "resume":
      return resume(c, String(msg.token ?? ""));
    case "guest":
      return guestLogin(c);
  }
  if (!c.name) return send(c, { t: "error", message: "Önce giriş yap." });
  if (msg.t === "logout") {
    logout(c, true);
    return send(c, { t: "loggedOut" });
  }
  // Lobi ve maç misafirlere açık; hesap gerektirenler aşağıdaki ikinci switch'te.
  switch (msg.t) {
    case "listLobbies":
      return broadcastLobbies();
    case "createLobby": {
      if (c.match) return;
      if (c.guest && c.guestPlayed) return send(c, { t: "error", message: GUEST_LIMIT });
      const maxPlayers = Math.min(24, Math.max(2, Math.floor(msg.maxPlayers) || 6));
      const bots = Math.min(maxPlayers - 1, Math.max(0, Math.floor(msg.bots) || 0));
      const name = String(msg.name ?? "").trim().slice(0, 32) || `${c.name} lobisi`;
      const mapId = MAPS.some((m) => m.id === msg.mapId) ? msg.mapId : MAPS[0].id;
      const difficulty = msg.difficulty && msg.difficulty in BOT_LEVELS ? msg.difficulty : "normal";
      const l = createLobby({ name, mapId, maxPlayers, bots, difficulty, isPrivate: !!msg.isPrivate, host: c.name!, system: false });
      return joinLobby(c, l);
    }
    case "joinLobby": {
      // Maç sırasında başka bir lobiye katılmak: önce bu maçtan çıkılır (ülkeyi bot devralır).
      if (c.match) leaveMatch(c);
      const l = msg.id ? lobbies.get(msg.id) : [...lobbies.values()].find((x) => x.code === String(msg.code).trim());
      if (!l) return send(c, { t: "error", message: "Lobi bulunamadı." });
      return joinLobby(c, l);
    }
    case "leaveLobby":
      return leaveLobby(c);
    case "startNow": {
      const l = c.lobby;
      if (!l || l.system || l.host !== c.name) return;
      if (l.members.size + l.bots < 2) return send(c, { t: "error", message: "Başlamak için en az 2 oyuncu (bot dahil) gerekli." });
      return startMatch(l);
    }
    // İstemciden gelen sayılar her zaman sayıya çevrilir; geçersizler maç tarafında reddedilir.
    case "spawn":
      return c.match?.spawn(c.pid!, Number(msg.x), Number(msg.y));
    case "attack":
      return c.match?.attack(c.pid!, Number(msg.x), Number(msg.y), Number(msg.ratio));
    case "ability":
      if (c.match && !c.match.ability(c.pid!, msg.id, Number(msg.x) || 0, Number(msg.y) || 0))
        send(c, { t: "error", message: "Bunu şu an yapamazsın (kredi, menzil veya konum)." });
      return;
    case "ally":
      if (!["propose", "accept", "reject", "break"].includes(msg.action)) return;
      return c.match?.ally(c.pid!, Number(msg.target), msg.action);
    case "leaveMatch": {
      if (!c.match) return;
      leaveMatch(c);
      return broadcastLobbies();
    }
  }
  if (!c.user) return send(c, { t: "error", message: "Bunun için hesap gerekli — ücretsiz kayıt ol!" });
  switch (msg.t) {
    case "profile": {
      const p = await db.profile(String(msg.name ?? c.name));
      if (!p) return send(c, { t: "error", message: "Oyuncu bulunamadı." });
      return send(c, { t: "profile", profile: p });
    }
    case "friends":
      return sendFriends(c);
    case "friendAdd":
    case "friendAccept":
    case "friendRemove":
      return friendAction(c, msg);
    case "buyUnlock": {
      const def = ABILITIES.find((a) => a.id === msg.id);
      if (!def || def.price === undefined) return send(c, { t: "error", message: "Bu eşya satılmıyor." });
      if (c.unlocks.includes(def.id)) return send(c, { t: "error", message: "Bu zaten sende var." });
      const r = await db.buyUnlock(c.user.id, def.id, def.price);
      c.user.gold = r.gold;
      if (!r.ok) return send(c, { t: "error", message: `Yeterli paran yok (💵${def.price} gerekli).` });
      c.unlocks.push(def.id);
      // Maç sırasında alınırsa bir sonraki maçta kullanılabilir.
      return send(c, { t: "unlocked", id: def.id, unlocks: c.unlocks, gold: r.gold });
    }
  }
}

// ---------- HTTP + WS ----------

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".map": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp",
};

/** Temiz adresler: "/" tanıtım sayfası, "/oyna" doğrudan oyun (CrazyGames/YouTube Playables gömmesi için). */
const ROUTES: Record<string, string> = { "/": "/landing.html", "/oyna": "/index.html" };

/**
 * Yayındaki sürüm bilgisi (https://mapwars.online/version): güncellemeden sonra sunucunun gerçekten yeni
 * kodla yeniden başladığını doğrulamak için. `assets`, derlenmiş istemci dosyalarının özetidir; HTML'deki
 * app.js/style.css adreslerine ?v= olarak eklenir ki tarayıcı ve hosting önbelleği eski dosyayı vermesin.
 */
const VERSION = (() => {
  let commit = process.env.APP_COMMIT ?? "";
  try { commit ||= readFileSync(join(db.ROOT, "dist", "commit.txt"), "utf8").trim(); } catch {}
  try { commit ||= execSync("git rev-parse --short HEAD", { cwd: db.ROOT, stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch {}
  const h = createHash("sha1");
  for (const f of ["app.js", "style.css", "landing.js", "landing.css"]) {
    try { h.update(readFileSync(join(PUBLIC, f))); } catch {}
  }
  return { commit: commit || "bilinmiyor", protocol: PROTOCOL_VERSION, assets: h.digest("hex").slice(0, 10), startedAt: new Date().toISOString() };
})();
const VERSIONED = /(src|href)="(app\.js|style\.css|landing\.js|landing\.css)"/g;

/** JSON yanıtı; istemci destekliyorsa gzip'lenir (arazi verisi çok iyi sıkışır). `gz` önceden sıkıştırılmış hâli. */
function sendJson(req: IncomingMessage, res: ServerResponse, raw: string, maxAge: number, gz?: Buffer) {
  const gzip = /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""));
  res.writeHead(200, {
    "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${maxAge}`, vary: "accept-encoding",
    ...(gzip ? { "content-encoding": "gzip" } : {}),
  });
  res.end(gzip ? (gz ?? gzipSync(raw)) : raw);
}

let mapsJson: { raw: string; gz: Buffer } | undefined;
function siteMaps() {
  if (!mapsJson) {
    const raw = JSON.stringify({ maps: mapInfos(), thumbs: thumbs() } satisfies SiteMaps);
    mapsJson = { raw, gz: gzipSync(raw) };
  }
  return mapsJson;
}

/** İstatistikler 30 sn önbellekte tutulur ki tanıtım sayfası trafiği veritabanını yormasın. */
let statsCache: { at: number; data: Promise<Omit<SiteStats, "online">> } | undefined;
async function siteStats(): Promise<SiteStats> {
  if (!statsCache || Date.now() - statsCache.at > 30_000) {
    statsCache = { at: Date.now(), data: db.siteStats() };
    statsCache.data.catch(() => (statsCache = undefined));
  }
  const online = [...clients].filter((c) => c.name).length;
  return { ...(await statsCache.data), online };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  try {
    if (url.pathname === "/api/maps") {
      const m = siteMaps();
      return sendJson(req, res, m.raw, 3600, m.gz);
    }
    if (url.pathname === "/api/stats") return sendJson(req, res, JSON.stringify(await siteStats()), 30);
    if (url.pathname === "/version") return sendJson(req, res, JSON.stringify(VERSION), 0);
  } catch (e) {
    console.error("API hatası:", e);
    return res.writeHead(500, { "content-type": "application/json" }).end('{"error":"sunucu"}');
  }
  // "/oyna/" gibi sondaki eğik çizgi göreli yolları (style.css, app.js) bozmasın diye yönlendirilir.
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
    return res.writeHead(301, { location: url.pathname.replace(/\/+$/, "") + url.search }).end();
  }
  const path = normalize(ROUTES[url.pathname] ?? url.pathname).replace(/^(\.\.[/\\])+/, "");
  try {
    let body: Buffer | string = await readFile(join(PUBLIC, path));
    // HTML'deki oyun dosyalarına sürüm eklenir; her yayında adres değiştiği için eski dosya önbellekten gelmez.
    if (extname(path) === ".html") body = body.toString("utf8").replace(VERSIONED, `$1="$2?v=${VERSION.assets}"`);
    res.writeHead(200, {
      "content-type": MIME[extname(path)] ?? "application/octet-stream",
      // Tarayıcı ve araya giren önbellekler (LiteSpeed, Cloudflare) her seferinde sunucuya sorsun.
      "cache-control": "no-cache",
    });
    res.end(body);
  } catch {
    res.writeHead(404).end("Bulunamadı");
  }
});

const wss = new WebSocketServer({ server, path: "/ws" });
wss.on("connection", (ws) => {
  const c: Client = { ws, unlocks: [], failedLogins: 0 };
  clients.add(c);
  ws.on("message", async (data) => {
    try {
      await handle(c, JSON.parse(String(data)));
    } catch (e) {
      console.error("Mesaj işlenemedi:", e);
      send(c, { t: "error", message: "Sunucu hatası, tekrar dene." });
    }
  });
  ws.on("close", () => disconnect(c));
});

try {
  await db.pool.query("SELECT 1 FROM users LIMIT 1");
} catch (e) {
  console.error("MySQL'e bağlanılamadı veya şema eksik (.env ve `npm run db:init`):", (e as Error).message);
  process.exit(1);
}
// Beklenmeyen bir hata bütün oyuncuların bağlantısını koparmasın: loglanır, sunucu çalışmaya devam eder.
process.on("uncaughtException", (e) => console.error("Yakalanmamış hata:", e));
process.on("unhandledRejection", (e) => console.error("Yakalanmamış promise hatası:", e));

ensureSystemLobbies();
server.listen(PORT, () => console.log(`Map Wars sunucusu: http://localhost:${PORT}`));
