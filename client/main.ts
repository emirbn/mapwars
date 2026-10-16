// Arayüz akışı: giriş/kayıt -> menü/lobiler -> bekleme odası -> maç -> zafer ekranı.
import {
  ABILITIES, ALLY_REQUEST_MS, ATTACK_SIZES, PROTOCOL_VERSION, BOT_LEVELS, BotDifficulty, AbilityDef, ClientMsg, FriendInfo, LobbySummary, MapInfo, MatchResult, NO_OWNER, PlayerStat,
  Profile, ServerMsg, TERRAIN_NAMES, Terrain, WIN_LAND_RATIO, abilityCost, isLocked, AIR_SITE_MAX_LVL, AIR_RELOAD_MS, airRadius, airUpgradeCost,
} from "../shared/protocol.js";
import { MapView, decodeTerrain, drawThumb, fmt } from "./mapview.js";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- Durum ----------
let ws: WebSocket;
let me = { name: "", gold: 0, rr: 0, unlocks: [] as string[], guest: false };
/** Misafir girişi isteniyor mu (tanıtım sayfasından "?misafir=1" ile ya da giriş ekranındaki butonla). */
let wantGuest = new URLSearchParams(location.search).has("misafir");
/** Misafir bu bağlantıda maçını oynadı mı (misafirler tek maç oynar). */
let guestPlayed = false;
let maps: MapInfo[] = [];
const thumbs = new Map<string, Uint8Array>();
let lobbies: LobbySummary[] = [];
let lobbiesAt = Date.now();
let featuredIdx = 0;
let currentLobby: { lobby: LobbySummary; members: string[]; at: number } | null = null;

let view: MapView | null = null;
let players: PlayerStat[] = [];
let youId = 0;
let phase: "spawn" | "battle" = "spawn";
let spawnEndsAt = 0;
let clockOffset = 0;
let elapsedMs = 0;
let ratioIdx = 3; // %50
let landTiles = 1;
let matchOver = false;
/** Elendikten sonra izleyici modunda mıyız? */
let outOfMatch = false;
/** Haritaya tıklanınca kullanılacak yetenek (şehir/silah). */
let armed: AbilityDef | null = null;
/** Benimle ittifaklı oyuncular. */
let allies = new Set<number>();
/** Dükkandan açılmış yetenekler (maç başında sunucudan gelir). */
let myUnlocks: string[] = [];
let hover: { x: number; y: number } | null = null;
let friends: FriendInfo[] = [];
/** Açık modal hangi listeyi gösteriyor (sunucudan güncelleme gelince yeniden çizilir). */
let openPanel: "friends" | "profile" | null = null;
/** Bağlantı yokken gönderilen giriş/kayıt isteği; bağlanınca gönderilir. */
let pendingAuth: ClientMsg | null = null;

const TOKEN_KEY = "mapwars:token";
const getToken = () => { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } };
const setToken = (t: string | null) => {
  try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch {}
};

// ---------- Ağ ----------
function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onmessage = (e) => onMessage(JSON.parse(e.data));
  ws.onopen = () => {
    const token = getToken();
    if (pendingAuth) send(pendingAuth);
    else if (wantGuest) send({ t: "guest" });
    else if (token) send({ t: "resume", token });
    pendingAuth = null;
  };
  ws.onclose = (e) => {
    me.name = "";
    // 4001: hesaba başka yerden girildi; otomatik bağlanmak öbür oturumu düşürürdü.
    if (e.code === 4001) return;
    toast("Bağlantı koptu, yeniden bağlanılıyor...");
    setTimeout(connect, 1500);
  };
}
const send = (m: ClientMsg) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));
function sendAuth(m: ClientMsg) {
  if (ws.readyState === WebSocket.OPEN) return send(m);
  pendingAuth = m;
  if (ws.readyState === WebSocket.CLOSED) connect();
}

function onMessage(m: ServerMsg) {
  switch (m.t) {
    case "welcome":
      checkProtocol(m.protocol);
      me = { name: m.name, gold: m.gold, rr: m.rr, unlocks: m.unlocks, guest: !!m.guest };
      maps = m.maps;
      for (const [id, b64] of Object.entries(m.thumbs)) thumbs.set(id, decodeTerrain(b64));
      // Misafirin token'ı yok; varsa önceki hesabın token'ı silinmez.
      if (!m.guest) {
        setToken(m.token);
        wantGuest = false;
        // Kayıttan sonra sayfa yenilenirse misafir değil hesap oturumu açılsın.
        if (location.search.includes("misafir")) history.replaceState(null, "", location.pathname);
      }
      guestPlayed = false;
      document.body.classList.toggle("guest", me.guest);
      document.querySelectorAll<HTMLFormElement>(".auth-form").forEach((f) => f.reset());
      $("me-name").textContent = m.name;
      $("me-gold").textContent = m.gold.toLocaleString("tr-TR");
      show("screen-menu");
      return;
    case "unlocked": {
      me.unlocks = m.unlocks;
      me.gold = m.gold;
      $("me-gold").textContent = m.gold.toLocaleString("tr-TR");
      const a = ABILITIES.find((x) => x.id === m.id);
      toast(`${a?.name ?? m.id} açıldı! ${view ? "Bir sonraki maçta kullanabilirsin." : ""}`);
      if (!$("modal").classList.contains("hidden") && $("shop-list")) openShop();
      return;
    }
    case "notice":
      toast(m.message);
      return;
    case "allyRequest":
      showAllyRequest(m.from, m.name);
      return;
    case "error":
      if ($("screen-name").classList.contains("active")) $("name-error").textContent = m.message;
      // Maçını oynamış misafir yeni lobiye girmeye çalışırsa: kayıt çağrısı.
      else if (me.guest && guestPlayed) guestCta("Yeni bir maç");
      else toast(m.message);
      return;
    case "loggedOut":
      if (!me.guest) setToken(null);
      me.guest = wantGuest = false;
      document.body.classList.remove("guest");
      me.name = "";
      friends = [];
      currentLobby = null;
      view = null;
      closeModal();
      $("victory").classList.add("hidden");
      $("name-error").textContent = m.message ?? "";
      show("screen-name");
      return;
    case "profile":
      if (openPanel === "profile") renderProfile(m.profile);
      return;
    case "friends":
      friends = m.friends;
      renderFriendsBadge();
      if (openPanel === "friends") renderFriends();
      return;
    case "lobbies":
      lobbies = m.lobbies;
      lobbiesAt = Date.now();
      renderMenu();
      if ($("games-list")) renderGamesList();
      return;
    case "lobby":
      // Maçın içinden başka bir lobiye katıldıysa oyun ekranı kapatılır.
      if (view) { view = null; $("victory").classList.add("hidden"); }
      currentLobby = { lobby: m.lobby, members: m.members, at: Date.now() };
      closeModal();
      renderLobbyRoom();
      show("screen-lobby");
      return;
    case "leftLobby":
      currentLobby = null;
      show("screen-menu");
      return;
    case "matchStart":
      startMatch(m);
      return;
    case "tick": {
      if (!view) return;
      // Eski bir sunucu yeni alanları göndermeyebilir: eksik alanlar boş sayılır, oyun çökmez.
      const L = <T,>(a: T[] | undefined) => a ?? [];
      const alliances = L(m.alliances);
      allies = new Set<number>();
      for (let k = 0; k < alliances.length; k += 2) {
        const [a, b] = [alliances[k], alliances[k + 1]];
        if (a === youId) allies.add(b);
        else if (b === youId) allies.add(a);
      }
      view.allies = allies;
      view.applyChanges(L(m.changes));
      view.applyTerrain(L(m.terrainChanges));
      view.setCities(L(m.cities), L(m.turrets), L(m.airSites), 4);
      view.setFlights(L(m.flights), m.serverNow ?? Date.now());
      view.setNaval(L(m.ports), L(m.forts), L(m.ships), L(m.boats));
      view.setRails(L(m.rails), L(m.trains));
      view.setAttacks(L(m.attacks));
      view.addIncomes(L(m.incomes));
      view.addBlasts(L(m.events));
      players = m.players;
      view.setPlayers(players);
      for (const e of L(m.events)) {
        if (e.target !== youId || e.miss) continue;
        toast(e.intercepted ? "Hava savunman bir saldırıyı düşürdü! 🛡" : "Saldırı altındasın! 💥");
      }
      // Savaş başlarken kamera oyuncunun ülkesine yaklaşır (yakın, büyük harita görünümü).
      if (phase === "spawn" && m.phase === "battle") {
        const c = view.centroidOf(youId);
        if (c) view.focusOn(c.x, c.y, 60);
      }
      phase = m.phase;
      elapsedMs = m.elapsedMs;
      updateHud();
      return;
    }
    case "matchEnd":
      me.gold = m.gold;
      me.rr = m.rr;
      $("me-gold").textContent = m.gold.toLocaleString("tr-TR");
      // Elenip izlemeye devam edenlere maç sonu sadece kısa bir bildirim olarak gelir.
      if (outOfMatch && m.result.ended && $("victory").classList.contains("hidden")) {
        matchOver = true;
        const w = m.result.ranking.find((x) => x.id === m.result.winnerId);
        toast(`Maç bitti: ${w?.name ?? "kimse"} kazandı`);
        return;
      }
      showVictory(m.result);
      return;
  }
}

/**
 * Sunucu bu oyun dosyasından farklı bir sürümdeyse kalıcı bir uyarı gösterilir. Genelde yayından sonra
 * sunucu yeniden başlamadığında (ya da tarayıcı eski dosyayı önbellekten verdiğinde) olur.
 */
function checkProtocol(server: number | undefined) {
  document.getElementById("version-warning")?.remove();
  if (server === PROTOCOL_VERSION) return;
  const el = document.createElement("div");
  el.id = "version-warning";
  el.className = "version-warning";
  el.innerHTML = `Oyun ile sunucu sürümü uyuşmuyor (oyun v${PROTOCOL_VERSION}, sunucu ${server ? `v${server}` : "eski"}).
    Sayfayı yenile; düzelmezse sunucu yeniden başlatılmalı. <button class="btn small primary">YENİLE</button>`;
  el.querySelector("button")!.addEventListener("click", () => location.reload());
  document.body.append(el);
}

// ---------- Ekran yardımcıları ----------
function show(id: string) {
  document.querySelectorAll(".screen").forEach((s) => s.classList.toggle("active", s.id === id));
}
let toastTimer = 0;
function toast(text: string) {
  const t = $("toast");
  t.textContent = text;
  t.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.add("hidden"), 2500);
}
function openModal(html: string) {
  openPanel = null;
  $("modal-box").innerHTML = html;
  $("modal").classList.remove("hidden");
}
function closeModal() {
  $("modal").classList.add("hidden");
  openPanel = null;
}
$("modal").addEventListener("click", (e) => { if (e.target === $("modal")) closeModal(); });

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmtSecs = (ms: number) => {
  const s = Math.ceil(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)} dakika ${s % 60} saniye` : `${s}s`;
};
const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
function thumbCanvas(mapId: string) {
  const c = document.createElement("canvas");
  const info = maps.find((x) => x.id === mapId);
  const t = thumbs.get(mapId);
  if (info && t) drawThumb(c, t, info.width, info.height);
  return c;
}
function startsIn(l: LobbySummary) {
  if (l.startsInMs === null) return "Bekliyor";
  return fmtSecs(Math.max(0, l.startsInMs - (Date.now() - lobbiesAt)));
}

// ---------- 1. Giriş / kayıt ----------
function authTab(register: boolean) {
  $("tab-login").classList.toggle("on", !register);
  $("tab-register").classList.toggle("on", register);
  $("login-form").classList.toggle("hidden", register);
  $("register-form").classList.toggle("hidden", !register);
  $("name-error").textContent = "";
}
$("tab-login").addEventListener("click", () => authTab(false));
$("tab-register").addEventListener("click", () => authTab(true));
$("login-form").addEventListener("submit", (e) => {
  e.preventDefault();
  $("name-error").textContent = "";
  const fd = new FormData(e.target as HTMLFormElement);
  wantGuest = false;
  sendAuth({ t: "login", login: String(fd.get("login")).trim(), password: String(fd.get("password")) });
});
$("register-form").addEventListener("submit", (e) => {
  e.preventDefault();
  $("name-error").textContent = "";
  const fd = new FormData(e.target as HTMLFormElement);
  wantGuest = false;
  sendAuth({
    t: "register", name: String(fd.get("name")).trim(), email: String(fd.get("email")).trim(),
    password: String(fd.get("password")),
  });
});
$("btn-logout").addEventListener("click", () => send({ t: "logout" }));
$("btn-guest").addEventListener("click", () => {
  $("name-error").textContent = "";
  wantGuest = true;
  sendAuth({ t: "guest" });
});

// ---------- Misafir: kayıt çağrısı ----------
/** Misafirin bağlantısı açık kalır; kayıt/giriş aynı bağlantıda yapılınca sunucu misafir kimliğini bırakır. */
function goRegister() {
  wantGuest = false;
  closeModal();
  $("victory").classList.add("hidden");
  if (view) send({ t: "leaveMatch" });
  view = null;
  if (currentLobby) send({ t: "leaveLobby" });
  show("screen-name");
  authTab(true);
}
/** Hesap gerektiren bir şeye (dükkan, arkadaşlar, profil, ikinci maç) tıklayan misafire kayıt önerisi. */
function guestCta(what: string) {
  openModal(`<h2>HESAP GEREKLİ</h2>
    <p style="text-align:center">${esc(what)} için ücretsiz bir hesap aç.<br>
    <span class="muted">Kazandığın para, istatistiklerin ve arkadaşların saklanır.</span></p>
    <div class="row" style="margin-top:16px"><button class="btn dark" id="m-back">KAPAT</button>
    <button class="btn primary" id="m-register">KAYIT OL</button></div>`);
  $("m-back").addEventListener("click", closeModal);
  $("m-register").addEventListener("click", goRegister);
}
$("btn-guest-register").addEventListener("click", goRegister);
$("v-register").addEventListener("click", goRegister);

// ---------- Profil ----------
const OUTCOME: Record<Profile["matches"][number]["outcome"], string> = {
  won: "🏆 Zafer", survived: "Hayatta kaldı", eliminated: "💀 Elendi", left: "Ayrıldı",
};

function showProfile(name?: string) {
  openModal(`<h2>PROFİL</h2><p class="muted" style="text-align:center">Yükleniyor...</p>`);
  openPanel = "profile";
  send({ t: "profile", name });
}

function renderProfile(p: Profile) {
  const played = p.wins + p.losses;
  const rows = p.matches.map((x) => `<tr>
      <td>${new Date(x.at).toLocaleString("tr-TR", { dateStyle: "short", timeStyle: "short" })}</td>
      <td>${esc(maps.find((m) => m.id === x.mapId)?.name ?? x.mapId)}</td>
      <td class="${x.outcome === "won" ? "won" : ""}">#${x.place} / ${x.of}</td>
      <td>${x.landPct.toFixed(1)}%</td>
      <td>${x.goldEarned ? `+${x.goldEarned}` : "–"}</td>
      <td>${OUTCOME[x.outcome]}</td></tr>`).join("");
  $("modal-box").innerHTML = `<h2>${esc(p.name)}</h2>
    <p class="muted" style="text-align:center;margin-top:-8px">Katılım: ${new Date(p.createdAt).toLocaleDateString("tr-TR")} · ${p.rr} RR</p>
    <div class="pstats">
      <div><b>${p.wins}</b><small>ZAFER</small></div>
      <div><b>${p.deaths}</b><small>ELENME</small></div>
      <div><b>${played}</b><small>MAÇ</small></div>
      <div><b style="color:var(--gold)">💵 ${p.gold.toLocaleString("tr-TR")}</b><small>TOPLAM PARA</small></div>
    </div>
    <h3>Maç geçmişi</h3>
    ${rows ? `<table class="history"><thead><tr><th>TARİH</th><th>HARİTA</th><th>SIRA</th><th>ZİRVE TOPRAK</th><th>PARA</th><th>SONUÇ</th></tr></thead><tbody>${rows}</tbody></table>`
      : `<p class="muted">Henüz maç yok.</p>`}
    <div class="row" style="margin-top:16px"><button class="btn dark" id="m-back">KAPAT</button></div>`;
  $("m-back").addEventListener("click", closeModal);
}
$("btn-profile").addEventListener("click", () => (me.guest ? guestCta("Profil") : showProfile()));

// ---------- Arkadaşlar ----------
function renderFriendsBadge() {
  const n = friends.filter((f) => f.status === "incoming").length;
  $("friends-badge").textContent = String(n);
  $("friends-badge").classList.toggle("hidden", n === 0);
}

function showFriends() {
  openModal(`<h2>ARKADAŞLAR</h2>
    <form class="friend-add" id="friend-form">
      <input name="name" maxlength="16" placeholder="Kullanıcı adı" autocomplete="off" required />
      <button class="btn primary small">EKLE</button>
    </form>
    <div id="friend-list"></div>
    <div class="row" style="margin-top:16px"><button class="btn dark" id="m-back">KAPAT</button></div>`);
  openPanel = "friends";
  $("m-back").addEventListener("click", closeModal);
  $("friend-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target as HTMLFormElement;
    send({ t: "friendAdd", name: String(new FormData(f).get("name")).trim() });
    f.reset();
  });
  renderFriends();
  send({ t: "friends" });
}

function renderFriends() {
  const el = $("friend-list");
  const order = { incoming: 0, friend: 1, outgoing: 2 };
  const list = [...friends].sort((a, b) => order[a.status] - order[b.status] || Number(b.online) - Number(a.online));
  if (!list.length) {
    el.innerHTML = `<p class="muted">Henüz arkadaşın yok. Kullanıcı adıyla ekle!</p>`;
    return;
  }
  el.innerHTML = list.map((f) => {
    const state = f.status === "incoming" ? "Sana istek gönderdi"
      : f.status === "outgoing" ? "İstek gönderildi"
      : f.inMatch ? "Maçta" : f.online ? "Çevrimiçi" : "Çevrimdışı";
    const dot = f.status !== "friend" ? "" : f.inMatch ? "match" : f.online ? "on" : "";
    const actions = f.status === "incoming"
      ? `<button class="btn primary small" data-act="accept">KABUL ET</button><button class="btn dark small" data-act="remove">REDDET</button>`
      : f.status === "outgoing" ? `<button class="btn dark small" data-act="remove">GERİ ÇEK</button>`
      : `<button class="btn dark small" data-act="remove">SİL</button>`;
    return `<div class="friend-row" data-name="${esc(f.name)}"><span class="dot ${dot}"></span>
      <button class="nm" data-act="profile" title="Profili gör">${esc(f.name)}</button>
      <small class="muted">${state}</small>${actions}</div>`;
  }).join("");
  el.querySelectorAll<HTMLButtonElement>("[data-act]").forEach((b) => b.addEventListener("click", () => {
    const name = b.closest<HTMLElement>(".friend-row")!.dataset.name!;
    if (b.dataset.act === "accept") send({ t: "friendAccept", name });
    else if (b.dataset.act === "remove") send({ t: "friendRemove", name });
    else showProfile(name);
  }));
}
$("btn-friends").addEventListener("click", () => (me.guest ? guestCta("Arkadaş listesi") : showFriends()));

// ---------- 2. Menü ----------
function lobbyCard(el: HTMLElement, l: LobbySummary | undefined, featured = false) {
  el.innerHTML = "";
  el.classList.toggle("empty", !l);
  if (!l) {
    el.textContent = "Açık lobi yok — bir tane oluştur!";
    return;
  }
  el.append(thumbCanvas(l.mapId));
  el.insertAdjacentHTML("beforeend", `
    <div class="shade"></div>
    <button class="join">KATIL</button>
    <span class="time" data-lobby="${l.id}">${startsIn(l)}</span>
    <span class="count">${l.players + l.bots} / ${l.maxPlayers}</span>
    <div class="info"><h3>${esc(l.name)}</h3><span class="tag">${esc(l.mapTag)}</span> <span class="tag diff-${l.difficulty}">BOT: ${BOT_LEVELS[l.difficulty]?.name ?? ""}</span></div>
    ${featured ? `<button class="arrow l">&lt;</button><button class="arrow r">&gt;</button>` : ""}`);
  el.querySelector(".join")!.addEventListener("click", () => send({ t: "joinLobby", id: l.id }));
  el.querySelector(".arrow.l")?.addEventListener("click", () => { featuredIdx--; renderMenu(); });
  el.querySelector(".arrow.r")?.addEventListener("click", () => { featuredIdx++; renderMenu(); });
}

function renderMenu() {
  // Menü kartlarında sadece katılınabilir lobiler; süren maçlar "Tüm oyunlar" listesinde.
  const open = lobbies.filter((l) => l.state !== "playing");
  const n = open.length;
  const f = n ? ((featuredIdx % n) + n) % n : 0;
  lobbyCard($("featured"), open[f], true);
  lobbyCard($("side-1"), n > 1 ? open[(f + 1) % n] : undefined);
  lobbyCard($("side-2"), n > 2 ? open[(f + 2) % n] : undefined);
  const playing = lobbies.length - n;
  $("more-count").textContent = [n > 3 ? `+${n - 3} DAHA` : "", playing ? `${playing} MAÇ SÜRÜYOR` : ""].filter(Boolean).join(" · ");
}

setInterval(() => {
  document.querySelectorAll<HTMLElement>("[data-lobby]").forEach((el) => {
    const l = lobbies.find((x) => x.id === el.dataset.lobby);
    if (l) el.textContent = startsIn(l);
  });
  if (currentLobby) renderLobbyTimer();
}, 250);

/** Açık lobiler ve süren maçlar listesi (menüden "Tüm oyunlar", oyun içinden "Lobiler"). */
function openGamesList() {
  openModal(`<h2>${view ? "LOBİLER" : "TÜM OYUNLAR"}</h2><div class="games-list" id="games-list"></div>
    <div class="row" style="margin-top:16px"><button class="btn dark" id="m-back">${view ? "OYUNA DÖN" : "GERİ"}</button></div>`);
  renderGamesList();
  $("m-back").addEventListener("click", closeModal);
}

function renderGamesList() {
  const list = $("games-list");
  list.innerHTML = "";
  if (!lobbies.length) list.innerHTML = `<p class="muted">Şu an açık oyun yok.</p>`;
  // Önce katılınabilir lobiler (başlamaya en yakın), sonra süren maçlar.
  const sorted = [...lobbies].sort((a, b) => Number(a.state === "playing") - Number(b.state === "playing"));
  for (const l of sorted) {
    const playing = l.state === "playing";
    const row = document.createElement("div");
    row.className = `game-row${playing ? " playing" : ""}`;
    row.append(thumbCanvas(l.mapId));
    row.insertAdjacentHTML("beforeend", `
      <div><b>${esc(l.name)}</b><br><small class="muted">${esc(l.mapName)} · ${esc(l.mapTag)} · Bot: ${BOT_LEVELS[l.difficulty]?.name ?? ""}</small></div>
      <span class="count">${l.players + l.bots} / ${l.maxPlayers}</span>
      ${playing
        ? `<button class="btn dark small" disabled>OYUNDA · ${clock(l.playingForMs ?? 0)}</button>`
        : `<button class="btn primary small" data-lobby="${l.id}">${startsIn(l)}</button>`}`);
    if (!playing) row.querySelector("button")!.addEventListener("click", () => joinFromList(l));
    list.append(row);
  }
}

/** Maç sürerken başka lobiye katılmak bu maçtan çıkmak demek; önce onay alınır. */
function joinFromList(l: LobbySummary) {
  const p = players.find((x) => x.id === youId);
  if (view && p?.alive && !matchOver && !confirm("Bu maçtan çıkıp yeni lobiye katılacaksın; ülkeni bot yönetecek. Devam edilsin mi?")) return;
  send({ t: "joinLobby", id: l.id });
}

$("all-games").addEventListener("click", openGamesList);

$("btn-create").addEventListener("click", () => {
  openModal(`<h2>LOBİ OLUŞTUR</h2>
    <form class="form" id="create-form">
      <label>Lobi adı <input name="name" maxlength="32" value="${esc(me.name)} lobisi" /></label>
      <label>Harita <select name="map">${maps.map((m) => `<option value="${m.id}">${esc(m.name)} — ${esc(m.tag)}</option>`).join("")}</select></label>
      <label>Maks. oyuncu <input name="max" type="number" min="2" max="24" value="6" /></label>
      <label>Bot sayısı <input name="bots" type="number" min="0" max="23" value="3" /></label>
      <label>Bot zorluğu <select name="difficulty">${Object.entries(BOT_LEVELS).map(([id, b]) =>
        `<option value="${id}" ${id === "normal" ? "selected" : ""}>${b.name} — ${esc(b.desc)}</option>`).join("")}</select></label>
      <label class="check"><input name="private" type="checkbox" /> Özel lobi (sadece kodla katılınır)</label>
      <div class="row"><button type="button" class="btn dark" id="m-cancel">İPTAL</button><button class="btn primary">OLUŞTUR</button></div>
    </form>`);
  $("m-cancel").addEventListener("click", closeModal);
  $("create-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(e.target as HTMLFormElement);
    send({
      t: "createLobby",
      name: String(fd.get("name")),
      mapId: String(fd.get("map")),
      maxPlayers: Number(fd.get("max")),
      bots: Number(fd.get("bots")),
      difficulty: String(fd.get("difficulty")) as BotDifficulty,
      isPrivate: fd.get("private") === "on",
    });
  });
});

$("btn-join").addEventListener("click", () => {
  openModal(`<h2>LOBİYE KATIL</h2>
    <form class="form" id="join-form">
      <label>Lobi kodu <input name="code" inputmode="numeric" maxlength="5" placeholder="12345" autofocus /></label>
      <div class="row"><button type="button" class="btn dark" id="m-cancel">İPTAL</button><button class="btn primary">KATIL</button></div>
    </form>`);
  $("m-cancel").addEventListener("click", closeModal);
  $("join-form").addEventListener("submit", (e) => {
    e.preventDefault();
    send({ t: "joinLobby", code: String(new FormData(e.target as HTMLFormElement).get("code")) });
  });
});

const RANKS = [
  ["🛡", "Yeni Asker", 0, ""], ["🎖", "Asker", 100, "$2K"], ["🏅", "Onbaşı", 200, "$3K"],
  ["⭐", "Teğmen", 300, "$5K"], ["🌟", "Kaptan", 450, "$7.5K"], ["⚔", "Binbaşı", 600, "$10K"],
  ["🦅", "Albay", 750, "$15K"], ["🎯", "General", 900, "$25K"], ["👑", "Hükümdar", 1100, "$50K"],
  ["🔥", "OVERLORD", -1, "İlk 25"],
] as const;

$("btn-ranked").addEventListener("click", () => {
  if (me.guest) return guestCta("Sıralı maçlar");
  const cur = [...RANKS].reverse().find((r) => r[2] >= 0 && me.rr >= r[2]) ?? RANKS[0];
  openModal(`<h2>SIRALANDI</h2>
    <div class="tabs"><button class="btn on">1V1</button><button class="btn">2V2</button><button class="btn">4V4</button></div>
    <p style="text-align:center">${cur[0]} <b>${cur[1]}</b> · ${me.rr} RR</p>
    <button class="btn purple" style="width:100%" id="m-search">EŞLEŞME ARA (yakında)</button>
    <div class="ranks">${RANKS.map((r) => `<div class="rank ${r === cur ? "current" : ""}"><div class="ico">${r[0]}</div><b>${r[1]}</b>${r[2] >= 0 ? `${r[2]} RR` : ""}<div class="cash">${r[3]}</div></div>`).join("")}</div>
    <div class="row" style="margin-top:16px"><button class="btn dark" id="m-back">KAPAT</button></div>`);
  $("m-back").addEventListener("click", closeModal);
  $("m-search").addEventListener("click", () => toast("Dereceli eşleşme bir sonraki aşamada geliyor 🔥"));
});

// ---------- Dükkan: hesap parasıyla (💵) maç içi yetenekleri kalıcı olarak açar ----------
function openShop() {
  const items = ABILITIES.filter((a) => a.price !== undefined);
  openModal(`<h2>DÜKKAN</h2>
    <p style="text-align:center">Bakiye: <b class="gold">💵 ${me.gold.toLocaleString("tr-TR")}</b></p>
    <div class="shop-list" id="shop-list">${items.map((a) => {
      const owned = me.unlocks.includes(a.id);
      return `<div class="shop-item ${owned ? "owned" : ""}">
        <span class="ico">${a.icon}</span>
        <div><b>${a.name}</b><br><small class="muted">${esc(a.desc)}${a.range ? ` · Menzil ${a.range}` : ""}</small></div>
        ${owned ? `<span class="btn dark small">SAHİP OLUNAN</span>`
          : `<button class="btn primary small" data-buy="${a.id}" ${me.gold < a.price! ? "disabled" : ""}>💵 ${a.price!.toLocaleString("tr-TR")}</button>`}
      </div>`;
    }).join("")}</div>
    <p class="muted" style="text-align:center">Şehir, Duvar, Hava Savunması ve Füze herkese açık. Para maç kazanarak (ilk 3) kazanılır.</p>
    <div class="row"><button class="btn dark" id="m-back">KAPAT</button></div>`);
  $("m-back").addEventListener("click", closeModal);
  document.querySelectorAll<HTMLElement>("[data-buy]").forEach((b) =>
    b.addEventListener("click", () => send({ t: "buyUnlock", id: b.dataset.buy as AbilityDef["id"] })));
}
$("btn-shop").addEventListener("click", () => (me.guest ? guestCta("Dükkan") : openShop()));
document.querySelectorAll<HTMLElement>("[data-soon]").forEach((b) =>
  b.addEventListener("click", () => toast(`${b.dataset.soon} yakında geliyor`)));

// ---------- 3. Bekleme odası ----------
function renderLobbyRoom() {
  if (!currentLobby) return;
  const { lobby: l, members } = currentLobby;
  const info = maps.find((m) => m.id === l.mapId);
  const t = thumbs.get(l.mapId);
  if (info && t) drawThumb($<HTMLCanvasElement>("lobby-thumb"), t, info.width, info.height);
  $("lobby-title").textContent = l.name;
  $("lobby-sub").textContent = `${l.mapName} · ${l.players + l.bots} / ${l.maxPlayers} oyuncu${l.bots ? ` (${l.bots} bot)` : ""} · Bot zorluğu: ${BOT_LEVELS[l.difficulty]?.name ?? ""}`;
  $("lobby-code").textContent = l.code;
  $("lobby-members").innerHTML =
    members.map((m) => `<li>${m === l.host ? "👑 " : "🪖 "}${esc(m)}${m === me.name ? " (sen)" : ""}</li>`).join("") +
    Array.from({ length: l.bots }, (_, i) => `<li class="muted">🤖 Bot ${i + 1}</li>`).join("");
  $("btn-start").classList.toggle("hidden", l.host !== me.name);
  renderLobbyTimer();
}
function renderLobbyTimer() {
  if (!currentLobby) return;
  const { lobby: l, at } = currentLobby;
  $("lobby-timer").textContent =
    l.startsInMs === null ? "Oyuncular bekleniyor..." : `Başlamaya: ${fmtSecs(Math.max(0, l.startsInMs - (Date.now() - at)))}`;
}
$("btn-leave").addEventListener("click", () => send({ t: "leaveLobby" }));
$("btn-start").addEventListener("click", () => send({ t: "startNow" }));

// ---------- 4-5. Maç ----------
const sizesEl = $("sizes");
ATTACK_SIZES.forEach((r, i) => {
  const b = document.createElement("button");
  b.textContent = `${Math.round(r * 100)}%`;
  b.addEventListener("click", () => setRatio(i));
  sizesEl.append(b);
});
function setRatio(i: number) {
  ratioIdx = i;
  sizesEl.querySelectorAll("button").forEach((b, j) => b.classList.toggle("on", j === i));
  updateHud();
}
setRatio(ratioIdx);
window.addEventListener("keydown", (e) => {
  if (!view || (e.target as HTMLElement).tagName === "INPUT") return;
  const n = Number(e.key);
  if (n >= 1 && n <= ATTACK_SIZES.length) setRatio(n - 1);
  if (e.key === "Escape") arm(null);
  const a = ABILITIES.find((x) => x.key === e.key.toUpperCase());
  if (a) useAbility(a);
});

// ---------- Yetenek barı ----------
const abilitiesEl = $("abilities");
for (const a of ABILITIES) {
  const b = document.createElement("button");
  b.className = "ability";
  b.dataset.id = a.id;
  b.title = `${a.desc}${a.range ? ` · Menzil ${a.range} kare` : ""}`;
  b.innerHTML = `<span class="key">${a.key}</span><span class="lvl"></span><span class="ico">${a.icon}</span>
    <span class="nm">${a.name}</span><span class="cost"></span>`;
  b.addEventListener("click", () => useAbility(a));
  abilitiesEl.append(b);
}

function useAbility(a: AbilityDef) {
  const p = players.find((x) => x.id === youId);
  if (!p || !p.alive || phase !== "battle" || matchOver) return;
  if (isLocked(a.id, myUnlocks)) return toast(`${a.name} kilitli — Dükkandan 💵${fmt(a.price!)} ile açabilirsin`);
  if (p.gold < abilityCost(a.id, p)) return toast("Yeterli kredin yok 🪙");
  if (a.kind === "upgrade" || a.kind === "boost") return send({ t: "ability", id: a.id });
  arm(armed?.id === a.id ? null : a);
}

function arm(a: AbilityDef | null) {
  armed = a;
  abilitiesEl.querySelectorAll<HTMLElement>(".ability").forEach((b) => b.classList.toggle("armed", b.dataset.id === a?.id));
  canvas.classList.toggle("aiming", !!a);
  updateAim();
  if (a?.id === "port") toast("LİMAN: kıyıdaki kendi karene kur. Karadan ulaşamadığın yere saldırınca asker gemiyle gider (Esc: iptal)");
  else if (a?.id === "fort") toast("SAVUNMA: kendi toprağına kur; çemberin içinde düşman çok yavaş ilerler (Esc: iptal)");
  else if (a?.id === "air") toast("HAVA SAVUNMASI: kendi toprağına kur; var olan bataryana tıklarsan yükseltir (Esc: iptal)");
  else if (a) toast(a.kind === "build" ? `${a.name}: kurmak için kendi toprağına tıkla (Esc: iptal)` : `${a.name}: menzildeki bir hedefe tıkla (Esc: iptal)`);
}

function updateAim() {
  if (!view) return;
  // Silahlarda menzil + patlama alanı; hava savunmasında kurulacak bataryanın koruma çemberi (menzil 0).
  view.aim = armed && hover && (armed.kind === "strike" || armed.id === "air" || armed.id === "fort" || armed.id === "port")
    ? { range: armed.kind === "strike" ? armed.range! : 0, radius: armed.radius!, x: hover.x, y: hover.y }
    : null;
}

function updateAbilities(p: PlayerStat) {
  abilitiesEl.querySelectorAll<HTMLElement>(".ability").forEach((b) => {
    const a = ABILITIES.find((x) => x.id === b.dataset.id)!;
    const cost = abilityCost(a.id, p);
    const lvl = {
      wall: p.wallLvl, air: p.airSites, city: p.cities, artillery: p.turrets, reinforce: p.boosts, port: p.ports, fort: p.forts,
    }[a.id as string] ?? 0;
    const locked = isLocked(a.id, myUnlocks);
    b.querySelector(".cost")!.textContent = locked ? `🔒 💵${fmt(a.price!)}` : cost === Infinity ? "MAKS" : fmt(cost);
    b.querySelector(".lvl")!.textContent = lvl > 0 ? (a.kind === "upgrade" ? `Sv.${lvl}` : `×${lvl}`) : "";
    b.classList.toggle("off", locked || !p.alive || p.gold < cost || phase !== "battle");
  });
}

function startMatch(m: Extract<ServerMsg, { t: "matchStart" }>) {
  currentLobby = null;
  if (me.guest) guestPlayed = true;
  matchOver = false;
  outOfMatch = false;
  allies = new Set();
  $("ally-req").classList.add("hidden");
  armed = null;
  myUnlocks = m.unlocks ?? [];
  hover = null;
  $("victory").classList.add("hidden");
  $("loading-sub").textContent = `Komutanlar geliyor -- ${m.players.length} komutan`;
  show("screen-loading");
  const terrain = decodeTerrain(m.terrain);
  landTiles = terrain.reduce((n, t) => n + (t !== Terrain.Water ? 1 : 0), 0);
  youId = m.youId;
  players = m.players;
  spawnEndsAt = m.spawnEndsAt;
  clockOffset = m.serverNow - Date.now();
  phase = "spawn";
  // Görünüm hemen kurulur ki yükleme ekranı sırasında gelen kare değişiklikleri kaybolmasın.
  view = new MapView($<HTMLCanvasElement>("map"), terrain, m.map.width, m.map.height);
  view.youId = youId;
  view.setPlayers(players);
  setTimeout(() => {
    show("screen-game");
    updateHud();
  }, 900);
}

const canvas = $<HTMLCanvasElement>("map");
canvas.addEventListener("click", (e) => {
  if (!view || matchOver) return;
  const t = view.toTile(e.clientX, e.clientY);
  if (!t) return;
  if (armed) {
    if (armed.kind === "build" && view.owner[t.i] !== youId) return toast("Sadece kendi toprağına kurulur");
    if (armed.id === "port" && !view.isCoast(t.i)) return toast("Liman sadece kıyıya (suya komşu kareye) kurulur");
    if (armed.kind === "strike" && !view.inRange(t.x, t.y, armed.range!)) return toast("Hedef menzil dışında");
    send({ t: "ability", id: armed.id, x: t.x, y: t.y });
    return arm(null);
  }
  if (view.terrain[t.i] === Terrain.Water) return;
  if (allies.has(view.owner[t.i])) return toast("Müttefikine saldıramazsın 🤝");
  if (phase === "spawn") send({ t: "spawn", x: t.x, y: t.y });
  else send({ t: "attack", x: t.x, y: t.y, ratio: ATTACK_SIZES[ratioIdx] });
});
canvas.addEventListener("contextmenu", () => { if (armed) arm(null); });
canvas.addEventListener("mousemove", (e) => {
  const tip = $("tooltip");
  if (!view) return;
  const t = view.toTile(e.clientX, e.clientY);
  hover = t ? { x: t.x, y: t.y } : null;
  updateAim();
  if (!t || view.terrain[t.i] === Terrain.Water) return tip.classList.add("hidden");
  const o = view.owner[t.i];
  const p = players.find((x) => x.id === o);
  const terrainName = TERRAIN_NAMES[view.terrain[t.i] as Terrain];
  const site = view.airSites.get(t.i);
  const defense = (p && (p.wallLvl || p.airSites)
    ? `<div>${p.wallLvl ? `🧱 Duvar Sv.${p.wallLvl} ` : ""}${p.airSites ? `🛡 ${p.airSites} batarya` : ""}</div>` : "")
    + (view.ports.has(t.i) ? `<div>⚓ Liman · savaş gemisi devriyede, trenle kredi getirir</div>` : "")
    + (view.forts.has(t.i) ? `<div>🏰 Savunma kulesi · çemberin içinde işgal yavaş</div>` : "")
    + (view.cities.has(t.i) ? `<div>🏠 Şehir · asker kapasitesi ve artışı</div>` : "")
    + (site ? `<div>🛡 Batarya Sv.${site.lvl} · ${(AIR_RELOAD_MS[site.lvl] / 1000).toFixed(1)} sn dolum · alan ${airRadius(site.lvl)}${site.owner === youId ? ` · yükseltme ${site.lvl >= AIR_SITE_MAX_LVL ? "MAKS" : fmt(airUpgradeCost(site.lvl))}` : ""}</div>` : "");
  tip.innerHTML = o === NO_OWNER
    ? `<div class="t">Sahipsiz topraklar</div><div class="muted">${terrainName}</div>`
    : `<div class="t" style="color:${p?.color}">${esc(p?.name ?? "?")}${o === youId ? " (siz)" : ""}${allies.has(o) ? " · 🤝 müttefik" : ""}</div>
       <div>${fmt(p?.troops ?? 0)} askerler · ${p?.tiles ?? 0} kareler${p?.cities ? ` · ${p.cities} şehir` : ""}</div>
       ${defense}<div class="muted">${terrainName}</div>`;
  tip.style.left = `${e.clientX + 16}px`;
  tip.style.top = `${e.clientY + 16}px`;
  tip.classList.remove("hidden");
});
canvas.addEventListener("mouseleave", () => $("tooltip").classList.add("hidden"));

function updateHud() {
  const p = players.find((x) => x.id === youId);
  if (!p) return;
  $("hud-troops").textContent = fmt(p.troops);
  $("hud-max").textContent = `/ ${fmt(p.maxTroops)}`;
  $<HTMLDivElement>("hud-troop-bar").style.width = `${(p.troops / p.maxTroops) * 100}%`;
  $("hud-gold").textContent = fmt(p.gold);
  updateAbilities(p);
  if (armed && !p.alive) arm(null);
  $("hud-rate").textContent = `+${p.troopRate} / saniye`;
  $("hud-send").textContent = `${fmt(p.troops * ATTACK_SIZES[ratioIdx])} askerler`;
  const pct = (p.tiles / landTiles) * 100;
  $<HTMLDivElement>("land-bar").style.width = `${Math.min(100, pct / WIN_LAND_RATIO)}%`;
  $("banner-text").innerHTML = phase === "spawn"
    ? `<span style="color:${p.color}">Başlangıç noktanı seçmek için haritaya tıkla</span>`
    : p.alive
      ? `<span style="color:${p.color}">${esc(p.name)}</span> · Toprak %${pct.toFixed(1)} · Kazanmak için %${WIN_LAND_RATIO * 100}`
      : `<span style="color:#ff8b8b">Elendin! İzlemeye devam ediyorsun.</span>`;
  const sorted = [...players].sort((a, b) => b.tiles - a.tiles);
  $("lb-me").textContent = `#${sorted.findIndex((q) => q.id === youId) + 1} sen`;
  const rows = sorted.slice(0, 10);
  const canAlly = phase === "battle" && p.alive && !matchOver;
  $("lb-body").innerHTML = rows.map((q, i) => `
    <tr class="${q.id === youId ? "me" : ""} ${q.alive ? "" : "dead"} ${allies.has(q.id) ? "ally" : ""}">
      <td>${i + 1}</td><td><span class="sw" style="background:${q.color}"></span>${allies.has(q.id) ? "🤝 " : ""}${esc(q.name)}</td>
      <td>${fmt(q.troops)}</td><td>${((q.tiles / landTiles) * 100).toFixed(1)}%</td>
      <td>${canAlly && q.alive && q.id !== youId
        ? allies.has(q.id)
          ? `<button class="ally-btn on" data-ally="${q.id}" data-act="break" title="İttifakı boz">🤝</button>`
          : `<button class="ally-btn" data-ally="${q.id}" data-act="propose" title="İttifak öner">+🤝</button>`
        : ""}</td></tr>`).join("");
}

function loop() {
  if (view && $("screen-game").classList.contains("active")) {
    view.render();
    const now = Date.now() + clockOffset;
    if (phase === "spawn") {
      $("clock").textContent = clock(spawnEndsAt - now);
      $("clock-sub").textContent = "BAŞLIYOR";
    } else if (!matchOver) {
      $("clock").textContent = clock(elapsedMs);
      $("clock-sub").textContent = "SAVAŞ";
    }
  }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// ---------- Zafer ekranı ----------
function showVictory(r: MatchResult) {
  matchOver = r.ended;
  outOfMatch = !r.you.won;
  arm(null);
  const v = $("victory");
  v.classList.toggle("lose", !r.you.won);
  $("v-title").textContent = r.you.won ? "ZAFER" : "KAYBETTİN";
  const winner = r.ranking.find((x) => x.id === r.winnerId);
  $("v-sub").textContent = r.you.won
    ? `Haritayı ${clock(r.durationMs)} içinde fethettin`
    : !r.ended
      ? `${r.you.killedBy ? `${r.you.killedBy} seni yendi` : "Elendin"} · ${clock(r.durationMs)} dayandın`
      : `${winner?.name ?? "Biri"} haritayı ${clock(r.durationMs)} içinde aldı`;
  $("v-place").textContent = `#${r.you.place} / ${r.you.of}`;
  $("v-land").textContent = `${r.you.peakLandPct.toFixed(1)}%`;
  $("v-troops").textContent = fmt(r.you.maxTroops);
  $("v-nations").textContent = String(r.you.nationsTaken);
  $("v-gold").textContent = r.you.goldEarned > 0 ? `+${r.you.goldEarned}` : "Ödül yok";
  $("v-gold-note").textContent = r.you.won ? "" : r.you.place <= 3 ? `İlk 3'e kaldın, küçük bir ödül kazandın` : "Ödül sadece ilk 3'e veriliyor";
  // Misafir: para kaydedilmez; kazanacağı miktarla kayıt çağrısı gösterilir.
  $("v-guest").classList.toggle("hidden", !me.guest);
  if (me.guest) {
    if (r.you.goldEarned > 0) $("v-gold-note").textContent = "Misafir olduğun için kaydedilmedi";
    $("v-guest-text").textContent = r.you.goldEarned > 0
      ? `Bu maçta 💵${r.you.goldEarned} kazandın ama misafirler parasını saklayamaz.`
      : "Kayıt ol: kazandığın para, zaferlerin ve sıralaman saklansın.";
  }
  v.classList.remove("hidden");
  const conf = $("confetti");
  conf.innerHTML = "";
  if (r.you.won) {
    const colors = ["#f2c96d", "#4c8af7", "#ff6fb5", "#4fd17a", "#a07cf0", "#fff"];
    for (let i = 0; i < 120; i++) {
      const d = document.createElement("div");
      d.className = "conf";
      d.style.left = `${Math.random() * 100}%`;
      d.style.background = colors[i % colors.length];
      d.style.animationDuration = `${2.5 + Math.random() * 3}s`;
      d.style.animationDelay = `${Math.random() * 1.5}s`;
      conf.append(d);
    }
  }
}
$("v-watch").addEventListener("click", () => $("victory").classList.add("hidden"));
function leaveToMenu() {
  $("victory").classList.add("hidden");
  closeModal();
  send({ t: "leaveMatch" });
  view = null;
  show("screen-menu");
  send({ t: "listLobbies" });
}
$("v-lobby").addEventListener("click", leaveToMenu);

// ---------- Oyundan çık ----------
$("btn-lobbies").addEventListener("click", () => {
  send({ t: "listLobbies" });
  openGamesList();
});
$("btn-exit").addEventListener("click", () => {
  const p = players.find((x) => x.id === youId);
  // Elendiysen ya da maç bittiyse sormadan çıkılır.
  if (!p?.alive || matchOver) return leaveToMenu();
  openModal(`<h2>OYUNDAN ÇIK</h2>
    <p style="text-align:center">Çıkarsan ülkeni bir bot yönetmeye devam eder ve bu maçtan ödül alamazsın.</p>
    <div class="row"><button class="btn dark" id="m-stay">DEVAM ET</button><button class="btn red" id="m-leave">ÇIK</button></div>`);
  $("m-stay").addEventListener("click", closeModal);
  $("m-leave").addEventListener("click", leaveToMenu);
});

// ---------- İttifak ----------
// Tablo her tick yeniden çizildiği için düğmeler tıklamada değil basışta (pointerdown) dinlenir.
$("lb-body").addEventListener("pointerdown", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-ally]");
  if (!b) return;
  e.preventDefault();
  const target = Number(b.dataset.ally), act = b.dataset.act as "propose" | "break";
  const name = players.find((x) => x.id === target)?.name ?? "";
  if (act === "break" && !confirm(`${name} ile ittifakı bozmak istiyor musun?`)) return;
  send({ t: "ally", target, action: act });
});

let allyReqTimer = 0;
function showAllyRequest(from: number, name: string) {
  const box = $("ally-req");
  box.innerHTML = `<b>🤝 ${esc(name)}</b> ittifak öneriyor
    <div class="row"><button class="btn primary small" id="ally-yes">KABUL</button><button class="btn dark small" id="ally-no">REDDET</button></div>`;
  box.classList.remove("hidden");
  const answer = (action: "accept" | "reject") => {
    send({ t: "ally", target: from, action });
    box.classList.add("hidden");
    clearTimeout(allyReqTimer);
  };
  $("ally-yes").addEventListener("click", () => answer("accept"));
  $("ally-no").addEventListener("click", () => answer("reject"));
  clearTimeout(allyReqTimer);
  allyReqTimer = window.setTimeout(() => box.classList.add("hidden"), ALLY_REQUEST_MS);
}

// ---------- Sıralama tablosu: aç/kapa (dar ekranda varsayılan kapalı, tercih hatırlanır) ----------
function setLeaderboard(open: boolean) {
  $("leaderboard").classList.toggle("collapsed", !open);
  $("lb-toggle").setAttribute("aria-expanded", String(open));
}
{
  let saved: string | null = null;
  try { saved = localStorage.getItem("mapwars:lbOpen"); } catch {}
  setLeaderboard(saved === null ? window.innerWidth > 760 : saved === "1");
  $("lb-toggle").addEventListener("click", () => {
    const open = $("leaderboard").classList.contains("collapsed");
    setLeaderboard(open);
    try { localStorage.setItem("mapwars:lbOpen", open ? "1" : "0"); } catch {}
  });
}

connect();
