// schema.sql'i .env'deki veritabanına uygular: `npm run db:init`
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import mysql from "mysql2/promise";
import { ROOT } from "./db.js";

const sql = await readFile(join(ROOT, "schema.sql"), "utf8");
const conn = await mysql.createConnection({
  host: process.env.DB_HOST ?? "localhost",
  port: Number(process.env.DB_PORT ?? 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASS,
  database: process.env.DB_NAME,
  multipleStatements: true,
});
await conn.query(sql);
await conn.end();
console.log(`Şema uygulandı: ${process.env.DB_NAME}`);
process.exit(0);
