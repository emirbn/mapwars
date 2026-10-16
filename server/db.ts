// MySQL erişimi: hesaplar, oturumlar, maç sonuçları ve arkadaşlık.
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import mysql, { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { FriendInfo, MatchHistoryRow, Profile, SiteStats } from "../shared/protocol.js";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ENV_FILE = join(ROOT, ".env");
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const SESSION_DAYS = 30;

export const pool = mysql.createPool({
  host: process.env.DB_HOST ?? "localhost",
  port: Number(process.env.DB_PORT ?? 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASS,
  database: process.env.DB_NAME,
  charset: "utf8mb4",
  connectionLimit: 10,
  // TIMESTAMP'ler oturum saat diliminde döner; sunucu ayarından bağımsız olsun diye her bağlantı UTC kullanır.
  timezone: "Z",
});
pool.pool.on("connection", (conn) => conn.query("SET time_zone = '+00:00'"));

export interface UserRow {
  id: number;
  username: string;
  email: string;
  password_hash: string;
  gold: number;
  rr: number;
}

export const isDuplicate = (e: unknown) => (e as { code?: string })?.code === "ER_DUP_ENTRY";

// ---------- Hesaplar ----------

export async function createUser(username: string, email: string, passwordHash: string): Promise<UserRow> {
  const [r] = await pool.execute<ResultSetHeader>(
    "INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)", [username, email, passwordHash]);
  return { id: r.insertId, username, email, password_hash: passwordHash, gold: 0, rr: 0 };
}

/** Kullanıcı adı veya e-posta ile arar. */
export async function findUser(login: string): Promise<UserRow | undefined> {
  const [rows] = await pool.execute<(UserRow & RowDataPacket)[]>(
    "SELECT id, username, email, password_hash, gold, rr FROM users WHERE username = ? OR email = ? LIMIT 1", [login, login]);
  return rows[0];
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export async function createSession(userId: number): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await pool.execute("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, NOW() + INTERVAL ? DAY)",
    [hashToken(token), userId, SESSION_DAYS]);
  return token;
}

export async function userBySession(token: string): Promise<UserRow | undefined> {
  const [rows] = await pool.execute<(UserRow & RowDataPacket)[]>(
    `SELECT u.id, u.username, u.email, u.password_hash, u.gold, u.rr
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > NOW()`, [hashToken(token)]);
  return rows[0];
}

export async function deleteSession(token: string) {
  await pool.execute("DELETE FROM sessions WHERE token_hash = ? OR expires_at <= NOW()", [hashToken(token)]);
}

// ---------- Maçlar ----------

export async function createMatch(mapId: string, players: number): Promise<number> {
  const [r] = await pool.execute<ResultSetHeader>("INSERT INTO matches (map_id, players) VALUES (?, ?)", [mapId, players]);
  return r.insertId;
}

export async function finishMatch(matchId: number, winnerName: string | null, durationMs: number) {
  await pool.execute("UPDATE matches SET winner_name = ?, duration_ms = ?, ended_at = NOW() WHERE id = ?",
    [winnerName, Math.max(0, Math.round(durationMs)), matchId]);
}

export type Outcome = MatchHistoryRow["outcome"];

/** Bir oyuncunun maç sonucunu yazar ve toplam istatistiklerini günceller (tek işlem). */
export async function recordResult(matchId: number, userId: number, r: {
  place: number; landPct: number; maxTroops: number; nations: number; goldEarned: number; outcome: Outcome;
}) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute(
      `INSERT INTO match_players (match_id, user_id, place, land_pct, max_troops, nations, gold_earned, outcome)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [matchId, userId, r.place, Math.min(100, r.landPct).toFixed(2), r.maxTroops, r.nations, r.goldEarned, r.outcome]);
    const won = r.outcome === "won" ? 1 : 0;
    await conn.execute(
      "UPDATE users SET gold = gold + ?, wins = wins + ?, losses = losses + ?, deaths = deaths + ? WHERE id = ?",
      [r.goldEarned, won, 1 - won, r.outcome === "eliminated" ? 1 : 0, userId]);
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

export async function profile(username: string): Promise<Profile | undefined> {
  const [users] = await pool.execute<RowDataPacket[]>(
    "SELECT id, username, gold, rr, wins, losses, deaths, created_at FROM users WHERE username = ?", [username]);
  const u = users[0];
  if (!u) return;
  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT m.map_id, m.players, mp.place, mp.land_pct, mp.gold_earned, mp.outcome, mp.created_at
     FROM match_players mp JOIN matches m ON m.id = mp.match_id
     WHERE mp.user_id = ? ORDER BY mp.created_at DESC, mp.match_id DESC LIMIT 20`, [u.id]);
  return {
    name: u.username,
    gold: u.gold,
    rr: u.rr,
    wins: u.wins,
    losses: u.losses,
    deaths: u.deaths,
    createdAt: new Date(u.created_at).toISOString(),
    matches: rows.map((r) => ({
      mapId: r.map_id,
      place: r.place,
      of: r.players,
      landPct: Number(r.land_pct),
      goldEarned: r.gold_earned,
      outcome: r.outcome,
      at: new Date(r.created_at).toISOString(),
    })),
  };
}

/** Tanıtım sayfası için genel istatistikler (çevrimiçi sayısı sunucu tarafından eklenir). */
export async function siteStats(): Promise<Omit<SiteStats, "online">> {
  const [[counts]] = await pool.query<RowDataPacket[]>(
    "SELECT (SELECT COUNT(*) FROM users) AS players, (SELECT COUNT(*) FROM matches) AS matches");
  const [top] = await pool.query<RowDataPacket[]>(
    `SELECT username, wins, wins + losses AS played, gold FROM users
     WHERE wins + losses > 0 ORDER BY wins DESC, gold DESC, username LIMIT 10`);
  return {
    players: Number(counts.players),
    matches: Number(counts.matches),
    top: top.map((r) => ({ name: r.username, wins: r.wins, played: Number(r.played), gold: r.gold })),
  };
}

// ---------- Arkadaşlık ----------

/** Arkadaşlar ve bekleyen istekler (çevrimiçi bilgisi sunucu tarafından eklenir). */
export async function friendships(userId: number): Promise<(Omit<FriendInfo, "online" | "inMatch"> & { id: number })[]> {
  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT u.id, u.username, f.status, f.requester_id
     FROM friendships f JOIN users u ON u.id = IF(f.requester_id = ?, f.addressee_id, f.requester_id)
     WHERE f.requester_id = ? OR f.addressee_id = ?
     ORDER BY u.username`, [userId, userId, userId]);
  return rows.map((r) => ({
    id: r.id,
    name: r.username,
    status: r.status === "accepted" ? "friend" : r.requester_id === userId ? "outgoing" : "incoming",
  }));
}

export type FriendRequestResult = "sent" | "accepted" | "already" | "notFound" | "self";

/** İstek gönderir; karşı taraf zaten istek atmışsa doğrudan kabul eder. */
export async function friendRequest(userId: number, targetName: string): Promise<{ result: FriendRequestResult; targetId?: number }> {
  const [users] = await pool.execute<RowDataPacket[]>("SELECT id FROM users WHERE username = ?", [targetName]);
  const targetId: number | undefined = users[0]?.id;
  if (!targetId) return { result: "notFound" };
  if (targetId === userId) return { result: "self" };
  const [existing] = await pool.execute<RowDataPacket[]>(
    `SELECT requester_id, status FROM friendships
     WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)`,
    [userId, targetId, targetId, userId]);
  const row = existing[0];
  if (row?.status === "accepted" || row?.requester_id === userId) return { result: "already", targetId };
  if (row) {
    await acceptFriend(userId, targetId);
    return { result: "accepted", targetId };
  }
  try {
    await pool.execute("INSERT INTO friendships (requester_id, addressee_id) VALUES (?, ?)", [userId, targetId]);
  } catch (e) {
    if (isDuplicate(e)) return { result: "already", targetId };
    throw e;
  }
  return { result: "sent", targetId };
}

/** fromId'nin userId'ye attığı isteği kabul eder; değişen satır yoksa false. */
export async function acceptFriend(userId: number, fromId: number) {
  const [r] = await pool.execute<ResultSetHeader>(
    "UPDATE friendships SET status = 'accepted', accepted_at = NOW() WHERE requester_id = ? AND addressee_id = ? AND status = 'pending'",
    [fromId, userId]);
  return r.affectedRows > 0;
}

/** Arkadaşlığı siler veya isteği reddeder/geri çeker. */
export async function removeFriend(userId: number, otherId: number) {
  await pool.execute(
    "DELETE FROM friendships WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)",
    [userId, otherId, otherId, userId]);
}

export async function userIdByName(name: string): Promise<number | undefined> {
  const [rows] = await pool.execute<RowDataPacket[]>("SELECT id FROM users WHERE username = ?", [name]);
  return rows[0]?.id;
}

// ---------- Dükkan açılımları ----------

export async function getUnlocks(userId: number): Promise<string[]> {
  const [rows] = await pool.execute<RowDataPacket[]>(
    "SELECT item_id FROM user_unlocks WHERE user_id = ? ORDER BY bought_at", [userId]);
  return rows.map((r) => r.item_id);
}

/** Parası yetiyorsa düşer ve eşyayı açar (tek işlem). Yetmiyorsa veya zaten varsa ok=false; gold her zaman güncel bakiye. */
export async function buyUnlock(userId: number, itemId: string, price: number): Promise<{ ok: boolean; gold: number }> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [users] = await conn.execute<RowDataPacket[]>("SELECT gold FROM users WHERE id = ? FOR UPDATE", [userId]);
    const gold: number = users[0]?.gold ?? 0;
    const [owned] = await conn.execute<RowDataPacket[]>(
      "SELECT 1 FROM user_unlocks WHERE user_id = ? AND item_id = ?", [userId, itemId]);
    if (!users[0] || owned.length || price < 0 || gold < price) {
      await conn.rollback();
      return { ok: false, gold };
    }
    await conn.execute("UPDATE users SET gold = gold - ? WHERE id = ?", [price, userId]);
    await conn.execute("INSERT INTO user_unlocks (user_id, item_id) VALUES (?, ?)", [userId, itemId]);
    await conn.commit();
    return { ok: true, gold: gold - price };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}
