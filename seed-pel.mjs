// seed-pel.mjs — بارگذاری داده‌های «پل یادگیری» در Turso (محتوا + آزمون‌ها + نمونه‌سوال‌ها + کاربر ادمین + فایل‌های استاتیک app/)
// اجرا: cd smartclass-cloud && node ../pel-django/seed-pel.mjs
import { createClient } from "@libsql/client";
import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative } from "path";
import { gzipSync } from "zlib";

const db = createClient({
  url: "libsql://smartclass-db-nimaazemkan.aws-eu-north-1.turso.io",
  authToken: "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJpYXQiOjE3OTI5NTEyMzEsImlkIjoiMDFhMTc0MzgtNWYwMS03YTQ4LWJhN2YtZGUzODI2NDI2NDA2Iiwia2lkIjoiMTM1QWZ0dHVYdlFQX0FpaUYwVGdTSEFMNjVUdTc4dHBXaUE5NFJIN3ctMCIsInJpZCI6ImVjNzI1OTYxLTM5MWUtNDUyMS04ZGZhLWMzZjJkMTQ3MzRmNSJ9.9QBCa6vLkKUaQX2ot8e3YoSPKUVh0olC3NBQcPSba-G8fshncuUMDCXZwGmejJTxKH49U41_EcuVAkM-1jnCCw",
});

const CHUNK = 700000;
const q = (sql, args) => db.execute({ sql, args });

async function ensureTables() {
  await q("CREATE TABLE IF NOT EXISTS pel_items (collection TEXT NOT NULL, item_id TEXT NOT NULL, seq INTEGER DEFAULT 0, part INTEGER DEFAULT 0, data TEXT NOT NULL, PRIMARY KEY (collection, item_id, part))", []);
  await q("CREATE TABLE IF NOT EXISTS pel_files (path TEXT PRIMARY KEY, mime TEXT, size INTEGER, gz TEXT NOT NULL)", []);
  await q("CREATE TABLE IF NOT EXISTS pel_audio (name TEXT PRIMARY KEY, mime TEXT, data TEXT NOT NULL)", []);
}

async function putCollection(collection, items) {
  await q("DELETE FROM pel_items WHERE collection = ?", [collection]);
  let seq = 0;
  for (const item of items) {
    const id = String(item && item.id != null ? item.id : "row" + seq);
    const json = JSON.stringify(item);
    for (let p = 0; p < json.length; p += CHUNK) {
      await q("INSERT OR REPLACE INTO pel_items (collection, item_id, seq, part, data) VALUES (?, ?, ?, ?, ?)",
        [collection, id, seq, Math.floor(p / CHUNK), json.slice(p, p + CHUNK)]);
    }
    seq++;
    if (seq % 5 === 0) process.stdout.write(`  ${collection}: ${seq}/${items.length}\r`);
  }
  console.log(`  ${collection}: ${seq} items ✓`);
}

// ---- هش رمز (PBKDF2-SHA256 سازگار با پورت TS) ----
import { pbkdf2Sync, randomBytes } from "crypto";
function hashPw(pw) {
  const salt = randomBytes(8).toString("hex").slice(0, 10);
  const iter = 60000;
  const h = pbkdf2Sync(pw, salt, iter, 32, "sha256").toString("base64");
  return `pbkdf2_sha256$${iter}$${salt}$${h}`;
}

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json", ".ico": "image/x-icon", ".mp3": "audio/mpeg",
  ".wav": "audio/wav", ".webp": "image/webp", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8",
};

async function uploadFiles(rootDir) {
  const files = [];
  (function walk(d) {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else files.push(p);
    }
  })(rootDir);
  console.log(`  files found: ${files.length}`);
  let done = 0;
  for (const p of files) {
    const rel = relative(rootDir, p).split("\\").join("/");
    const ext = rel.slice(rel.lastIndexOf("."));
    const mime = MIME[ext] || "application/octet-stream";
    const buf = readFileSync(p);
    const gz = gzipSync(buf, { level: 9 });
    await q("INSERT OR REPLACE INTO pel_files (path, mime, size, gz) VALUES (?, ?, ?, ?)",
      [rel, mime, buf.length, gz.toString("base64")]);
    done++;
    if (done % 20 === 0) console.log(`  ${done}/${files.length} — ${rel.slice(0, 60)}`);
  }
  console.log(`  files uploaded: ${done} ✓`);
}

const ROOT = "/home/user/pel-django";
await ensureTables();

console.log("seeding data collections...");
const content = JSON.parse(readFileSync(`${ROOT}/data/content.json`, "utf8"));
const exams = JSON.parse(readFileSync(`${ROOT}/data/exams.json`, "utf8"));
const samplePapers = JSON.parse(readFileSync(`${ROOT}/data/sample_exams.json`, "utf8"));
await putCollection("content", content);
await putCollection("exams", exams);
await putCollection("papers", samplePapers);

// کاربر ادمین (فقط اگر نباشد)
const now = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
const usersRes = await q("SELECT DISTINCT item_id FROM pel_items WHERE collection='users'", []);
if ((usersRes.rows || []).length === 0) {
  const admin = {
    id: "u-admin-pel", email: "admin@pel.ir", fullName: "مدیر پل یادگیری",
    passwordHash: hashPw("Pel1362@"), role: "admin", gradeId: "g1", avatar: "👑",
    xp: 0, coins: 0, streak: 1, lastActiveDate: now.slice(0, 10),
    completedLessonIds: [], unlockedBadges: [], createdAt: now,
  };
  await putCollection("users", [admin]);
  console.log("  admin user created ✓  admin@pel.ir / Pel1362@");
} else console.log("  users exist — admin kept");

console.log("uploading app/ static files...");
await uploadFiles(`${ROOT}/app`);
console.log("DONE ✔");
