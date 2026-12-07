// ==================== 📚 پل یادگیری — پورت وفادارانه‌ی pelcore.py ====================
// منطق سایت جنگویی «پل یادگیری» روی Cloudflare Worker + Turso (رایگان و دائمی).
// قرارداد: pelHandle(method, path, query, body, headers, files) -> {status, data}
import type { D1Database } from "@cloudflare/workers-types";

type Row = Record<string, any>;
type PelResp = [number, any];

let DB: D1Database;
let SECRET = "";

export function pelInit(db: D1Database, secret: string): void {
  DB = db;
  SECRET = secret || "pel-secret";
}

// ---------- ابزارها ----------
const nowIso = (): string => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
const today = (): string => new Date().toISOString().slice(0, 10);
export function uid(p: string): string {
  return p + "-" + Math.random().toString(16).slice(2, 12);
}
function pempty(v: any): boolean {
  if (v === null || v === undefined || v === false) return true;
  if (v === true) return false;
  if (typeof v === "number") return v === 0;
  if (typeof v === "string") return v === "" || v === "0";
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Object.keys(v).length === 0;
  return !v;
}
const pround = (x: number): number => (x >= 0 ? Math.floor(x + 0.5) : -Math.floor(-x + 0.5));

function b64url(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(s: string): string {
  const pad = s + "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(pad.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
const EMAIL_RE = /^[^@\s/\\]+@[^@\s/\\]+\.[^@\s/\\]{2,}$/;
const validEmail = (e: string): boolean => !!e && EMAIL_RE.test(e);

// ---------- رمز و توکن (WebCrypto) ----------
async function pbkdf2(pw: string, salt: string, iter: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: new TextEncoder().encode(salt), iterations: iter, hash: "SHA-256" }, key, 256);
  const bytes = new Uint8Array(bits);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
export async function hashPw(pw: string): Promise<string> {
  const salt = Math.random().toString(36).slice(2, 12);
  const iter = 60000;
  return "pbkdf2_sha256$" + iter + "$" + salt + "$" + (await pbkdf2(pw, salt, iter));
}
async function checkPw(pw: string, hashed: string): Promise<boolean> {
  try {
    const parts = String(hashed || "").split("$");
    if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") return false;
    const want = await pbkdf2(pw, parts[2], Number(parts[1]));
    return want === parts[3];
  } catch {
    return false;
  }
}
async function hmacHex(payload: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  const bytes = new Uint8Array(sig);
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return hex;
}
async function makeToken(user: Row): Promise<string> {
  const payload = b64url(JSON.stringify({ u: user.id, e: Math.floor(Date.now() / 1000) + 2592000, r: user.role }));
  return payload + "." + (await hmacHex(payload));
}
async function parseToken(authorization: string): Promise<Row | null> {
  if (!authorization) return null;
  const token = authorization.trim().replace(/^Bearer\s+/i, "");
  if (token.startsWith("local:")) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const want = await hmacHex(parts[0]);
  if (want !== parts[1]) return null;
  try {
    const data = JSON.parse(b64urlDecode(parts[0]));
    if (!data || !data.u || !data.e || data.e < Math.floor(Date.now() / 1000)) return null;
  } catch {
    return null;
  }
  for (const u of (await pelGet("users")) as Row[]) if (u.id === (JSON.parse(b64urlDecode(parts[0])).u)) return u;
  return null;
}

// ---------- store: قرارداد get/put روی Turso ----------
const CHUNK = 700000;
async function ensurePelTables(): Promise<void> {
  await DB.prepare("CREATE TABLE IF NOT EXISTS pel_items (collection TEXT NOT NULL, item_id TEXT NOT NULL, seq INTEGER DEFAULT 0, part INTEGER DEFAULT 0, data TEXT NOT NULL, PRIMARY KEY (collection, item_id, part))").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS pel_files (path TEXT PRIMARY KEY, mime TEXT, size INTEGER, gz TEXT NOT NULL)").run();
  await DB.prepare("CREATE TABLE IF NOT EXISTS pel_audio (name TEXT PRIMARY KEY, mime TEXT, data TEXT NOT NULL)").run();
}
let ensured = false;
export async function pelGet(collection: string): Promise<any[]> {
  if (!ensured) { await ensurePelTables(); ensured = true; }
  const rs = await DB.prepare("SELECT item_id, part, data FROM pel_items WHERE collection = ? ORDER BY item_id, part").bind(collection).all();
  const byId = new Map<string, string[]>();
  for (const r of (rs.results || []) as Row[]) {
    const arr = byId.get(String(r.item_id)) || [];
    arr[Number(r.part) || 0] = String(r.data);
    byId.set(String(r.item_id), arr);
  }
  const out: any[] = [];
  for (const chunks of byId.values()) {
    try { out.push(JSON.parse(chunks.join(""))); } catch {}
  }
  return out;
}
export async function pelPut(collection: string, items: any[]): Promise<void> {
  if (!ensured) { await ensurePelTables(); ensured = true; }
  const rs = await DB.prepare("SELECT item_id, part, data FROM pel_items WHERE collection = ? ORDER BY item_id, part").bind(collection).all();
  const byId = new Map<string, string[]>();
  for (const r of (rs.results || []) as Row[]) {
    const arr = byId.get(String(r.item_id)) || [];
    arr[Number(r.part) || 0] = String(r.data);
    byId.set(String(r.item_id), arr);
  }
  const seen = new Set<string>();
  let seq = 0;
  for (const item of items || []) {
    const id = String(item && item.id != null ? item.id : "row" + seq);
    seen.add(id);
    const json = JSON.stringify(item);
    const oldJoined = (byId.get(id) || []).join("");
    // آیتم بدون تغییر → هیچ نوشتنی نکن (سقف ۵۰ زیردرخواست Worker در هر فراخوانی)
    if (oldJoined === json) { seq++; continue; }
    const parts: string[] = [];
    for (let i = 0; i < json.length; i += CHUNK) parts.push(json.slice(i, i + CHUNK));
    for (let p = 0; p < parts.length; p++) {
      await DB.prepare("INSERT OR REPLACE INTO pel_items (collection, item_id, seq, part, data) VALUES (?, ?, ?, ?, ?)").bind(collection, id, seq, p, parts[p]).run();
    }
    const oldN = (byId.get(id) || []).length;
    if (oldN > parts.length) {
      await DB.prepare("DELETE FROM pel_items WHERE collection = ? AND item_id = ? AND part >= ?").bind(collection, id, parts.length).run();
    }
    seq++;
  }
  for (const id of byId.keys()) {
    if (!seen.has(id)) await DB.prepare("DELETE FROM pel_items WHERE collection = ? AND item_id = ?").bind(collection, id).run();
  }
}

// ---------- سطح و نشان‌ها ----------
function levels(): Row[] {
  return [
    { level: 1, minXp: 0, maxXp: 150, title: "نوآموز باهوش 🎒" },
    { level: 2, minXp: 151, maxXp: 400, title: "کاوشگر دانا 🔍" },
    { level: 3, minXp: 401, maxXp: 800, title: "پوینده دانش 📖" },
    { level: 4, minXp: 801, maxXp: 1400, title: "ستاره درخشان ⭐" },
    { level: 5, minXp: 1401, maxXp: 2200, title: "دانشمند جوان 🔬" },
    { level: 6, minXp: 2201, maxXp: 3200, title: "نابغه کوچک 💡" },
    { level: 7, minXp: 3201, maxXp: 4500, title: "قهرمان علم 🏆" },
    { level: 8, minXp: 4501, maxXp: 6000, title: "استاد فرزانه 🎓" },
    { level: 9, minXp: 6001, maxXp: 8000, title: "دانای کل 🌌" },
    { level: 10, minXp: 8001, maxXp: 999999999, title: "اسطوره یادگیری 👑" },
  ];
}
function calcLevel(xp: number): Row {
  const tbl = levels();
  let cur = tbl[0];
  let nxt = tbl[0];
  for (const lv of tbl) if (lv.minXp <= xp && xp <= lv.maxXp) { cur = lv; break; }
  for (const lv of tbl) if (lv.level === cur.level + 1) { nxt = lv; break; }
  const rng = cur.maxXp - cur.minXp;
  const prog = Math.max(0, xp - cur.minXp);
  return { level: cur.level, levelTitle: cur.title, nextLevelXp: nxt.minXp, levelProgress: rng > 0 ? Math.min(100, pround((prog / rng) * 100)) : 100 };
}
function badges(): Row[] {
  return [
    { id: "first-step", title: "نخستین گام 🌟", description: "حل اولین تمرین", icon: "🌟", category: "learning", xpReward: 50, coinsReward: 20 },
    { id: "streak-3", title: "شعله پایداری 🔥", description: "۳ روز فعالیت پشت‌سرهم", icon: "🔥", category: "streak", xpReward: 100, coinsReward: 35 },
    { id: "math-star", title: "ستاره ریاضی 🧮", description: "۱۰ تمرین ریاضی درست", icon: "🧮", category: "learning", xpReward: 120, coinsReward: 40 },
    { id: "farsi-master", title: "استاد ادبیات ✍️", description: "۱۰ تمرین فارسی درست", icon: "✍️", category: "learning", xpReward: 120, coinsReward: 40 },
    { id: "exam-ace", title: "بی‌نقص در آزمون 🎯", description: "کسب نمره ۲۰ در یک آزمون", icon: "🎯", category: "exam", xpReward: 200, coinsReward: 80 },
    { id: "bookworm", title: "کتاب‌خوان پرتلاش 📚", description: "مطالعه ۱۰ درس", icon: "📚", category: "learning", xpReward: 150, coinsReward: 50 },
    { id: "speed-runner", title: "تیزهوش پرسرعت ⚡", description: "آزمون با زمان کم و نمره بالا", icon: "⚡", category: "exam", xpReward: 150, coinsReward: 60 },
    { id: "poet", title: "شاعر کوچک 🌸", description: "تکمیل درس‌های شعر فارسی", icon: "🌸", category: "learning", xpReward: 100, coinsReward: 30 },
  ];
}
function toPublic(u: Row): Row {
  const xp = Number(u.xp || 0);
  const lvl = calcLevel(xp);
  return {
    id: u.id, email: u.email, fullName: u.fullName, role: u.role,
    avatar: u.avatar || "🦊", gradeId: u.gradeId || "g1",
    xp, coins: Number(u.coins || 0), streak: Number(u.streak || 1),
    level: lvl.level, levelTitle: lvl.levelTitle,
    nextLevelXp: lvl.nextLevelXp, levelProgress: lvl.levelProgress,
    unlockedBadges: u.unlockedBadges || [],
    createdAt: u.createdAt,
  };
}
function touchStreak(u: Row): void {
  const t = today();
  const last = u.lastActiveDate || "";
  if (last === t) return;
  const y = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  u.streak = last === y ? Number(u.streak || 1) + 1 : 1;
  u.lastActiveDate = t;
}
function awardBadges(u: Row, subs: Row[]): void {
  if (!Array.isArray(u.unlockedBadges)) u.unlockedBadges = [];
  let mathN = 0, farsiN = 0;
  for (const s of subs) {
    if (!s.isCorrect) continue;
    const qid = String(s.questionId || "");
    if (qid.startsWith("ma")) mathN++;
    if (qid.startsWith("fa")) farsiN++;
  }
  const done: any[] = Array.isArray(u.completedLessonIds) ? u.completedLessonIds : [];
  const faLessons = done.filter((d) => String(d).startsWith("fa")).length;
  const results: Row[] = u.__examResults || [];
  const examPerfect = results.some((r) => Number(r.percentage || 0) === 100);
  const speedRun = results.some((r) => Number(r.percentage || 0) >= 85 && Number(r.timeSpentSeconds || 0) < 300);
  const conds: Record<string, boolean> = {
    "first-step": subs.length >= 1,
    bookworm: done.length >= 10,
    "streak-3": Number(u.streak || 0) >= 3,
    "math-star": mathN >= 10,
    "farsi-master": farsiN >= 10,
    "exam-ace": examPerfect,
    "speed-runner": speedRun,
    poet: faLessons >= 5,
  };
  for (const b of badges()) {
    if (u.unlockedBadges.indexOf(b.id) < 0 && conds[b.id]) {
      u.unlockedBadges.push(b.id);
      u.xp = Number(u.xp || 0) + b.xpReward;
      u.coins = Number(u.coins || 0) + b.coinsReward;
    }
  }
}
async function audit(user: Row | null, action: string, entityType: string, entityId: any, details: string): Promise<void> {
  const logs = (await pelGet("auditLog")) as Row[];
  logs.unshift({
    id: uid("log"), userId: user ? user.id : null, userName: user ? user.fullName : "سامانه",
    userRole: user ? user.role : "system", action, entityType, entityId, details, createdAt: nowIso(),
  });
  await pelPut("auditLog", logs.slice(0, 500));
}

// ---------- محتوا ----------
function gradesMeta(): Row[] {
  return [
    { id: "g1", number: 1, name: "پایه اول", icon: "1️⃣" },
    { id: "g2", number: 2, name: "پایه دوم", icon: "2️⃣" },
    { id: "g3", number: 3, name: "پایه سوم", icon: "3️⃣" },
    { id: "g4", number: 4, name: "پایه چهارم", icon: "4️⃣" },
    { id: "g5", number: 5, name: "پایه پنجم", icon: "5️⃣" },
    { id: "g6", number: 6, name: "پایه ششم", icon: "6️⃣" },
  ];
}
const DIGITS: Record<string, string> = { "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4", "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9", "٤": "4", "٥": "5" };
function normalizeStr(s: any): string {
  let out = String(s || "").trim().toLowerCase();
  out = out.replace(/[\u06F0-\u06F9]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/[۰-۹]/g, (d) => DIGITS[d] || d);
  return out.replace(/\s+/g, " ");
}
function evalQuestion(q: Row, answer: any): { isCorrect: boolean; score: number } {
  const nu = normalizeStr(answer);
  const na = normalizeStr(q.answer || "");
  let ok = !!nu && nu === na;
  if (!ok && (q.type === "short_answer" || q.type === "fill_blank") && na !== "") {
    for (const alt of na.split(/[،,]/)) if (alt.trim() === nu && nu !== "") { ok = true; break; }
  }
  const pts = Number(q.points || 1);
  return { isCorrect: ok, score: ok ? pts : 0 };
}
function stripQuestions(ex: any): any {
  if (!ex || typeof ex !== "object") return null;
  const out = { ...ex };
  out.questions = (ex.questions || []).map((q: Row) => {
    const qq = { ...q };
    delete qq.answer; delete qq.explanation;
    return qq;
  });
  return out;
}
function maskQuestions(ex: Row): Row {
  const out = { ...ex };
  out.questions = (ex.questions || []).map((q: Row) => {
    const qq: Row = {};
    for (const k of Object.keys(q)) if (k !== "answer" && k !== "explanation") qq[k] = q[k];
    return qq;
  });
  return out;
}
function findLesson(ct: Row[], lessonId: string): [number, number, Row, Row] | null {
  for (let ci = 0; ci < ct.length; ci++) {
    for (let li = 0; li < (ct[ci].lessons || []).length; li++) {
      const l = ct[ci].lessons[li];
      if (l.id === lessonId) return [ci, li, ct[ci], l];
    }
  }
  return null;
}
function allQuestions(ct: Row[]): Record<string, Row> {
  const m: Record<string, Row> = {};
  for (const s of ct) {
    for (const q of ((s.exercise || {}).questions || [])) if (q.id) m[q.id] = q;
    for (const l of s.lessons || []) {
      for (const q of ((l.exercise || {}).questions || [])) if (q.id) m[q.id] = q;
    }
  }
  return m;
}
const userSubs = async (userId: string): Promise<Row[]> => ((await pelGet("submissions")) as Row[]).filter((s) => s.userId === userId);
const userResults = async (userId: string): Promise<Row[]> => ((await pelGet("examResults")) as Row[]).filter((r) => r.userId === userId);

function normPath(p: any): string {
  let s = String(p || "");
  const i = s.indexOf("#");
  if (i !== -1) s = s.slice(0, i);
  return "/" + s.replace(/^\/+|\/+$/g, "");
}
// (filterCommentsSync / commentStatsSync / paperUnlocked / build_report پایین‌تر)
function commentStatsSync(allc: Row[], pagePath: string): Row {
  const norm = normPath(pagePath);
  let count = 0, likes = 0, rSum = 0, rN = 0;
  for (const c of allc) {
    if (normPath(c.pagePath) !== norm) continue;
    count++; likes += Number(c.likes || 0);
    if (!pempty(c.rating)) { rSum += Number(c.rating); rN++; }
  }
  return { count, averageRating: rN ? Math.floor((rSum / rN) * 10 + 0.5) / 10 : 5.0, totalLikes: likes };
}
function filterCommentsSync(allc: Row[], pagePath: string, sort: string, me: Row | null): Row[] {
  const norm = normPath(pagePath);
  const out: Row[] = [];
  for (const c of allc) {
    if (normPath(c.pagePath) !== norm) continue;
    const cc = { ...c };
    if (me) cc.canModerate = me.role === "admin" || me.role === "teacher";
    out.push(cc);
  }
  if (sort === "top") out.sort((a, b) => -(Number(a.likes || 0) + Number(a.rating || 0)) + (Number(b.likes || 0) + Number(b.rating || 0)));
  else out.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return out;
}
function paperUnlocked(p: Row, me: Row | null, purchases: Row[]): boolean {
  const price = Number(p.price || 0);
  if (price === 0) return true;
  if (!me) return false;
  if (me.role === "admin") return true;
  if (p.authorId === me.id) return true;
  return purchases.some((pur) => pur.userId === me.id && pur.paperId === p.id);
}

export async function buildReport(u: Row | null): Promise<Row | null> {
  if (!u) return null;
  const ct = (await pelGet("content")) as Row[];
  const subs = await userSubs(u.id);
  const results = await userResults(u.id);
  const gid = u.gradeId || "g1";
  const grade = gradesMeta().find((g) => g.id === gid) || null;
  const subjectReports: Row[] = [];
  for (const s of ct) {
    if (s.gradeId !== gid) continue;
    const qids: Record<string, boolean> = {};
    for (const l of s.lessons || []) for (const q of ((l.exercise || {}).questions || [])) qids[q.id] = true;
    for (const q of ((s.exercise || {}).questions || [])) qids[q.id] = true;
    const answered = subs.filter((sub) => qids[sub.questionId]);
    const correctN = answered.filter((sub) => sub.isCorrect).length;
    const accuracy = answered.length ? pround((correctN / answered.length) * 100) : 0;
    let doneN = 0;
    for (const d of (u.completedLessonIds || [])) for (const l of s.lessons || []) if (l.id === d) doneN++;
    const sExams = results.filter((r) => r.subjectId === s.id);
    const exAvg = sExams.length ? pround(sExams.reduce((a, r) => a + Number(r.percentage || 0), 0) / sExams.length) : accuracy;
    const combined = sExams.length ? pround((accuracy + exAvg) / 2) : accuracy;
    const des = combined >= 85 ? "خیلی خوب" : combined >= 70 ? "خوب" : combined >= 50 ? "قابل قبول" : "نیاز به تلاش بیشتر";
    let fb = "تمرین مستمر و مرور مفاهیم به تثبیت یادگیری کمک خواهد کرد.";
    if (des === "خیلی خوب") fb = "تسلط عالی بر کلیه مفاهیم، خلاقیت و درک عمیق در پاسخ‌گویی به تمارین.";
    else if (des === "خوب") fb = "عملکرد بسیار خوب و منظم، با کمی تمرین بیشتر به سطح عالی می‌رسد.";
    else if (des === "قابل قبول") fb = "مفاهیم پایه را فرا گرفته است؛ توصیه می‌شود تمارین تکمیلی حل شود.";
    const strengths: string[] = [];
    const needs: string[] = [];
    const totalLessons = (s.lessons || []).length;
    if (accuracy >= 80) strengths.push("دقت بالا در تمرین‌های تعاملی");
    if (doneN >= Math.ceil(Math.max(1, totalLessons) / 2)) strengths.push("پیشرفت منظم در جلسات درس");
    if (sExams.some((e2) => Number(e2.percentage || 0) >= 85)) strengths.push("کسب نتیجه درخشان در آزمون‌ها");
    if (accuracy < 60 && answered.length) needs.push("مرور مجدد بخش واژگان و مسائل کلیدی");
    if (doneN < Math.ceil(Math.max(1, totalLessons) / 3)) needs.push("افزایش ساعات مطالعه و مشاهده دروس");
    if (!strengths.length) strengths.push("انگیزه و اشتیاق به یادگیری");
    subjectReports.push({
      subjectId: s.id, subjectName: s.name, subjectIcon: s.icon, gradeId: gid,
      gradeName: grade ? grade.name : null, totalLessons, completedLessons: doneN,
      totalQuestions: Object.keys(qids).length, answeredQuestions: answered.length, correctAnswers: correctN,
      accuracyRate: accuracy, examsTaken: sExams.length, avgExamScore: exAvg,
      descriptiveGrade: des, teacherFeedback: fb, strengths, needsPractice: needs,
    });
  }
  const totalA = subs.length;
  const totalC = subs.filter((s) => s.isCorrect).length;
  const overall = totalA ? pround((totalC / totalA) * 100) : 100;
  const overallDes = overall >= 85 ? "خیلی خوب" : overall >= 70 ? "خوب" : overall >= 50 ? "قابل قبول" : "نیاز به تلاش بیشتر";
  const passed = results.filter((r) => r.passed).length;
  const recent = results.slice(0, 5).map((r) => ({ id: r.id, examTitle: r.examTitle, score: r.score, totalScore: r.totalScore, percentage: r.percentage, descriptiveGrade: r.descriptiveGrade, submittedAt: r.submittedAt }));
  return {
    student: { id: u.id, fullName: u.fullName, avatar: u.avatar || "🦊", email: u.email, gradeName: grade ? grade.name : null },
    issueDate: new Date().toISOString().slice(0, 10).replace(/-/g, "/"),
    overallScore: overall, overallDescriptive: overallDes,
    totalStudyHoursApprox: Math.max(1, pround((Number(u.xp || 0) + 50) / 60)),
    totalAnswered: totalA, totalCorrect: totalC, totalExamsTaken: results.length, passedExamsCount: passed,
    subjects: subjectReports, recentExams: recent.reverse(),
    principalNote: overallDes === "خیلی خوب" ? "با افتخار و خشنودی، پیشرفت و تلاش مستمر شما در تمامی دروس شایسته تقدیر و تحسین است." : "با استمرار در تمرین و مرور درس‌ها، شاهد درخشش روزافزون شما خواهیم بود.",
  };
}

// ==================== روتر اصلی (پورت route() پایتون) ====================
export async function pelHandle(
  method: string, P: string, Q: Record<string, string>,
  B: Record<string, any>, _H: Record<string, any>, F: Record<string, any>
): Promise<PelResp> {
  const M = method.toUpperCase();
  const authorization = Q.__auth || "";
  const me = await parseToken(authorization);
  const need = (roles?: string | string[]): PelResp | null => {
    if (!me) return [401, { error: "ابتدا وارد حساب شوید." }];
    if (roles) {
      const list = Array.isArray(roles) ? roles : [roles];
      if (list.indexOf(me.role) < 0) return [403, { error: "دسترسی غیرمجاز." }];
    }
    return null;
  };
  const setUser = async (u: Row): Promise<void> => {
    const users = (await pelGet("users")) as Row[];
    for (let i = 0; i < users.length; i++) if (users[i].id === u.id) users[i] = u;
    await pelPut("users", users);
  };
  const content = async (): Promise<Row[]> => (await pelGet("content")) as Row[];
  const putContent = async (ct: Row[]): Promise<void> => { await pelPut("content", ct); };

  // ---------- Auth (پورت دقیق route پایتون) ----------
  if (P === "/auth/register" && M === "POST") {
    const role0 = B.role || "student";
    if (role0 === "teacher" || role0 === "admin") return [403, { error: "ثبت‌نام مستقیم به عنوان «معلم» یا «مدیر» مجاز نیست. انتساب نقش معلم منحصراً از طریق پنل مدیریت انجام می‌شود." }];
    const fullName = String(B.fullName || "").trim();
    const email = String(B.email || "").trim().toLowerCase();
    const pw = String(B.password || "");
    if (fullName.length < 2) return [400, { error: "نام باید حداقل ۲ حرف باشد" }];
    if (!validEmail(email)) return [400, { error: "ایمیل معتبر نیست" }];
    if (pw.length < 6) return [400, { error: "رمز عبور باید حداقل ۶ نویسه باشد" }];
    const users0 = (await pelGet("users")) as Row[];
    if (users0.some((u) => u.email === email)) return [409, { error: "این ایمیل قبلاً ثبت شده است." }];
    const role = role0 === "parent" ? "parent" : "student";
    const u: Row = {
      id: uid("u"), email, fullName, passwordHash: await hashPw(pw),
      role, gradeId: B.gradeId || "g1",
      avatar: B.avatar || (role === "parent" ? "👨‍👩‍👧" : "🦊"),
      xp: 0, coins: 0, streak: 1, lastActiveDate: today(),
      completedLessonIds: [], unlockedBadges: [], createdAt: nowIso(),
    };
    users0.push(u);
    await pelPut("users", users0);
    await audit(u, "USER_REGISTER", "user", u.id, "ثبت‌نام کاربر جدید " + email);
    const tok = await makeToken(u);
    return [201, { user: toPublic(u), accessToken: tok, token: tok }];
  }
  if (P === "/auth/login" && M === "POST") {
    const email = String(B.email || "").trim().toLowerCase();
    const pw = String(B.password || "");
    const users = (await pelGet("users")) as Row[];
    for (let i = 0; i < users.length; i++) {
      const u = users[i];
      if (u.email === email) {
        if (!(await checkPw(pw, u.passwordHash))) return [401, { error: "رمز عبور نادرست است." }];
        touchStreak(u);
        users[i] = u;
        await pelPut("users", users);
        const tok = await makeToken(u);
        return [200, { user: toPublic(u), accessToken: tok, token: tok }];
      }
    }
    return [404, { error: "کاربری با این ایمیل یافت نشد." }];
  }
  if (P === "/auth/logout" && M === "POST") return [200, { ok: true }];
  if (P === "/auth/refresh" && M === "POST") {
    if (!me) return [401, { error: "نشست نامعتبر است." }];
    const tok = await makeToken(me);
    return [200, { accessToken: tok, token: tok }];
  }
  if (P === "/auth/me" && M === "GET") {
    const e = need(); if (e) return e;
    return [200, { user: toPublic(me as Row) }];
  }
  if (P === "/auth/me" && (M === "PATCH" || M === "PUT")) {
    const e = need(); if (e) return e;
    const u = { ...(me as Row) };
    if (!pempty(B.fullName)) u.fullName = String(B.fullName).trim();
    if (!pempty(B.gradeId)) u.gradeId = B.gradeId;
    if (!pempty(B.avatar)) u.avatar = B.avatar;
    if (!pempty(B.password)) {
      if (String(B.password).length < 6) return [400, { error: "رمز عبور باید حداقل ۶ نویسه باشد" }];
      u.passwordHash = await hashPw(String(B.password));
    }
    await setUser(u);
    return [200, { user: toPublic(u) }];
  }

  // ---------- Grades / Lessons (پورت دقیق route پایتون) ----------
  if (P === "/grades" && M === "GET") {
    // مرور مهمان آزاد («شروع رایگان») — فقط آمار شخصی نیاز به ورود دارد
    const ct = await content();
    const grades = gradesMeta().map((g) => ({ ...g, subjectCount: ct.filter((s) => s.gradeId === g.id).length }));
    const subs = me ? await userSubs(me.id) : [];
    const totalQ = Object.keys(allQuestions(ct)).length;
    const correct = subs.filter((s) => s.isCorrect).length;
    return [200, { grades, stats: { answered: subs.length, correct, totalQuestions: totalQ } }];
  }
  let gm = /^\/grades\/subject\/([a-z0-9-]+)$/.exec(P);
  if (gm && M === "GET") {
    for (const s0 of await content()) {
      if (s0.id === gm![1]) {
        const gname = (gradesMeta().find((g) => g.id === s0.gradeId) || {}).name || null;
        const lessons = (s0.lessons || []).map((l: Row) => ({
          id: l.id, title: l.title, content: l.content || "",
          sortOrder: l.sortOrder, sections: l.sections, keyNotes: l.keyNotes,
          importantQuestions: l.importantQuestions, worksheets: l.worksheets,
          audioUrl: l.audioUrl, concepts: l.concepts, vocabulary: l.vocabulary,
          opposites: l.opposites, wordFamilies: l.wordFamilies, spelling: l.spelling,
          exerciseId: (l.exercise || {}).id,
          questionCount: ((l.exercise || {}).questions || []).length,
        }));
        const ex = s0.exercise;
        return [200, {
          subject: { id: s0.id, name: s0.name, icon: s0.icon, gradeName: gname, goals: s0.goals, syllabus: s0.syllabus },
          lessons,
          exercise: ex ? { id: ex.id, title: ex.title, questionCount: (ex.questions || []).length } : null,
        }];
      }
    }
    return [404, { error: "درس یافت نشد." }];
  }
  gm = /^\/grades\/([a-z0-9]+)$/.exec(P);
  if (gm && M === "GET") {
    const grade = gradesMeta().find((g) => g.id === gm![1]);
    if (!grade) return [404, { error: "پایه یافت نشد." }];
    const subjects: Row[] = [];
    for (const s0 of await content()) {
      if (s0.gradeId !== gm![1]) continue;
      const lessons = (s0.lessons || []).map((l: Row) => {
        const ex = "exercise" in l ? stripQuestions(l.exercise) : null;
        return {
          id: l.id, title: l.title, content: l.content || "",
          sortOrder: l.sortOrder, sections: l.sections, keyNotes: l.keyNotes,
          importantQuestions: l.importantQuestions, worksheets: l.worksheets,
          audioUrl: l.audioUrl, concepts: l.concepts, vocabulary: l.vocabulary,
          opposites: l.opposites, wordFamilies: l.wordFamilies, spelling: l.spelling,
          exercise: ex,
        };
      });
      let qcount = 0;
      for (const ex of lessons.map((l: Row) => l.exercise)) if (ex) qcount += (ex.questions || []).length;
      if (s0.exercise) qcount += ((s0.exercise.questions || []).length);
      subjects.push({ id: s0.id, name: s0.name, icon: s0.icon, goals: s0.goals, lessonCount: lessons.length, lessons, questionCount: qcount });
    }
    return [200, { grade, subjects }];
  }
  if (P === "/lessons" || P.startsWith("/lessons/")) {
    let lid: string | null = null;
    let isEx = false;
    let m = /^\/lessons\/exercise\/(.+)$/.exec(P);
    if (m) { isEx = true; lid = m[1]; }
    else {
      m = /^\/lessons\/([^/]+)$/.exec(P);
      if (m) lid = m[1];
    }
    if (lid !== null) {
      for (const s of await content()) {
        for (const l of s.lessons || []) {
          if (l.id === lid) {
            if (isEx) {
              if (!("exercise" in l)) return [404, { error: "تمرینی یافت نشد." }];
              return [200, { exercise: stripQuestions(l.exercise), lessonId: l.id, subjectId: s.id }];
            }
            const lesson = { ...l };
            if ("exercise" in lesson) lesson.exercise = stripQuestions(lesson.exercise);
            return [200, { lesson, subject: { id: s.id, name: s.name, icon: s.icon, gradeId: s.gradeId } }];
          }
        }
      }
      return [404, { error: "درس یافت نشد." }];
    }
  }

  // ---------- Submissions ----------
  if (P === "/submissions") {
    if (M === "POST") {
      const e = need(); if (e) return e;
      const qid = String(B.questionId || "");
      const qmap = allQuestions(await content());
      if (!qmap[qid]) return [404, { error: "سؤال یافت نشد." }];
      const question = qmap[qid];
      const ev = evalQuestion(question, B.answer || "");
      const subs = (await pelGet("submissions")) as Row[];
      const sub: Row = { id: uid("sub"), userId: me!.id, questionId: qid, answer: B.answer || "", isCorrect: ev.isCorrect, score: ev.score, submittedAt: nowIso() };
      let replaced = false;
      for (let i = 0; i < subs.length; i++) {
        if (subs[i].userId === me!.id && subs[i].questionId === qid) { subs[i] = sub; replaced = true; }
      }
      if (!replaced) subs.push(sub);
      await pelPut("submissions", subs);
      const pts = Number(question.points || 1);
      const earnedXp = ev.isCorrect ? pts * 10 : 2;
      const earnedCoins = ev.isCorrect ? Math.max(1, pts * 3) : 0;
      const users = (await pelGet("users")) as Row[];
      const ui = users.findIndex((u) => u.id === me!.id);
      if (ui >= 0) {
        const u = users[ui];
        u.xp = Number(u.xp || 0) + earnedXp;
        u.coins = Number(u.coins || 0) + earnedCoins;
        touchStreak(u);
        const mine = subs.filter((s) => s.userId === u.id);
        u.__examResults = await userResults(u.id);
        awardBadges(u, mine);
        delete u.__examResults;
        users[ui] = u;
        await pelPut("users", users);
      }
      return [201, { isCorrect: ev.isCorrect, score: ev.score, correctAnswer: question.answer || "", explanation: question.explanation, earnedXp, earnedCoins, submission: sub, user: toPublic(users[ui >= 0 ? ui : 0] || (me as Row)) }];
    }
    return [200, { submissions: me ? await userSubs(me.id) : [] }];
  }

  // ---------- Gamification ----------
  if (P === "/gamification/me" && M === "GET") {
    const e = need(); if (e) return e;
    const subs = await userSubs(me!.id);
    const results = await userResults(me!.id);
    const unl = me!.unlockedBadges || [];
    const bs = badges().map((b) => ({ ...b, isUnlocked: unl.indexOf(b.id) >= 0 }));
    const t = today();
    const tSubs = subs.filter((s) => String(s.submittedAt || "").startsWith(t)).length;
    const tExams = results.filter((r) => String(r.submittedAt || "").startsWith(t) && r.passed).length;
    const done = (me!.completedLessonIds || []).length;
    const correct = subs.filter((s) => s.isCorrect).length;
    const passed = results.filter((r) => r.passed).length;
    return [200, {
      user: toPublic(me as Row), badges: bs,
      dailyMissions: [
        { id: "mission-subs", title: "تمرین روزانه", description: "حل حداقل ۳ تمرین در سامانه", icon: "✍️", rewardXp: 30, rewardCoins: 15, current: tSubs, target: 3, completed: tSubs >= 3 },
        { id: "mission-exam", title: "چالش آزمون", description: "شرکت در یک آزمون و کسب نمره قبولی", icon: "🎯", rewardXp: 60, rewardCoins: 30, current: tExams, target: 1, completed: tExams >= 1 },
        { id: "mission-lesson", title: "یادگیری پویا", description: "مطالعه یک درس جدید", icon: "📖", rewardXp: 25, rewardCoins: 10, current: Math.min(1, done), target: 1, completed: done > 0 },
      ],
      stats: { totalAnswered: subs.length, totalCorrect: correct, totalExams: results.length, passedExams: passed },
    }];
  }
  if (P === "/gamification/avatar" && M === "POST") {
    const e = need(); if (e) return e;
    const av = String(B.avatar || "🦊").slice(0, 8);
    const users = (await pelGet("users")) as Row[];
    const ui = users.findIndex((u) => u.id === me!.id);
    if (ui >= 0) { users[ui].avatar = av; await pelPut("users", users); }
    return [200, { user: toPublic({ ...(me as Row), avatar: av }) }];
  }
  if (P === "/gamification/complete-lesson" && M === "POST") {
    const e = need(); if (e) return e;
    const lid = String(B.lessonId || "");
    if (!lid) return [400, { error: "شناسه درس ارسال نشده است." }];
    const users = (await pelGet("users")) as Row[];
    const ui = users.findIndex((u) => u.id === me!.id);
    if (ui >= 0) {
      const u = users[ui];
      if (!Array.isArray(u.completedLessonIds)) u.completedLessonIds = [];
      if (u.completedLessonIds.indexOf(lid) < 0) u.completedLessonIds.push(lid);
      u.__examResults = await userResults(u.id);
      awardBadges(u, await userSubs(u.id));
      delete u.__examResults;
      users[ui] = u;
      await pelPut("users", users);
      return [200, { user: toPublic(u) }];
    }
    return [200, { user: toPublic(me as Row) }];
  }
  if ((P === "/gamification/dictation-reward" || P === "/gamification/endless-math-reward" || P === "/gamification/endless-reward") && M === "POST") {
    const e = need(); if (e) return e;
    let xpE = 0, coinsE = 0, msg = "";
    if (P === "/gamification/dictation-reward") {
      const cc = Number(B.correctCount || 0);
      const tc = Math.max(1, Number(B.totalCount || 1));
      const perfect = cc === tc;
      xpE = cc * 15 + (perfect ? 40 : 15);
      coinsE = cc * 5 + (perfect ? 20 : 5);
      msg = perfect ? "🌟 املای ۲۰ و بدون غلط! آفرین به این دقت!" : "👏 تلاش بسیار عالی در کارگاه املا!";
    } else {
      const n = Math.max(1, Number(B.correctCount || 1));
      xpE = Math.min(15, n * 2);
      coinsE = Math.min(6, n);
      msg = "آفرین! " + n + " پاسخ درست 🎉";
    }
    const users = (await pelGet("users")) as Row[];
    const ui = users.findIndex((u) => u.id === me!.id);
    if (ui >= 0) {
      const u = users[ui];
      u.xp = Number(u.xp || 0) + xpE;
      u.coins = Number(u.coins || 0) + coinsE;
      u.__examResults = await userResults(u.id);
      awardBadges(u, await userSubs(u.id));
      delete u.__examResults;
      users[ui] = u;
      await pelPut("users", users);
      return [200, { user: toPublic(u), xpEarned: xpE, coinsEarned: coinsE, message: msg }];
    }
    return [200, { user: toPublic(me as Row), xpEarned: xpE, coinsEarned: coinsE, message: msg }];
  }
  if (P === "/gamification/leaderboard" && M === "GET") {
    const e = need(); if (e) return e;
    const gid = Q.gradeId || null;
    const rows = ((await pelGet("users")) as Row[]).filter((u) => u.role === "student" && (!gid || (u.gradeId || "g1") === gid));
    rows.sort((a, b) => Number(b.xp || 0) - Number(a.xp || 0));
    const entries = rows.slice(0, 50).map((u, i) => {
      const lvl = calcLevel(Number(u.xp || 0));
      const gname = (gradesMeta().find((g) => g.id === (u.gradeId || "g1")) || {}).name || null;
      return { rank: i + 1, userId: u.id, fullName: u.fullName, avatar: u.avatar || "🦊", gradeName: gname, xp: Number(u.xp || 0), level: lvl.level, levelTitle: lvl.levelTitle, badgeCount: (u.unlockedBadges || []).length, isCurrentUser: u.id === me!.id };
    });
    return [200, { entries }];
  }

  // ---------- Exams ----------
  if (P === "/exams" && M === "GET") {
    const out: Row[] = [];
    for (const ex of (await pelGet("exams")) as Row[]) {
      if (!pempty(Q.gradeId) && ex.gradeId !== Q.gradeId) continue;
      if (!pempty(Q.subjectId) && (ex.subjectId || "") !== Q.subjectId) continue;
      let exx: Row = { ...ex };
      if (!me || (me.role !== "teacher" && me.role !== "admin")) exx = maskQuestions(exx);
      out.push(exx);
    }
    return [200, { exams: out }];
  }
  if (P === "/exams" && M === "POST") {
    const e = need(["teacher", "admin"]); if (e) return e;
    if (pempty(B.title) || pempty(B.questions)) return [400, { error: "عنوان و سؤالات الزامی است." }];
    const qs = (B.questions as Row[]).map((q) => {
      const qq = { ...q };
      if (pempty(qq.id)) qq.id = uid("q");
      if (qq.points == null) qq.points = 1;
      return qq;
    });
    const ex: Row = {
      id: uid("exam"), title: B.title, description: B.description || "",
      gradeId: B.gradeId, subjectId: B.subjectId,
      durationMinutes: Number(B.durationMinutes || 15), passingScore: Number(B.passingScore || 60),
      createdBy: me!.id, createdAt: nowIso(), questions: qs,
    };
    const exams = (await pelGet("exams")) as Row[];
    exams.push(ex);
    await pelPut("exams", exams);
    await audit(me, "EXAM_CREATE", "exam", ex.id, "ساخت آزمون «" + ex.title + "»");
    return [201, { exam: ex }];
  }
  let m = /^\/exams\/([^/]+)\/submit$/.exec(P);
  if (m && M === "POST") {
    const e = need(); if (e) return e;
    const exam = ((await pelGet("exams")) as Row[]).find((ex) => ex.id === m![1]);
    if (!exam) return [404, { error: "آزمون یافت نشد." }];
    const answers = (B.answers && typeof B.answers === "object") ? B.answers : {};
    let total = 0, earned = 0;
    const details: Row[] = [];
    for (const q of exam.questions || []) {
      const given = answers[q.id] || "";
      const ev = evalQuestion(q, given);
      total += Number(q.points || 1);
      earned += ev.score;
      details.push({ questionId: q.id, prompt: q.prompt, type: q.type, givenAnswer: given, correctAnswer: q.answer || "", explanation: q.explanation, isCorrect: ev.isCorrect, points: q.points || 1 });
    }
    const pct = total > 0 ? pround((earned / total) * 100) : 0;
    const passing = Number(exam.passingScore || 60);
    const passed = pct >= passing;
    const des = pct >= 85 ? "خیلی خوب" : pct >= 70 ? "خوب" : pct >= 50 ? "قابل قبول" : "نیاز به تلاش بیشتر";
    const xpEarned = earned * 10 + (passed ? 50 : 10) + (pct === 100 ? 50 : 0);
    const coinsEarned = pround(earned * 3) + (passed ? 20 : 5);
    const result: Row = {
      id: uid("res"), examId: exam.id, examTitle: exam.title, gradeId: exam.gradeId, subjectId: exam.subjectId,
      userId: me!.id, userName: me!.fullName, userAvatar: me!.avatar || "🦊",
      score: earned, totalScore: total, percentage: pct, descriptiveGrade: des, passed,
      timeSpentSeconds: Number(B.timeSpentSeconds || 0), details, submittedAt: nowIso(),
      xpEarned, coinsEarned,
    };
    const results = (await pelGet("examResults")) as Row[];
    results.push(result);
    await pelPut("examResults", results);
    const users = (await pelGet("users")) as Row[];
    const ui = users.findIndex((u) => u.id === me!.id);
    if (ui >= 0) {
      const u = users[ui];
      u.xp = Number(u.xp || 0) + xpEarned;
      u.coins = Number(u.coins || 0) + coinsEarned;
      touchStreak(u);
      u.__examResults = await userResults(u.id);
      awardBadges(u, await userSubs(u.id));
      delete u.__examResults;
      users[ui] = u;
      await pelPut("users", users);
    }
    return [201, { result }];
  }
  m = /^\/exams\/([^/]+)\/my-results$/.exec(P);
  if (m && M === "GET") {
    const e = need(); if (e) return e;
    return [200, { results: (await userResults(me!.id)).filter((r) => r.examId === m![1]) }];
  }
  m = /^\/exams\/([^/]+)$/.exec(P);
  if (m) {
    if (M === "GET") {
      for (const ex of (await pelGet("exams")) as Row[]) {
        if (ex.id === m![1]) {
          let exx: Row = { ...ex };
          if (!me || (me.role !== "teacher" && me.role !== "admin")) exx = maskQuestions(exx);
          return [200, { exam: exx }];
        }
      }
      return [404, { error: "آزمون یافت نشد." }];
    }
    const e = need(["teacher", "admin"]); if (e) return e;
    const exams = (await pelGet("exams")) as Row[];
    const idx = exams.findIndex((ex) => ex.id === m![1]);
    if (M === "PUT") {
      if (idx < 0) return [404, { error: "آزمون یافت نشد." }];
      const ex = { ...exams[idx] };
      for (const k of ["title", "description", "gradeId", "subjectId", "durationMinutes", "passingScore"]) if (k in B) ex[k] = B[k];
      if (!pempty(B.questions)) {
        ex.questions = (B.questions as Row[]).map((q) => {
          const qq = { ...q };
          if (pempty(qq.id)) qq.id = uid("q");
          if (qq.points == null) qq.points = 1;
          return qq;
        });
      }
      exams[idx] = ex;
      await pelPut("exams", exams);
      return [200, { exam: ex }];
    }
    if (M === "DELETE") {
      if (idx < 0) return [404, { error: "آزمون یافت نشد." }];
      exams.splice(idx, 1);
      await pelPut("exams", exams);
      return [200, { ok: true }];
    }
  }

  // ---------- Report Card ----------
  m = /^\/report-card\/student\/([^/]+)$/.exec(P);
  if (P === "/report-card/me" || m) {
    let target: Row | null = me;
    if (m) {
      const e = need(["teacher", "admin"]); if (e) return e;
      target = ((await pelGet("users")) as Row[]).find((u) => u.id === m![1]) || null;
      if (!target) return [404, { error: "کاربر یافت نشد." }];
    } else {
      const e = need(); if (e) return e;
    }
    const rc = await buildReport(target);
    if (!rc) return [404, { error: "اطلاعات کارنامه یافت نشد." }];
    return [200, { reportCard: rc }];
  }

  // ---------- Comments ----------
  if (P === "/comments" && M === "GET") {
    const allc = (await pelGet("comments")) as Row[];
    return [200, { comments: filterCommentsSync(allc, Q.pagePath || "/", Q.sort || "newest", me), stats: commentStatsSync(allc, Q.pagePath || "/") }];
  }
  if (P === "/comments/recent" && M === "GET") {
    const limit = Math.min(50, Number(Q.limit || 10));
    const allc = (await pelGet("comments")) as Row[];
    return [200, { comments: allc.slice(-limit).reverse() }];
  }
  if (P === "/comments" && M === "POST") {
    const pagePath = String(B.pagePath || "");
    const txt = String(B.content || "").trim();
    if (!pagePath) return [400, { error: "آدرس صفحه الزامی است." }];
    if (txt.length < 2) return [400, { error: "متن دیدگاه باید حداقل شامل ۲ حرف باشد." }];
    let authorName = String(B.authorName || "").trim();
    let authorAvatar = String(B.authorAvatar || "").trim();
    let authorRole = B.authorRole || "guest";
    let userId = null, userGrade = null;
    if (me) {
      authorName = me.fullName; authorAvatar = me.avatar || "🦊"; authorRole = me.role; userId = me.id; userGrade = me.gradeId;
    } else {
      authorName = authorName || "کاربر مهمان";
      authorAvatar = authorAvatar || "👤";
      if (["student", "teacher", "parent", "guest"].indexOf(authorRole) < 0) authorRole = "guest";
    }
    const c: Row = {
      id: uid("cmt"), pagePath, pageTitle: B.pageTitle ? String(B.pageTitle).slice(0, 120) : null,
      authorName, authorAvatar, authorRole, userId, userGrade, content: txt,
      rating: !pempty(B.rating) ? Number(B.rating) : null, likes: 0, likedBy: [], replies: [], createdAt: nowIso(),
    };
    const allc = (await pelGet("comments")) as Row[];
    allc.push(c);
    await pelPut("comments", allc);
    return [201, { comment: c, message: "دیدگاه شما با موفقیت ثبت شد." }];
  }
  m = /^\/comments\/([^/]+)\/like$/.exec(P);
  if (m && M === "POST") {
    const clientKey = String(B.clientKey || (me ? me.id : "anon"));
    const allc = (await pelGet("comments")) as Row[];
    for (let i = 0; i < allc.length; i++) {
      const c = allc[i];
      if (c.id === m![1]) {
        if (!Array.isArray(c.likedBy)) c.likedBy = [];
        let already: boolean;
        if (c.likedBy.indexOf(clientKey) >= 0) {
          c.likedBy = c.likedBy.filter((k: string) => k !== clientKey);
          c.likes = Math.max(0, Number(c.likes || 0) - 1);
          already = false;
        } else {
          c.likedBy.push(clientKey);
          c.likes = Number(c.likes || 0) + 1;
          already = true;
        }
        allc[i] = c;
        await pelPut("comments", allc);
        return [200, { likes: Number(c.likes), alreadyLiked: already }];
      }
    }
    return [404, { error: "دیدگاه یافت نشد." }];
  }
  m = /^\/comments\/([^/]+)\/reply$/.exec(P);
  if (m && M === "POST") {
    const txt = String(B.content || "").trim();
    if (txt.length < 2) return [400, { error: "متن پاسخ باید حداقل شامل ۲ حرف باشد." }];
    const reply: Row = {
      id: uid("rep"), authorName: me ? me.fullName : (B.authorName || "کاربر مهمان"),
      authorAvatar: (me ? me.avatar : null) || "🌟", authorRole: me ? me.role : "guest",
      userId: me ? me.id : null, userGrade: me ? me.gradeId : null,
      content: txt, likes: 0, likedBy: [], createdAt: nowIso(),
    };
    const allc = (await pelGet("comments")) as Row[];
    for (let i = 0; i < allc.length; i++) {
      const c = allc[i];
      if (c.id === m![1]) {
        if (!Array.isArray(c.replies)) c.replies = [];
        c.replies.push(reply);
        allc[i] = c;
        await pelPut("comments", allc);
        return [201, { reply, message: "پاسخ شما با موفقیت ثبت شد." }];
      }
    }
    return [404, { error: "دیدگاه یافت نشد." }];
  }
  m = /^\/comments\/([^/]+)\/reply\/([^/]+)\/like$/.exec(P);
  if (m && M === "POST") {
    const allc = (await pelGet("comments")) as Row[];
    for (let i = 0; i < allc.length; i++) {
      const c = allc[i];
      if (c.id === m![1]) {
        for (let j = 0; j < (c.replies || []).length; j++) {
          if (c.replies[j].id === m![2]) {
            c.replies[j].likes = Number(c.replies[j].likes || 0) + 1;
            allc[i] = c;
            await pelPut("comments", allc);
            return [200, { likes: c.replies[j].likes }];
          }
        }
        return [404, { error: "پاسخ یافت نشد." }];
      }
    }
    return [404, { error: "دیدگاه یافت نشد." }];
  }

  // ---------- Marketplace ----------
  if (P === "/marketplace/papers" && M === "GET") {
    const purchases = (await pelGet("purchases")) as Row[];
    const out: Row[] = [];
    for (const p of (await pelGet("papers")) as Row[]) {
      if (!pempty(Q.gradeId) && p.gradeId !== Q.gradeId) continue;
      if (!pempty(Q.subjectId) && (p.subjectId || "") !== Q.subjectId) continue;
      if (!pempty(Q.term) && (p.term || "") !== Q.term) continue;
      const pp = { ...p, isPurchased: paperUnlocked(p, me, purchases) };
      delete pp.questions;
      out.push(pp);
    }
    return [200, { papers: out, total: out.length }];
  }
  if (P === "/marketplace/papers" && M === "POST") {
    const e = need(["teacher", "admin"]); if (e) return e;
    if (pempty(B.title)) return [400, { error: "عنوان الزامی است." }];
    const p: Row = { id: uid("paper"), authorId: me!.id, authorName: me!.fullName, createdAt: nowIso(), ...B };
    if (!pempty(B.questions)) {
      p.questions = (B.questions as Row[]).map((q) => {
        const qq = { ...q };
        if (pempty(qq.id)) qq.id = uid("q");
        return qq;
      });
    }
    const papers = (await pelGet("papers")) as Row[];
    papers.push(p);
    await pelPut("papers", papers);
    return [201, { paper: p, message: "نمونه سوال با موفقیت ساخته شد." }];
  }
  m = /^\/marketplace\/papers\/([^/]+)\/purchase$/.exec(P);
  if (m && M === "POST") {
    const e = need(); if (e) return e;
    const method = B.paymentMethod || "coins";
    const papers = (await pelGet("papers")) as Row[];
    const paper = papers.find((x) => x.id === m![1]);
    if (!paper) return [404, { error: "نمونه سوال یافت نشد." }];
    const price = Number(paper.price || 0);
    if (price > 0) {
      if (method !== "coins") return [400, { error: "درگاه پرداخت در این نسخه فعال نیست؛ خرید فقط با سکه ممکن است." }];
      const cost = !pempty(paper.coinsPrice) ? Number(paper.coinsPrice) : Math.ceil(price / 250);
      if (Number(me!.coins || 0) < cost) return [400, { error: "سکه‌های شما کافی نیست. تمرین حل کنید و سکه کسب کنید!" }];
      const users = (await pelGet("users")) as Row[];
      const ui = users.findIndex((u) => u.id === me!.id);
      if (ui >= 0) { users[ui].coins = Number(users[ui].coins || 0) - cost; await pelPut("users", users); }
    }
    const purchases = (await pelGet("purchases")) as Row[];
    const purchase: Row = { id: uid("pur"), userId: me!.id, userName: me!.fullName, paperId: paper.id, paperTitle: paper.title, price, method, createdAt: nowIso() };
    purchases.push(purchase);
    await pelPut("purchases", purchases);
    return [200, { ok: true, message: "خرید نمونه سوال با موفقیت انجام شد و فایل در دسترس شما قرار گرفت.", purchase, wallet: { balance: 0, coins: Number(me!.coins || 0) }, paper: { ...paper, isPurchased: true } }];
  }
  m = /^\/marketplace\/papers\/([^/]+)$/.exec(P);
  if (m) {
    const papers = (await pelGet("papers")) as Row[];
    const idx = papers.findIndex((x) => x.id === m![1]);
    if (idx >= 0) {
      const p = papers[idx];
      if (M === "DELETE") {
        const e = need(); if (e) return e;
        if (me!.role !== "admin" && (p.authorId || "") !== me!.id) return [403, { error: "فقط مؤلف یا مدیر می‌تواند حذف کند." }];
        papers.splice(idx, 1);
        await pelPut("papers", papers);
        return [200, { ok: true, message: "نمونه سوال با موفقیت حذف گردید." }];
      }
      const purchases = (await pelGet("purchases")) as Row[];
      const pp = { ...p };
      if (paperUnlocked(p, me, purchases)) {
        pp.isPurchased = true;
        return [200, { paper: pp }];
      }
      pp.questions = (p.questions || []).map((q: Row, i: number) => ({
        id: q.id, type: q.type, prompt: q.prompt, options: q.options, points: q.points,
        answer: i === 0 ? (q.answer || "") : "🔒 پاسخ بعد از خرید و دریافت آزمون در دسترس است",
        explanation: i === 0 && q.explanation ? q.explanation : null,
      }));
      pp.isPurchased = false;
      return [200, { paper: pp }];
    }
    return [404, { error: "نمونه سوال مورد نظر یافت نشد." }];
  }
  if (P === "/marketplace/wallet" && M === "GET") {
    const e = need(); if (e) return e;
    const tx = ((await pelGet("purchases")) as Row[]).filter((p) => p.userId === me!.id).map((p) => ({ type: "purchase", amount: p.price, createdAt: p.createdAt, desc: p.paperTitle }));
    return [200, { wallet: { balance: 0, coins: Number(me!.coins || 0) }, transactions: tx }];
  }
  if (P === "/marketplace/wallet/deposit" && M === "POST") return [400, { error: "درگاه پرداخت در این نسخه غیرفعال است. برای خرید از سکه استفاده کنید." }];
  if (P === "/marketplace/my-purchases" && M === "GET") {
    const e = need(); if (e) return e;
    const owned = new Set(((await pelGet("purchases")) as Row[]).filter((p) => p.userId === me!.id).map((p) => p.paperId));
    const out = ((await pelGet("papers")) as Row[]).filter((p) => owned.has(p.id)).map((p) => ({ ...p, isPurchased: true }));
    return [200, { papers: out }];
  }
  if (P === "/marketplace/my-sales" && M === "GET") {
    const e = need(["teacher", "admin"]); if (e) return e;
    const mine = ((await pelGet("papers")) as Row[]).filter((p) => p.authorId === me!.id);
    let rev = 0;
    const sales: Row[] = [];
    for (const pur of (await pelGet("purchases")) as Row[]) {
      for (const mp of mine) if (pur.paperId === mp.id) { rev += Number(pur.price || 0); sales.push(pur); }
    }
    return [200, { papers: mine, revenue: rev, sales }];
  }

  // ---------- Teacher Panel ----------
  if (P === "/teacher/overview" && M === "GET") {
    const e = need(["teacher", "admin"]); if (e) return e;
    const ct = await content();
    const users = (await pelGet("users")) as Row[];
    const students = users.filter((u) => u.role === "student").length;
    const allResults = (await pelGet("examResults")) as Row[];
    const result: Row[] = [];
    let allSubjects = 0;
    for (const g of gradesMeta()) {
      const subs: Row[] = [];
      for (const s of ct) {
        if (s.gradeId !== g.id) continue;
        let q = 0;
        const ls: Row[] = [];
        for (const l of s.lessons || []) {
          q += ((l.exercise || {}).questions || []).length;
          ls.push({ id: l.id, title: l.title, createdBy: l.createdBy, createdByName: l.createdByName, isOwnLesson: l.createdBy === me!.id });
        }
        q += ((s.exercise || {}).questions || []).length;
        allSubjects++;
        subs.push({ id: s.id, name: s.name, icon: s.icon, isOwnSubject: s.createdBy === me!.id, lessonCount: ls.length, questionCount: q, lessonsSummary: ls });
      }
      result.push({ ...g, subjects: subs });
    }
    return [200, { grades: result, stats: { totalStudents: students, totalSubjects: allSubjects, totalExamsTaken: allResults.length } }];
  }
  if (P === "/teacher/students" && M === "GET") {
    const e = need(["teacher", "admin"]); if (e) return e;
    const gmap: Record<string, string> = {};
    for (const g of gradesMeta()) gmap[g.id] = g.name;
    const out: Row[] = [];
    for (const u of (await pelGet("users")) as Row[]) {
      if (u.role !== "student") continue;
      const subs = await userSubs(u.id);
      const res = await userResults(u.id);
      const correct = subs.filter((s) => s.isCorrect).length;
      const answered = subs.length;
      const avg = res.length ? pround(res.reduce((a, r) => a + Number(r.percentage || 0), 0) / res.length) : 0;
      const pub = toPublic(u);
      pub.gradeName = gmap[u.gradeId] || "پایه اول";
      pub.answeredCount = answered;
      pub.correctCount = correct;
      pub.accuracy = answered ? pround((correct / answered) * 100) : 0;
      pub.examsCount = res.length;
      pub.avgExamScore = avg;
      out.push(pub);
    }
    return [200, { students: out }];
  }
  if (P === "/teacher/exam-results" && M === "GET") {
    const e = need(["teacher", "admin"]); if (e) return e;
    return [200, { results: ((await pelGet("examResults")) as Row[]).slice().reverse() }];
  }
  if (P === "/teacher/subjects" && M === "POST") {
    const e = need(["teacher", "admin"]); if (e) return e;
    if (pempty(B.gradeId) || pempty(B.name)) return [400, { error: "پایه و نام درس الزامی است." }];
    const s: Row = {
      id: "own-" + Math.random().toString(16).slice(2, 10), gradeId: B.gradeId, name: B.name,
      icon: B.icon || "📚", goals: B.goals || [], syllabus: B.syllabus || [], lessons: [],
      createdBy: me!.id, createdByName: me!.email,
    };
    const ct = await content();
    ct.push(s);
    await putContent(ct);
    await audit(me, "CONTENT_CREATE", "subject", s.id, "ایجاد درس «" + s.name + "»");
    return [201, { subject: s }];
  }
  m = /^\/teacher\/subjects\/([^/]+)\/lessons$/.exec(P);
  if (m && M === "POST") {
    const e = need(["teacher", "admin"]); if (e) return e;
    if (pempty(B.title)) return [400, { error: "عنوان جلسه الزامی است." }];
    const ct = await content();
    const idx = ct.findIndex((s) => s.id === m![1]);
    if (idx < 0) return [404, { error: "درس یافت نشد." }];
    const ls = Array.isArray(ct[idx].lessons) ? ct[idx].lessons : [];
    const lesson: Row = {
      id: "own-" + Math.random().toString(16).slice(2, 10), title: B.title, content: B.content || "",
      sections: B.sections || [], sortOrder: ls.length + 1,
      createdBy: me!.id, createdByName: me!.email, createdAt: nowIso(), updatedAt: nowIso(),
    };
    for (const k of ["concepts", "vocabulary", "opposites", "wordFamilies", "spelling", "keyNotes", "importantQuestions", "worksheets"]) if (k in B) lesson[k] = B[k];
    ct[idx].lessons = ls.concat([lesson]);
    await putContent(ct);
    await audit(me, "CONTENT_CREATE", "lesson", lesson.id, "افزودن جلسه «" + lesson.title + "»");
    return [201, { lesson }];
  }
  m = /^\/teacher\/subjects\/([^/]+)$/.exec(P);
  if (m && (M === "GET" || M === "PATCH" || M === "POST")) {
    const e = need(["teacher", "admin"]); if (e) return e;
    const ct = await content();
    const idx = ct.findIndex((s) => s.id === m![1]);
    if (idx < 0) return [404, { error: "درس یافت نشد." }];
    if (M === "GET") return [200, { subject: ct[idx] }];
    if (M === "PATCH") {
      if (me!.role !== "admin" && !pempty(ct[idx].createdBy) && ct[idx].createdBy !== me!.id) return [403, { error: "شما تنها مجاز به ویرایش دروسی هستید که خودتان ایجاد کرده‌اید." }];
      for (const k of ["name", "icon", "goals", "syllabus"]) if (k in B) ct[idx][k] = B[k];
      await putContent(ct);
      return [200, { subject: ct[idx] }];
    }
    if (pempty(B.title)) return [400, { error: "عنوان جلسه الزامی است." }];
    const lesson: Row = {
      id: "own-" + Math.random().toString(16).slice(2, 10), title: B.title, content: B.content || "",
      sections: [], sortOrder: (ct[idx].lessons || []).length + 1,
      createdBy: me!.id, createdByName: me!.email, createdAt: nowIso(), updatedAt: nowIso(),
    };
    for (const k of ["concepts", "vocabulary", "opposites", "wordFamilies", "spelling"]) if (k in B) lesson[k] = B[k];
    if (!Array.isArray(ct[idx].lessons)) ct[idx].lessons = [];
    ct[idx].lessons.push(lesson);
    await putContent(ct);
    await audit(me, "CONTENT_CREATE", "lesson", lesson.id, "افزودن جلسه «" + lesson.title + "»");
    return [201, { lesson }];
  }
  m = /^\/teacher\/lessons\/([^/]+)\/exercise$/.exec(P);
  if (m && M === "POST") {
    const e = need(["teacher", "admin"]); if (e) return e;
    const ct = await content();
    for (let i = 0; i < ct.length; i++) {
      for (let j = 0; j < (ct[i].lessons || []).length; j++) {
        if (ct[i].lessons[j].id === m![1]) {
          const ex: Row = { id: "own-ex-" + Math.random().toString(16).slice(2, 10), lessonId: ct[i].lessons[j].id, title: B.title || "تمرین", instructions: B.instructions || "", questions: [], createdBy: me!.id };
          ct[i].lessons[j].exercise = ex;
          await putContent(ct);
          return [201, { exercise: ex }];
        }
      }
    }
    return [404, { error: "آموزش یافت نشد." }];
  }
  m = /^\/teacher\/lessons\/([^/]+)$/.exec(P);
  if (m && (M === "GET" || M === "PUT" || M === "PATCH" || M === "DELETE")) {
    const e = need(["teacher", "admin"]); if (e) return e;
    const ct = await content();
    let si = -1, li = -1;
    for (let i = 0; i < ct.length && si < 0; i++) {
      for (let j = 0; j < (ct[i].lessons || []).length; j++) {
        if (ct[i].lessons[j].id === m![1]) { si = i; li = j; break; }
      }
    }
    if (si < 0) return [404, { error: "آموزش یافت نشد." }];
    const found = ct[si].lessons[li];
    if (M === "GET") return [200, { lesson: found }];
    if (M === "PUT" || M === "PATCH") {
      if (me!.role !== "admin" && !pempty(found.createdBy) && found.createdBy !== me!.id) return [403, { error: "شما مجاز به ویرایش محتوای ایجادشده توسط سایر معلمان یا مدیر نیستید." }];
      const upd = { ...found };
      for (const [k, v] of Object.entries(B)) if (k !== "id") upd[k] = v;
      upd.updatedAt = nowIso();
      ct[si].lessons[li] = upd;
      await putContent(ct);
      await audit(me, "CONTENT_UPDATE", "lesson", upd.id, "ویرایش جلسه «" + upd.title + "»");
      return [200, { lesson: upd }];
    }
    if (me!.role !== "admin") return [403, { error: "حذف کامل محتوای آموزشی منحصراً در اختیار مدیر ارشد سامانه است." }];
    ct[si].lessons.splice(li, 1);
    await putContent(ct);
    await audit(me, "CONTENT_DELETE", "lesson", m![1], "حذف جلسه آموزشی");
    return [200, { ok: true, message: "محتوا با موفقیت توسط مدیر حذف گردید." }];
  }
  m = /^\/teacher\/exercises\/([^/]+)$/.exec(P);
  if (m) {
    const e = need(["teacher", "admin"]); if (e) return e;
    const ct = await content();
    for (let i = 0; i < ct.length; i++) {
      const pool: [string, number | null, Row][] = [];
      if (ct[i].exercise && typeof ct[i].exercise === "object") pool.push(["subject", null, ct[i].exercise]);
      for (let j = 0; j < (ct[i].lessons || []).length; j++) if (ct[i].lessons[j].exercise && typeof ct[i].lessons[j].exercise === "object") pool.push(["lesson", j, ct[i].lessons[j].exercise]);
      for (const [kind, lidx, ex] of pool) {
        if (ex.id !== m![1]) continue;
        if (kind === "lesson" && me!.role !== "admin" && !pempty((ct[i].lessons[lidx as number] || {}).createdBy) && ct[i].lessons[lidx as number].createdBy !== me!.id) return [403, { error: "فقط مؤلف یا مدیر می‌تواند تمرین را ویرایش کند." }];
        if (M === "PUT" || M === "PATCH") {
          const exx = { ...ex };
          for (const k of ["title", "instructions"]) if (k in B) exx[k] = B[k];
          if (Array.isArray(B.questions)) {
            exx.questions = (B.questions as Row[]).map((q) => {
              const qq = { ...q };
              if (pempty(qq.id)) qq.id = uid("q");
              if (qq.points == null) qq.points = 1;
              return qq;
            });
          }
          if (kind === "lesson") ct[i].lessons[lidx as number].exercise = exx;
          else ct[i].exercise = exx;
          await putContent(ct);
          return [200, { exercise: exx }];
        }
        if (M === "DELETE") {
          if (me!.role !== "admin") return [403, { error: "حذف تمرین منحصراً در اختیار مدیر ارشد سامانه است." }];
          if (kind === "lesson") delete ct[i].lessons[lidx as number].exercise;
          else delete ct[i].exercise;
          await putContent(ct);
          return [200, { ok: true }];
        }
      }
    }
    return [404, { error: "تمرین یافت نشد." }];
  }

  // ---------- Admin ----------
  if (P === "/admin/stats" && M === "GET") {
    const e = need("admin"); if (e) return e;
    const users = (await pelGet("users")) as Row[];
    const counts: Record<string, number> = { student: 0, teacher: 0, parent: 0, admin: 0 };
    for (const u of users) if (counts[u.role] != null) counts[u.role]++;
    const ct = await content();
    let totalLessons = 0, totalWorksheets = 0;
    for (const s of ct) {
      const ls = s.lessons || [];
      totalLessons += ls.length;
      for (const l of ls) totalWorksheets += (l.worksheets || []).length;
    }
    const purchases = (await pelGet("purchases")) as Row[];
    const recentActivity = ((await pelGet("auditLog")) as Row[])
      .slice()
      .sort((a, b) => String(b.createdAt || b.timestamp || "").localeCompare(String(a.createdAt || a.timestamp || "")))
      .slice(0, 20)
      .map((r) => ({
        id: r.id, timestamp: r.createdAt || r.timestamp, userName: r.userName, userRole: r.userRole,
        action: r.action, details: r.details, userId: r.userId, entityType: r.entityType, entityId: r.entityId,
      }));
    return [200, {
      stats: {
        totalUsers: users.length, studentsCount: counts.student, teachersCount: counts.teacher,
        parentsCount: counts.parent, adminsCount: counts.admin, totalSubjects: ct.length,
        totalLessons, totalWorksheets, totalExams: ((await pelGet("exams")) as Row[]).length,
        totalSamplePapers: ((await pelGet("papers")) as Row[]).length,
        totalMarketplacePurchases: purchases.length,
        totalMarketplaceRevenue: purchases.reduce((a, p) => a + Number(p.price || 0), 0),
        totalComments: ((await pelGet("comments")) as Row[]).length,
        recentActivity,
      },
    }];
  }
  if (P === "/admin/users" && M === "GET") {
    const e = need("admin"); if (e) return e;
    const q = Q.q || "", role = Q.role || "", gid = Q.gradeId || "";
    const out = ((await pelGet("users")) as Row[])
      .filter((u) => (!role || u.role === role) && (!gid || (u.gradeId || "") === gid))
      .filter((u) => !q || (String(u.fullName || "") + " " + String(u.email || "")).toLowerCase().indexOf(q.toLowerCase()) >= 0)
      .map((u) => toPublic(u));
    return [200, { users: out, total: out.length }];
  }
  if (P === "/admin/users" && M === "POST") {
    const e = need("admin"); if (e) return e;
    const email = String(B.email || "").trim().toLowerCase();
    if (!validEmail(email)) return [400, { error: "ایمیل معتبر نیست" }];
    const users = (await pelGet("users")) as Row[];
    if (users.some((u) => u.email === email)) return [409, { error: "کاربری با این نشانی ایمیل قبلاً ثبت شده است." }];
    let role = B.role || "student";
    if (["admin", "teacher", "student", "parent"].indexOf(role) < 0) role = "student";
    const avatars: Record<string, string> = { admin: "👑", teacher: "👩‍🏫", parent: "👨‍👩‍👧", student: "🦁" };
    const u: Row = {
      id: uid("u"), email, fullName: B.fullName || email,
      passwordHash: await hashPw(String(B.password || "123456")), role,
      gradeId: B.gradeId || "g1", avatar: B.avatar || avatars[role],
      xp: 0, coins: 0, streak: 1, lastActiveDate: today(),
      completedLessonIds: [], unlockedBadges: [], createdAt: nowIso(),
    };
    users.push(u);
    await pelPut("users", users);
    await audit(me, "USER_CREATE", "user", u.id, "ساخت کاربر " + email + " با نقش " + role);
    return [201, { user: toPublic(u) }];
  }
  m = /^\/admin\/users\/([^/]+)\/role$/.exec(P);
  if (m && (M === "PATCH" || M === "PUT")) {
    const e = need("admin"); if (e) return e;
    const role = B.role || "";
    if (["admin", "teacher", "student", "parent"].indexOf(role) < 0) return [400, { error: "نقش معتبر نیست." }];
    const users = (await pelGet("users")) as Row[];
    let found: Row | null = null;
    for (let i = 0; i < users.length; i++) {
      if (users[i].id === m![1]) { users[i].role = role; found = users[i]; }
    }
    if (!found) return [404, { error: "کاربر مورد نظر یافت نشد." }];
    await pelPut("users", users);
    await audit(me, "USER_ROLE_CHANGE", "user", found.id, "تغییر نقش " + found.email + " به " + role);
    const names: Record<string, string> = { admin: "مدیر", teacher: "معلم", student: "دانش‌آموز", parent: "والدین" };
    return [200, { user: toPublic(found), message: "نقش کاربر با موفقیت به «" + (names[role] || role) + "» تغییر یافت." }];
  }
  m = /^\/admin\/users\/([^/]+)$/.exec(P);
  if (m && (M === "PATCH" || M === "PUT" || M === "DELETE")) {
    const e = need("admin"); if (e) return e;
    const users = (await pelGet("users")) as Row[];
    const idx = users.findIndex((u) => u.id === m![1]);
    if (idx < 0) return [404, { error: "کاربر مورد نظر یافت نشد." }];
    if (M === "PATCH" || M === "PUT") {
      const u = { ...users[idx] };
      for (const k of ["fullName", "gradeId", "avatar"]) if (!pempty(B[k])) u[k] = B[k];
      if (!pempty(B.email) && validEmail(String(B.email).trim().toLowerCase())) u.email = String(B.email).trim().toLowerCase();
      if (!pempty(B.password)) u.passwordHash = await hashPw(String(B.password));
      users[idx] = u;
      await pelPut("users", users);
      return [200, { user: toPublic(u) }];
    }
    if (users[idx].role === "admin" && users.filter((u) => u.role === "admin").length <= 1) return [400, { error: "حذف آخرین مدیر سامانه مجاز نیست." }];
    users.splice(idx, 1);
    await pelPut("users", users);
    await audit(me, "USER_DELETE", "user", m![1], "حذف کاربر");
    return [200, { ok: true, message: "کاربر با موفقیت حذف گردید." }];
  }
  if (P === "/admin/audit-logs" && M === "GET") {
    const e = need("admin"); if (e) return e;
    const limit = Number(Q.limit || 50);
    const logs = ((await pelGet("auditLog")) as Row[])
      .slice()
      .sort((a, b) => String(b.createdAt || b.timestamp || "").localeCompare(String(a.createdAt || a.timestamp || "")))
      .slice(0, limit)
      .map((r) => ({ ...r, timestamp: r.createdAt || r.timestamp }));
    return [200, { logs }];
  }
  m = /^\/admin\/content\/lessons\/([^/]+)$/.exec(P);
  if (m && M === "DELETE") {
    const e = need("admin"); if (e) return e;
    const ct = await content();
    for (let i = 0; i < ct.length; i++) {
      for (let j = 0; j < (ct[i].lessons || []).length; j++) {
        if (ct[i].lessons[j].id === m![1]) {
          ct[i].lessons.splice(j, 1);
          await putContent(ct);
          return [200, { ok: true, message: "جلسه آموزشی با موفقیت حذف گردید." }];
        }
      }
    }
    return [404, { error: "آموزش یافت نشد." }];
  }
  m = /^\/admin\/content\/subjects\/([^/]+)$/.exec(P);
  if (m && M === "DELETE") {
    const e = need("admin"); if (e) return e;
    const ct = await content();
    const out = ct.filter((s) => s.id !== m![1]);
    if (out.length === ct.length) return [404, { error: "درس مورد نظر یافت نشد." }];
    await putContent(out);
    return [200, { ok: true, message: "کتاب درس با موفقیت حذف گردید." }];
  }

  // ---------- Audio ----------
  if (P === "/audio/upload" && M === "POST") {
    const e = need("admin"); if (e) return e;
    const fl = F.audioFile;
    if (!fl || !fl.bytes) return [400, { error: "لطفاً یک فایل صوتی معتبر انتخاب کنید." }];
    const MAXA = 22 * 1024 * 1024;
    if (fl.bytes.length > MAXA) return [400, { error: "حجم فایل صوتی نباید بیشتر از ۲۲ مگابایت باشد؛ لطفاً فایل را با نرخ بیت پایین‌تر ضبط یا فشرده کنید و دوباره تلاش نمایید." }];
    const lid = String(B.lessonId || "");
    if (!lid) return [400, { error: "شناسه درس (lessonId) الزامی است." }];
    const ct = await content();
    const loc = findLesson(ct, lid);
    if (!loc) return [404, { error: "درس مورد نظر یافت نشد." }];
    const [si, li] = loc;
    const sectionId = String(B.sectionId || "");
    const safe = String(fl.name || "file.mp3").replace(/[^A-Za-z0-9._-]/g, "");
    const fname = "audio-" + lid.replace(/[^a-z0-9-]/g, "") + (sectionId ? "-" + sectionId.replace(/[^a-z0-9-]/g, "") : "") + "-" + Math.floor(Date.now() / 1000) + "-" + safe;
    const bytes: Uint8Array = fl.bytes;
    // base64 سریع و قطعه‌قطعه (حلقه‌ی کاراکتری قدیمی برای فایل‌های بزرگ Worker را می‌کشت)
    const bParts: string[] = [];
    const ENC = 24576;
    for (let i = 0; i < bytes.length; i += ENC) {
      const end = Math.min(i + ENC, bytes.length);
      let s = "";
      for (let j = i; j < end; j += 8192) {
        const e2 = Math.min(j + 8192, end);
        s += String.fromCharCode.apply(null, Array.from(bytes.subarray(j, e2)) as any);
      }
      bParts.push(btoa(s));
    }
    const b64 = bParts.join("");
    const ROWC = 2000000;
    const nRows = Math.max(1, Math.ceil(b64.length / ROWC));
    const mimeS = fl.type || "audio/mpeg";
    // دسته‌ای ۴ ردیف در هر INSERT (سقف ۵۰ زیردرخواست Worker در هر فراخوانی)
    try {
      for (let p = 0; p < nRows; p += 4) {
        const grp: string[] = [];
        for (let k = p; k < Math.min(p + 4, nRows); k++) grp.push(b64.slice(k * ROWC, (k + 1) * ROWC));
        const vals = grp.map(() => "(?, ?, ?)").join(",");
        const binds: any[] = [];
        grp.forEach((d, k) => { binds.push(fname + "#p" + String(p + k).padStart(4, "0"), mimeS, d); });
        await DB.prepare("INSERT OR REPLACE INTO pel_audio (name, mime, data) VALUES " + vals).bind(...binds).run();
      }
    } catch (e) {
      return [500, { error: "DBERR " + String(e).slice(0, 150) }];
    }
    const url = "/media/pel-audio/" + fname;
    const meta = { url, fileName: fl.name, fileSize: bytes.length, mimeType: fl.type || "audio/mpeg", uploadedAt: nowIso(), uploadedByAdminId: me!.id, uploadedByAdminName: me!.fullName };
    let attached = false;
    const lesson = ct[si].lessons[li];
    if (sectionId && Array.isArray(lesson.sections)) {
      for (const sec of lesson.sections) {
        if (sec && sec.id === sectionId) { sec.audioUrl = url; sec.audioMetadata = meta; attached = true; }
      }
    }
    if (!attached) { lesson.audioUrl = url; lesson.audioMetadata = meta; }
    await putContent(ct);
    await audit(me, "AUDIO_UPLOAD", "lesson", lid, "بارگذاری فایل صوتی کتاب‌گویا");
    return [201, { ok: true, message: "✅ فایل صوتی کتاب گویا با موفقیت بارگذاری و الصاق شد!", metadata: meta, audioUrl: url }];
  }
  m = /^\/audio\/([^/]+)$/.exec(P);
  if (m && M === "DELETE") {
    const e = need("admin"); if (e) return e;
    const sectionId = Q.sectionId || "";
    const ct = await content();
    const loc = findLesson(ct, m![1]);
    if (!loc) return [404, { error: "درس یافت نشد." }];
    const [si, li] = loc;
    const lesson = ct[si].lessons[li];
    const rmAudio = async (u: string): Promise<void> => {
      const fname = u.split("/").pop() || "";
      await DB.prepare("DELETE FROM pel_audio WHERE name = ?").bind(fname).run();
      await DB.prepare("DELETE FROM pel_audio WHERE name LIKE ?").bind(fname + "#p%").run();
    };
    if (sectionId && Array.isArray(lesson.sections)) {
      for (const sec of lesson.sections) {
        if (sec && sec.id === sectionId) {
          if (!pempty(sec.audioUrl)) await rmAudio(sec.audioUrl);
          delete sec.audioUrl; delete sec.audioMetadata;
        }
      }
    } else {
      if (!pempty(lesson.audioUrl)) await rmAudio(lesson.audioUrl);
      delete lesson.audioUrl; delete lesson.audioMetadata;
    }
    await putContent(ct);
    return [200, { ok: true, message: "فایل کتاب گویا با موفقیت حذف گردید." }];
  }

  // ---------- 📊 پیشرفت یادگیری (همگام‌سازی دستگاه‌ها) ----------
  if (P === "/progress" && M === "GET") {
    const e = need(); if (e) return e;
    const rows = ((await pelGet("progress")) || []) as Row[];
    const r: any = rows.find((x: any) => x.id === me!.id);
    return [200, { progress: r ? (r.data || {}) : {} }];
  }
  if (P === "/progress" && M === "POST") {
    const e = need(); if (e) return e;
    const rows = ((await pelGet("progress")) || []) as Row[];
    let r: any = rows.find((x: any) => x.id === me!.id);
    const patch = (B && B.progress) || {};
    if (!r) { r = { id: me!.id, data: {} } as any; rows.push(r); }
    r.data = Object.assign({}, r.data || {}, patch);
    await pelPut("progress", rows);
    return [200, { ok: true }];
  }

  // ---------- 🎬 ویدیوی آموزشی درس ----------
  {
    const vm = /^\/lesson-video\/([^/]+)$/.exec(P);
    if (vm && M === "GET") {
      const vids = ((await pelGet("lessonVideos")) || []) as Row[];
      const v: any = vids.find((x: any) => x.id === vm![1]);
      return [200, { url: v ? String(v.url || "") : "", title: v ? String(v.title || "") : "" }];
    }
    if (vm && M === "POST") {
      const e = need("admin"); if (e) return e;
      const vids = ((await pelGet("lessonVideos")) || []) as Row[];
      const url = String((B && B.url) || "").trim();
      const title = String((B && B.title) || "").trim();
      const i = vids.findIndex((x: any) => x.id === vm![1]);
      if (!url) { if (i >= 0) vids.splice(i, 1); }
      else if (i >= 0) { (vids[i] as any).url = url; (vids[i] as any).title = title; }
      else vids.push({ id: vm![1], url, title } as any);
      await pelPut("lessonVideos", vids);
      return [200, { ok: true }];
    }
  }

  // ---------- TTS ----------
  if (P === "/tts" && M === "GET") return [404, { error: "tts-unavailable" }];

  return [404, { error: "مسیر یافت نشد." }];
}

// ---------- سرو فایل‌های استاتیک پل یادگیری از Turso ----------
// پاسخ با پشتیبانی از Range (جست‌وجوی نوار پخش صوت/ویدیو — بدون آن، مرورگر همیشه از اول شروع می‌کند)
function pelRange(bytes: Uint8Array, mime: string, cache: string, rangeHdr: string | null): Response {
  const size = bytes.length;
  const base: Record<string, string> = {
    "content-type": String(mime || "application/octet-stream"),
    "cache-control": cache,
    "accept-ranges": "bytes",
    "access-control-expose-headers": "Content-Range, Accept-Ranges, Content-Length",
    "access-control-allow-origin": "*",
  };
  if (rangeHdr) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHdr).trim());
    if (m && (m[1] || m[2])) {
      let start: number, end: number;
      if (!m[1]) {
        const n = parseInt(m[2], 10);
        start = Math.max(0, size - n); end = size - 1;
      } else {
        start = parseInt(m[1], 10);
        end = m[2] ? Math.min(parseInt(m[2], 10), size - 1) : size - 1;
      }
      if (isNaN(start) || isNaN(end) || start > end || start >= size) {
        return new Response(null, { status: 416, headers: { ...base, "content-range": "bytes */" + size } });
      }
      const slice = bytes.slice(start, end + 1);
      return new Response(slice, {
        status: 206,
        headers: { ...base, "content-range": "bytes " + start + "-" + end + "/" + size, "content-length": String(end - start + 1) },
      });
    }
  }
  return new Response(bytes, { headers: { ...base, "content-length": String(size) } });
}

export async function pelServeFile(path: string, rangeHdr?: string | null): Promise<Response | null> {
  if (!ensured) { await ensurePelTables(); ensured = true; }
  const row = await DB.prepare("SELECT mime, size, gz FROM pel_files WHERE path = ?").bind(path).first();
  if (!row) return null;
  const raw = atob(String(row.gz));
  const gzBytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) gzBytes[i] = raw.charCodeAt(i);
  // از حالت فشرده خارج می‌کنیم (gzip فقط برای کاهش حجم دیتابیس است)
  const ds = new DecompressionStream("gzip");
  const outBuf = await new Response(new Blob([gzBytes]).stream().pipeThrough(ds)).arrayBuffer();
  return pelRange(
    new Uint8Array(outBuf),
    String(row.mime || "application/octet-stream"),
    path.endsWith("index.html") ? "no-store" : "public, max-age=86400",
    rangeHdr || null
  );
}
export async function pelServeAudio(name: string, rangeHdr?: string | null): Promise<Response | null> {
  if (!ensured) { await ensurePelTables(); ensured = true; }
  const one = await DB.prepare("SELECT mime, data FROM pel_audio WHERE name = ?").bind(name).first();
  let mime = "audio/mpeg";
  let parts: string[] = [];
  if (one) { mime = String(one.mime || mime); parts = [String(one.data)]; }
  else {
    const rs = await DB.prepare("SELECT mime, data FROM pel_audio WHERE name LIKE ? ORDER BY name").bind(name + "#p%").all();
    const rows = (rs.results || []) as any[];
    if (!rows.length) return null;
    mime = String(rows[0].mime || mime);
    parts = rows.map((r) => String(r.data));
  }
  // رمزگشایی قطعه‌قطعه (بدون حلقه‌ی کاراکتری غول‌پیکر)
  let total = 0; const arrs: Uint8Array[] = [];
  for (const p of parts) {
    const raw = atob(p);
    const u = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 8192) {
      const e = Math.min(i + 8192, raw.length);
      for (let j = i; j < e; j++) u[j] = raw.charCodeAt(j);
    }
    arrs.push(u); total += u.length;
  }
  const bytes = new Uint8Array(total);
  let off = 0;
  for (const a of arrs) { bytes.set(a, off); off += a.length; }
  return pelRange(bytes, String(mime || "audio/mpeg"), "public, max-age=86400", rangeHdr || null);
}

// تزریق پایه‌ی API + polyfill صوتی داخل index.html
export function pelInjectApiBase(html: string): string {
  // تأیید مالکیت سایت (سامانه‌ی ثبت) — متا تگ platform-verification
  html = html.replace(/<head([^>]*)>/i, "<head$1><meta name=\"platform-verification\" content=\"eswfgaffip\" />");
  const shim = `<script>window.__PEL_API_BASE__="/api/pel";</script>
<script>
/* polyfill TTS: اگر دستگاه صدای fa نداشت، گفتار از سرور پخش می‌شود (رفع «املای صوتی کار نمی‌کند») */
(function(){
  var W = window, curAudio = null;
  function fire(u, name, err){
    try { var h = u && u[name]; if (typeof h === "function") h.call(u, err ? { error: err, target: u } : { target: u }); } catch(e){}
  }
  function serverSpeak(text, u){
    try { if (curAudio) { curAudio.pause(); curAudio = null; } } catch(e){}
    text = String(text || "").slice(0, 1200);
    if (!text) { fire(u, "onend"); return; }
    fetch(W.__PEL_API_BASE__ + "/tts?text=" + encodeURIComponent(text), { cache: "no-store" })
      .then(function(r){ if (!r.ok) throw new Error("tts"); return r.blob(); })
      .then(function(b){
        var a = new Audio(URL.createObjectURL(b)); curAudio = a;
        a.onended = function(){ fire(u, "onend"); };
        a.onerror = function(){ fire(u, "onend"); };
        var pr = a.play();
        if (pr && pr.catch) pr.catch(function(){ fire(u, "onend"); });
      })
      .catch(function(){ fire(u, "onend"); });
  }
  function faVoice(){
    try {
      var vs = (W.speechSynthesis && W.speechSynthesis.getVoices()) || [];
      return vs.some(function(v){ var l = String(v.lang || "").toLowerCase(); return l.indexOf("fa") === 0 || l.indexOf("-ir") >= 0 || /persian|farsi/i.test(String(v.name || "")); });
    } catch(e){ return false; }
  }
  if (!W.speechSynthesis || typeof W.SpeechSynthesisUtterance === "undefined") {
    /* WebView بدون speechSynthesis — شبیه‌سازی کامل */
    W.SpeechSynthesisUtterance = function(t){ this.text = String(t || ""); this.lang = ""; this.voice = null; this.rate = 1; this.pitch = 1; this.volume = 1; this.onend = null; this.onerror = null; this.onstart = null; this.onmark = null; this.onpause = null; this.onresume = null; };
    W.speechSynthesis = {
      speaking: false, pending: false, paused: false,
      getVoices: function(){ return [{ voiceURI: "pel-server", name: "Persian (server)", lang: "fa-IR", localService: false, default: true }]; },
      speak: function(u){ W.speechSynthesis.speaking = true; fire(u, "onstart"); serverSpeak(u && u.text, u); },
      cancel: function(){ try { if (curAudio) { curAudio.pause(); curAudio = null; } } catch(e){} W.speechSynthesis.speaking = false; },
      pause: function(){}, resume: function(){},
      addEventListener: function(){}, removeEventListener: function(){},
      dispatchEvent: function(){ return true; },
    };
  } else {
    /* speechSynthesis هست ولی صدای فارسی نیست → speak به سرور می‌رود */
    var synth = W.speechSynthesis, origSpeak = synth.speak.bind(synth), origCancel = synth.cancel.bind(synth);
    synth.speak = function(u){
      if (faVoice()) return origSpeak(u);
      synth.speaking = true;
      fire(u, "onstart");
      serverSpeak(u && u.text, u);
    };
    synth.cancel = function(){ try { if (curAudio) { curAudio.pause(); curAudio = null; } } catch(e){} return origCancel(); };
  }
})();
</script>` + `
<script>
/* کتاب درسی — متن / لغات / سوالات درس به درس (منبع: کتاب‌های درسی رسمی) */
(function(){
  var W = window, TB = null, TBp = null;
  function esc(t){ return String(t == null ? "" : t).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;"); }
  function loadTB(){
    if (TB) return Promise.resolve(TB);
    if (!TBp) TBp = fetch("data/textbook.json", { cache: "force-cache" }).then(function(r){ if(!r.ok) throw new Error("tb"); return r.json(); }).then(function(j){ TB = j; return j; }).catch(function(){ TBp = null; throw new Error("tb"); });
    return TBp;
  }
  function blocksHtml(blocks){
    var out = "";
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (b.h) out += "<h4 class='ktb-h'>" + esc(b.h) + "</h4>";
      for (var j = 0; j < (b.p || []).length; j++) out += "<p class='ktb-p'>" + esc(b.p[j]) + "</p>";
    }
    return out || "<p class='ktb-p muted'>محتوایی ثبت نشده است.</p>";
  }
  var STYLE = "#ktb-panel{margin:14px auto;max-width:860px;background:#fff;border:1px solid #d8d2f0;border-radius:16px;overflow:hidden;font-family:inherit;box-shadow:0 6px 22px rgba(80,60,180,.10);direction:rtl}" +
    "#ktb-panel .ktb-top{background:linear-gradient(120deg,#4f46e5,#7c3aed);color:#fff;padding:12px 16px;font-weight:800;font-size:16px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}" +
    "#ktb-panel .ktb-tabs{display:flex;gap:8px;padding:12px 12px 0;flex-wrap:wrap}" +
    "#ktb-panel .ktb-tab{border:1px solid #d8d2f0;background:#f6f4ff;color:#312e81;border-radius:999px;padding:8px 16px;font-size:14px;font-weight:700;cursor:pointer}" +
    "#ktb-panel .ktb-tab.on{background:#4f46e5;color:#fff;border-color:#4f46e5}" +
    "#ktb-panel .ktb-body{padding:12px 18px;max-height:460px;overflow:auto}" +
    "#ktb-panel .ktb-h{margin:14px 0 6px;color:#4338ca;font-size:15px}" +
    "#ktb-panel .ktb-p{margin:6px 0;line-height:2.1;font-size:14.5px;color:#1f2937}" +
    "#ktb-panel .ktb-links{display:flex;gap:8px;padding:10px 14px 14px;flex-wrap:wrap;border-top:1px dashed #e5e0f5}" +
    "#ktb-panel .ktb-links a{font-size:13px;font-weight:700;border-radius:10px;padding:8px 12px;text-decoration:none}" +
    "#ktb-panel .a-chap{background:#fef3c7;color:#92400e}" +
    "#ktb-panel .a-book{background:#059669;color:#fff}" +
    "#ktb-panel .a-ham{background:#dcfce7;color:#166534}" +
    "#ktb-panel .a-soal{background:#e0e7ff;color:#3730a3}" +
    "#ktb-quick{margin:12px auto;max-width:860px;background:#fff;border:1px solid #d8d2f0;border-radius:16px;padding:12px 16px;direction:rtl}" +
    "#ktb-quick .ktb-qlinks{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}" +
    "#ktb-quick a{font-size:13px;font-weight:700;border:1px solid #c7d2fe;background:#eef2ff;color:#3730a3;border-radius:10px;padding:7px 12px;text-decoration:none}";
  function ensureStyle(){ if (!document.getElementById("ktb-style")) { var st = document.createElement("style"); st.id = "ktb-style"; st.textContent = STYLE; document.head.appendChild(st); } }
  function faNum(v){ return String(v).replace(/[0-9]/g, function(d){ return "۰۱۲۳۴۵۶۷۸۹"[+d]; }); }
  function lessonPanel(){
    var seg = (W.location.hash || "").split("/");
    if (seg.length < 3 || seg[1] !== "lessons") return;
    var id = seg[2], pos = id.lastIndexOf("-l");
    if (pos < 1) return;
    var sid = id.slice(0, pos), n = id.slice(pos + 2);
    if (!sid || !n) return;
    ensureStyle();
    loadTB().then(function(tb){
      var old = document.getElementById("ktb-panel"); if (old) old.remove();
      var subj = (tb.subjects || {})[sid];
      if (!subj) return;
      var les = (subj.lessons || {})[n];
      var el = document.createElement("section");
      el.id = "ktb-panel";
      var tabs = [
        { k: "matn", t: "📖 متن کتاب" },
        { k: "vocab", t: "📝 لغات و معنی" },
        { k: "questions", t: "❓ سوالات و جواب" },
      ];
      var head = "<div class='ktb-top'>📚 کتاب درسی — " + esc(subj.name || "") + " · درس " + esc(faNum(n)) + "</div>";
      var tabsHtml = "<div class='ktb-tabs'>" + tabs.map(function(t, i){ return "<button class='ktb-tab" + (i === 0 ? " on" : "") + "' data-k='" + t.k + "'>" + t.t + "</button>"; }).join("") + "</div>";
      var body = "<div class='ktb-body' id='ktb-body'></div>";
      var links = subj.links || {};
      var soalHtml = ((links.soal) || []).map(function(x){ return "<a class='a-soal' target='_blank' rel='noopener' href='" + esc(x.u) + "'>📝 " + esc(x.t) + "</a>"; }).join("");
      var bk = subj.book || {};
      var lb = (les && les.bp) || null;
      var bookBtn = "";
      if (bk.url && lb) {
        var pg = (les.bs && les.bs[0]) ? les.bs[0] : lb[0];
        var lbl = (lb[0] === lb[1]) ? ("صفحه‌ی " + esc(faNum(lb[0]))) : ("صفحات " + esc(faNum(lb[0])) + " تا " + esc(faNum(lb[1])));
        bookBtn = "<a class='a-book' target='_blank' rel='noopener' href='" + esc(bk.url) + "#page=" + pg + "'>📖 صفحه‌ی کتاب رسمی — " + lbl + "</a>";
      }
      var linksHtml = "<div class='ktb-links'>" + bookBtn +
        "<a class='a-chap' target='_blank' rel='noopener' href='" + esc(bk.chap || links.chap || "http://www.chap.sch.ir/") + "'>📕 صفحه‌ی کتاب (chap.sch.ir)</a>" +
        soalHtml + "</div>";
      el.innerHTML = head + tabsHtml + body + linksHtml;
      var main = document.querySelector("main") || document.body;
      main.insertBefore(el, main.firstChild);
      var data = {
        matn: (les && les.matn) || [],
        vocab: (les && les.vocab) || [],
        questions: (les && les.questions) || [],
      };
      function render(k){
        var items = data[k] || [];
        var html = "";
        if (!items.length) html = "<p class='ktb-p muted'>برای این درس هنوز محتوایی ثبت نشده است.</p>";
        for (var i = 0; i < items.length; i++) {
          if (items[i].title) html += "<h3 class='ktb-h' style='font-size:16px'>" + esc(items[i].title) + "</h3>";
          html += blocksHtml(items[i].blocks || []);
        }
        document.getElementById("ktb-body").innerHTML = html;
        var bs = el.querySelectorAll(".ktb-tab");
        for (var b = 0; b < bs.length; b++) bs[b].classList.toggle("on", bs[b].getAttribute("data-k") === k);
      }
      el.addEventListener("click", function(e){
        var t = e.target;
        if (t && t.classList && t.classList.contains("ktb-tab")) render(t.getAttribute("data-k"));
      });
      render("matn");
    }).catch(function(){});
  }
  function subjectQuick(){
    var seg = (W.location.hash || "").split("/");
    if (seg.length < 3 || seg[1] !== "subjects") return;
    var sid = seg[2];
    if (!sid) return;
    ensureStyle();
    loadTB().then(function(tb){
      var old = document.getElementById("ktb-quick"); if (old) old.remove();
      var subj = (tb.subjects || {})[sid];
      if (!subj) return;
      var el = document.createElement("section");
      el.id = "ktb-quick";
      var ns = Object.keys(subj.lessons || {}).sort(function(a, b){ return Number(a) - Number(b); });
      var bk = subj.book || {};
      el.innerHTML = "<div style='font-weight:800;color:#4338ca'>📚 کتاب درسی — متن، لغات و سوالات درس به درس</div>" +
        "<div class='ktb-qlinks'>" + ns.map(function(n){
          var l = (subj.lessons || {})[n] || {};
          var pg = (l.bp ? " · صفحه " + esc(faNum(l.bp[0])) : "");
          return "<a href='#/lessons/" + sid + "-l" + n + "'>درس " + esc(faNum(n)) + pg + "</a>";
        }).join("") +
        (bk.url ? "<a target='_blank' rel='noopener' href='" + esc(bk.url) + "' style='background:#059669;color:#fff;border-color:#059669'>📖 PDF کتاب رسمی</a>" : "") +
        "</div>";
      var main = document.querySelector("main") || document.body;
      main.insertBefore(el, main.firstChild);
    }).catch(function(){});
  }
  function tick(){ try { lessonPanel(); subjectQuick(); } catch(e){} }
  var lastHash = "";
  function tickIfChanged(){
    var h = W.location.hash || "";
    if (h === lastHash) return;
    lastHash = h;
    tick();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function(){ setTimeout(tickIfChanged, 400); });
  else setTimeout(tickIfChanged, 400);
  W.addEventListener("hashchange", function(){ setTimeout(tickIfChanged, 300); });
  W.addEventListener("popstate", function(){ setTimeout(tickIfChanged, 300); });
  try {
    var op = W.history.pushState.bind(W.history), or = W.history.replaceState.bind(W.history);
    W.history.pushState = function(){ var r = op.apply(null, arguments); setTimeout(tickIfChanged, 350); return r; };
    W.history.replaceState = function(){ var r = or.apply(null, arguments); setTimeout(tickIfChanged, 350); return r; };
  } catch(e){}
  setInterval(tickIfChanged, 900);
})();
(function(){
  var W = window, LRN = null, LRNp = null, wired = false;
  function esc(t){ return String(t == null ? "" : t).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/\"/g,"&quot;"); }
  function faNum(v){ var d = ["۰","۱","۲","۳","۴","۵","۶","۷","۸","۹"]; return String(v).replace(/[0-9]/g, function(x){ return d[+x]; }); }
  function loadLRN(){
    if (LRN) return Promise.resolve(LRN);
    if (!LRNp) LRNp = fetch("data/learning.json", { cache: "force-cache" }).then(function(r){ if(!r.ok) throw new Error("lrn"); return r.json(); }).then(function(j){ LRN = j; return j; }).catch(function(){ LRNp = null; throw new Error("lrn"); });
    return LRNp;
  }
  function LS(k, d){ try { var v = W.localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch(e){ return d; } }
  function LSs(k, v){ try { W.localStorage.setItem(k, JSON.stringify(v)); } catch(e){} }
  function prog(lid){ var p = LS("lrnProg", {}); return p[lid] || {}; }
  function setProg(lid, patch){ var p = LS("lrnProg", {}); var cur = p[lid] || {}; for (var k in patch) cur[k] = patch[k]; p[lid] = cur; LSs("lrnProg", p); }
  function addMistake(lid, q, a){ var m = LS("lrnMistakes", []); m.unshift({ q: q, a: a, l: lid, ts: Date.now() }); LSs("lrnMistakes", m.slice(0, 60)); }
  function reviewUpd(card, lid, hard){
    var r = LS("lrnReview", []), f = null;
    for (var i = 0; i < r.length; i++) if (r[i].f === card.f) { f = r[i]; break; }
    if (hard) { if (f) { f.due = Date.now(); f.iv = 1; } else r.push({ f: card.f, b: card.b, l: lid, iv: 1, due: Date.now() }); }
    else { var iv = f ? Math.min((f.iv || 1) * 3, 30) : 1; if (f) { f.due = Date.now() + iv * 86400000; f.iv = iv; } else r.push({ f: card.f, b: card.b, l: lid, iv: 1, due: Date.now() + 86400000 }); }
    LSs("lrnReview", r);
  }
  var CSS = "#lrn-panel{margin:14px auto 4px;max-width:860px;background:#fff;border:1px solid #c7d2fe;border-radius:16px;overflow:hidden;font-family:inherit;box-shadow:0 6px 22px rgba(30,64,175,.10);direction:rtl}" +
    "#lrn-panel .lrn-top{background:linear-gradient(120deg,#0ea5e9,#4f46e5);color:#fff;padding:12px 16px;font-weight:800;font-size:16px}" +
    "#lrn-panel .lrn-bar{height:8px;background:#e0e7ff;border-radius:99px;margin:8px 16px 0;overflow:hidden}" +
    "#lrn-panel .lrn-bar i{display:block;height:100%;background:#22c55e;border-radius:99px;transition:width .3s}" +
    "#lrn-panel .lrn-tabs{display:flex;gap:6px;padding:10px 12px 0;flex-wrap:wrap}" +
    "#lrn-panel .lrn-tab{border:1px solid #c7d2fe;background:#f0f9ff;color:#075985;border-radius:999px;padding:7px 13px;font-size:13px;font-weight:700;cursor:pointer}" +
    "#lrn-panel .lrn-tab.on{background:#0284c7;color:#fff;border-color:#0284c7}" +
    "#lrn-panel .lrn-body{padding:14px 18px;max-height:520px;overflow:auto}" +
    "#lrn-panel .lrn-card{border:1px solid #e2e8f0;border-radius:12px;padding:10px 14px;margin:8px 0;background:#f8fafc}" +
    "#lrn-panel .lrn-card h4{margin:2px 0 6px;font-size:15px;color:#1e3a8a}" +
    "#lrn-panel ol.lrn-steps{margin:6px 0 2px 20px;padding:0}" +
    "#lrn-panel ol.lrn-steps li{margin:4px 0;font-size:14px;line-height:1.9}" +
    "#lrn-panel .lrn-chip{display:inline-block;background:#e0e7ff;color:#3730a3;border-radius:8px;padding:2px 10px;font-size:12px;font-weight:700;margin:0 0 6px}" +
    "#lrn-panel .lrn-btn{border:1px solid #cbd5e1;background:#fff;border-radius:10px;padding:7px 14px;font-size:13px;font-weight:700;cursor:pointer;margin:3px 3px 0}" +
    "#lrn-panel .lrn-btn.g{background:#16a34a;color:#fff;border-color:#16a34a}" +
    "#lrn-panel .lrn-btn.r{background:#dc2626;color:#fff;border-color:#dc2626}" +
    "#lrn-panel .lrn-btn.b{background:#2563eb;color:#fff;border-color:#2563eb}" +
    "#lrn-panel .lrn-opt{display:block;width:97%;text-align:right;border:1px solid #cbd5e1;background:#fff;border-radius:10px;padding:9px 12px;font-size:14px;cursor:pointer;margin:5px 0}" +
    "#lrn-panel .lrn-opt.ok{background:#dcfce7;border-color:#16a34a}" +
    "#lrn-panel .lrn-opt.no{background:#fee2e2;border-color:#dc2626}" +
    "#lrn-panel .lrn-exp{background:#fef9c3;border-radius:8px;padding:8px 12px;font-size:13px;margin:6px 0}" +
    "#lrn-panel .lrn-hint{background:#e0f2fe;border-radius:8px;padding:8px 12px;font-size:13px;margin:5px 0}" +
    "#lrn-panel .lrn-goal li{margin:6px 0;font-size:14.5px;line-height:1.9}" +
    "#lrn-panel .lrn-foot{border-top:1px dashed #cbd5e1;margin:10px 2px 2px;padding:8px 2px 2px;font-size:12.5px;color:#475569}" +
    "#lrn-panel .lrn-quiz-score{background:#eff6ff;border-radius:10px;padding:10px 14px;font-weight:800;color:#1d4ed8;margin:8px 0}";
  function ensureCss(){ if (wired) return; wired = true; var s = document.createElement("style"); s.textContent = CSS; document.head.appendChild(s); }
  function stepState(lid, k){ var p = prog(lid); return (p.steps && p.steps[k]) ? 1 : 0; }
  function markStep(lid, k){ var p = prog(lid); var st = p.steps || {}; if (!st[k]) { st[k] = 1; setProg(lid, { steps: st }); refreshBar(lid); } }
  function stepsDone(lid){ var p = prog(lid), st = p.steps || {}, n = 0; for (var k in st) if (st[k]) n++; return n; }
  function refreshBar(lid){
    var bar = document.querySelector("#lrn-panel .lrn-bar i"), txt = document.getElementById("lrn-progtxt");
    if (bar) bar.style.width = Math.round(stepsDone(lid) * 100 / 6) + "%";
    if (txt) txt.textContent = "قدم‌های تکمیل‌شده: " + faNum(stepsDone(lid)) + " از ۶";
  }
  function headHtml(lid, L){
    return "<div class='lrn-top'>🗺️ مسیر یادگیری — " + esc(L.subject || "") + (L.grade ? " " + esc(L.grade) : "") + " · درس " + faNum(L.n) + "</div>" +
      "<div class='lrn-bar'><i style='width:" + Math.round(stepsDone(lid) * 100 / 6) + "%'></i></div>" +
      "<div style='padding:4px 18px 0;font-size:12px;color:#475569' id='lrn-progtxt'>قدم‌های تکمیل‌شده: " + faNum(stepsDone(lid)) + " از ۶</div>" +
      "<div class='lrn-tabs'>" +
      ["goal|🎯 هدف", "dars|📖 درسنامه", "ex|💡 مثال‌ها", "pr|✏️ تمرین", "solve|📘 گام‌به‌گام", "quiz|📝 آزمونک", "aud|🔊 هم‌خوانی", "vid|🎬 ویدیو", "rev|🔄 مرور"].map(function(t){
        var p = t.split("|");
        return "<button class='lrn-tab' data-t='" + p[0] + "'>" + p[1] + "</button>";
      }).join("") + "</div><div class='lrn-body' id='lrn-body'></div>";
  }
  function goalHtml(lid, L){
    var p = prog(lid);
    return "<ul class='lrn-goal'>" + (L.goal || []).map(function(g, i){
      return "<li>" + (stepState(lid, "goal") ? "✅ " : "🔹 ") + esc(g) + "</li>";
    }).join("") + "</ul>" +
    "<button class='lrn-btn g' data-act='markgoal'>خواندم و فهمیدم ✅</button>" +
    "<div class='lrn-foot'>عنوان درس: <b>" + esc(L.title) + "</b></div>";
  }
  function darsHtml(lid, L){
    var h = "";
    (L.darsname || []).forEach(function(d){
      h += "<div class='lrn-card'><h4>📌 " + esc(d.t) + "</h4><div style='font-size:14px;line-height:2'>" + esc(d.p) + "</div></div>";
    });
    if (L.story) h += "<div class='lrn-card'><h4>📖 نمای کلی متن درس</h4><div style='font-size:13.5px;line-height:2;color:#334155'>" + esc(L.story) + "</div></div>";
    (L.ws || []).forEach(function(w){
      h += "<div class='lrn-card'><h4>🖨️ " + esc(w.t) + "</h4><div style='font-size:13px;line-height:2'>" + esc(w.d) + "</div></div>";
    });
    h += "<button class='lrn-btn g' data-act='markdars'>درسنامه را خواندم ✅</button>";
    return h;
  }
  function exHtml(lid, L){
    var h = "";
    (L.examples || []).forEach(function(x, i){
      h += "<div class='lrn-card'><h4>💡 مثال " + faNum(i + 1) + ": " + esc(x.q) + "</h4>" +
        "<button class='lrn-btn b' data-act='exshow' data-i='" + i + "'>قدم‌به‌قدم حل کن 🔍</button>" +
        "<div id='lrn-ex-" + i + "' style='display:none'><ol class='lrn-steps'>" +
        (x.steps || []).map(function(s){ return "<li>" + esc(s) + "</li>"; }).join("") +
        "</ol><div class='lrn-exp'>✅ " + esc(x.answer) + "</div></div></div>";
    });
    if (!(L.examples || []).length) h = "<p style='color:#64748b'>برای این درس مثالی ثبت نشده است.</p>";
    h += "<button class='lrn-btn g' data-act='markex'>مثال‌ها را دیدم ✅</button>";
    return h;
  }
  function prHtml(lid, L){
    var h = "";
    (L.practice || []).forEach(function(x, i){
      h += "<div class='lrn-card'><span class='lrn-chip'>" + (x.level >= 3 ? "🔴 سخت" : (x.level == 2 ? "🟠 متوسط" : "🟢 آسان")) + "</span>" +
        "<h4>✏️ " + esc(x.q) + "</h4>";
      if (x.type === "mcq") {
        (x.options || []).forEach(function(o, j){
          h += "<button class='lrn-opt' data-act='prans' data-i='" + i + "' data-j='" + j + "'>" + esc(o) + "</button>";
        });
      }
      h += "<div id='lrn-prh-" + i + "'></div>" +
        "<button class='lrn-btn' data-act='prhint' data-i='" + i + "'>💡 راهنمایی بگیر</button>" +
        "<button class='lrn-btn' data-act='hint' data-i='" + i + "'>🤖 کمکم کن</button>" +
        (x.type !== "mcq" ? "<button class='lrn-btn b' data-act='prshow' data-i='" + i + "'>نمایش پاسخ</button>" : "") +
        "<div id='lrn-aih-" + i + "'></div>" +
        "<div id='lrn-prf-" + i + "'></div></div>";
    });
    if (!(L.practice || []).length) h = "<p style='color:#64748b'>تمرینی ثبت نشده است.</p>";
    return h;
  }
  function solveHtml(lid, L){
    var h = "";
    (L.solve || []).forEach(function(x, i){
      h += "<div class='lrn-card'><h4>📘 " + esc(x.q) + "</h4><ol class='lrn-steps'>" +
        (x.steps || []).map(function(s){ return "<li>" + esc(s) + "</li>"; }).join("") +
        "</ol><div class='lrn-exp'>✅ " + esc(x.answer) + "</div></div>";
    });
    if (!(L.solve || []).length) h = "<p style='color:#64748b'>حل قدم‌به‌قدم برای این درس ثبت نشده است.</p>";
    h += "<button class='lrn-btn g' data-act='marksolve'>گام‌به‌گام را دیدم ✅</button>";
    return h;
  }
  function quizHtml(lid, L){
    var h = "<div class='lrn-quiz-score' id='lrn-qscore'>آزمونک درس — هر سؤال یک امتیاز 🎯</div>";
    (L.quiz || []).forEach(function(x, i){
      h += "<div class='lrn-card'><h4>📝 سؤال " + faNum(i + 1) + ": " + esc(x.q) + "</h4>";
      if (x.options) {
        (x.options || []).forEach(function(o, j){
          h += "<button class='lrn-opt' data-act='qans' data-i='" + i + "' data-j='" + j + "'>" + esc(o) + "</button>";
        });
      } else {
        h += "<button class='lrn-btn b' data-act='qshow' data-i='" + i + "'>نمایش پاسخ</button>";
      }
      h += "<button class='lrn-btn' data-act='qhint' data-i='" + i + "'>🤖 کمکم کن</button>" +
        "<div id='lrn-qai-" + i + "'></div><div id='lrn-qf-" + i + "'></div></div>";
    });
    h += "<button class='lrn-btn' data-act='qagain'>🔄 آزمونک را دوباره بدهم</button>";
    return h;
  }
  function revHtml(lid, L){
    var r = LS("lrnReview", []), due = 0, now = Date.now();
    r.forEach(function(c){ if (c.due <= now) due++; });
    var h = "<div class='lrn-card'><h4>🔄 مرور هوشمند</h4><div style='font-size:13.5px;line-height:2'>کارت‌های امروز برای مرور: <b>" + faNum(due) + "</b> کارت<br>با «بلدم ✅» کارت به روزهای آینده می‌رود و با «سخت بود 🔁» امروز دوباره نمایش داده می‌شود.</div></div>";
    var cards = (L.cards || []).slice(0, 8);
    if (!cards.length) h += "<p style='color:#64748b'>کارت مروری برای این درس نیست.</p>";
    cards.forEach(function(c, i){
      h += "<div class='lrn-card'><h4>🃏 " + esc(c.f) + "</h4>" +
        "<button class='lrn-btn b' data-act='revshow' data-i='" + i + "'>نمایش پاسخ</button>" +
        "<div id='lrn-rv-" + i + "' style='display:none'><div class='lrn-exp'>" + esc(c.b) + "</div>" +
        "<button class='lrn-btn g' data-act='revok' data-i='" + i + "'>بلدم ✅</button>" +
        "<button class='lrn-btn r' data-act='revhard' data-i='" + i + "'>سخت بود 🔁</button></div></div>";
    });
    var m = LS("lrnMistakes", []);
    h += "<div class='lrn-foot'>📊 پیشرفت من: <b id='lrn-progtxt2'>" + faNum(stepsDone(lid)) + " از ۶ قدم</b> · دفترچه‌ی اشتباهاتم: <b>" + faNum(m.length) + "</b> مورد " +
      "<button class='lrn-btn' data-act='mistakes'>دفترچه را ببینم</button><div id='lrn-mist' style='display:none'></div></div>";
    return h;
  }
  function splitSents(t){
    var out = [], cur = "", s = String(t || "");
    for (var i = 0; i < s.length; i++) {
      cur += s[i];
      if (s[i] === "\\n" || s[i] === "." || s[i] === "!" || s[i] === "؟" || s[i] === "?") {
        var j = i + 1;
        while (j < s.length && (s[j] === " " || s[j] === "\\n")) j++;
        var piece = cur.replace(/\\s+/g, " ").trim();
        if (piece) out.push(piece);
        cur = "";
        i = j - 1;
      }
    }
    if (cur.replace(/\\s+/g, " ").trim()) out.push(cur.replace(/\\s+/g, " ").trim());
    return out;
  }
  function audHtml(lid, L){
    setTimeout(function(){ loadAud(lid); }, 10);
    return "<div class='lrn-card'><h4>🔊 هم‌خوانی متن و صوت</h4><div style='font-size:13.5px;line-height:2'>هر جمله هنگام پخش برجسته می‌شود؛ روی هر جمله کلیک کن تا از همان‌جا پخش شود. اگر صوت رسمی درس موجود نباشد، «پخش با صدای رایانه» متن را برایت می‌خواند. 🎧</div></div>" +
      "<div id='lrn-audbox'>در حال آماده‌سازی…</div>" +
      "<button class='lrn-btn r' data-act='audstop'>⏹ توقف پخش</button>";
  }
  function loadAud(lid){
    var box = document.getElementById("lrn-audbox");
    if (!box) return;
    fetch("../api/pel/lessons/" + lid, { cache: "force-cache" }).then(function(r){ return r.json(); }).then(function(j){
      var secs = (((j || {}).lesson || {}).sections) || [];
      if (!secs.length && ((j || {}).lesson || {}).content) secs = [{ id: "", title: ((j || {}).lesson || {}).title || "متن درس", content: ((j || {}).lesson || {}).content, audioUrl: "" }];
      if (!secs.length) { box.innerHTML = "<p style='color:#64748b'>متنی برای هم‌خوانی یافت نشد.</p>"; return; }
      var h = "";
      for (var i = 0; i < secs.length; i++) {
        var sents = splitSents(secs[i].content || "");
        secs[i].__sents = sents;
        h += "<div class='lrn-card'><h4>" + esc(secs[i].title || ("بخش " + faNum(i + 1))) + "</h4>";
        if (secs[i].audioUrl) h += "<button class='lrn-btn b' data-act='audplay' data-i='" + i + "'>▶️ پخش صوت رسمی</button>";
        h += "<button class='lrn-btn' data-act='ttsplay' data-i='" + i + "'>🔈 پخش با صدای رایانه</button>";
        h += "<div style='font-size:14px;line-height:2.2;margin-top:6px'>";
        for (var k = 0; k < sents.length; k++) h += "<span id='lrn-s-" + i + "-" + k + "' data-act='audseek' data-i='" + i + "' data-k='" + k + "' style='cursor:pointer;border-radius:6px;padding:1px 2px'>" + esc(sents[k]) + " </span>";
        h += "</div></div>";
      }
      box.innerHTML = h;
      window.__lrnA = { secs: secs, playing: -1, mode: "", __last: -1 };
    }).catch(function(){ box.innerHTML = "<p style='color:#64748b'>در حال حاضر متن درس در دسترس نیست.</p>"; });
  }
  function audClearHi(){
    var A = window.__lrnA;
    if (!A || A.__last == null || A.__last < 0) return;
    var el = document.getElementById("lrn-s-" + A.playing + "-" + A.__last);
    if (el) el.style.background = "";
    A.__last = -1;
  }
  function audHi(i, k){
    var el = document.getElementById("lrn-s-" + i + "-" + k);
    if (el) { el.style.background = "#fde68a"; try { el.scrollIntoView({ block: "nearest" }); } catch(e){} }
  }
  function audStop(){
    window.__lrnTtsStop = true;
    try { if (window.__lrnAudioEl) window.__lrnAudioEl.pause(); } catch(e){}
    try { if (window.__lrnTtsEl) window.__lrnTtsEl.pause(); } catch(e){}
    audClearHi();
    if (window.__lrnA) window.__lrnA.playing = -1;
  }
  function audMarks(sec){
    var sents = sec.__sents || [], total = 0, j, marks = [], acc = 0;
    for (j = 0; j < sents.length; j++) total += sents[j].length + 1;
    for (j = 0; j < sents.length; j++) { marks.push({ s: acc / Math.max(total, 1), e: (acc + sents[j].length + 1) / Math.max(total, 1) }); acc += sents[j].length + 1; }
    return marks;
  }
  function audPlay(i, seekK){
    var A = window.__lrnA;
    if (!A || !A.secs[i]) return;
    audStop();
    window.__lrnTtsStop = false;
    var sec = A.secs[i];
    if (!sec.audioUrl) { ttsPlay(i); return; }
    if (!window.__lrnAudioEl) window.__lrnAudioEl = new Audio();
    var au = window.__lrnAudioEl;
    A.playing = i; A.mode = "rec"; A.__last = -1;
    var marks = audMarks(sec);
    au.src = sec.audioUrl;
    au.ontimeupdate = function(){
      if (window.__lrnA !== A || A.playing !== i || A.mode !== "rec") return;
      var d = au.duration || 0;
      if (!d) return;
      var t = au.currentTime / d;
      for (var k = 0; k < marks.length; k++) {
        if (t >= marks[k].s && t < marks[k].e) {
          if (A.__last !== k) {
            if (A.__last >= 0) { var pe = document.getElementById("lrn-s-" + i + "-" + A.__last); if (pe) pe.style.background = ""; }
            A.__last = k; audHi(i, k);
          }
          break;
        }
      }
    };
    au.onended = function(){ audClearHi(); A.playing = -1; };
    au.onloadedmetadata = function(){
      if (seekK != null && seekK >= 0 && au.duration) {
        var sents = sec.__sents || [], total = 0, acc = 0, j;
        for (j = 0; j < sents.length; j++) total += sents[j].length + 1;
        for (j = 0; j < seekK && j < sents.length; j++) acc += sents[j].length + 1;
        try { au.currentTime = au.duration * (acc / Math.max(total, 1)); } catch(e){}
      }
    };
    au.play().catch(function(){});
  }
  function ttsPlay(i){
    var A = window.__lrnA;
    if (!A || !A.secs[i]) return;
    audStop();
    window.__lrnTtsStop = false;
    A.playing = i; A.mode = "tts"; A.__last = -1;
    var sents = A.secs[i].__sents || [];
    var step = function(k){
      if (window.__lrnTtsStop || window.__lrnA !== A || A.playing !== i || A.mode !== "tts") return;
      if (k >= sents.length) { audClearHi(); A.playing = -1; return; }
      if (A.__last >= 0) { var pe = document.getElementById("lrn-s-" + i + "-" + A.__last); if (pe) pe.style.background = ""; }
      A.__last = k; audHi(i, k);
      var txt = sents[k].slice(0, 500);
      fetch(W.__PEL_API_BASE__ + "/tts?text=" + encodeURIComponent(txt) + "&format=farid", { cache: "force-cache" }).then(function(r){ return r.blob(); }).then(function(b){
        if (window.__lrnTtsStop || window.__lrnA !== A || A.playing !== i || A.mode !== "tts") return;
        if (!window.__lrnTtsEl) window.__lrnTtsEl = new Audio();
        var ta = window.__lrnTtsEl;
        ta.src = URL.createObjectURL(b);
        ta.onended = function(){ step(k + 1); };
        ta.onerror = function(){ step(k + 1); };
        ta.play().catch(function(){ step(k + 1); });
      }).catch(function(){ step(k + 1); });
    };
    step(0);
  }
  function audSeek2(i, k){
    var A = window.__lrnA;
    if (!A || !A.secs[i]) return;
    if (A.playing === i && A.mode === "rec" && window.__lrnAudioEl && window.__lrnAudioEl.duration) {
      var sents = A.secs[i].__sents || [], total = 0, acc = 0, j;
      for (j = 0; j < sents.length; j++) total += sents[j].length + 1;
      for (j = 0; j < k && j < sents.length; j++) acc += sents[j].length + 1;
      try { window.__lrnAudioEl.currentTime = window.__lrnAudioEl.duration * (acc / Math.max(total, 1)); } catch(e){}
    } else {
      audPlay(i, k);
    }
  }
  function vidHtml(lid, L){
    setTimeout(function(){ loadVid(lid); }, 10);
    return "<div class='lrn-card'><h4>🎬 ویدیوی آموزشی درس</h4><div id='lrn-vidbox' style='font-size:13.5px;line-height:2'>در حال جست‌وجو…</div></div>";
  }
  function loadVid(lid){
    var box = document.getElementById("lrn-vidbox");
    if (!box) return;
    fetch("../api/pel/lesson-video/" + lid, { cache: "no-store" }).then(function(r){ return r.json(); }).then(function(j){
      if (j && j.url) {
        box.innerHTML = (j.title ? "<div style='font-weight:700;margin-bottom:6px'>" + esc(j.title) + "</div>" : "") +
          "<video controls preload='metadata' style='width:100%;max-height:420px;border-radius:12px;background:#000' src='" + esc(j.url) + "'></video>";
      } else {
        box.innerHTML = "<div style='color:#64748b'>هنوز ویدیویی برای این درس ثبت نشده است. 🎬<br>معلم یا مدیر می‌تواند لینک ویدیوی کوتاه آموزشی درس را ثبت کند تا همین‌جا برای همه‌ی دانش‌آموزان پخش شود.</div>";
      }
    }).catch(function(){ box.innerHTML = "<div style='color:#64748b'>ویدیو در دسترس نیست.</div>"; });
  }
  function askHint(boxId, q, subj, les, ctx, more){
    var box = document.getElementById(boxId);
    if (!box) return;
    box.innerHTML = "<div class='lrn-hint'>🤖 معلم هوشمند در حال فکر کردن است…</div>";
    fetch("../api/pel/hint", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ q: q, subject: subj, lesson: les, ctx: ctx || "", more: !!more, k: (W.__pelK || (W.__pelK = "k" + String(Date.now() % 1000000))) })
    }).then(function(r){ return r.json(); }).then(function(j){
      var t = j.hint || "یک بار دیگر متن درس را با دقت بخوان. 💪";
      box.innerHTML = "<div class='lrn-hint'>🤖 راهنمای معلم هوشمند: " + esc(t) + "</div>" +
        (more ? "" : "<button class='lrn-btn' data-act='hintmore' data-box='" + boxId + "'>🤖 یک قدم جلوتر راهنمایی کن</button>");
      box.setAttribute("data-q", q); box.setAttribute("data-subj", subj); box.setAttribute("data-les", les); box.setAttribute("data-ctx", ctx || "");
    }).catch(function(){ box.innerHTML = "<div class='lrn-hint'>ارتباط با راهنمای هوشمند برقرار نشد؛ کمی بعد تلاش کن یا از معلم بپرس. 🌱</div>"; });
  }
  function render(lid, L, t){
    var body = document.getElementById("lrn-body");
    if (!body) return;
    var tabs = document.querySelectorAll("#lrn-panel .lrn-tab");
    for (var i = 0; i < tabs.length; i++) tabs[i].classList.toggle("on", tabs[i].getAttribute("data-t") === t);
    var fn = { goal: goalHtml, dars: darsHtml, ex: exHtml, pr: prHtml, solve: solveHtml, quiz: quizHtml, rev: revHtml, aud: audHtml, vid: vidHtml }[t] || goalHtml;
    body.innerHTML = fn(lid, L);
    body.scrollTop = 0;
    if (t === "goal") markStep(lid, "goal");
    if (t === "dars") markStep(lid, "dars");
  }
  function scoreQuiz(lid){
    var st = window.__lrnQ || {};
    var total = (LRN[lid].quiz || []).length, ok = 0;
    for (var k in st) if (st[k] === 1) ok++;
    var el = document.getElementById("lrn-qscore");
    var pr = prog(lid);
    var best = Math.max(pr.quizBest || 0, Math.round(ok * 100 / Math.max(total, 1)));
    setProg(lid, { quizBest: best, quizTries: (pr.quizTries || 0) });
    if (el) el.innerHTML = "🎯 نتیجه‌ی آزمونک: <b>" + faNum(ok) + " از " + faNum(total) + "</b> درست — بهترین نمره‌ی شما: %" + faNum(best);
    markStep(lid, "quiz");
  }
  function handler(e){
    var t = e.target;
    if (!t || !t.getAttribute) return;
    var act = t.getAttribute("data-act"), tt = t.getAttribute("data-t");
    var seg = (W.location.hash || "").split("/");
    if (seg.length < 3 || seg[1] !== "lessons") return;
    var lid = seg[2], L = LRN ? LRN[lid] : null;
    if (!L) return;
    if (tt) { render(lid, L, tt); return; }
    if (!act) return;
    var i = parseInt(t.getAttribute("data-i") || "-1", 10), j = parseInt(t.getAttribute("data-j") || "-1", 10);
    if (act === "markgoal") { markStep(lid, "goal"); t.textContent = "ثبت شد ✅"; }
    else if (act === "markdars") { markStep(lid, "dars"); t.textContent = "ثبت شد ✅"; }
    else if (act === "markex") { markStep(lid, "ex"); t.textContent = "ثبت شد ✅"; }
    else if (act === "marksolve") { markStep(lid, "solve"); t.textContent = "ثبت شد ✅"; }
    else if (act === "exshow") {
      var d = document.getElementById("lrn-ex-" + i);
      if (d) { d.style.display = d.style.display === "none" ? "block" : "none"; markStep(lid, "ex"); }
    }
    else if (act === "prhint") {
      var x = L.practice[i], box = document.getElementById("lrn-prh-" + i);
      if (box && x) {
        var shown = box.getAttribute("data-n") || "0", n = parseInt(shown, 10);
        if (n < (x.hints || []).length) {
          box.insertAdjacentHTML("beforeend", "<div class='lrn-hint'>💡 راهنمایی " + faNum(n + 1) + ": " + esc(x.hints[n]) + "</div>");
          box.setAttribute("data-n", String(n + 1));
        }
      }
    }
    else if (act === "prshow") {
      var x2 = L.practice[i];
      var f = document.getElementById("lrn-prf-" + i);
      if (f && x2) f.innerHTML = "<div class='lrn-exp'>✅ " + esc(x2.answer) + "</div>" +
        "<button class='lrn-btn g' data-act='prok' data-i='" + i + "'>بلدم ✅</button>" +
        "<button class='lrn-btn r' data-act='prbad' data-i='" + i + "'>اشتباه شد ❌</button>";
    }
    else if (act === "prans") {
      var x3 = L.practice[i], f3 = document.getElementById("lrn-prf-" + i);
      var right = (x3.options || [])[j] === x3.answer;
      var opts = document.querySelectorAll("#lrn-body .lrn-card")[i].querySelectorAll(".lrn-opt");
      for (var k = 0; k < opts.length; k++) {
        if ((x3.options || [])[k] === x3.answer) opts[k].classList.add("ok");
        else if (k === j) opts[k].classList.add("no");
        opts[k].disabled = true;
      }
      if (f3) f3.innerHTML = (right ? "<div class='lrn-exp'>✅ آفرین! پاسخ درست است.</div>" : "<div class='lrn-exp'>❌ پاسخ درست: " + esc(x3.answer) + "</div>") +
        (right ? "" : "<button class='lrn-btn r' data-act='prbad' data-i='" + i + "'>اشتباه شد ❌</button>");
      if (!right) addMistake(lid, x3.q, x3.answer);
      markStep(lid, "pr");
    }
    else if (act === "prok") { markStep(lid, "pr"); t.parentNode.innerHTML = "<div class='lrn-exp'>ثبت شد ✅</div>"; }
    else if (act === "prbad") {
      var x4 = L.practice[i];
      addMistake(lid, x4.q, x4.answer); markStep(lid, "pr");
      t.parentNode.innerHTML = "<div class='lrn-exp'>در دفترچه‌ی اشتباهات ثبت شد 📓 — دوباره تلاش کن!</div>";
    }
    else if (act === "qans") {
      var q = L.quiz[i], f4 = document.getElementById("lrn-qf-" + i);
      var ok2 = q.correct === j;
      var opts2 = document.querySelectorAll("#lrn-body .lrn-card")[i].querySelectorAll(".lrn-opt");
      for (var k2 = 0; k2 < opts2.length; k2++) {
        if (k2 === q.correct) opts2[k2].classList.add("ok");
        else if (k2 === j) opts2[k2].classList.add("no");
        opts2[k2].disabled = true;
      }
      window.__lrnQ = window.__lrnQ || {};
      window.__lrnQ[i] = ok2 ? 1 : 0;
      if (f4) f4.innerHTML = "<div class='lrn-exp'>" + (ok2 ? "✅ درست!" : "❌ نادرست — ") + esc(q.explain || "") + "</div>";
      if (!ok2) addMistake(lid, q.q, (q.options || [])[q.correct]);
      scoreQuiz(lid);
    }
    else if (act === "qshow") {
      var q2 = L.quiz[i], f5 = document.getElementById("lrn-qf-" + i);
      window.__lrnQ = window.__lrnQ || {};
      window.__lrnQ[i] = 1;
      if (f5) f5.innerHTML = "<div class='lrn-exp'>✅ " + esc(q2.explain || "") + "</div>";
      scoreQuiz(lid);
    }
    else if (act === "qagain") { window.__lrnQ = {}; render(lid, L, "quiz"); }
    else if (act === "revshow") {
      var d2 = document.getElementById("lrn-rv-" + i);
      if (d2) d2.style.display = "block";
    }
    else if (act === "revok") {
      reviewUpd(L.cards[i], lid, false);
      t.parentNode.innerHTML = "<div class='lrn-exp'>به مرورهای آینده رفت ✅</div>";
    }
    else if (act === "revhard") {
      reviewUpd(L.cards[i], lid, true);
      t.parentNode.innerHTML = "<div class='lrn-exp'>امروز دوباره مرور می‌شود 🔁</div>";
    }
    else if (act === "hint") {
      var xh = L.practice[i];
      askHint("lrn-aih-" + i, xh.q, L.subject, L.title, (L.darsname && L.darsname[0] ? L.darsname[0].p : ""), false);
    }
    else if (act === "qhint") {
      var qh = L.quiz[i];
      askHint("lrn-qai-" + i, qh.q, L.subject, L.title, (L.darsname && L.darsname[0] ? L.darsname[0].p : ""), false);
    }
    else if (act === "hintmore") {
      var bx = document.getElementById(t.getAttribute("data-box") || "");
      if (bx) askHint(bx.id, bx.getAttribute("data-q") || "", bx.getAttribute("data-subj") || "", bx.getAttribute("data-les") || "", bx.getAttribute("data-ctx") || "", true);
    }
    else if (act === "audplay") { audPlay(i, null); }
    else if (act === "ttsplay") { ttsPlay(i); }
    else if (act === "audstop") { audStop(); }
    else if (act === "audseek") { audSeek2(i, parseInt(t.getAttribute("data-k") || "0", 10)); }
    else if (act === "mistakes") {
      var box2 = document.getElementById("lrn-mist");
      if (!box2) return;
      if (box2.style.display === "block") { box2.style.display = "none"; return; }
      var m2 = LS("lrnMistakes", []), hh = "";
      m2.slice(0, 10).forEach(function(mm){
        hh += "<div class='lrn-card'><h4>❌ " + esc(mm.q) + "</h4><div class='lrn-exp'>✅ " + esc(mm.a) + "</div></div>";
      });
      box2.innerHTML = hh || "<div style='color:#16a34a'>هیچ اشتباهی ثبت نشده — آفرین! 🌟</div>";
      box2.style.display = "block";
    }
  }
  function tick2(){
    var seg = (W.location.hash || "").split("/");
    if (seg.length < 3 || seg[1] !== "lessons") return;
    var lid = seg[2];
    var old = document.getElementById("lrn-panel");
    if (old && old.getAttribute("data-key") === lid) return;
    if (old) old.remove();
    loadLRN().then(function(j){
      var L = j[lid];
      if (!L) return;
      ensureCss();
      var el = document.createElement("section");
      el.id = "lrn-panel";
      el.setAttribute("data-key", lid);
      el.innerHTML = headHtml(lid, L);
      el.onclick = handler;
      var main = document.querySelector("main") || document.body;
      main.insertBefore(el, main.firstChild);
      window.__lrnQ = {};
      render(lid, L, "goal");
    }).catch(function(){});
  }
  setInterval(tick2, 1200);
  setTimeout(tick2, 600);
})();
</script>
<style id="ux-style">
  header.navbar{backdrop-filter:saturate(160%) blur(12px);-webkit-backdrop-filter:saturate(160%) blur(12px);background:rgba(255,255,255,.92)!important;box-shadow:0 1px 0 rgba(99,102,241,.10),0 10px 30px rgba(30,41,90,.06)}
  .nav-link{border-radius:999px;padding:8px 13px!important;font-weight:700;font-size:13px;transition:background .18s ease,transform .18s ease,box-shadow .18s ease;white-space:nowrap}
  .nav-link:hover{background:#eef2ff;transform:translateY(-1px)}
  .nav-link.active{background:linear-gradient(120deg,#4f46e5,#7c3aed);color:#fff!important;box-shadow:0 6px 16px rgba(79,70,229,.30)}
  .dashboard-hero-card,.dashboard-card,.card,.subject-card{transition:transform .2s ease,box-shadow .2s ease}
  .dashboard-hero-card:hover,.dashboard-card:hover{transform:translateY(-2px);box-shadow:0 14px 34px rgba(20,24,50,.12)!important}
  main.main h2,main.main h3{letter-spacing:-.2px}
  button,input,select,textarea{font-family:inherit}
  button:active{transform:translateY(1px)}
  input:focus,textarea:focus,select:focus{outline:3px solid rgba(99,102,241,.22);border-color:#818cf8!important}
  #ux-search-wrap{position:relative;flex:0 0 auto;margin-inline-start:10px}
  #ux-search{width:190px;max-width:26vw;border:1px solid #d8d2f0;background:#f8f9ff;border-radius:999px;padding:8px 34px 8px 12px;font-size:13px;font-weight:600;color:#312e81;transition:width .22s ease,box-shadow .22s}
  #ux-search:focus{width:280px;max-width:44vw;background:#fff;box-shadow:0 10px 26px rgba(49,46,129,.14)}
  #ux-sicon{position:absolute;inset-inline-end:11px;top:50%;transform:translateY(-50%);opacity:.55;font-size:14px;pointer-events:none}
  #ux-results{position:absolute;top:calc(100% + 8px);inset-inline-start:0;width:min(420px,86vw);background:#fff;border:1px solid #e2e8f0;border-radius:14px;box-shadow:0 18px 44px rgba(15,23,42,.16);padding:6px;display:none;z-index:1200;max-height:56vh;overflow:auto}
  #ux-results.open{display:block}
  .ux-item{display:flex;align-items:center;gap:8px;padding:9px 11px;border-radius:10px;cursor:pointer;font-size:13.5px;color:#1e293b}
  .ux-item:hover,.ux-item.sel{background:#eef2ff}
  .ux-item .ux-tag{margin-inline-start:auto;font-size:11px;color:#6366f1;background:#eef2ff;border-radius:7px;padding:2px 8px;font-weight:700;flex-shrink:0}
  .ux-empty{padding:12px;color:#64748b;font-size:13px;text-align:center}
  #ux-jump{position:sticky;top:62px;z-index:45;display:flex;gap:7px;flex-wrap:wrap;align-items:center;background:rgba(255,255,255,.9);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);border:1px solid #e2e8f0;border-radius:12px;padding:7px 10px;margin:8px auto 4px;max-width:860px;box-shadow:0 8px 22px rgba(30,41,90,.07)}
  #ux-jump .ux-chip{border:1px solid #d8d2f0;background:#fff;color:#3730a3;font-size:12.5px;font-weight:700;border-radius:999px;padding:6px 12px;cursor:pointer;transition:.16s}
  #ux-jump .ux-chip:hover{background:#eef2ff;transform:translateY(-1px)}
  #ux-jump .ux-label{font-size:11.5px;color:#64748b;font-weight:700;margin-inline-end:2px}
  .pm-mean{display:block;background:linear-gradient(180deg,#fef9c3,#fef3c7);border-inline-start:4px solid #f59e0b;border-radius:10px;padding:8px 12px;margin:6px 2px;font-size:13.5px;line-height:2;color:#78350f;font-weight:600}
  .pm-gosh{display:block;background:linear-gradient(180deg,#dcfce7,#d1fae5);border-inline-start:4px solid #16a34a;border-radius:10px;padding:8px 12px;margin:6px 2px;font-size:13.5px;line-height:2;color:#14532d;font-weight:600}
  .pm-ans{display:block;background:#e0f2fe;border-radius:9px;padding:6px 12px;margin:5px 2px;font-size:13.5px;color:#075985;font-weight:700}
  .ux-badge{display:inline-flex;align-items:center;justify-content:center;min-width:30px;height:30px;border-radius:10px;background:linear-gradient(120deg,#4f46e5,#7c3aed);color:#fff;font-size:15px;font-weight:800;margin-inline-end:8px;box-shadow:0 4px 12px rgba(79,70,229,.28)}
  #lrn-panel,#ktb-panel{max-width:860px}
  .lesson-page,.comments-section{max-width:860px;margin-inline:auto!important}
  @media (max-width:900px){#ux-search{width:150px}#ux-jump{top:56px}}
</style>
<script>
(function(){
  var W = window;
  function esc(t){ return String(t == null ? "" : t).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/\"/g,"&quot;"); }
  function norm(s){ return String(s || "").split(String.fromCharCode(8204)).join("").split("ي").join("ی").split("ك").join("ک"); }
  var ZWNJ = String.fromCharCode(8204);
  var IDX = null, IDXP = null;
  function index(){
    if (IDX) return Promise.resolve(IDX);
    if (!IDXP) IDXP = fetch("data/learning.json", { cache: "force-cache" }).then(function(r){ return r.json(); }).then(function(j){
      IDX = [];
      for (var k in j) IDX.push({ h: "#/lessons/" + k, t: j[k].title || k, tag: (j[k].subject || "") + (j[k].grade ? " " + j[k].grade : ""), n: norm((j[k].title || "") + " " + (j[k].subject || "") + " " + (j[k].grade || "")) });
      return IDX;
    }).catch(function(){ IDXP = null; IDX = []; return IDX; });
    return IDXP;
  }
  function featureItems(){
    var out = [];
    var links = document.querySelectorAll(".nav-link");
    for (var i = 0; i < links.length; i++) {
      var a = links[i];
      var h = a.getAttribute("href") || "";
      if (!h) continue;
      out.push({ h: h, t: (a.innerText || "").trim().split(String.fromCharCode(10))[0], tag: "بخش", n: norm(a.innerText || "") });
    }
    return out;
  }
  function build(){
    if (document.getElementById("ux-search-wrap")) return;
    var inner = document.querySelector(".navbar-inner") || document.querySelector("header.navbar") || document.body;
    var wrap = document.createElement("div");
    wrap.id = "ux-search-wrap";
    wrap.innerHTML = "<input id='ux-search' type='text' placeholder='🔍 جست‌وجوی درس یا بخش…' autocomplete='off' /><span id='ux-sicon'>⌕</span><div id='ux-results'></div>";
    inner.appendChild(wrap);
    try {
      if (!document.querySelector("link[rel=manifest]")) {
        var lk = document.createElement("link");
        lk.rel = "manifest";
        lk.href = "manifest.json";
        document.head.appendChild(lk);
        var meta = document.createElement("meta");
        meta.name = "theme-color";
        meta.content = "#4f46e5";
        document.head.appendChild(meta);
      }
      if (W.navigator && W.navigator.serviceWorker) W.navigator.serviceWorker.register("sw.js").catch(function(){});
    } catch(e){}
    var input = document.getElementById("ux-search");
    var box = document.getElementById("ux-results");
    var sel = -1, items = [];
    function render(q){
      var nq = norm(q);
      if (!nq) { box.classList.remove("open"); box.innerHTML = ""; return; }
      index().then(function(lessons){
        var feats = featureItems();
        var res = [];
        for (var i = 0; i < feats.length && res.length < 4; i++) if (feats[i].n.indexOf(nq) >= 0) res.push(feats[i]);
        for (var j = 0; j < lessons.length && res.length < 10; j++) if (lessons[j].n.indexOf(nq) >= 0) res.push(lessons[j]);
        items = res;
        sel = -1;
        if (!res.length) { box.innerHTML = "<div class='ux-empty'>چیزی پیدا نشد — مثلاً بنویس: «ستایش»، «ریاضی پنجم»، «آزمون»</div>"; box.classList.add("open"); return; }
        var h = "";
        for (var k = 0; k < res.length; k++) h += "<div class='ux-item' data-h='" + esc(res[k].h) + "' data-k='" + k + "'><span>▸</span><span>" + esc(res[k].t) + "</span><span class='ux-tag'>" + esc(res[k].tag) + "</span></div>";
        box.innerHTML = h;
        box.classList.add("open");
      });
    }
    function go(k){
      if (k < 0 || k >= items.length) return;
      W.location.hash = items[k].h;
      box.classList.remove("open");
      input.blur();
    }
    input.addEventListener("input", function(){ render(input.value); });
    input.addEventListener("keydown", function(e){
      if (e.key === "ArrowDown") { sel = Math.min(sel + 1, items.length - 1); paint(); e.preventDefault(); }
      else if (e.key === "ArrowUp") { sel = Math.max(sel - 1, 0); paint(); e.preventDefault(); }
      else if (e.key === "Enter") { go(sel < 0 ? 0 : sel); }
      else if (e.key === "Escape") { box.classList.remove("open"); input.blur(); }
    });
    function paint(){
      var els = box.querySelectorAll(".ux-item");
      for (var i = 0; i < els.length; i++) els[i].classList.toggle("sel", i === sel);
    }
    box.addEventListener("click", function(e){
      var t = e.target;
      while (t && t !== box && !t.getAttribute("data-h")) t = t.parentNode;
      if (t && t.getAttribute && t.getAttribute("data-h")) {
        W.location.hash = t.getAttribute("data-h");
        box.classList.remove("open");
        input.value = "";
      }
    });
    document.addEventListener("click", function(e){
      if (!wrap.contains(e.target)) box.classList.remove("open");
    });
    W.addEventListener("keydown", function(e){
      if ((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        input.focus();
        input.select();
      }
    });
  }
  function jump(){
    var isLesson = (W.location.hash || "").indexOf("#/lessons/") === 0;
    var bar = document.getElementById("ux-jump");
    if (!isLesson) { if (bar) bar.remove(); return; }
    if (bar) return;
    var main = document.querySelector("main") || document.body;
    bar = document.createElement("div");
    bar.id = "ux-jump";
    var chips = [
      ["🗺️ مسیر یادگیری", "#lrn-panel"],
      ["📖 کتاب درسی", "#ktb-panel"],
      ["🎧 متن و صوت", ".lesson-page"],
      ["💬 نظرات", ".comments-section"],
    ];
    var h = "<span class='ux-label'>در این صفحه:</span>";
    for (var i = 0; i < chips.length; i++) h += "<button class='ux-chip' data-s='" + chips[i][1] + "'>" + chips[i][0] + "</button>";
    bar.innerHTML = h;
    main.insertBefore(bar, main.firstChild);
    bar.addEventListener("click", function(e){
      var t = e.target;
      if (!t || !t.getAttribute || !t.getAttribute("data-s")) return;
      var el = document.querySelector(t.getAttribute("data-s"));
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }
  function processMean(){
    var els = document.querySelectorAll("main p, main div, main li, main span");
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.getAttribute("data-pm")) continue;
      if (el.children.length > 0) continue;
      var t = el.textContent || "";
      if (t.indexOf("📝 معنی") < 0 && t.indexOf("✅ پاسخ") < 0 && t.indexOf("👂") < 0) continue;
      if (t.length > 4000) continue;
      var lines = t.split("\\n");
      var needs = false;
      for (var j = 0; j < lines.length; j++) if (lines[j].indexOf("📝 معنی") >= 0 || lines[j].indexOf("✅ پاسخ") >= 0 || lines[j].indexOf("👂") === 0) { needs = true; break; }
      if (!needs) continue;
      var h = "";
      for (var k = 0; k < lines.length; k++) {
        var ln = lines[k];
        if (!ln.trim()) continue;
        if (ln.indexOf("📝 معنی") >= 0) h += "<span data-pm='1' class='pm-mean'>" + esc(ln) + "</span>";
        else if (ln.indexOf("✅ پاسخ") >= 0) h += "<span data-pm='1' class='pm-ans'>" + esc(ln) + "</span>";
        else if (ln.indexOf("👂") === 0 || ln.indexOf("داستانِ شنیداری") >= 0) h += "<span data-pm='1' class='pm-gosh'>" + esc(ln) + "</span>";
        else h += "<span data-pm='1' style='display:block'>" + esc(ln) + "</span>";
      }
      el.setAttribute("data-pm", "1");
      el.innerHTML = h;
    }
  }
  function faNum(v){ var d = ["۰","۱","۲","۳","۴","۵","۶","۷","۸","۹"]; return String(v).replace(/[0-9]/g, function(x){ return d[+x]; }); }
  function lsGet(k, d){ try { var v = JSON.parse(W.localStorage.getItem(k)); return v || d; } catch(e){ return d; } }
  var lastPush = "";
  function pushProg(){
    var tok = W.localStorage.getItem("accessToken");
    if (!tok) return;
    var snap = W.localStorage.getItem("lrnProg") || "" + (W.localStorage.getItem("lrnMistakes") || "");
    if (snap === lastPush) return;
    lastPush = snap;
    try {
      fetch("../api/pel/progress", {
        method: "POST", headers: { "Content-Type": "application/json", "Authorization": "Bearer " + tok },
        body: JSON.stringify({ progress: lsGet("lrnProg", {}) })
      }).catch(function(){});
    } catch(e){}
  }
  function rcard(t, v){
    return "<div style='flex:1 1 150px;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:14px 16px;box-shadow:0 1px 2px rgba(20,24,50,.05)'>" +
      "<div style='font-size:12.5px;color:#64748b;font-weight:700'>" + t + "</div>" +
      "<div style='font-size:24px;font-weight:800;color:#1e3a8a;margin-top:4px'>" + v + "</div></div>";
  }
  function dashReport(){
    var h = W.location.hash || "";
    if (h && h !== "#/" && h !== "#" && h !== "#/dashboard" && h !== "#/home") return;
    var dash = document.querySelector(".dashboard");
    if (!dash || document.getElementById("ux-report")) return;
    var prog = lsGet("lrnProg", {}), mist = lsGet("lrnMistakes", []), rev = lsGet("lrnReview", []);
    var nL = 0, nS = 0, qb = 0, qn = 0, due = 0, now = Date.now();
    for (var k in prog) {
      nL++;
      var st = prog[k].steps || {};
      for (var s in st) if (st[s]) nS++;
      if (prog[k].quizBest != null) { qb += Number(prog[k].quizBest) || 0; qn++; }
    }
    for (var i = 0; i < rev.length; i++) if (rev[i].due <= now) due++;
    var avg = qn ? Math.round(qb / qn) : 0;
    var el = document.createElement("section");
    el.id = "ux-report";
    el.className = "dashboard-section";
    el.innerHTML = "<div class='card-header-row'><h2>📊 گزارش پیشرفت یادگیری</h2></div>" +
      "<div style='display:flex;gap:10px;flex-wrap:wrap;margin-top:10px'>" +
      rcard("📚 درس‌های آغازشده", faNum(nL)) + rcard("✅ قدم‌های تکمیل‌شده", faNum(nS)) +
      rcard("📝 میانگین آزمونک‌ها", "%" + faNum(avg)) + rcard("📓 اشتباه‌ها برای مرور", faNum(mist.length)) +
      rcard("🔄 کارت‌های امروز", faNum(due)) + "</div>" +
      "<div style='margin-top:10px;font-size:13px;color:#64748b;line-height:2'>این گزارش از فعالیت یادگیری فرزند شما ساخته می‌شود. برای جزئیات هر درس، به صفحه‌ی درس و تب «🔄 مرور» بروید.</div>";
    var qa = dash.querySelector(".quick-actions-bar");
    if (qa && qa.parentNode === dash && qa.nextSibling) dash.insertBefore(el, qa.nextSibling);
    else dash.appendChild(el);
  }
  function fmtT(s){
    if (!isFinite(s) || s < 0) s = 0;
    var m = Math.floor(s / 60), ss = Math.floor(s % 60);
    var d = ["۰","۱","۲","۳","۴","۵","۶","۷","۸","۹"];
    var r = (m < 10 ? "۰" + m : String(m)) + ":" + (ss < 10 ? "۰" + ss : String(ss));
    return r.replace(/[0-9]/g, function(x){ return d[+x]; });
  }
  function fixSeek(){
    var wraps = document.querySelectorAll(".audio-book-wrapper");
    for (var i = 0; i < wraps.length; i++) {
      (function(wrap){
        var a = wrap.querySelector("audio");
        var slider = wrap.querySelector(".audio-seek-slider");
        if (!a || !slider) return;
        function sync(){
          var dur = a.duration || 0;
          if (dur > 0 && slider.max !== String(Math.floor(dur))) slider.max = String(Math.floor(dur));
          var times = wrap.querySelectorAll(".time-display");
          if (times[0]) times[0].textContent = fmtT(a.currentTime);
          if (times[1]) times[1].textContent = fmtT(dur);
          if (document.activeElement !== slider) slider.value = String(Math.floor(a.currentTime || 0));
        }
        if (!a.getAttribute("data-pma")) {
          a.setAttribute("data-pma", "1");
          a.addEventListener("loadedmetadata", sync);
          a.addEventListener("durationchange", sync);
          a.addEventListener("timeupdate", sync);
          a.addEventListener("seeked", sync);
        }
        sync();
      })(wraps[i]);
    }
  }
  function tick3(){ try { build(); jump(); processMean(); dashReport(); pushProg(); fixSeek(); } catch(e){ try { (W.__pelErr = String((e && e.stack) || e)); } catch(x){} } }
  setInterval(tick3, 1500);
  setTimeout(tick3, 700);
})();
</script>`;
  return html.replace("</head>", shim + "</head>");
}
