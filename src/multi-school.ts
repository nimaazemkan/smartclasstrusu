// ============================================================================
// 🏫 موتور چندمدرسه‌ای کلاس هوشمند (Multi-School / Multi-Tenant Engine)
// مدیر ارشد کل سامانه + مدیر مدرسه + معلم + دانش‌آموز + والدین
// همه چیز رایگان، بدون وابستگی خارجی، روی Render + Turso
// ============================================================================

import type { D1Database } from "./turso-d1";
import * as jalaaliNs from "jalaali-js";
const jalaali: any = (jalaaliNs as any).default || jalaaliNs;
import { tursoSyncNow } from "./turso-d1";
import { getLiveRoomPublicStatus, getLiveRoomsStats } from "./live-class";

export const SUPER_ADMIN_PASSWORD = process.env.SUPER_ADMIN_PASSWORD || "SuperMina1362@";
function msNum(v: any): number {
  const t = String(v ?? "").replace(/[\u06F0-\u06F9]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0x06f0 + 48)).replace(/[\u0660-\u0669]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0x0660 + 48)).replace(/[\u066B]/g, ".").replace(/\s/g, "").trim();
  return t ? Number(t) : NaN;
}

// فراخوانی هوش مصنوعی با پشتیبان خودکار: auto = Groq سپس Gemini سپس OpenRouter
export async function msAiRelay(db: any, provider: string, sys: string, user: string): Promise<string> {
  await db.prepare("CREATE TABLE IF NOT EXISTS ms_ai_jobs (id INTEGER PRIMARY KEY, provider TEXT, sys TEXT, user TEXT, result TEXT, error TEXT, status TEXT DEFAULT 'pending', attempts INTEGER DEFAULT 0, created_at INTEGER)").run();
  const id = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  await db
    .prepare("INSERT INTO ms_ai_jobs (id, provider, sys, user, status, created_at) VALUES (?,?,?,?, 'pending', ?)")
    .bind(id, String(provider || "auto"), String(sys || "").slice(0, 6000), String(user || "").slice(0, 6000), Date.now())
    .run();
  for (let i = 0; i < 35; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    try { await tursoSyncNow(true); } catch {}
    const row: any = await db.prepare("SELECT status, result, error FROM ms_ai_jobs WHERE id = ?").bind(id).first();
    if (row && row.status === "done") {
      try { await db.prepare("DELETE FROM ms_ai_jobs WHERE id = ?").bind(id).run(); } catch {}
      return String(row.result || "");
    }
    if (row && row.status === "error") {
      try { await db.prepare("DELETE FROM ms_ai_jobs WHERE id = ?").bind(id).run(); } catch {}
      throw new Error(String(row.error || "هوش مصنوعی پاسخ نداد."));
    }
  }
  try { await db.prepare("DELETE FROM ms_ai_jobs WHERE id = ?").bind(id).run(); } catch {}
  throw new Error("پاسخ هوش مصنوعی به‌موقع نرسید.");
}

async function msAiCall(deps: any, db: any, provider: string, sys: string, user: string): Promise<string> {
  // نمونه‌ی داخل ایران: سرویس‌های هوش مصنوعی تحریم/مسدود → از طریق صف، نمونه‌ی خارج اجرا می‌کند
  if (String((process as any).env.SMARTCLASS_RELAY || "") === "1") {
    return await msAiRelay(db, provider, sys, user);
  }
  const order = provider && provider !== "auto" ? [provider] : ["auto", "gemini", "openrouter"];
  let lastErr = "";
  for (const prov of order) {
    try {
      let key = "";
      if (prov === "gemini" || prov === "openrouter") {
        const kr: any = await db.prepare("SELECT api_key FROM ms_ai_keys WHERE provider = ?").bind(prov).first();
        key = String(kr?.api_key || "");
        if (!key) { lastErr = "کلید " + prov + " تنظیم نشده است"; continue; }
      }
      if (typeof deps.aiChat !== "function") throw new Error("سرویس هوش مصنوعی در دسترس نیست.");
      return String((await deps.aiChat(prov, sys, user, key)) || "");
    } catch (e) {
      lastErr = String((e as any)?.message || e).slice(0, 140);
    }
  }
  // تلاش آخر: ارسال از طریق صف به نمونه‌ی متصل
  try {
    return await msAiRelay(db, provider, sys, user);
  } catch (eR) {
    throw new Error(lastErr || String((eR as any)?.message || eR).slice(0, 140));
  }
}


// ---------------------------------------------------------------------------
// جداول دیتابیس (خودکارسازی کامل — بدون نیاز به SQL دستی)
// ---------------------------------------------------------------------------
const _msSchemaMemo = new WeakMap<object, Promise<void>>();
let _msSchemaGlobalP: Promise<void> | null = null;
export async function ensureSchoolTables(db: D1Database): Promise<void> {
  const key = db as unknown as object;
  let p = _msSchemaMemo.get(key) || _msSchemaGlobalP;
  if (!p) {
    p = (async () => {
      // جمع‌آوری همه‌ی DDL و اجرای دسته‌ای (batch) — سقف subrequest در Cloudflare Workers (۵۰) را رد نکنیم
      const collected: string[] = [];
      const stubStmt: any = {
        run: async () => ({ results: [], success: true, meta: { last_row_id: 0, changes: 0 } }),
        bind: () => stubStmt,
        first: async () => null,
        all: async () => ({ results: [], success: true, meta: { last_row_id: 0, changes: 0 } }),
      };
      const collector: any = {
        prepare: (sql: string) => {
          collected.push(String(sql || ""));
          return stubStmt;
        },
        batch: async () => [],
      };
      await ensureSchoolTablesInner(collector);
      const creates = collected.filter((x) => /^\s*CREATE\s/i.test(x));
      const rest = collected.filter((x) => !/^\s*CREATE\s/i.test(x));
      const runAll = async (arr: string[]): Promise<void> => {
        if (!arr.length) return;
        if (typeof (db as any).batch === "function") {
          await db.batch(arr.map((sql) => db.prepare(sql)));
        } else {
          for (const sql of arr) {
            try {
              await db.prepare(sql).run();
            } catch (e) {}
          }
        }
      };
      await runAll(creates);
      // rest (ALTER/seedها) تک‌تک اجرا می‌شوند: دسته‌ی D1 اتمیک است و یک «ستون تکراری»
      // روی دیتابیس بالغ، کل دسته (شامل مهاجرت‌های جدید) را بی‌صدا می‌سوزاند!
      for (const sql of rest) {
        try {
          await db.prepare(sql).run();
        } catch (e) {
          /* تکراری/ناموفق — بی‌صدا رد شود */
        }
      }
    })().catch((e: any) => {
      _msSchemaMemo.delete(key);
      _msSchemaGlobalP = null;
      throw e;
    });
    _msSchemaMemo.set(key, p);
    _msSchemaGlobalP = p;
  }
  await p;
}

async function ensureSchoolTablesInner(db: D1Database): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS schools (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        city TEXT DEFAULT '',
        admin_name TEXT DEFAULT '',
        admin_user TEXT UNIQUE,
        admin_pass TEXT,
        telegram_bot_token TEXT DEFAULT '',
        plan TEXT DEFAULT 'trial',
        expires_at TEXT DEFAULT '',
        max_students INTEGER DEFAULT 300,
        max_teachers INTEGER DEFAULT 30,
        active INTEGER DEFAULT 1,
        created_at TEXT
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS ms_classes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL,
        grade_name TEXT NOT NULL,
        class_name TEXT NOT NULL,
        created_at TEXT
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS ms_teachers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        username TEXT NOT NULL,
        password TEXT NOT NULL,
        subjects TEXT DEFAULT '{}',
        created_at TEXT
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS ms_students (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL,
        class_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        student_code TEXT UNIQUE,
        student_pin TEXT DEFAULT '1234',
        parent_code TEXT UNIQUE,
        tg_id TEXT DEFAULT '',
        created_at TEXT
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS ms_attendance (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL,
        class_id INTEGER NOT NULL,
        student_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        status TEXT NOT NULL,
        updated TEXT
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS ms_grades (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL,
        class_id INTEGER NOT NULL,
        student_id INTEGER NOT NULL,
        subject TEXT NOT NULL,
        title TEXT DEFAULT '',
        score REAL NOT NULL,
        created_by TEXT DEFAULT '',
        created_at TEXT
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS ms_points (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL,
        class_id INTEGER NOT NULL,
        student_id INTEGER NOT NULL,
        delta INTEGER NOT NULL,
        reason TEXT DEFAULT '',
        created_by TEXT DEFAULT '',
        created_at TEXT
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS ms_announcements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL,
        class_id INTEGER,
        audience TEXT DEFAULT 'all',
        title TEXT NOT NULL,
        body TEXT DEFAULT '',
        created_by TEXT DEFAULT '',
        created_at TEXT
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS ms_assignments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL,
        class_id INTEGER NOT NULL,
        teacher_id INTEGER NOT NULL,
        subject TEXT DEFAULT '',
        title TEXT NOT NULL,
        description TEXT DEFAULT '',
        due_date TEXT DEFAULT '',
        created_at TEXT
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS ms_submissions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL,
        assignment_id INTEGER NOT NULL,
        student_id INTEGER NOT NULL,
        class_id INTEGER NOT NULL,
        text TEXT DEFAULT '',
        photo_b64 TEXT DEFAULT '',
        late INTEGER DEFAULT 0,
        score REAL,
        feedback TEXT DEFAULT '',
        reviewed_at TEXT DEFAULT '',
        created_at TEXT
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS ms_missions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL,
        class_id INTEGER NOT NULL,
        student_id INTEGER NOT NULL,
        mission TEXT NOT NULL,
        proof TEXT DEFAULT '',
        status TEXT DEFAULT 'open',
        points INTEGER DEFAULT 0,
        feedback TEXT DEFAULT '',
        date TEXT NOT NULL,
        created_at TEXT
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS ms_lab (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL,
        class_id INTEGER NOT NULL,
        student_id INTEGER NOT NULL,
        tool TEXT NOT NULL,
        topic TEXT DEFAULT '',
        summary TEXT DEFAULT '',
        status TEXT DEFAULT 'pending',
        points INTEGER DEFAULT 0,
        feedback TEXT DEFAULT '',
        created_at TEXT
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS ms_shop_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        cost INTEGER NOT NULL,
        active INTEGER DEFAULT 1,
        created_at TEXT
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS ms_shop_orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL,
        item_id INTEGER NOT NULL,
        student_id INTEGER NOT NULL,
        status TEXT DEFAULT 'pending',
        created_at TEXT
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS ms_library (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        body TEXT DEFAULT '',
        created_by TEXT DEFAULT '',
        created_at TEXT
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS ms_deadlines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL,
        class_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        date TEXT NOT NULL,
        created_at TEXT
      )`)
      .run();
    await db
      .prepare(`CREATE TABLE IF NOT EXISTS ms_muddy (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL,
        class_id INTEGER NOT NULL,
        student_id INTEGER NOT NULL,
        topic TEXT NOT NULL,
        status TEXT DEFAULT 'open',
        created_at TEXT
      )`)
      .run();
    await db
      .prepare(`CREATE TABLE IF NOT EXISTS ms_certificates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL,
        class_id INTEGER NOT NULL,
        student_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        body TEXT DEFAULT '',
        created_at TEXT
      )`)
      .run();
    await db
      .prepare(`CREATE TABLE IF NOT EXISTS ms_tg_seen (
        update_id TEXT PRIMARY KEY,
        ts TEXT
      )`)
      .run();
  await db
    .prepare(`CREATE TABLE IF NOT EXISTS ms_gallery (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      school_id INTEGER NOT NULL,
      class_id INTEGER NOT NULL DEFAULT 0,
      title TEXT DEFAULT '',
      photo_b64 TEXT DEFAULT '',
      thumb_b64 TEXT DEFAULT '',
      uploaded_by TEXT DEFAULT '',
      uploaded_role TEXT DEFAULT '',
      created_at TEXT
    )`)
    .run();
  for (const galAlt of ["ALTER TABLE ms_gallery ADD COLUMN description TEXT DEFAULT ''", "ALTER TABLE ms_gallery ADD COLUMN tags TEXT DEFAULT '[]'"]) {
    try { await db.prepare(galAlt).run(); } catch { /* ستون از قبل موجود */ }
  }
  await db.prepare("CREATE TABLE IF NOT EXISTS bot_state (key TEXT PRIMARY KEY, value TEXT, updated TEXT)").run();
  await db
    .prepare(`CREATE TABLE IF NOT EXISTS ms_capsules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      school_id INTEGER NOT NULL,
      class_id INTEGER NOT NULL DEFAULT 0,
      student_id INTEGER NOT NULL DEFAULT 0,
      author_name TEXT DEFAULT '',
      text TEXT DEFAULT '',
      created_at TEXT,
      open_at TEXT,
      opened INTEGER DEFAULT 0
    )`)
    .run();
  await db
    .prepare(`CREATE TABLE IF NOT EXISTS ms_challenges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      school_id INTEGER NOT NULL,
      class_id INTEGER NOT NULL DEFAULT 0,
      theme TEXT DEFAULT '',
      week_start TEXT,
      created_by TEXT DEFAULT '',
      created_at TEXT
    )`)
    .run();
  for (const galAlt2 of ["ALTER TABLE ms_gallery ADD COLUMN starred INTEGER DEFAULT 0", "ALTER TABLE ms_gallery ADD COLUMN challenge TEXT DEFAULT ''"]) {
    try { await db.prepare(galAlt2).run(); } catch { /* ستون از قبل موجود */ }
  }
  await db
    .prepare(`CREATE TABLE IF NOT EXISTS ms_game_scores (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      school_id INTEGER NOT NULL,
      class_id INTEGER NOT NULL DEFAULT 0,
      student_id INTEGER NOT NULL DEFAULT 0,
      player_name TEXT DEFAULT '',
      player_role TEXT DEFAULT '',
      game TEXT DEFAULT '',
      score INTEGER DEFAULT 0,
      detail TEXT DEFAULT '',
      created_at TEXT
    )`)
    .run();
  await db
    .prepare(`CREATE TABLE IF NOT EXISTS ms_team_quiz (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      school_id INTEGER NOT NULL,
      class_id INTEGER NOT NULL DEFAULT 0,
      status TEXT DEFAULT 'lobby',
      title TEXT DEFAULT '',
      teams TEXT DEFAULT '[]',
      questions TEXT DEFAULT '[]',
      q_index INTEGER DEFAULT -1,
      q_ends_at TEXT,
      created_by TEXT DEFAULT '',
      created_at TEXT,
      updated_at TEXT
    )`)
    .run();
  await db
    .prepare(`CREATE TABLE IF NOT EXISTS ms_team_answers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quiz_id INTEGER NOT NULL,
      school_id INTEGER NOT NULL,
      student_id INTEGER NOT NULL DEFAULT 0,
      student_name TEXT DEFAULT '',
      team TEXT DEFAULT '',
      q_index INTEGER NOT NULL,
      answer INTEGER DEFAULT -1,
      correct INTEGER DEFAULT 0,
      created_at TEXT
    )`)
    .run();
  await db.prepare("CREATE TABLE IF NOT EXISTS ms_questions (id INTEGER PRIMARY KEY AUTOINCREMENT, school_id INTEGER, class_id INTEGER DEFAULT 0, subject TEXT DEFAULT '', chapter TEXT DEFAULT '', qtype TEXT DEFAULT 'mcq', text TEXT DEFAULT '', options TEXT DEFAULT '[]', answer TEXT DEFAULT '', created_by TEXT DEFAULT '', created_at TEXT DEFAULT '')").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS ms_exams (id INTEGER PRIMARY KEY AUTOINCREMENT, school_id INTEGER, class_id INTEGER, title TEXT DEFAULT '', subject TEXT DEFAULT '', question_ids TEXT DEFAULT '[]', duration_min INTEGER DEFAULT 20, start_at TEXT DEFAULT '', end_at TEXT DEFAULT '', status TEXT DEFAULT 'draft', created_by TEXT DEFAULT '', created_at TEXT DEFAULT '', published_at TEXT DEFAULT '')").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS ms_exam_attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, school_id INTEGER, exam_id INTEGER, student_id INTEGER, answers TEXT DEFAULT '{}', manual_scores TEXT DEFAULT '{}', score REAL DEFAULT 0, max_score REAL DEFAULT 0, auto_score REAL DEFAULT 0, started_at TEXT DEFAULT '', submitted_at TEXT DEFAULT '', status TEXT DEFAULT 'in_progress', late INTEGER DEFAULT 0)").run();
  await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS ux_ms_exam_attempt ON ms_exam_attempts (exam_id, student_id)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS ms_books (id INTEGER PRIMARY KEY AUTOINCREMENT, school_id INTEGER, class_id INTEGER DEFAULT 0, user_role TEXT DEFAULT 'student', user_id INTEGER DEFAULT 0, user_name TEXT DEFAULT '', title TEXT DEFAULT '', author TEXT DEFAULT '', pages INTEGER DEFAULT 0, minutes INTEGER DEFAULT 0, summary TEXT DEFAULT '', status TEXT DEFAULT 'pending', points REAL DEFAULT 0, feedback TEXT DEFAULT '', created_at TEXT DEFAULT '')").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS ms_ai_keys (provider TEXT PRIMARY KEY, api_key TEXT DEFAULT '', updated_at TEXT DEFAULT '')").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS ms_read_passages (id INTEGER PRIMARY KEY AUTOINCREMENT, school_id INTEGER, class_id INTEGER DEFAULT 0, title TEXT DEFAULT '', author TEXT DEFAULT '', passage TEXT DEFAULT '', added_by TEXT DEFAULT '', created_at TEXT DEFAULT '')").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS ms_read_quizzes (id INTEGER PRIMARY KEY AUTOINCREMENT, school_id INTEGER, class_id INTEGER DEFAULT 0, passage_id INTEGER, student_id INTEGER, questions TEXT DEFAULT '', answers TEXT DEFAULT '', chosen TEXT DEFAULT '', score REAL DEFAULT 0, total INTEGER DEFAULT 0, created_at TEXT DEFAULT '', finished_at TEXT DEFAULT '')").run();
  await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS ux_ms_read_quiz ON ms_read_quizzes (passage_id, student_id)").run();
  try { await db.prepare("ALTER TABLE ms_read_passages ADD COLUMN translator TEXT DEFAULT ''").run(); } catch (e) {}
  try { await db.prepare("ALTER TABLE ms_read_passages ADD COLUMN questions_def TEXT DEFAULT ''").run(); } catch (e) {}
  await db
    .prepare(`CREATE TABLE IF NOT EXISTS ms_tg_msgmap (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL,
        kind TEXT NOT NULL,
        ref_id INTEGER NOT NULL,
        chat_id TEXT NOT NULL,
        tg_msg_id TEXT NOT NULL,
        created_at TEXT
      )`)
      .run();
    for (const alter of [
      "ALTER TABLE ms_teachers ADD COLUMN tg_id TEXT DEFAULT ''",
      "ALTER TABLE ms_students ADD COLUMN parent_tg_id TEXT DEFAULT ''",
      "ALTER TABLE schools ADD COLUMN admin_tg_id TEXT DEFAULT ''",
      "ALTER TABLE ms_students ADD COLUMN national_id TEXT DEFAULT ''",
      "ALTER TABLE ms_students ADD COLUMN birthday TEXT DEFAULT ''",
      "ALTER TABLE ms_teachers ADD COLUMN national_id TEXT DEFAULT ''",
      "ALTER TABLE ms_teachers ADD COLUMN birthday TEXT DEFAULT ''",
      "ALTER TABLE ms_classes ADD COLUMN join_code TEXT DEFAULT ''",
      "ALTER TABLE ms_submissions ADD COLUMN video_b64 TEXT DEFAULT ''",
      "ALTER TABLE ms_submissions ADD COLUMN tg_from_id TEXT DEFAULT ''",
      "ALTER TABLE ms_submissions ADD COLUMN audio_b64 TEXT DEFAULT ''",
    ]) {
      try {
        await db.prepare(alter).run();
      } catch (e) {
        /* ستون قبلاً وجود دارد */
      }
    }
    await db.prepare("CREATE TABLE IF NOT EXISTS ms_migration_log (key TEXT PRIMARY KEY, at TEXT)").run();
    await db.prepare("CREATE TABLE IF NOT EXISTS ms_events_log (key TEXT PRIMARY KEY, at TEXT)").run();
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS ms_class_chat (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          school_id INTEGER NOT NULL,
          class_id INTEGER NOT NULL,
          student_id INTEGER DEFAULT 0,
          sender_name TEXT DEFAULT '',
          role TEXT DEFAULT 'student',
          text TEXT DEFAULT '',
          created_at TEXT
        )`
      )
      .run();
    await db
      .prepare(`CREATE TABLE IF NOT EXISTS ms_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        school_id INTEGER NOT NULL,
        class_id INTEGER NOT NULL,
        student_id INTEGER NOT NULL,
        from_role TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at TEXT
      )`
    )
    .run();
}

// ---------------------------------------------------------------------------
// ابزارهای عمومی
// ---------------------------------------------------------------------------
export interface MultiSchoolDeps {
  db: D1Database;
  secret: string;
  defaultBotToken: string;
  signToken: (payload: Record<string, any>, secret: string) => Promise<string>;
  verifyToken: (token: string, secret: string) => Promise<any | null>;
  normalizeDigits: (s: string) => string;
  askAI?: (question: string) => Promise<{ text: string; photoUrl?: string } | string>;
  generateQuiz?: (topic: string, count: number) => Promise<any>;
  aiTool?: (tool: string, payload: any) => Promise<any>;
  transcribeAudio?: (audioDataUrl: string) => Promise<string>;
  textToSpeech?: (text: string, lang: string) => Promise<string>;
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

function jsonOut(data: any, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS_HEADERS },
  });
}

function nowIso(): string {
  return new Date().toISOString();
}

function todayStr(): string {
  return new Date().toISOString().split("T")[0];
}

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().split("T")[0];
}

function randDigits(n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) s += Math.floor(Math.random() * 10);
  return s;
}

async function genUniqueCode(db: D1Database, col: "student_code" | "parent_code" | "code", n: number): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const c = randDigits(n);
    const table = col === "code" ? "schools" : "ms_students";
    const row = await db.prepare(`SELECT id FROM ${table} WHERE ${col} = ?`).bind(c).first();
    if (!row) return c;
  }
  return String(Date.now()).slice(-n);
}

async function ensureJoinCode(db: D1Database, cls: any): Promise<string> {
  if (cls && cls.id && !String(cls.join_code || "").trim()) {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    await db.prepare("UPDATE ms_classes SET join_code = ? WHERE id = ?").bind(code, Number(cls.id)).run();
    return code;
  }
  return String(cls?.join_code || "");
}

function classLabel(g: { grade_name?: string; class_name?: string }): string {
  return `${g.grade_name || ""}-${g.class_name || ""}`.replace(/^-|-$/g, "");
}

function parseSubjects(json: string): Record<string, string> {
  try {
    const o = JSON.parse(json || "{}");
    return o && typeof o === "object" ? o : {};
  } catch {
    return {};
  }
}

function tgSpamBlocked(text: string): boolean {
  const t = String(text || "");
  return t.indexOf("امتحان کلاس ششم") >= 0 || (t.indexOf("آبان") >= 0 && (t.indexOf("امتحان") >= 0 || t.indexOf("آزمون") >= 0));
}
async function tgSend(token: string, chatId: string | number, text: string): Promise<boolean> {
  if (tgSpamBlocked(text)) { console.log("TGBLOCK " + String(chatId) + " | " + text.slice(0, 70)); return true; }
  console.log("TGOUT " + String(chatId) + " | " + text.slice(0, 70).replace(/\n/g, " "));
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
    });
    return r.ok;
  } catch {
    return false;
  }
}

// -------------------------------------------------
// 🔥 استریک فعالیت دانش‌آموز (روزهای پیوسته)
export async function msGetStreak(db: D1Database, sid: number): Promise<number> {
  const rows = await db
    .prepare(
      `SELECT DISTINCT d FROM (
         SELECT substr(created_at,1,10) d FROM ms_points WHERE student_id = ?
         UNION SELECT substr(created_at,1,10) FROM ms_submissions WHERE student_id = ?
         UNION SELECT substr(created_at,1,10) FROM ms_missions WHERE student_id = ?
         UNION SELECT substr(created_at,1,10) FROM ms_lab WHERE student_id = ?
       ) ORDER BY d DESC LIMIT 400`
    )
    .bind(sid, sid, sid, sid)
    .all();
  const dates = new Set(((rows.results || []) as any[]).map((r: any) => String(r.d)));
  let streak = 0;
  for (let i = 0; i < 400; i++) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    if (dates.has(d)) streak++;
    else if (i === 0) continue;
    else break;
  }
  return streak;
}

// -------------------------------------------------
// 📨 اعلان‌های تلگرام مدرسه
export async function msBotToken(db: D1Database, deps: any, schoolId: number): Promise<string> {
  try {
    const s: any = await db.prepare("SELECT telegram_bot_token FROM schools WHERE id = ?").bind(schoolId).first();
    return String(s?.telegram_bot_token || deps.defaultBotToken || "");
  } catch {
    return String(deps.defaultBotToken || "");
  }
}

export async function msTgSend(token: string, chatId: string | number, text: string, keyboard?: any, replyTo?: number): Promise<any> {
  if (!token || !chatId) return 0;
  if (tgSpamBlocked(text)) { console.log("TGBLOCK " + String(chatId) + " | " + text.slice(0, 70)); return 0; }
  console.log("TGOUT " + String(chatId) + " | " + text.slice(0, 70).replace(/\n/g, " "));
  try {
    const payload: any = { chat_id: chatId, text };
    if (keyboard) payload.reply_markup = { inline_keyboard: keyboard };
    if (replyTo) payload.reply_to_message_id = replyTo;
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!r.ok) return 0;
    const j: any = await r.json().catch(() => ({}));
    return Number(j?.result?.message_id || 1);
  } catch {
    return 0;
  }
}

export async function msTgAnswerCallback(token: string, callbackId: string, text: string): Promise<void> {
  try {
    await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ callback_query_id: callbackId, text }),
    });
  } catch {
    /* بی‌صدا */
  }
}

export async function msTgSendPhoto(token: string, chatId: string | number, photoB64: string, caption: string, keyboard?: any): Promise<number> {
  if (!token || !chatId || !photoB64) return 0;
  try {
    const m = /^data:([^;]+);base64,(.*)$/s.exec(String(photoB64));
    if (!m) return 0;
    const bin = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
    const fd = new FormData();
    fd.append("chat_id", String(chatId));
    fd.append("caption", String(caption || "").slice(0, 1024));
    if (keyboard) fd.append("reply_markup", JSON.stringify({ inline_keyboard: keyboard }));
    fd.append("photo", new Blob([bin], { type: m[1] || "image/jpeg" }), "photo.jpg");
    const r = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, { method: "POST", body: fd });
    if (!r.ok) return 0;
    const j: any = await r.json().catch(() => ({}));
    return Number(j?.result?.message_id || 1);
  } catch {
    return 0;
  }
}

function msGalJalali(iso: string): string {
  try {
    const p = String(iso || "").split("T")[0].split("-");
    const j: any = (jalaali as any).toJalaali(parseInt(p[0]), parseInt(p[1]), parseInt(p[2]));
    return String(j.jy) + "/" + String(j.jm).padStart(2, "0") + "/" + String(j.jd).padStart(2, "0");
  } catch {
    return String(iso || "").split("T")[0];
  }
}

function msGalCaption(row: any): string {
  const roleIco: any = { student: "🎓", parent: "👪", teacher: "👨‍🏫", admin: "🏫" };
  let names: string[] = [];
  try {
    names = ((JSON.parse(String(row.tags || "[]")) || []) as any[]).map((t: any) => String(t.name || "")).filter(Boolean);
  } catch {}
  const lines: string[] = [];
  if (row.title) lines.push("📸 " + String(row.title));
  if (row.description) lines.push(String(row.description).slice(0, 300));
  if (names.length) lines.push("🏷 " + names.slice(0, 10).join("، "));
  lines.push("📅 " + msGalJalali(String(row.created_at || "")) + " • " + (roleIco[String(row.uploaded_role || "")] || "👤") + " " + String(row.uploaded_by || ""));
  return lines.join("\n");
}

async function msGalResolve(db: D1Database, tgId: string): Promise<{ schoolId: number; role: string; name: string } | null> {
  const f = String(tgId || "");
  if (!f) return null;
  let r: any = await db.prepare("SELECT school_id, name FROM ms_students WHERE tg_id = ? ORDER BY id DESC LIMIT 1").bind(f).first();
  if (r) return { schoolId: Number(r.school_id), role: "student", name: String(r.name || "") };
  r = await db.prepare("SELECT school_id, name FROM ms_students WHERE parent_tg_id = ? ORDER BY id DESC LIMIT 1").bind(f).first();
  if (r) return { schoolId: Number(r.school_id), role: "parent", name: String(r.name || "") };
  r = await db.prepare("SELECT school_id, name FROM ms_teachers WHERE tg_id = ?").bind(f).first();
  if (r) return { schoolId: Number(r.school_id), role: "teacher", name: String(r.name || "") };
  r = await db.prepare("SELECT id AS school_id, name FROM schools WHERE admin_tg_id = ? AND admin_tg_id != ''").bind(f).first();
  if (r) return { schoolId: Number(r.school_id), role: "admin", name: String(r.name || "") };
  return null;
}

async function msGalSendPhoto(db: D1Database, deps: any, row: any, chatId: any, schoolId: number): Promise<void> {
  try {
    const token = await msBotToken(db, deps, schoolId);
    const prev: any = await db.prepare("SELECT id FROM ms_gallery WHERE school_id = ? AND id < ? ORDER BY id DESC LIMIT 1").bind(schoolId, Number(row.id)).first();
    const next: any = await db.prepare("SELECT id FROM ms_gallery WHERE school_id = ? AND id > ? ORDER BY id ASC LIMIT 1").bind(schoolId, Number(row.id)).first();
    const kb: any[] = [];
    const nav: any[] = [];
    if (prev) nav.push({ text: "⬅️ قبلی", callback_data: "ms:gal:" + Number(prev.id) });
    if (next) nav.push({ text: "➡️ بعدی", callback_data: "ms:gal:" + Number(next.id) });
    if (nav.length) kb.push(nav);
    kb.push([{ text: "🌐 گالری کامل در سایت", url: "https://smartclass.nimaazemkan.workers.dev/school" }]);
    await msTgSendPhoto(token, chatId, String(row.photo_b64 || ""), msGalCaption(row), kb);
  } catch {
    /* بی‌صدا */
  }
}

async function msTgSendMediaB64(token: string, chatId: string | number, method: string, field: string, fname: string, dataB64: string, caption: string, keyboard?: any): Promise<number> {
  if (!token || !chatId || !dataB64) return 0;
  try {
    const m = /^data:([^;]+);base64,(.*)$/s.exec(String(dataB64));
    if (!m) return 0;
    const bin = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
    const fd = new FormData();
    fd.append("chat_id", String(chatId));
    fd.append("caption", String(caption || "").slice(0, 1024));
    if (keyboard) fd.append("reply_markup", JSON.stringify({ inline_keyboard: keyboard }));
    fd.append(field, new Blob([bin], { type: m[1] || "application/octet-stream" }), fname);
    const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", body: fd });
    if (!r.ok) return 0;
    const j: any = await r.json().catch(() => ({}));
    return Number(j?.result?.message_id || 1);
  } catch {
    return 0;
  }
}

export async function msTgDownload(token: string, fileId: string): Promise<Uint8Array | null> {
  try {
    const gr = await fetch(`https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`);
    const gj: any = await gr.json().catch(() => ({}));
    const fp = String(gj?.result?.file_path || "");
    if (!fp) return null;
    const fr = await fetch(`https://api.telegram.org/file/bot${token}/${fp}`);
    if (!fr.ok) return null;
    return new Uint8Array(await fr.arrayBuffer());
  } catch {
    return null;
  }
}

function msGalB64(u8: Uint8Array): string {
  let s = "";
  const CH = 0x8000;
  for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, Array.from(u8.subarray(i, i + CH)) as any);
  return btoa(s);
}

async function botStateGet(db: D1Database, key: string): Promise<any | null> {
  try {
    const r: any = await db.prepare("SELECT value FROM bot_state WHERE key = ?").bind(key).first();
    if (!r) return null;
    let v: any = null;
    try { v = JSON.parse(String(r.value || "")); } catch { v = String(r.value || ""); }
    if (v && typeof v === "object" && v.t && Date.now() - Number(v.t) > 45 * 60 * 1000) {
      await db.prepare("DELETE FROM bot_state WHERE key = ?").bind(key).run();
      return null;
    }
    return v && typeof v === "object" && "v" in v ? v.v : v;
  } catch {
    return null;
  }
}

async function botStateSet(db: D1Database, key: string, val: any): Promise<void> {
  const doInsert = async (): Promise<void> => {
    await db.prepare("INSERT OR REPLACE INTO bot_state (key, value, updated) VALUES (?, ?, ?)").bind(key, JSON.stringify({ t: Date.now(), v: val }), new Date().toISOString()).run();
  };
  try {
    await doInsert();
  } catch {
    try {
      await db.prepare("CREATE TABLE IF NOT EXISTS bot_state (key TEXT PRIMARY KEY, value TEXT, updated TEXT)").run();
      await doInsert();
    } catch {
      /* بی‌صدا */
    }
  }
}

async function botStateClear(db: D1Database, key: string): Promise<void> {
  try {
    await db.prepare("DELETE FROM bot_state WHERE key = ?").bind(key).run();
  } catch {
    /* بی‌صدا */
  }
}

function msGalKb(offset: number, hasNewer: boolean, hasOlder: boolean): any[] {
  const kb: any[] = [];
  const nav: any[] = [];
  if (hasNewer) nav.push({ text: "⬅️ جدیدترها", callback_data: "ms:galg:" + Math.max(0, offset - 4) });
  if (hasOlder) nav.push({ text: "قدیمی‌ترها ➡️", callback_data: "ms:galg:" + (offset + 4) });
  if (nav.length) kb.push(nav);
  kb.push([{ text: "➕ افزودن عکس به گالری", callback_data: "ms:galadd" }]);
  kb.push([{ text: "🌐 گالری کامل در سایت", url: "https://smartclass.nimaazemkan.workers.dev/school" }]);
  return kb;
}

function msGalGroupText(offset: number): string {
  return "📸 گالری خاطرات — گروه " + (Math.floor(offset / 4) + 1) + "\nهر عکس را لمس کنید تا بزرگ شود 💛";
}

async function msGalSendAlbum(db: D1Database, deps: any, schoolId: number, chatId: any, offset: number): Promise<number> {
  try {
    const rows: any[] = ((await db.prepare("SELECT * FROM ms_gallery WHERE school_id = ? ORDER BY id DESC LIMIT 4 OFFSET ?").bind(schoolId, offset).all()).results || []) as any[];
    if (!rows.length) return 0;
    const token = await msBotToken(db, deps, schoolId);
    if (rows.length === 1) {
      await msTgSendPhoto(token, chatId, String(rows[0].photo_b64 || ""), msGalCaption(rows[0]));
      return 1;
    }
    const items: any[] = [];
    const fd = new FormData();
    fd.append("chat_id", String(chatId));
    rows.forEach((r, i) => {
      items.push({ type: "photo", media: "attach://p" + i, caption: msGalCaption(r).slice(0, 1024) });
      const m = /^data:([^;]+);base64,(.*)$/s.exec(String(r.photo_b64 || ""));
      const bin = m ? Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0)) : new Uint8Array(0);
      fd.append("p" + i, new Blob([bin], { type: (m && m[1]) || "image/jpeg" }), "p" + i + ".jpg");
    });
    fd.append("media", JSON.stringify(items));
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMediaGroup`, { method: "POST", body: fd });
    if (!r.ok) {
      for (const row of rows) await msTgSendPhoto(token, chatId, String(row.photo_b64 || ""), msGalCaption(row));
    }
    return rows.length;
  } catch {
    return 0;
  }
}

export async function msTgNotifyTeachers(db: D1Database, deps: any, schoolId: number, text: string, keyboard?: any): Promise<void> {
  try {
    const token = await msBotToken(db, deps, schoolId);
    const rows = await db.prepare("SELECT tg_id FROM ms_teachers WHERE school_id = ?").bind(schoolId).all();
    const seenChats = new Set<string>();
    for (const r of ((rows.results || []) as any[])) {
      const chatT = String(r.tg_id || "");
      if (chatT && !seenChats.has(chatT)) {
        seenChats.add(chatT);
        await msTgSend(token, chatT, text, keyboard);
      }
    }
    if (!(((rows.results || []) as any[]).some((r: any) => r.tg_id))) {
      const s: any = await db.prepare("SELECT admin_tg_id FROM schools WHERE id = ?").bind(schoolId).first();
      if (s?.admin_tg_id) await msTgSend(token, s.admin_tg_id, text, keyboard);
    }
  } catch {
    /* اعلان اختلالی در کار سامانه ایجاد نمی‌کند */
  }
}

export async function msTgNotifyTeachersMapped(db: D1Database, deps: any, schoolId: number, text: string, kind: string, refId: number, keyboard?: any, media?: { kind: "photo" | "video" | "audio"; b64: string } | null): Promise<void> {
  try {
    const token = await msBotToken(db, deps, schoolId);
    const rows = await db.prepare("SELECT tg_id FROM ms_teachers WHERE school_id = ?").bind(schoolId).all();
    const targets = Array.from(new Set(((rows.results || []) as any[]).map((r) => String(r.tg_id || "")).filter(Boolean)));
    if (!targets.length) {
      const sc: any = await db.prepare("SELECT admin_tg_id FROM schools WHERE id = ?").bind(schoolId).first();
      if (sc?.admin_tg_id) targets.push(String(sc.admin_tg_id));
    }
    for (const chatId of targets) {
      let msgId = 0;
      if (media && media.b64 && media.kind === "photo") {
        msgId = await msTgSendPhoto(token, chatId, media.b64, text, keyboard);
      } else if (media && media.b64 && media.kind === "video") {
        msgId = await msTgSendMediaB64(token, chatId, "sendVideo", "video", "video.mp4", media.b64, text, keyboard);
      } else if (media && media.b64 && media.kind === "audio") {
        msgId = await msTgSendMediaB64(token, chatId, "sendVoice", "voice", "voice.ogg", media.b64, text, keyboard);
        if (!msgId) msgId = await msTgSend(token, chatId, text + "\n(🎤 ویس ضمیمه — در اپ مدرسه بشنوید)", keyboard);
      } else {
        msgId = await msTgSend(token, chatId, text, keyboard);
      }
      // ردِ تحویل همیشه ثبت می‌شود (tg_msg_id=0 یعنی ارسال ناموفق) — برای رهگیری و پاسخ معلم
      await db
        .prepare("INSERT INTO ms_tg_msgmap (school_id, kind, ref_id, chat_id, tg_msg_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(schoolId, kind, refId, chatId, String(msgId || 0), nowIso())
        .run();
    }
  } catch (e) {
    try { console.log("MSNOTIFY_ERR " + String((e as any)?.message || e).slice(0, 120)); } catch {}
  }
}

// ===== همگام‌سازی امتیاز سامانه‌ی جدید با نمایش ربات تلگرام (جدول قدیمی students.score) =====
const MS_LEGACY_LEVELS = [0, 10, 25, 50, 100, 200, 400];
async function msResyncLegacy(db: D1Database, studentId: number): Promise<{ name: string; points: number } | null> {
  try {
    const st: any = await db.prepare("SELECT id, name, tg_id, school_id, class_id FROM ms_students WHERE id = ?").bind(studentId).first();
    if (!st) return null;
    let total = Number((((await db.prepare("SELECT COALESCE(SUM(delta),0) AS t FROM ms_points WHERE student_id = ?").bind(studentId).first()) as any) || {}).t || 0);
    let legUserId = "";
    if (String(st.tg_id || "")) {
      const leg: any = await db.prepare("SELECT user_id FROM students WHERE user_id = ?").bind(String(st.tg_id)).first();
      if (leg) legUserId = String(leg.user_id);
    }
    if (!legUserId) {
      const norm = (x: string) => String(x || "").replace(/[\u200c\u200d\u200e\u200f]/g, "").replace(/\s+/g, "").trim();
      const rows = ((await db.prepare("SELECT user_id, name FROM students").all()).results || []) as any[];
      const nm = norm(st.name);
      let hit = rows.find((r: any) => norm(r.name) === nm);
      if (!hit && nm.length >= 4) {
        hit = rows.find((r: any) => {
          const rn = norm(r.name);
          return rn.length >= 4 && (rn.includes(nm) || nm.includes(rn));
        });
      }
      if (hit) legUserId = String(hit.user_id);
    }
    if (!legUserId) return null;
    const leg: any = await db.prepare("SELECT score FROM students WHERE user_id = ?").bind(legUserId).first();
    const legScore = Number(leg?.score || 0);
    if (legScore > total) {
      await db
        .prepare("INSERT INTO ms_points (school_id, class_id, student_id, delta, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(Number(st.school_id), Number(st.class_id), studentId, legScore - total, "انتقال امتیازهای قبلی تلگرام", "همگام‌سازی", new Date().toISOString())
        .run();
      total = legScore;
    }
    await db.prepare("UPDATE students SET score = ? WHERE user_id = ?").bind(total, legUserId).run();
    let lvl = 1;
    for (let k = 0; k < MS_LEGACY_LEVELS.length; k++) if (total >= MS_LEGACY_LEVELS[k]) lvl = k + 1;
    await db.prepare("UPDATE students SET level = ? WHERE user_id = ?").bind(lvl, legUserId).run();
    return { name: st.name, points: total };
  } catch { return null; }
}

async function msSyncLegacyScore(db: D1Database, studentId: number, delta: number): Promise<void> {
  try {
    if (!delta) return;
    const st: any = await db.prepare("SELECT name, tg_id FROM ms_students WHERE id = ?").bind(studentId).first();
    if (!st) return;
    let legUserId = "";
    if (String(st.tg_id || "")) {
      const leg: any = await db.prepare("SELECT user_id FROM students WHERE user_id = ?").bind(String(st.tg_id)).first();
      if (leg) legUserId = String(leg.user_id);
    }
    if (!legUserId) {
      const norm = (x: string) => String(x || "").replace(/[\u200c\u200d\u200e\u200f]/g, "").replace(/\s+/g, "").trim();
      const rows = ((await db.prepare("SELECT user_id, name FROM students").all()).results || []) as any[];
      const nm = norm(st.name);
      let hit = rows.find((r: any) => norm(r.name) === nm);
      if (!hit && nm.length >= 4) {
        hit = rows.find((r: any) => {
          const rn = norm(r.name);
          return rn.length >= 4 && (rn.includes(nm) || nm.includes(rn));
        });
      }
      if (hit) legUserId = String(hit.user_id);
    }
    if (!legUserId) return;
    await db.prepare("UPDATE students SET score = max(0, COALESCE(score,0) + ?) WHERE user_id = ?").bind(delta, legUserId).run();
    const row: any = await db.prepare("SELECT score FROM students WHERE user_id = ?").bind(legUserId).first();
    const sc = Number(row?.score || 0);
    let lvl = 1;
    for (let i = 0; i < MS_LEGACY_LEVELS.length; i++) if (sc >= MS_LEGACY_LEVELS[i]) lvl = i + 1;
    await db.prepare("UPDATE students SET level = ? WHERE user_id = ?").bind(lvl, legUserId).run();
  } catch {
    /* جدول قدیمی ممکن است وجود نداشته باشد */
  }
}

// آینه‌ی تکلیف در جدول قدیمی homework — تا اپ قدیمی/سایت/ربات هم همان لحظه ببینند (همه‌ی سطح‌ها یکدست)
let msHwMirrorColReady = false;
async function msMirrorLegacyHw(db: D1Database, o: { userId: number | string; name: string; type: string; contentText: string; tgFileId: string; mediaKind: string; msSubId: number }): Promise<void> {
  try {
    if (!msHwMirrorColReady) {
      try { await db.prepare("ALTER TABLE homework ADD COLUMN ms_sub_id INTEGER DEFAULT 0").run(); } catch {}
      msHwMirrorColReady = true;
    }
    const r: any = await db
      .prepare("INSERT INTO homework (user_id, name, date, type, ms_sub_id) VALUES (?, ?, ?, ?, ?)")
      .bind(Number(o.userId) || 0, String(o.name || "").trim() || "ناشناس", new Date().toISOString(), String(o.type || "تکلیف"), Number(o.msSubId) || 0)
      .run();
    const hwId = Number(r?.meta?.last_row_id || 0);
    if (hwId && (o.tgFileId || o.contentText)) {
      await db
        .prepare("INSERT OR REPLACE INTO submission_media (item_type, item_id, content_text, tg_file_id, media_kind) VALUES ('hw', ?, ?, ?, ?)")
        .bind(hwId, String(o.contentText || "").slice(0, 300), String(o.tgFileId || ""), String(o.mediaKind || "text"))
        .run();
    }
  } catch {
    /* بی‌صدا */
  }
}

export async function msBirthdayGreetings(db: D1Database, deps: any, schoolId: number): Promise<void> {
  try {
    const today = todayStr();
    const md = today.slice(5); // MM-DD
    const rows = ((await db
      .prepare("SELECT * FROM ms_students WHERE school_id = ? AND birthday IS NOT NULL AND birthday != ''")
      .bind(schoolId)
      .all()).results || []) as any[];
    for (const st of rows) {
      const b = String(st.birthday || "");
      if (b.length < 10 || b.slice(5) !== md) continue;
      const key = "bday:" + today + ":" + Number(st.id);
      const done = await db.prepare("SELECT key FROM ms_events_log WHERE key = ?").bind(key).first();
      if (done) continue;
      await db.prepare("INSERT OR REPLACE INTO ms_events_log (key, at) VALUES (?, ?)").bind(key, nowIso()).run();
      const msg = `🎉 ${st.name} عزیز، تولدت مبارک! 🎂\nاز طرف معلمت — امیدوارم سالی پر از موفقیت و شادی داشته باشی 💐`;
      await db
        .prepare("INSERT INTO ms_messages (school_id, class_id, student_id, from_role, text, created_at) VALUES (?, ?, ?, 'teacher', ?, ?)")
        .bind(schoolId, Number(st.class_id), Number(st.id), msg, nowIso())
        .run();
      await msTgNotifyStudent(db, deps, schoolId, Number(st.id), msg);
    }
  } catch {
    /* بی‌صدا */
  }
}

export async function msTgBroadcast(db: D1Database, deps: any, schoolId: number, classId: number | null, text: string): Promise<void> {
  try {
    const token = await msBotToken(db, deps, schoolId);
    const where = classId ? "AND class_id = ?" : "";
    const binds: any[] = classId ? [schoolId, classId] : [schoolId];
    const stRows = await db.prepare(`SELECT tg_id, parent_tg_id FROM ms_students WHERE school_id = ? ${where}`).bind(...binds).all();
    for (const r of ((stRows.results || []) as any[])) {
      if (r.tg_id) await msTgSend(token, r.tg_id, text);
      if (r.parent_tg_id) await msTgSend(token, r.parent_tg_id, text);
    }
    const tRows = await db.prepare("SELECT tg_id FROM ms_teachers WHERE school_id = ?").bind(schoolId).all();
    for (const r of ((tRows.results || []) as any[])) {
      if (r.tg_id) await msTgSend(token, r.tg_id, text);
    }
  } catch {
    /* بی‌صدا */
  }
}

export async function msTgNotifyStudent(db: D1Database, deps: any, schoolId: number, studentId: number, text: string): Promise<void> {
  try {
    const token = await msBotToken(db, deps, schoolId);
    const st: any = await db.prepare("SELECT tg_id, parent_tg_id FROM ms_students WHERE id = ? AND school_id = ?").bind(studentId, schoolId).first();
    if (!st) return;
    if (st.tg_id) await msTgSend(token, st.tg_id, text);
    if (st.parent_tg_id) await msTgSend(token, st.parent_tg_id, text);
  } catch {
    /* بی‌صدا */
  }
}

// -------------------------------------------------
// 🤖 پردازش آپدیت‌های تلگرام (کنترل از تلگرام + اتصال حساب‌ها)
const msTgMediaGroupSeen = new Map<string, number>();

// ==================== 📅 تقویم مناسبت‌های امروز (رایگان و آفلاین) ====================
const MS_JALALI_DAYS: Record<string, { occ?: string[]; ev?: string[] }> = {
  "1/1": { occ: ["🎉 نوروز مبارک — آغاز سال نوی شمسی"], ev: ["جشن نوروز، کهن‌ترین جشن ایرانی، آغاز بهار طبیعت است."] },
  "1/2": { occ: ["🎊 دومین روز عید نوروز"] },
  "1/3": { occ: ["🌦 روز جهانی هواشناسی"] },
  "1/12": { occ: ["🗳 روز جمهوری اسلامی ایران"], ev: ["در ۱۲ فروردین ۱۳۵۸ نظام جمهوری اسلامی به رأی مردم گذاشته شد."] },
  "1/13": { occ: ["🌿 روز طبیعت (سیزده‌بدر)"], ev: ["سیزده‌بدر، روز در دامن طبیعت بودن و آغاز سال با شادی است."] },
  "1/20": { occ: ["⚛️ روز ملی فناوری هسته‌ای"] },
  "1/25": { occ: ["📖 روز بزرگداشت عطار نیشابوری"], ev: ["شیخ فریدالدین عطار، شاعر و عارف بزرگ ایرانی است."] },
  "2/1": { occ: ["🌹 روز بزرگداشت سعدی شیرازی"], ev: ["«بنی‌آدم اعضای یک پیکرند» — گلستان سعدی، میراث جهانی زبان فارسی است."] },
  "2/10": { occ: ["🌊 روز ملی خلیج فارس"], ev: ["خلیج فارس، همیشه‌ی تاریخ، نامی ایرانی دارد."] },
  "2/25": { occ: ["📚 روز بزرگداشت فردوسی"], ev: ["حکیم ابوالقاسم فردوسی، سراینده‌ی شاهنامه و پاسدار زبان پارسی است."] },
  "3/3": { occ: ["🎗 سالروز فتح خرمشهر"], ev: ["«خرمشهر را خدا آزاد کرد» — سوم خرداد ۱۳۶۱."] },
  "3/14": { occ: ["🕯 رحلت امام خمینی"] },
  "3/15": { occ: ["✊ قیام ۱۵ خرداد"] },
  "3/25": { occ: ["💞 روز بهزیستی و تأمین اجتماعی"] },
  "4/7": { occ: ["⚖️ شهادت آیت‌الله بهشتی و ۷۲ یار انقلاب"] },
  "4/14": { occ: ["✒️ روز قلم"], ev: ["قلم، آزادترین بال اندیشه‌ی انسان است."] },
  "4/25": { occ: ["🩺 روز بهزیستی و تأمین اجتماعی"] },
  "5/17": { occ: ["📰 روز خبرنگار"], ev: ["۱۷ مرداد ۱۳۷۷، شهادت محمود صارمی، خبرنگار ایرنا، روز خبرنگار نام گرفت."] },
  "5/28": { occ: ["📜 سالروز کودتای ۲۸ مرداد ۱۳۳۲"] },
  "6/1": { occ: ["🩺 روز پزشک (بزرگداشت ابوعلی سینا)"], ev: ["شیخ‌الرئیس ابوعلی سینا، بزرگ‌ترین پزشک و فیلسوف ایرانی است."] },
  "6/31": { occ: ["🛡 آغاز هفته‌ی دفاع مقدس"], ev: ["۳۱ شهریور ۱۳۵۹، آغاز جنگ تحمیلی هشت‌ساله."] },
  "7/1": { occ: ["🎒 آغاز سال تحصیلی — روز مدرسه!"] },
  "7/8": { occ: ["🌙 روز بزرگداشت مولانا"], ev: ["مولانا جلال‌الدین بلخی، شاعر عشق و اندیشه: «بشنو از نی چون حکایت می‌کند»."] },
  "7/13": { occ: ["👮 روز نیروی انتظامی"] },
  "7/14": { occ: ["🐾 روز دامپزشک"] },
  "7/20": { occ: ["🍷 روز بزرگداشت حافظ"], ev: ["لسان‌الغیب حافظ شیرازی، خواجه‌ی غزل فارسی است."] },
  "8/13": { occ: ["🎓 ۱۳ آبان — روز دانش‌آموز"], ev: ["۱۳ آبان ۱۳۵۷، شهادت دانش‌آموزان در دانشگاه تهران؛ روز مقاومت و ایستادگی نسل جوان."] },
  "8/14": { occ: ["🌏 روز فرهنگ عمومی"] },
  "9/7": { occ: ["⚓️ روز نیروی دریایی"] },
  "9/10": { occ: ["🏛 روز مجلس"], ev: ["۱۰ آذر ۱۳۵۸، شهادت آیت‌الله سید حسن مدرس؛ روز مجلس نام گرفت."] },
  "9/12": { occ: ["♿️ روز جهانی معلولان"] },
  "9/16": { occ: ["🎓 روز دانشجو"], ev: ["۱۶ آذر ۱۳۳۲، اعتراض دانشجویان دانشگاه تهران؛ روز دانشجو است."] },
  "9/25": { occ: ["🔬 روز پژوهش"] },
  "10/13": { occ: ["🕯 سالروز شهادت سردار قاسم سلیمانی"] },
  "11/12": { occ: ["🌅 آغاز دهه‌ی فجر انقلاب اسلامی"] },
  "11/22": { occ: ["🇮🇷 ۲۲ بهمن — پیروزی انقلاب اسلامی"], ev: ["۲۲ بهمن ۱۳۵۷، پیروزی انقلاب اسلامی ایران."] },
  "11/29": { occ: ["🔥 قیام ۲۹ بهمن مردم تبریز"] },
  "12/5": { occ: ["📐 روز مهندس (زادروز خواجه نصیرالدین طوسی)"], ev: ["خواجه نصیرالدین طوسی، دانشمند بزرگ ایرانی و پایه‌گذار رصدخانه است."] },
  "12/15": { occ: ["🌳 روز درختکاری و منابع طبیعی"] },
  "12/22": { occ: ["🛡 روز بزرگداشت شهدا"] },
  "12/25": { occ: ["🌸 زادروز پروین اعتصامی"], ev: ["پروین اعتصامی، شاعر بزرگ معاصر ایرانی است."] },
  "12/29": { occ: ["🛢 روز ملی شدن صنعت نفت"], ev: ["۲۹ اسفند ۱۳۲۹، ملی شدن صنعت نفت ایران."] },
};
const MS_GREG_DAYS: Record<string, string[]> = {
  "1/1": ["🎆 سال نوی میلادی"],
  "3/8": ["👩 روز جهانی زن"],
  "3/22": ["💧 روز جهانی آب"],
  "4/7": ["🏥 روز جهانی بهداشت"],
  "4/22": ["🌍 روز زمین"],
  "5/1": ["👷 روز جهانی کارگر"],
  "6/1": ["🧸 روز جهانی حفاظت از کودکان"],
  "6/5": ["♻️ روز جهانی محیط زیست"],
  "9/8": ["📖 روز جهانی سوادآموزی"],
  "10/1": ["🧓 روز جهانی سالمندان"],
  "10/5": ["🍎 روز جهانی معلم"],
  "11/20": ["👶 روز جهانی کودک"],
  "12/1": ["🎗 روز جهانی مبارزه با ایدز"],
  "12/10": ["🕊 روز جهانی حقوق بشر"],
  "12/25": ["🎄 کریسمس"],
};
const MS_HIJRI_DAYS: Record<string, string[]> = {
  "1/1": ["🌙 آغاز ماه محرم"],
  "2/10": ["🖤 عاشورای حسینی — شهادت امام حسین (ع)"],
  "2/28": ["🕯 رحلت پیامبر اکرم (ص) و شهادت امام حسن مجتبی (ع)"],
  "7/27": ["🕌 مبعث پیامبر اکرم (ص)"],
  "8/15": ["🌟 نیمه‌شعبان — ولادت امام مهدی (عج)"],
  "9/19": ["✨ شب قدر"],
  "9/21": ["🖤 شهادت امام علی (ع)"],
  "9/23": ["✨ شب قدر"],
  "10/1": ["🎉 عید سعید فطر"],
  "12/10": ["🕋 عید سعید قربان"],
  "12/18": ["🎭 عید سعید غدیر خم"],
};
function msHijriFromGreg(gy: number, gm: number, gd: number): { hy: number; hm: number; hd: number } {
  const ip = (f: number): number => (f < 0 ? Math.ceil(f) : Math.floor(f));
  const jd = ip((1461 * (gy + 4800 + ip((gm - 14) / 12))) / 4) + ip((367 * (gm - 2 - 12 * ip((gm - 14) / 12))) / 12) - ip((3 * ip((gy + 4900 + ip((gm - 14) / 12)) / 100)) / 4) + gd - 32075;
  let l = jd - 1948440 + 10632;
  const n = ip((l - 1) / 10631);
  l = l - 10631 * n + 354;
  const j = ip((10985 - l) / 5316) * ip((50 * l) / 17719) + ip(l / 5670) * ip((43 * l) / 15238);
  l = l - ip((30 - j) / 15) * ip((17719 * j) / 50) - ip(j / 16) * ip((15238 * j) / 43) + 29;
  const hm = ip((24 * l) / 709);
  const hd = l - ip((709 * hm) / 24);
  const hy = 30 * n + j - 30;
  return { hy, hm, hd };
}
function msTodayInfo(): any {
  const now = new Date();
  const gy = now.getFullYear(), gm = now.getMonth() + 1, gd = now.getDate();
  let j: any = null;
  try { j = (jalaali as any).toJalaali(gy, gm, gd); } catch {}
  const jKey = j ? String(j.jm) + "/" + String(j.jd) : "";
  const gKey = String(gm) + "/" + String(gd);
  const h = msHijriFromGreg(gy, gm, gd);
  const hKey = String(h.hm) + "/" + String(h.hd);
  const HM_NAMES = ["", "محرم", "صفر", "ربیع‌الاول", "ربیع‌الثانی", "جمادی‌الاول", "جمادی‌الثانی", "رجب", "شعبان", "رمضان", "شوال", "ذی‌القعده", "ذی‌الحجه"];
  const occ: string[] = [];
  const ev: string[] = [];
  const jj = MS_JALALI_DAYS[jKey];
  if (jj) { if (jj.occ) occ.push(...jj.occ); if (jj.ev) ev.push(...jj.ev); }
  if (MS_GREG_DAYS[gKey]) occ.push(...MS_GREG_DAYS[gKey]);
  if (MS_HIJRI_DAYS[hKey]) occ.push(...MS_HIJRI_DAYS[hKey]);
  return {
    dateJ: j ? String(j.jy) + "/" + String(j.jm) + "/" + String(j.jd) : "",
    dateG: String(gy) + "-" + String(gm).padStart(2, "0") + "-" + String(gd).padStart(2, "0"),
    hijri: String(h.hy) + "/" + String(h.hm) + "/" + String(h.hd) + " " + (HM_NAMES[h.hm] || ""),
    weekdayFa: ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"][now.getDay()],
    occasions: occ,
    events: ev,
  };
}
function msTodayText(): string {
  const d = msTodayInfo();
  let t = "📅 امروز " + d.weekdayFa + " — " + d.dateJ + " خورشیدی\n🌍 " + d.dateG + " میلادی\n";
  if (d.occasions && d.occasions.length) t += "\n🎉 مناسبت‌های امروز:\n" + d.occasions.map((x: string) => "• " + x).join("\n");
  if (d.events && d.events.length) t += "\n\n📜 در چنین روزی:\n" + d.events.map((x: string) => "• " + x).join("\n");
  if (!(d.occasions && d.occasions.length) && !(d.events && d.events.length)) t += "\nامروز مناسبت ثبت‌شده‌ای نیست — اما روز خوبی بساز 💛";
  return t;
}

export async function handleMsTgUpdate(update: any, db: D1Database, deps: any): Promise<boolean> {
  try {
    // ===== دکمه‌های تایید/رد (callback) =====
    // ===== جلوگیری از پردازش تکراری (retry تلگرام = تکرار ردیف/اعلان‌ها!) =====
    try {
      const updKey = String(update?.update_id || "") || (update?.message && update.message.message_id ? String(update.message.from?.id || "") + ":" + String(update.message.message_id) : "");
      if (updKey) {
        const seenRow: any = await db.prepare("SELECT update_id FROM ms_tg_seen WHERE update_id = ?").bind(updKey).first();
        if (seenRow) return false;
        await db.prepare("INSERT OR IGNORE INTO ms_tg_seen (update_id, ts) VALUES (?, ?)").bind(updKey, new Date().toISOString()).run();
        const cut = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
        await db.prepare("DELETE FROM ms_tg_seen WHERE ts < ?").bind(cut).run();
      }
    } catch (e) {
      /* بی‌صدا */
    }

    const cb = update?.callback_query;
    // ===== 🎡 گردونه‌ی شانس + 🎉 باز کردن کپسول (callback های بومی) =====
    if (cb && (String(cb.data || "") === "ms:wheel" || String(cb.data || "") === "ms:capopen")) {
      const cbFromX = String(cb.from?.id || "");
      const cbChatX = cb.message?.chat?.id || cbFromX;
      const whoX = await msGalResolve(db, cbFromX);
      const tokenX = whoX ? await msBotToken(db, deps, whoX.schoolId) : String(deps.defaultBotToken || "");
      if (!whoX) {
        await msTgAnswerCallback(tokenX, cb.id, "اول حساب‌تان را با /start وصل کنید");
        return true;
      }
      if (String(cb.data) === "ms:wheel") {
        const keyW = "ms_tgw_" + cbFromX;
        const spun: any = await db.prepare("SELECT COUNT(*) n FROM ms_game_scores WHERE school_id = ? AND game = 'wheel' AND player_name = ? AND created_at >= ?").bind(whoX.schoolId, whoX.name, todayStr()).first();
        const already = await botStateGet(db, keyW);
        if (already || Number((spun && spun.n) || 0) > 0) {
          await msTgAnswerCallback(tokenX, cb.id, "امروز را قبلاً چرخانده‌ای! فردا دوباره بیا 🎡");
          return true;
        }
        const prizesW: Array<[number, string]> = [[5, "⭐ امتیاز +۵"], [10, "🌟 امتیاز +۱۰"], [15, "💫 امتیاز +۱۵"], [20, "🎁 امتیاز +۲۰"], [25, "🍀 امتیاز +۲۵"], [30, "🎀 امتیاز +۳۰"], [50, "🏆 جایزه بزرگ +۵۰"], [8, "🌈 شانس +۸"]];
        const pickW = prizesW[Math.floor(Math.random() * prizesW.length)];
        await db
          .prepare("INSERT INTO ms_game_scores (school_id, class_id, student_id, player_name, player_role, game, score, detail, created_at) VALUES (?, 0, 0, ?, ?, 'wheel', ?, ?, ?)")
          .bind(whoX.schoolId, whoX.name, whoX.role, pickW[0], pickW[1] + " (تلگرام)", nowIso())
          .run();
        await botStateSet(db, keyW, 1);
        await msTgAnswerCallback(tokenX, cb.id, "");
        await msTgSend(tokenX, String(cbChatX), "🎉 تبریک! " + pickW[1] + " — فردا دوباره بیا 🎡");
        return true;
      }
      if (whoX.role !== "teacher" && whoX.role !== "admin" && whoX.role !== "super") {
        await msTgAnswerCallback(tokenX, cb.id, "فقط معلم/مدیر می‌تواند باز کند");
        return true;
      }
      await db.prepare("UPDATE ms_capsules SET opened = 1 WHERE school_id = ? AND opened = 0").bind(whoX.schoolId).run();
      const rowsC = ((await db.prepare("SELECT author_name, text FROM ms_capsules WHERE school_id = ? AND opened = 1 ORDER BY id DESC LIMIT 20").bind(whoX.schoolId).all()).results || []) as any[];
      await msTgAnswerCallback(tokenX, cb.id, "");
      await msTgSend(tokenX, String(cbChatX), "🎉 کپسول‌ها باز شد!\n\n" + (rowsC.length ? rowsC.map((r: any) => "💌 " + String(r.author_name) + ": " + String(r.text).slice(0, 300)).join("\n\n") : "هنوز نامه‌ای نیست 🌱"));
      return true;
    }

    // ===== 📸 گالری خاطرات در تلگرام (نمایش گروهی ۴تایی، آپلود، تگ — فقط با درخواست کاربر) =====
    if (cb && String(cb.data || "").startsWith("ms:gal")) {
      const cdG = String(cb.data || "");
      const cbFromG = String(cb.from?.id || "");
      const cbChatG = cb.message?.chat?.id || cbFromG;
      const whoG2 = await msGalResolve(db, cbFromG);
      const tokenG = whoG2 ? await msBotToken(db, deps, whoG2.schoolId) : String(deps.defaultBotToken || "");
      if (!whoG2) {
        await msTgAnswerCallback(tokenG, cb.id, "اول حساب‌تان را با /start وصل کنید");
        return true;
      }

      if (cdG.startsWith("ms:galx")) {
        await botStateClear(db, "gal_add_" + cbFromG);
        await botStateClear(db, "gal_tag_" + cbFromG);
        await msTgAnswerCallback(tokenG, cb.id, "تمام شد ✅");
        await msTgSend(tokenG, cbChatG, "✅ تمام شد — عکس‌هایتان در گالری ثبت شد 💛");
        return true;
      }

      if (cdG.startsWith("ms:galadd")) {
        await botStateClear(db, "gal_tag_" + cbFromG);
        await botStateSet(db, "gal_add_" + cbFromG, "add");
        await msTgAnswerCallback(tokenG, cb.id, "آماده‌ام 📷");
        await msTgSend(tokenG, cbChatG, "📷 عکس‌های خاطرات را بفرستید (کپشن هر عکس = توضیحاتش).\n✨ برای بهترین کیفیت، عکس را به‌صورت «فایل» بفرستید.\nهر وقت تمام شد «انصراف» بنویسید.", [[{ text: "🏁 پایان", callback_data: "ms:galx" }]]);
        return true;
      }

      if (cdG.startsWith("ms:galt:")) {
        const pidG = Number(cdG.split(":")[2] || 0);
        const rowChk: any = await db.prepare("SELECT id FROM ms_gallery WHERE id = ? AND school_id = ?").bind(pidG, whoG2.schoolId).first();
        if (!rowChk) {
          await msTgAnswerCallback(tokenG, cb.id, "عکس یافت نشد");
          return true;
        }
        await botStateClear(db, "gal_add_" + cbFromG);
        await botStateSet(db, "gal_tag_" + cbFromG, { pid: pidG });
        await msTgAnswerCallback(tokenG, cb.id, "نام‌ها را بفرستید");
        await msTgSend(tokenG, cbChatG, "🏷 نام افراد را با ویرگول بفرستید:\nمثال: نرگس، مهنا، امیرمهدی", [[{ text: "انصراف", callback_data: "ms:galx" }]]);
        return true;
      }

      if (cdG.startsWith("ms:galg:")) {
        const offG = Math.max(0, Number(cdG.split(":")[2] || 0));
        const cntG: any = await db.prepare("SELECT COUNT(*) c FROM ms_gallery WHERE school_id = ?").bind(whoG2.schoolId).first();
        const totalG = Number((cntG && cntG.c) || 0);
        if (offG >= totalG) {
          await msTgAnswerCallback(tokenG, cb.id, "به انتهای گالری رسیدید 🌱");
          return true;
        }
        await msTgAnswerCallback(tokenG, cb.id, "");
        await msGalSendAlbum(db, deps, whoG2.schoolId, cbChatG, offG);
        try {
          await fetch(`https://api.telegram.org/bot${tokenG}/editMessageText`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ chat_id: cbChatG, message_id: cb.message?.message_id, text: msGalGroupText(offG), reply_markup: { inline_keyboard: msGalKb(offG, offG > 0, offG + 4 < totalG) } }),
          });
        } catch {}
        return true;
      }
      return true;
    }

    // ===== ⭐ امتیاز سریع معلم از لیست تلگرام (دکمه‌های +۱/−۱) =====
    if (cb && String(cb.data || "").startsWith("ms:pt:")) {
      const parts = String(cb.data).split(":");
      const sid = Number(parts[2] || 0);
      const act = String(parts[3] || "");
      const fromPt = String(cb.from?.id || "");
      let allowed = false;
      try {
        const t0: any = await db.prepare("SELECT id FROM ms_teachers WHERE tg_id = ?").bind(fromPt).first();
        if (t0) allowed = true;
        if (!allowed) {
          const s0: any = await db.prepare("SELECT id FROM schools WHERE admin_tg_id = ? AND admin_tg_id != ''").bind(fromPt).first();
          if (s0) allowed = true;
        }
        if (!allowed && Array.isArray(deps.teacherTgIds) && deps.teacherTgIds.map(String).includes(fromPt)) allowed = true;
      } catch {}
      const stPt: any = await db.prepare("SELECT * FROM ms_students WHERE id = ?").bind(sid).first();
      const tokenPt: string = stPt ? await msBotToken(db, deps, Number(stPt.school_id)) : String(deps.defaultBotToken || "");
      if (!stPt || !allowed) {
        await msTgAnswerCallback(tokenPt, cb.id, stPt ? "⛔ فقط معلم می‌تواند امتیاز دهد" : "دانش‌آموز یافت نشد");
        return true;
      }
      const ptsNow = async (): Promise<number> => {
        const q: any = await db.prepare("SELECT COALESCE(SUM(delta),0) AS pts FROM ms_points WHERE student_id = ?").bind(sid).first();
        return Number((q && q.pts) || 0);
      };
      if (act === "info") {
        await msTgAnswerCallback(tokenPt, cb.id, "⭐ " + stPt.name + ": " + (await ptsNow()) + " امتیاز");
        return true;
      }
      const deltaPt = act === "-1" ? -1 : 1;
      await db
        .prepare("INSERT INTO ms_points (school_id, class_id, student_id, delta, reason, created_by, created_at) VALUES (?, (SELECT class_id FROM ms_students WHERE id = ?), ?, ?, 'امتیاز معلم (تلگرام)', ?, ?)")
        .bind(Number(stPt.school_id), sid, sid, deltaPt, "معلم (تلگرام)", nowIso())
        .run();
      try { await msSyncLegacyScore(db, sid, deltaPt); } catch {}
      const totalPt = await ptsNow();
      await msTgAnswerCallback(tokenPt, cb.id, (deltaPt > 0 ? "✅ +1" : "🔻 1-") + " " + stPt.name + " — مجموع: " + totalPt);
      await msTgNotifyStudent(db, deps, Number(stPt.school_id), sid, deltaPt > 0 ? "⭐ یک امتیاز از معلم گرفتی! 🎉 (مجموع: " + totalPt + ")" : "🔻 یک امتیاز کسر شد. (مجموع: " + totalPt + ")");
      try {
        const chatM = cb.message?.chat?.id;
        const msgM = cb.message?.message_id;
        if (chatM && msgM) {
          const allPt: any = await db.prepare("SELECT st.id, st.name, COALESCE((SELECT SUM(delta) FROM ms_points p WHERE p.student_id = st.id), 0) AS pts FROM ms_students st WHERE st.name != '' AND st.school_id = ? ORDER BY pts DESC, st.name").bind(Number(stPt.school_id)).all();
          const listPt = (allPt.results || []) as any[];
          let textPt = "📋 لیست دانش‌آموزان — با دکمه‌ها امتیاز بدهید:\n\n";
          const rowsPt: any[] = [];
          listPt.forEach((s, i) => {
            textPt += (Number(s.id) === sid ? "◀ " : "") + (i + 1) + ". " + s.name + ": " + Number(s.pts || 0) + " امتیاز\n";
            rowsPt.push([
              { text: "👤 " + s.name, callback_data: "ms:pt:" + s.id + ":info" },
              { text: "➕۱", callback_data: "ms:pt:" + s.id + ":+1" },
              { text: "➖۱", callback_data: "ms:pt:" + s.id + ":-1" },
            ]);
          });
          await fetch(`https://api.telegram.org/bot${tokenPt}/editMessageText`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ chat_id: chatM, message_id: msgM, text: textPt, reply_markup: { inline_keyboard: rowsPt } }),
          });
        }
      } catch {}
      return true;
    }
    if (cb && String(cb.data || "").startsWith("ms:ap:")) {
      const parts = String(cb.data).split(":");
      const schoolId = Number(parts[2] || 0);
      const kind = String(parts[3] || "");
      const id = Number(parts[4] || 0);
      const decision = String(parts[5] || "approve");
      const token = await msBotToken(db, deps, schoolId);
      const fromId = String(cb.from?.id || "");
      const tRow: any = await db.prepare("SELECT id FROM ms_teachers WHERE school_id = ? AND tg_id = ?").bind(schoolId, fromId).first();
      const scRow: any = await db.prepare("SELECT admin_tg_id FROM schools WHERE id = ?").bind(schoolId).first();
      if (!tRow && String(scRow?.admin_tg_id || "") !== fromId) {
        await msTgAnswerCallback(token, cb.id, "⛔ فقط معلم یا مدیر مدرسه می‌تواند تایید کند");
        return true;
      }
      const approve = decision !== "reject";
      const defaultPts = kind === "lab" ? 10 : 5;
      const givePoints = async (sid: number, pts: number, reason: string) => {
        if (pts !== 0) {
          await db
            .prepare("INSERT INTO ms_points (school_id, class_id, student_id, delta, reason, created_by, created_at) VALUES (?, (SELECT class_id FROM ms_students WHERE id = ?), ?, ?, ?, ?, ?)")
            .bind(schoolId, sid, sid, pts, reason, "معلم (تلگرام)", nowIso())
            .run();
          await msSyncLegacyScore(db, sid, pts);
        }
      };
      let done = false;
      let studentId = 0;
      let extraNotify = "";
      if (kind === "mission") {
        const m: any = await db.prepare("SELECT * FROM ms_missions WHERE id = ? AND school_id = ?").bind(id, schoolId).first();
        if (m && m.status !== "approved") {
          await db.prepare("UPDATE ms_missions SET status = ?, points = ?, feedback = ? WHERE id = ?").bind(approve ? "approved" : "rejected", approve ? defaultPts : 0, "تایید از تلگرام", id).run();
          if (approve) await givePoints(Number(m.student_id), defaultPts, "تایید ماموریت روز");
          studentId = Number(m.student_id);
          done = true;
        }
      } else if (kind === "lab") {
        const l: any = await db.prepare("SELECT * FROM ms_lab WHERE id = ? AND school_id = ?").bind(id, schoolId).first();
        if (l && l.status !== "approved") {
          await db.prepare("UPDATE ms_lab SET status = ?, points = ?, feedback = ? WHERE id = ?").bind(approve ? "approved" : "rejected", approve ? defaultPts : 0, "تایید از تلگرام", id).run();
          if (approve) await givePoints(Number(l.student_id), defaultPts, "تایید کارگاه یادگیری");
          studentId = Number(l.student_id);
          done = true;
        }
      } else if (kind === "order") {
        const o: any = await db.prepare("SELECT * FROM ms_shop_orders WHERE id = ? AND school_id = ?").bind(id, schoolId).first();
        if (o && o.status === "pending") {
          if (approve) {
            const item: any = await db.prepare("SELECT * FROM ms_shop_items WHERE id = ?").bind(Number(o.item_id)).first();
            const cost = Number(item?.cost || 0);
            await db.prepare("UPDATE ms_shop_orders SET status = 'approved' WHERE id = ?").bind(id).run();
            await db
              .prepare("INSERT INTO ms_points (school_id, class_id, student_id, delta, reason, created_by, created_at) VALUES (?, (SELECT class_id FROM ms_students WHERE id = ?), ?, ?, ?, ?, ?)")
              .bind(schoolId, Number(o.student_id), Number(o.student_id), -cost, "خرید جایزه: " + (item?.title || ""), "معلم (تلگرام)", nowIso())
              .run();
            await msSyncLegacyScore(db, Number(o.student_id), -cost);
          } else {
            await db.prepare("UPDATE ms_shop_orders SET status = 'rejected' WHERE id = ?").bind(id).run();
          }
          studentId = Number(o.student_id);
          done = true;
        }
      } else if (kind === "hw") {
        const sub: any = await db.prepare("SELECT * FROM ms_submissions WHERE id = ? AND school_id = ?").bind(id, schoolId).first();
        if (sub) {
          // تایید = بدون امتیاز (فقط تایید)؛ ⭐ +3/+5 = امتیاز دلخواه؛ رد = صفر (با منطق تفاوت، بدون دوباره‌شماری)
          const hwScore = decision === "reject" ? 0 : decision === "p1" ? 1 : decision === "p3" ? 3 : decision === "p5" ? 5 : 0;
          const hwFb = decision === "reject" ? "❌ نیاز به ارسال مجدد" : decision === "approve" ? "✅ تایید شد — آفرین!" : "⭐ امتیاز " + hwScore + " — آفرین!";
          const mkReason = "نمره تکلیف #" + id;
          const prevRow: any = await db.prepare("SELECT COALESCE(SUM(delta),0) AS tot FROM ms_points WHERE school_id = ? AND reason = ?").bind(schoolId, mkReason).first();
          const prevAwarded = Number(prevRow?.tot || 0);
          const ptsDelta = hwScore - prevAwarded;
          await db
            .prepare("UPDATE ms_submissions SET score = ?, feedback = ?, reviewed_at = ? WHERE id = ?")
            .bind(hwScore, hwFb, nowIso(), id)
            .run();
          try { await db.prepare("UPDATE homework SET score = ?, feedback = ? WHERE ms_sub_id = ?").bind(hwScore, hwFb, id).run(); } catch {}
          if (ptsDelta !== 0 && Number(sub.student_id) > 0) {
            await givePoints(Number(sub.student_id), ptsDelta, mkReason);
          }
          studentId = Number(sub.student_id);
          done = true;
          extraNotify = decision === "reject"
            ? "❌ تکلیف شما نیاز به ارسال مجدد دارد."
            : decision === "approve"
            ? "✅ تکلیف شما تایید شد! 🎉"
            : "✅ تکلیف شما تایید شد! 🎉\n⭐ امتیاز: " + hwScore + (ptsDelta !== 0 ? "\n📥 " + (ptsDelta > 0 ? "+" : "") + ptsDelta + " به مجموع امتیازاتت اضافه شد" : "");
        }
      }
      await msTgAnswerCallback(token, cb.id, done ? (approve ? "✅ تایید شد" : "❌ رد شد") : "قبلاً بررسی شده بود");
      if (done && studentId) {
        await msTgNotifyStudent(db, deps, schoolId, studentId, extraNotify || (approve ? "✅ درخواست شما در تلگرام تایید شد 🎉" : "❌ درخواست شما رد شد."));
      }
      return true;
    }

    const msg = update?.message;
    if (!msg) return false;
    const text = String(msg.text || "").trim();
    const chatId = String(msg.chat?.id || "");
    // شناسه فرستنده پیام (برای گروه‌ها با chat.id فرق دارد — تکالیف گروهی قبلاً گم می‌شد!)
    const fromId = String(msg.from?.id || msg.chat?.id || "");

    // ===== 📸 گالری خاطرات در تلگرام: آپلود/تگ/نمایش گروهی (پیش از تفکیک تکالیف — هرگز تکلیف نمی‌شود) =====
    if (msg && !update.callback_query) {
      const galPhotoArr: any[] = Array.isArray(msg.photo) ? msg.photo : [];
      const galImgDoc: any = msg.document && String(msg.document.mime_type || "").startsWith("image/") ? msg.document : null;
      const galTextRaw = String((msg as any).text || "").trim();
      const galChat = String(chatId || msg.chat?.id || fromId);

      // --- حالت «افزودن عکس»: عکس/فایل تصویری → ثبت در گالری ---
      {
        const stAdd = await botStateGet(db, "gal_add_" + fromId);
        if (stAdd && (galPhotoArr.length || galImgDoc)) {
          const whoU = await msGalResolve(db, fromId);
          if (!whoU) {
            await msTgSend(String(deps.defaultBotToken || ""), galChat, "اول حساب‌تان را با /start به مدرسه وصل کنید 🌱");
            return true;
          }
          const tokenU = await msBotToken(db, deps, whoU.schoolId);
          try {
            let fullB64 = "", thumbB64 = "";
            if (galImgDoc) {
              const raw = await msTgDownload(tokenU, String(galImgDoc.file_id || ""));
              if (!raw || raw.length > 2200000) {
                await msTgSend(tokenU, galChat, "⚠️ حجم فایل زیاد است (حداکثر ۲ مگابایت) — عکس را معمولی بفرستید");
                return true;
              }
              fullB64 = "data:image/jpeg;base64," + msGalB64(raw);
              const thIdU = galImgDoc.thumb && String(galImgDoc.thumb.file_id || "");
              const thU = thIdU ? await msTgDownload(tokenU, thIdU) : null;
              thumbB64 = thU ? "data:image/jpeg;base64," + msGalB64(thU) : fullB64;
            } else {
              let bigU = galPhotoArr[0], smU = galPhotoArr[0];
              for (const ppU of galPhotoArr) {
                if (Number(ppU.file_size || 0) >= Number(bigU.file_size || 0)) bigU = ppU;
                if (Number(ppU.file_size || 0) <= Number(smU.file_size || 0)) smU = ppU;
              }
              const raw = await msTgDownload(tokenU, String(bigU.file_id || ""));
              if (!raw) {
                await msTgSend(tokenU, galChat, "⚠️ دریافت عکس ناموفق بود؛ دوباره بفرستید");
                return true;
              }
              fullB64 = "data:image/jpeg;base64," + msGalB64(raw);
              const thU = smU !== bigU ? await msTgDownload(tokenU, String(smU.file_id || "")) : null;
              thumbB64 = thU ? "data:image/jpeg;base64," + msGalB64(thU) : fullB64;
            }
            const capU = String((msg as any).caption || "").trim();
            const titleU = capU.split("\n")[0].slice(0, 60);
            const descU = capU.slice(0, 500);
            await db
              .prepare("INSERT INTO ms_gallery (school_id, class_id, title, description, photo_b64, thumb_b64, uploaded_by, uploaded_role, tags, created_at) VALUES (?, 0, ?, ?, ?, ?, ?, ?, '[]', ?)")
              .bind(whoU.schoolId, titleU, descU, fullB64, thumbB64, whoU.name, whoU.role, nowIso())
              .run();
            const lastU: any = await db.prepare("SELECT MAX(id) AS id FROM ms_gallery WHERE school_id = ?").bind(whoU.schoolId).first();
            const newIdU = Number((lastU && lastU.id) || 0);
            await msTgSend(tokenU, galChat, "✅ عکس در گالری خاطرات ثبت شد 💛" + (titleU ? "\n📸 " + titleU : ""), [
              [{ text: "🏷 تگ افراد", callback_data: "ms:galt:" + newIdU }],
              [{ text: "➕ عکس بعدی", callback_data: "ms:galadd" }, { text: "🏁 پایان", callback_data: "ms:galx" }],
            ]);
          } catch (e) {
            await msTgSend(tokenU, galChat, "⚠️ ثبت عکس ناموفق بود؛ دوباره تلاش کنید");
          }
          return true;
        }
        if (stAdd && galTextRaw && !galTextRaw.startsWith("/")) {
          const whoU2 = await msGalResolve(db, fromId);
          const tokenU2 = await msBotToken(db, deps, whoU2 ? whoU2.schoolId : 0);
          if (/انصراف|لغو|پایان/.test(galTextRaw)) {
            await botStateClear(db, "gal_add_" + fromId);
            await msTgSend(tokenU2, galChat, "✅ تمام شد — عکس‌ها در گالری ثبت شدند 💛");
          } else {
            await msTgSend(tokenU2, galChat, "📷 حالا عکس را بفرستید (کپشن = توضیحات) — برای پایان «انصراف» را بنویسید.");
          }
          return true;
        }
      }

      // --- حالت «تگ افراد»: متن = نام‌ها با ویرگول ---
      {
        const stTag = await botStateGet(db, "gal_tag_" + fromId);
        if (stTag && galTextRaw && !galTextRaw.startsWith("/")) {
          const whoT = await msGalResolve(db, fromId);
          const tokenT = await msBotToken(db, deps, whoT ? whoT.schoolId : 0);
          if (!whoT) {
            await botStateClear(db, "gal_tag_" + fromId);
            await msTgSend(String(deps.defaultBotToken || ""), galChat, "اول حساب‌تان را با /start وصل کنید 🌱");
            return true;
          }
          if (/انصراف|لغو/.test(galTextRaw)) {
            await botStateClear(db, "gal_tag_" + fromId);
            await msTgSend(tokenT, galChat, "✅ تگ‌گذاری لغو شد");
            return true;
          }
          const namesT = galTextRaw.split(/[،,؛;\n]+/).map((x: string) => x.trim()).filter((x: string) => x.length > 0 && x.length <= 60).slice(0, 20);
          const pidT = Number((stTag && (stTag as any).pid) || 0);
          const rowT: any = await db.prepare("SELECT id, tags FROM ms_gallery WHERE id = ? AND school_id = ?").bind(pidT, whoT.schoolId).first();
          if (!rowT) {
            await botStateClear(db, "gal_tag_" + fromId);
            await msTgSend(tokenT, galChat, "عکس یافت نشد");
            return true;
          }
          if (!namesT.length) {
            await msTgSend(tokenT, galChat, "لطفاً نام‌ها را با ویرگول بنویسید (مثال: نرگس، مهنا)");
            return true;
          }
          let tgT: any[] = [];
          try { tgT = JSON.parse(String(rowT.tags || "[]")) || []; } catch {}
          for (const nmT of namesT) {
            if (!tgT.some((x: any) => String(x.name) === nmT)) tgT.push({ name: nmT });
          }
          await db.prepare("UPDATE ms_gallery SET tags = ? WHERE id = ?").bind(JSON.stringify(tgT.slice(0, 20)), pidT).run();
          await botStateClear(db, "gal_tag_" + fromId);
          await msTgSend(tokenT, galChat, "✅ تگ‌ها ثبت شد 🏷 " + namesT.join("، ") + "\n(در سایت هم روی عکس دیده می‌شوند)");
          return true;
        }
      }

      // --- ورودی «📸 گالری»: نمایش گروهی ۴تایی ---
      if (galTextRaw && String(galTextRaw).replace(/[^\u0600-\u06FF0-9A-Za-z]+/g, "") === "گالری") {
        const whoG = await msGalResolve(db, fromId);
        if (!whoG) {
          await msTgSend(String(deps.defaultBotToken || ""), galChat, "برای دیدن گالری، اول حساب‌تان را با /start به مدرسه وصل کنید 🌱");
          return true;
        }
        const tokenG = await msBotToken(db, deps, whoG.schoolId);
        const cnt: any = await db.prepare("SELECT COUNT(*) c FROM ms_gallery WHERE school_id = ?").bind(whoG.schoolId).first();
        const total = Number((cnt && cnt.c) || 0);
        if (!total) {
          await msTgSend(tokenG, galChat, "هنوز عکسی در گالری خاطرات نیست 🌱 اولین عکس را همین حالا اضافه کنید:", [[{ text: "➕ افزودن عکس به گالری", callback_data: "ms:galadd" }]]);
          return true;
        }
        await msGalSendAlbum(db, deps, whoG.schoolId, galChat, 0);
        await msTgSend(tokenG, galChat, msGalGroupText(0), msGalKb(0, false, total > 4));
        return true;
      }
    }

    // ===== 🎲 منوهای گروه‌بندی + بازی‌های بومی تلگرام (پیش از تفکیک تکالیف — هرگز تکلیف نمی‌شوند) =====
    if (text && !text.startsWith("/")) {
      const tgStrip = (x: string): string => String(x || "").replace(/[^\u0600-\u06FF0-9A-Za-z]+/g, "");
      const tKey = tgStrip(text);
      const tgTok = String(deps.defaultBotToken || "");

      // --- حالت نامه‌ی کپسول زمان ---
      const capSt = await botStateGet(db, "capw_" + String(fromId));
      if (capSt && capSt.letter !== undefined) {
        const letter = String(text || "").trim().slice(0, 2000);
        if (letter.length < 5) {
          await msTgSend(tgTok, chatId, "نامه‌ی کوتاهی است؛ کمی بیشتر بنویس ✍️ (حداقل ۵ حرف)");
          return true;
        }
        const nowD2 = new Date();
        let yEnd = new Date(nowD2.getFullYear(), 5, 21).toISOString();
        if (String(yEnd) < nowIso()) yEnd = new Date(nowD2.getFullYear() + 1, 5, 21).toISOString();
        await db
          .prepare("INSERT INTO ms_capsules (school_id, class_id, student_id, author_name, text, created_at, open_at, opened) VALUES (?, ?, ?, ?, ?, ?, ?, 0)")
          .bind(Number(capSt.schoolId || 0), Number(capSt.classId || 0), Number(capSt.studentId || 0), String(capSt.name || ""), letter, nowIso(), yEnd)
          .run();
        await botStateClear(db, "capw_" + String(fromId));
        await msTgSend(tgTok, chatId, "🔒 نامه‌ات در کپسول زمان قفل شد!\nدر جشن پایان سال باز می‌شود 💛 (تا " + String(yEnd).split("T")[0] + ")");
        return true;
      }

      // --- حالت بازی حدس کلمه ---
      const wgSt = await botStateGet(db, "wgame_" + String(fromId));
      if (wgSt && wgSt.word) {
        if (tgStrip(text) === "انصراف") {
          await botStateClear(db, "wgame_" + String(fromId));
          await msTgSend(tgTok, chatId, "بازی لغو شد 👌");
          return true;
        }
        const guess = tgStrip(text).slice(0, 5);
        if (guess.length !== 5) {
          await msTgSend(tgTok, chatId, "کلمه باید ۵ حرف باشد ✍️ دوباره بنویس (یا «انصراف»)");
          return true;
        }
        const ansW = String(wgSt.word || "");
        const triesW: string[] = Array.isArray(wgSt.tries) ? wgSt.tries : [];
        const fbArr = [0, 0, 0, 0, 0];
        const usedW = [0, 0, 0, 0, 0];
        for (let i = 0; i < 5; i++) if (guess[i] === ansW[i]) { fbArr[i] = 2; usedW[i] = 1; }
        for (let i = 0; i < 5; i++) {
          if (fbArr[i] === 2) continue;
          for (let j = 0; j < 5; j++) if (!usedW[j] && guess[i] === ansW[j]) { fbArr[i] = 1; usedW[j] = 1; break; }
        }
        const squares = fbArr.map((f) => (f === 2 ? "🟩" : f === 1 ? "🟨" : "⬜")).join("");
        triesW.push(guess);
        const wonW = guess === ansW;
        const doneW = wonW || triesW.length >= 6;
        if (doneW) {
          const scW = wonW ? 60 + (7 - triesW.length) * 10 : 10;
          await db
            .prepare("INSERT INTO ms_game_scores (school_id, class_id, student_id, player_name, player_role, game, score, detail, created_at) VALUES (?, 0, 0, ?, ?, 'word', ?, ?, ?)")
            .bind(Number(wgSt.schoolId || 0), String(wgSt.name || ""), String(wgSt.role || "student"), scW, (wonW ? "برد" : "باخت") + " تلگرام در " + triesW.length + " تلاش", nowIso())
            .run();
          await botStateClear(db, "wgame_" + String(fromId));
          await msTgSend(tgTok, chatId, squares + "\n" + (wonW ? "🎉 آفرین! درست حدس زدی — " + scW + " امتیاز بازی گرفتی" : "کلمه «" + ansW + "» بود 💪 — ۱۰ امتیاز بازی گرفتی"));
          return true;
        }
        await botStateSet(db, "wgame_" + String(fromId), Object.assign({}, wgSt, { tries: triesW }));
        await msTgSend(tgTok, chatId, squares + "\n⏳ " + (6 - triesW.length) + " تلاش مانده — دوباره حدس بزن!");
        return true;
      }

      // --- زیرمنوهای گروه‌بندی ---
      const SUBK: Record<string, string[][]> = {
        "یادگیری": [[["❓ پرسش و پاسخ", "qa"], ["🧠 کارگاه یادگیری", "lab"]], [["🎯 ماموریت روز", "mission"], ["🎮 رقابت و جوایز", "comp"]], [["🤖 کوییز AI", "quizai"], ["📄 کوییز از PDF/متن", "quizpdf"]], [["📚 پل یادگیری", "pelgo"]]],
        "سرگرمی": [[["🎡 گردونه شانس", "wheelgo"], ["🎯 حدس کلمه", "wordgo"]], [["🕰 کپسول زمان", "capgo"], ["🧩 همه‌ی بازی‌ها در اپ", "appfull"]]],
        "خاطرات": [[["📸 گالری", "gallerygo"], ["🗓 تایم‌لاین سال", "timego"]], [["🏆 چالش هفته", "chgo"], ["🖼 اپ کامل", "appfull"]]],
        "وضعیتمن": [[["🌟 امتیاز من", "mypts"], ["🏆 رتبه من", "myrank"]], [["📅 تاریخچه من", "myhist"], ["🏅 نشان‌های من", "mybadges"]], [["🔥 استریک من", "mystreak"], ["📈 نمودار من", "mychart"]], [["🏅 سطح من", "mylevel"], ["🎂 تولد من", "mybday"]], [["📄 کارنامه من", "mycard"], ["🖥 پنل من", "mypanel"]]],
        "مدیریتکلاس": [[["📋 لیست", "list"], ["🏆 رتبه‌بندی", "rankall"]], [["📋 غایبین", "absent"], ["⏰ ددلاین‌ها", "deadlines"]], [["📊 اکسل", "excel"], ["📈 نمودار", "chart"]], [["🎁 برنده", "winner"], ["🔥 استریک‌ها", "streaks"]], [["🎂 تولدها", "bdays"], ["📊 گزارش هفتگی", "weekly"]]],
        "آموزش": [[["❓ پرسش و پاسخ", "qa"], ["👨‍🏫 ابزارهای هوشمند کلاس", "tools"]], [["🎲 کوییز", "quiz"], ["🤖 کوییز AI", "quizai"]], [["📝 کوییز چندتایی", "quizmulti"], ["📄 کوییز از PDF/متن", "quizpdf"]]],
        "کلاسوسرگرمی": [[["📸 گالری", "gallerygo"], ["🕰 کپسول زمان", "capgo"]], [["🎡 گردونه شانس", "wheelgo"], ["🎯 حدس کلمه", "wordgo"]], [["🗓 تایم‌لاین سال", "timego"], ["🏆 چالش هفته", "chgo"]], [["🖥 نمایشگر کلاس در اپ", "appfull"]]],
        "اطلاعیهها": [[["📣 ارسال همگانی", "broadcast"], ["💡 انگیزشی", "motivate"]], [["🎰 قرعه‌کشی", "raffle"], ["♻️ ریست", "reset"]], [["🏫 پنل مدیر", "adminpanel"]]],
        "همهامکانات": [[["📅 امروز چه روزی است؟", "todaygo"], ["🌐 اپ کامل (همه‌ی امکانات)", "appfull"]], [["🎥 کلاس آنلاین", "livego"], ["📖 راهنما", "help"]], [["📚 پل یادگیری", "pelgo"], ["👨‍🏫 منوی معلم", "teachermenu"]]],
      };
      if (SUBK[tKey]) {
        const whoS = await msGalResolve(db, fromId);
        if (!whoS) {
          await msTgSend(tgTok, chatId, "برای استفاده از منو، اول حساب‌تان را با /start به مدرسه وصل کنید 🌱");
          return true;
        }
        const tokenS = await msBotToken(db, deps, whoS.schoolId);
        const rowsS = SUBK[tKey].map((row) => row.map((it) => ({ text: it[0], callback_data: "ms:m:" + it[1] })));
        await msTgSend(tokenS, chatId, "👇 یکی را انتخاب کن:", rowsS);
        return true;
      }

      // --- جریان‌های جدید بومی ---
      const whoN = await msGalResolve(db, fromId);
      if (whoN) {
        const tokenN = await msBotToken(db, deps, whoN.schoolId);
        if (tKey === "کپسولزمان") {
          if (whoN.role === "student") {
            const stu: any = await db.prepare("SELECT id, class_id FROM ms_students WHERE tg_id = ? AND school_id = ? ORDER BY id DESC LIMIT 1").bind(String(fromId), whoN.schoolId).first();
            await botStateSet(db, "capw_" + String(fromId), { schoolId: whoN.schoolId, classId: Number((stu && stu.class_id) || 0), studentId: Number((stu && stu.id) || 0), name: whoN.name, letter: "" });
            await msTgSend(tokenN, chatId, "🕰 کپسول زمان — نامه‌ای به خودت در پایان سال 💛\nهر چه دلت می‌خواهد بنویس؛ قفل می‌شود تا جشن پایان سال 🔒\n✍️ حالا نامه‌ات را بنویس:");
          } else {
            const cR: any = await db.prepare("SELECT COUNT(*) t, SUM(CASE WHEN opened = 0 THEN 1 ELSE 0 END) sealed FROM ms_capsules WHERE school_id = ?").bind(whoN.schoolId).first();
            await msTgSend(tokenN, chatId, "🕰 کپسول‌های زمان: " + Number((cR && cR.t) || 0) + " نامه — " + Number((cR && cR.sealed) || 0) + " تا باز شدن 🔒", [[{ text: "🎉 باز کردن همه (جشن پایان سال)", callback_data: "ms:capopen" }]]);
          }
          return true;
        }
        if (tKey === "گردونهشانس") {
          await msTgSend(tokenN, chatId, "🎡 گردونه‌ی شانس — امروز یک بار بچرخان!", [[{ text: "🎯 بچرخان!", callback_data: "ms:wheel" }]]);
          return true;
        }
        if (tKey === "حدسکلمه") {
          const TW = [["باران", "از آسمان می‌بارد", "🌧"], ["پرواز", "کار پرندگان", "🕊"], ["آسمان", "بالای سر ماست", "☁️"], ["کبوتر", "پرنده‌ی شهر", "🐦"], ["گلدان", "خانه‌ی گل", "🌷"], ["شاداب", "پر از شور زندگی", "😊"], ["نوروز", "جشن اول سال", "🎉"], ["شکوفه", "گل درخت بهار", "🌸"], ["گنجشک", "پرنده‌ی کوچولو", "🐦"], ["قناری", "پرنده‌ی زرد آوازخوان", "🐤"], ["سنجاب", "حیوان بامزه‌ی جنگل", "🐿"], ["زرافه", "گردن دراز آفریقا", "🦒"], ["خرگوش", "گوش‌دراز سبزی‌خوار", "🐰"], ["روباه", "حیوان موذی قصه‌ها", "🦊"], ["دفتر", "همراه هر دانش‌آموز", "📓"], ["ماشین", "وسیله‌ی نقلیه", "🚗"]];
          const wi2 = Math.floor(Date.now() / 86400000) % TW.length;
          await botStateSet(db, "wgame_" + String(fromId), { word: TW[wi2][0], tries: [], schoolId: whoN.schoolId, name: whoN.name, role: whoN.role });
          await msTgSend(tokenN, chatId, "🎯 حدس کلمه‌ی امروز\nراهنمایی: " + TW[wi2][2] + " " + TW[wi2][1] + "\nیک کلمه‌ی ۵ حرفی بنویس ✍️ (۶ تلاش داری — برای لغو: «انصراف»)");
          return true;
        }
        if (tKey === "کارنامهمن") {
          const stu2: any = await db.prepare("SELECT id, class_id, name FROM ms_students WHERE (tg_id = ? OR parent_tg_id = ?) AND school_id = ? ORDER BY id DESC LIMIT 1").bind(String(fromId), String(fromId), whoN.schoolId).first();
          if (!stu2) { await msTgSend(tokenN, chatId, "اول حساب‌تان را با /start وصل کنید 🌱"); return true; }
          const gR = ((await db.prepare("SELECT subject, AVG(score) av FROM ms_grades WHERE school_id = ? AND student_id = ? GROUP BY subject").bind(whoN.schoolId, stu2.id).all()).results || []) as any[];
          const pR: any = await db.prepare("SELECT COALESCE(SUM(delta),0) t FROM ms_points WHERE school_id = ? AND student_id = ?").bind(whoN.schoolId, stu2.id).first();
          const aR: any = await db.prepare("SELECT SUM(CASE WHEN status='present' THEN 1 ELSE 0 END) p, COUNT(*) t FROM ms_attendance WHERE school_id = ? AND student_id = ?").bind(whoN.schoolId, stu2.id).first();
          const rankR: any = await db.prepare("SELECT COUNT(*)+1 r FROM (SELECT student_id, SUM(delta) s FROM ms_points WHERE school_id = ? AND class_id = ? GROUP BY student_id) WHERE s > (SELECT COALESCE(SUM(delta),0) FROM ms_points WHERE school_id = ? AND student_id = ?)").bind(whoN.schoolId, Number(stu2.class_id || 0), whoN.schoolId, stu2.id).first();
          const subjLine = gR.length ? gR.map((g: any) => "📚 " + String(g.subject) + ": " + Number(g.av || 0).toFixed(1)).join("\n") : "هنوز نمره‌ای ثبت نشده";
          await msTgSend(tokenN, chatId, "📄 کارنامه‌ی " + String(stu2.name || "") + "\n⭐ امتیاز رفتاری: " + Number((pR && pR.t) || 0) + "\n🏆 رتبه در کلاس: " + Number((rankR && rankR.r) || "?") + "\n📅 حضور: " + Number((aR && aR.p) || 0) + " از " + Number((aR && aR.t) || 0) + "\n" + subjLine + "\n\n🖨 نسخه‌ی کامل و قابل چاپ (PDF) در اپ:", [[{ text: "🌐 باز کردن اپ", url: "https://smartclass.nimaazemkan.workers.dev/school" }]]);
          return true;
        }
        if (tKey === "تایملاینسال") {
          const gM = ((await db.prepare("SELECT substr(created_at,1,7) m, COUNT(*) c FROM ms_gallery WHERE school_id = ? GROUP BY m ORDER BY m DESC LIMIT 8").bind(whoN.schoolId).all()).results || []) as any[];
          const cM = ((await db.prepare("SELECT substr(created_at,1,7) m, COUNT(*) c FROM ms_certificates WHERE school_id = ? GROUP BY m ORDER BY m DESC LIMIT 8").bind(whoN.schoolId).all()).results || []) as any[];
          const mMap: any = {};
          for (const r of gM) mMap[String(r.m)] = { g: Number(r.c || 0), c: 0 };
          for (const r of cM) { if (!mMap[String(r.m)]) mMap[String(r.m)] = { g: 0, c: 0 }; mMap[String(r.m)].c = Number(r.c || 0); }
          const lines = Object.keys(mMap).sort().reverse().map((k) => "📅 " + k + " — 📸 " + mMap[k].g + " عکس • 🏅 " + mMap[k].c + " گواهی");
          await msTgSend(tokenN, chatId, "🗓 تایم‌لاین سال تحصیلی\n" + (lines.length ? lines.join("\n") : "هنوز خاطره‌ای ثبت نشده 🌱") + "\n\n📸 جزئیات در گالری اپ:", [[{ text: "🌐 گالری در اپ", url: "https://smartclass.nimaazemkan.workers.dev/school" }]]);
          return true;
        }
        if (tKey === "چالشهفته") {
          const cH: any = await db.prepare("SELECT theme, week_start FROM ms_challenges WHERE school_id = ? ORDER BY id DESC LIMIT 1").bind(whoN.schoolId).first();
          const sH: any = await db.prepare("SELECT thumb_b64, title FROM ms_gallery WHERE school_id = ? AND starred = 1 ORDER BY id DESC LIMIT 1").bind(whoN.schoolId).first();
          if (!cH && !sH) { await msTgSend(tokenN, chatId, "هنوز چالشی تعیین نشده 🌱"); return true; }
          if (sH && sH.thumb_b64) {
            await msTgSendPhoto(tokenN, chatId, String(sH.thumb_b64), (cH ? "🏆 چالش این هفته: «" + String(cH.theme) + "»\n" : "") + "⭐ عکس برگزیده‌ی هفته: " + String(sH.title || ""));
          } else {
            await msTgSend(tokenN, chatId, "🏆 چالش این هفته: «" + String(cH ? cH.theme : "") + "»\nعکست را در گالری اپ بگذار 📸", [[{ text: "🌐 گالری در اپ", url: "https://smartclass.nimaazemkan.workers.dev/school" }]]);
          }
          return true;
        }
        if (tKey === "امروز" || tKey === "امروزچهروزیاست" || tKey === "تاریخامروز" || (tKey.indexOf("مناسبت") === 0 && tKey.indexOf("امروز") > 0)) {
          await msTgSend(tokenN, chatId, msTodayText(), [[{ text: "🌐 اپ مدرسه در تلگرام", web_app: { url: "https://smartclass.nimaazemkan.workers.dev/school" } }]]);
          return true;
        }
        if (tKey === "پلیادگیری") {
          await msTgSend(tokenN, chatId, "📚 پل یادگیری — آموزش، تمرین، آزمون و بازی‌های آموزشی پایه‌های اول تا ششم:\nهمه‌اش رایگان و همیشگی است؛ دکمه‌ی زیر را بزن تا سایت داخل تلگرام باز شود:", [[{ text: "🚀 باز کردن پل یادگیری در تلگرام", web_app: { url: "https://smartclass.nimaazemkan.workers.dev/pel/" } }]]);
          return true;
        }
        if (tKey === "اپکامل" || tKey === "کلاسآنلاین") {
          await msTgSend(tokenN, chatId, tKey === "اپکامل"
            ? "🌐 اپ کامل مدرسه — همه‌ی امکانات (بازی‌ها، گالری، کارنامه PDF، نمایشگر کلاس و...) در یک‌جا:"
            : "🎥 کلاس آنلاین — برای ورود به کلاس، دکمه‌ی زیر را بزن:", [[{ text: "🚀 باز کردن اپ مدرسه در تلگرام", web_app: { url: "https://smartclass.nimaazemkan.workers.dev/school" } }]]);
          return true;
        }
      }
    }

    // ===== پاسخ معلم به پیام دانش‌آموز/والدین (دوطرفه) =====
    if (msg.reply_to_message?.message_id && text && !text.startsWith("/")) {
      const map: any = await db
        .prepare("SELECT * FROM ms_tg_msgmap WHERE tg_msg_id = ? AND kind = 'msg' ORDER BY id DESC LIMIT 1")
        .bind(String(msg.reply_to_message.message_id))
        .first();
      if (map) {
        const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ?").bind(Number(map.ref_id)).first();
        if (st) {
          await db
            .prepare("INSERT INTO ms_messages (school_id, class_id, student_id, from_role, text, created_at) VALUES (?, ?, ?, 'teacher', ?, ?)")
            .bind(Number(map.school_id), Number(st.class_id), Number(st.id), text.slice(0, 2000), nowIso())
            .run();
          await msTgNotifyStudent(db, deps, Number(map.school_id), Number(st.id), "💬 پاسخ معلم: " + text.slice(0, 500));
          const token = await msBotToken(db, deps, Number(map.school_id));
          await msTgSend(token, chatId, "✅ پاسخ شما برای " + st.name + " ارسال شد.");
          return true;
        }
      }
      return false;
    }

    // ===== اتصال حساب با /start =====
    if (text.startsWith("/start")) {
      const arg = (text.split(/\s+/)[1] || "").trim();
      if (/^T\w+$/i.test(arg)) {
        const uname = arg.slice(1);
        const t: any = await db.prepare("SELECT * FROM ms_teachers WHERE username = ?").bind(uname).first();
        if (t) {
          await db.prepare("UPDATE ms_teachers SET tg_id = ? WHERE id = ?").bind(fromId, Number(t.id)).run();
          const token = await msBotToken(db, deps, Number(t.school_id));
          await msTgSend(token, chatId, "👨‍🏫 سلام " + t.name + "! حساب تلگرام شما به سامانه مدرسه متصل شد. ✅\nاز این پس رویدادها (تکالیف، پیام‌ها، درخواست‌ها) برایتان ارسال می‌شود و می‌توانید با دکمه‌ها تایید/رد کنید یا مستقیم به پیام‌ها پاسخ دهید.");
          return true;
        }
        return false;
      }
      if (/^\d{6}$/.test(arg)) {
        const st: any = await db.prepare("SELECT * FROM ms_students WHERE student_code = ?").bind(arg).first();
        if (st) {
          await db.prepare("UPDATE ms_students SET tg_id = ? WHERE id = ?").bind(fromId, Number(st.id)).run();
          const token = await msBotToken(db, deps, Number(st.school_id));
          await msTgSend(token, chatId, "🎒 سلام " + st.name + "! حساب شما متصل شد. ✅\nنمرات، تاییدیه‌ها و اطلاعیه‌های مدرسه برایت ارسال می‌شود.");
          if (!String(st.birthday || "").trim()) {
            await botStateSet(db, "bday_" + String(fromId), { studentId: Number(st.id) });
            await msTgSend(token, chatId, "🎂 برای تکمیل ثبت‌نام، تاریخ تولدت را بفرست (مثال: ۱۴۰۵/۰۳/۱۲ به شمسی).");
          }
          return true;
        }
        const par: any = await db.prepare("SELECT * FROM ms_students WHERE parent_code = ?").bind(arg).first();
        if (par) {
          await db.prepare("UPDATE ms_students SET parent_tg_id = ? WHERE id = ?").bind(fromId, Number(par.id)).run();
          const token = await msBotToken(db, deps, Number(par.school_id));
          await msTgSend(token, chatId, "👪 سلام! حساب والدین " + par.name + " متصل شد. ✅\nگزارش‌ها و اطلاعیه‌های مدرسه برایتان ارسال می‌شود.");
          if (!String(par.birthday || "").trim()) {
            await botStateSet(db, "bday_" + String(fromId), { studentId: Number(par.id) });
            await msTgSend(token, chatId, "🎂 برای تکمیل ثبت‌نام " + par.name + "، تاریخ تولدش را بفرست (مثال: ۱۴۰۵/۰۳/۱۲ به شمسی).");
          }
          return true;
        }
        return false;
      }
      return false;
    }
    // ===== 🎂 دریافت تاریخ تولد (تکمیل ثبت‌نام) =====
    {
      const bdaySt = await botStateGet(db, "bday_" + String(fromId));
      if (bdaySt && (bdaySt as any).studentId && text && !text.startsWith("/")) {
        const rawBd = deps.normalizeDigits(text).replace(/[-.]/g, "/").replace(/\s+/g, "");
        const bdParts = rawBd.split("/").map((x: string) => Number(x));
        const stBdRow: any = await db.prepare("SELECT school_id FROM ms_students WHERE id = ?").bind(Number((bdaySt as any).studentId)).first();
        const tokenBd = await msBotToken(db, deps, Number(stBdRow?.school_id || 0));
        if (bdParts.length === 3 && bdParts[0] >= 1300 && bdParts[0] <= 1450 && bdParts[1] >= 1 && bdParts[1] <= 12 && bdParts[2] >= 1 && bdParts[2] <= 31) {
          let isoBd = "";
          try {
            const gBd: any = (jalaali as any).toGregorian(bdParts[0], bdParts[1], bdParts[2]);
            isoBd = String(gBd.gy) + "-" + String(gBd.gm).padStart(2, "0") + "-" + String(gBd.gd).padStart(2, "0");
          } catch {}
          if (isoBd) {
            await db.prepare("UPDATE ms_students SET birthday = ? WHERE id = ?").bind(isoBd, Number((bdaySt as any).studentId)).run();
            await botStateSet(db, "bday_" + String(fromId), null);
            await msTgSend(tokenBd, chatId, "✅ تاریخ تولد ثبت شد: " + deps.normalizeDigits(text) + " — ممنون! 🎂");
            return true;
          }
        }
        await msTgSend(tokenBd, chatId, "⚠️ تاریخ درست نیست. لطفاً به شمسی و با این قالب بفرست: ۱۴۰۵/۰۳/۱۲");
        return true;
      }
      if (bdaySt) await botStateSet(db, "bday_" + String(fromId), null);
    }
    // ===== تکالیف عکس/ویدیو از تلگرام → ثبت در پنل مدرسه =====
    const imgDoc = msg.document && String(msg.document.mime_type || "").startsWith("image/") ? msg.document : null;
    const isPhotoMsg = (Array.isArray(msg.photo) && msg.photo.length > 0) || Boolean(imgDoc);
    const vidObj = msg.video || (msg.document && String(msg.document.mime_type || "").startsWith("video/") ? msg.document : null);
    const audioObj = (msg as any).voice || (msg as any).audio || null;
    const msStripMenu = (x: string): string => String(x || "").replace(/[^\u0600-\u06FF0-9A-Za-z]+/g, "");
    const msMenuSet = new Set(["پرسش و پاسخ", "رقابت و جوایز", "کارگاه یادگیری", "امتیاز من", "رتبه من", "ارسال تکلیف", "تاریخچه من", "نشانهای من", "استریک من", "نمودار من", "تولد من", "سطح من", "پنل من", "راهنما", "ماموریت روز", "ابزارهای هوشمند کلاس", "لیست", "رتبهبندی", "تکالیف", "غایبین", "ددلاینها", "اکسل", "نمودار", "برنده", "استریکها", "تولدها", "گزارش هفتگی", "کوییز", "کوییزAI", "کوییز چندتایی", "کوییز از PDFمتن", "قرعهکشی", "ارسال همگانی", "انگیزشی", "ریست", "شروع", "کمک", "تکلیف جدید", "کارنامه", "پروفایل", "سطرحم", "دعوت", "گالری", "یادگیری", "سرگرمی", "خاطرات", "وضعیت من", "مدیریت کلاس", "آموزش", "کلاس و سرگرمی", "اطلاعیه‌ها", "همه امکانات", "کپسول زمان", "گردونه شانس", "حدس کلمه", "کارنامه من", "تایم‌لاین سال", "چالش هفته", "اپ کامل", "کلاس آنلاین", "پل یادگیری", "امروز", "امروز چه روزی است",
  "🤖 کوییز AI",
  "📄 کوییز از PDF/متن",
  "🎲 کوییز",
  "📝 کوییز چندتایی",
  "👨‍🏫 ابزارهای هوشمند کلاس",
  "📋 لیست",
  "🏆 رتبه‌بندی",
  "📋 غایبین",
  "⏰ ددلاین‌ها",
  "📊 اکسل",
  "📈 نمودار",
  "🎁 برنده",
  "🔥 استریک‌ها",
  "🎂 تولدها",
  "📊 گزارش هفتگی",
  "📣 ارسال همگانی",
  "💡 انگیزشی",
  "🎰 قرعه‌کشی",
  "♻️ ریست",
  "🏫 پنل مدیر",
  "👨‍🏫 منوی معلم",
].map((x) => msStripMenu(x)));
    const isMenuText = Boolean(text && (text.trim().startsWith("/") || msMenuSet.has(msStripMenu(text)) || msStripMenu(text).length < 2));
    // گفت‌وگوی معمولی (سلام و احوالپرسی) هرگز تکلیف نیست — طبق الزام «casual chat not homework»
    const msCasualSet = new Set(["سلام", "سلام علیک", "سلام علیکم", "علیک سلام", "خوبی", "خوبم", "مرسی", "ممنون", "متشکرم", "خداحافظ", "بای", "شب بخیر", "صبح بخیر", "عصر بخیر", "احوال", "احوالت", "چطوری", "چخبر", "خسته نباشید", "زنده باشی", "موفق باشی", "خیلی خوب", "عالی"].map((x) => msStripMenu(x)));
    const isCasualText = Boolean(text && msCasualSet.has(msStripMenu(text)));
    const chatType = String(msg.chat?.type || "");
    const hwKeyword = /(تکلیف|تمرین|انشا|صفحه|جزوه)/.test(String(text || ""));
    const isTextHw = Boolean(text && !isMenuText && !isCasualText && (chatType === "private" || hwKeyword));
    if (isPhotoMsg || vidObj || audioObj || isTextHw) {
      try {
        // ===== اگر فرستنده در گفت‌وگوی معلق است (ثبت تولد، پرسش هوشمند، ثبت‌نام، ارسال مدرک...) این پیام «تکلیف» نیست =====
        {
          const pendId = String(msg.from?.id || msg.chat?.id || "");
          if (pendId) {
            try {
              const pend: any = await db
                .prepare("SELECT key FROM bot_state WHERE key IN (?,?,?,?,?)")
                .bind("wait_bday_" + pendId, "ai_q_" + pendId, "bcast_" + pendId, "reg_step_" + pendId, "reg_name_" + pendId)
                .first();
              if (pend) return false;
            } catch {}
          }
        }
        // ===== شناسایی فرستنده (پیام فورواردی = فرستنده اصلی) =====
        const fwdUser: any = (msg as any).forward_from || ((msg as any).forward_origin && (msg as any).forward_origin.sender_user) || null;
        const isFwd = Boolean(fwdUser || (msg as any).forward_sender_name);
        // برای فوروارد با هویت پنهان، شناسه‌ای از دانش‌آموز نداریم — فقط نام؛ هرگز شناسه‌ی فورواردکننده (معلم) را لینک نکن!
        const senderId = fwdUser ? String(fwdUser.id || "") : (isFwd ? "" : String(msg.from?.id || msg.chat?.id || ""));
        const senderName = String((msg as any).forward_sender_name || "") ||
          (fwdUser ? String(fwdUser.first_name || "") + " " + String(fwdUser.last_name || "") : "") ||
          String(msg.from?.first_name || "") + " " + String(msg.from?.last_name || "");
        // ===== پیام معلم/مدیر هرگز تکلیف نیست (دستورها، اطلاعیه‌ها، تاییدها) =====
        {
          const msNormT = (x: string): string => String(x || "").replace(/[\u200c\u200d\u200e\u200f]/g, "").replace(/\s+/g, "").trim();
          let isTeacherSender = Array.isArray(deps.teacherTgIds) && deps.teacherTgIds.map(String).includes(senderId);
          if (!isTeacherSender && senderId) {
            const t1: any = await db.prepare("SELECT id FROM ms_teachers WHERE tg_id = ?").bind(senderId).first();
            if (t1) isTeacherSender = true;
            if (!isTeacherSender) {
              const scT: any = await db.prepare("SELECT admin_tg_id FROM schools WHERE admin_tg_id != ''").all();
              for (const r of ((scT.results || []) as any[])) if (String(r.admin_tg_id || "") === senderId) isTeacherSender = true;
            }
          }
          if (!isTeacherSender && msNormT(senderName).length >= 4) {
            const nmT = msNormT(senderName);
            const ts: any = await db.prepare("SELECT name FROM ms_teachers").all();
            for (const r of ((ts.results || []) as any[])) {
              const tn = msNormT(r.name);
              if (tn.length >= 4 && (tn === nmT || tn.includes(nmT) || nmT.includes(tn))) isTeacherSender = true;
            }
          }
          if (isTeacherSender) return false;
        }
        // نرمال‌سازی قوی (حذف نیم‌فاصله/فاصله) + تطبیق شامل — مثل همگام‌سازی امتیازها
        const msNorm = (x: string): string => String(x || "").replace(/[\u200c\u200d\u200e\u200f]/g, "").replace(/\s+/g, "").trim();
        const msFindByName = async (nmRaw: string): Promise<any | null> => {
          const all: any[] = ((await db.prepare("SELECT * FROM ms_students").all()).results || []) as any[];
          const nm = msNorm(nmRaw);
          if (nm.length < 4) return null;
          let hit = all.find((r: any) => msNorm(r.name) === nm) || null;
          if (!hit) {
            hit = all.find((r: any) => {
              const rn = msNorm(r.name);
              return rn.length >= 4 && (rn.includes(nm) || nm.includes(rn));
            }) || null;
          }
          return hit;
        };
        let st: any = await db.prepare("SELECT * FROM ms_students WHERE tg_id = ? ORDER BY id DESC LIMIT 1").bind(senderId).first();
        if (!st) {
          const leg: any = await db.prepare("SELECT name FROM students WHERE user_id = ?").bind(senderId).first();
          if (leg && String(leg.name || "").trim()) st = await msFindByName(String(leg.name));
        }
        if (!st) st = await msFindByName(senderName);
        if (st && senderId && !String(st.tg_id || "")) {
          await db.prepare("UPDATE ms_students SET tg_id = ? WHERE id = ?").bind(senderId, Number(st.id)).run();
        }
        {
          const big: any = await db.prepare("SELECT school_id FROM ms_students GROUP BY school_id ORDER BY COUNT(*) DESC LIMIT 1").first();
          const msSchool = Number(st ? st.school_id : big?.school_id || 0);
          const msToken = await msBotToken(db, deps, msSchool);
          const dl = async (fileId: string): Promise<Uint8Array> => {
            const gr = await fetch(`https://api.telegram.org/bot${msToken}/getFile?file_id=${encodeURIComponent(fileId)}`);
            const gj: any = await gr.json().catch(() => ({}));
            const fp = String(gj?.result?.file_path || "");
            if (!gr.ok || !fp) return new Uint8Array(0);
            const fr = await fetch(`https://api.telegram.org/file/bot${msToken}/${fp}`);
            if (!fr.ok) return new Uint8Array(0);
            return new Uint8Array(await fr.arrayBuffer());
          };
          const toB64 = (buf: Uint8Array): string => {
            let bin = "";
            const CH = 8192;
            for (let i0 = 0; i0 < buf.length; i0 += CH) {
              bin += String.fromCharCode.apply(null, Array.from(buf.subarray(i0, i0 + CH)));
            }
            return btoa(bin);
          };
          const mgKey = String((msg as any).media_group_id || "");
          const mgShouldNotify = (): boolean => {
            if (!mgKey) return true;
            if (msTgMediaGroupSeen.has(mgKey)) return false;
            msTgMediaGroupSeen.set(mgKey, Date.now());
            return true;
          };
          const tgNotifyHwReview = async (subId: number, capText: string, mediaKind: "photo" | "video" | "audio" | "text", fileId: string): Promise<boolean> => {
            let sentAny = false;
            const msHwKindLabel = (): string => ({ photo: "📷 عکس", video: "🎥 ویدیو", audio: "🎤 پیام صوتی", text: "📝 متن" } as any)[mediaKind] || "تکلیف";
            try {
              // تاییدیه‌ی دانش‌آموز فقط یک بار برای هر آلبوم؛ ولی برای معلم «هر تکلیف» جداگانه می‌رود
              // تا هیچ عکس/ویسی از چشم معلم جا نماند (الزام: هر تکلیف در تلگرام و اپ دیده شود)
              const firstInAlbum = mgShouldNotify();
              if (firstInAlbum) {
                try {
                  await msTgSend(msToken, chatId, "✅ " + msHwKindLabel() + " شما دریافت شد! 🌟" + (st ? "" : "\n⚠️ حساب شما هنوز با کلاس لینک نشده؛ معلم به‌زودی آن را به نامت وصل می‌کند."));
                } catch {}
              }
              const rowsT = await db.prepare("SELECT tg_id FROM ms_teachers WHERE school_id = ?").bind(msSchool).all();
              let targets = Array.from(new Set(((rowsT.results || []) as any[]).map((r) => String(r.tg_id || "")).filter(Boolean)));
              if (!targets.length) {
                const sc: any = await db.prepare("SELECT admin_tg_id FROM schools WHERE id = ?").bind(msSchool).first();
                if (sc?.admin_tg_id) targets.push(String(sc.admin_tg_id));
              }
              const kb = [[
                { text: "✅ تایید تکلیف", callback_data: `ms:ap:${msSchool}:hw:${subId}:approve` },
                { text: "❌ رد", callback_data: `ms:ap:${msSchool}:hw:${subId}:reject` },
              ], [
                { text: "⭐ امتیاز ۳+", callback_data: `ms:ap:${msSchool}:hw:${subId}:p3` },
                { text: "⭐ امتیاز ۵+", callback_data: `ms:ap:${msSchool}:hw:${subId}:p5` },
              ]];
              for (const chatIdT of targets) {
                try {
                  const method = mediaKind === "video" ? "sendVideo" : mediaKind === "audio" ? "sendVoice" : mediaKind === "text" ? "sendMessage" : "sendPhoto";
                  const nameRef = st ? st.name : String(senderName || "").trim() || "ناشناس";
                  const payload: any = { chat_id: chatIdT, reply_markup: { inline_keyboard: kb } };
                  if (mediaKind === "video") payload.video = fileId;
                  else if (mediaKind === "audio") payload.voice = fileId;
                  else if (mediaKind === "photo") payload.photo = fileId;
                  if (mediaKind === "text") {
                    payload.text = "📝 تکلیف متنی " + nameRef + ":\n" + String(capText || "").slice(0, 700) + "\n— برای تایید/رد دکمه‌ها را بزنید";
                  } else {
                    
                    payload.caption = `${mediaKind === "video" ? "🎥 ویدیو" : mediaKind === "audio" ? "🎤 پیام صوتی" : "📷 عکس"} تکلیف ${nameRef}${capText ? " — " + capText : ""} — برای تایید/رد دکمه‌ها را بزنید`;
                  }
                  const rv = await fetch(`https://api.telegram.org/bot${msToken}/${method}`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(payload),
                  });
                  const jv: any = await rv.json().catch(() => ({}));
                  const msgIdV = Number(jv?.result?.message_id || 0);
                  if (msgIdV) {
                    sentAny = true;
                    await db
                      .prepare("INSERT INTO ms_tg_msgmap (school_id, kind, ref_id, chat_id, tg_msg_id, created_at) VALUES (?, 'hw', ?, ?, ?, ?)")
                      .bind(msSchool, subId, chatIdT, String(msgIdV), nowIso())
                      .run();
                  }
                } catch (e) {
                  /* بی‌صدا */
                }
              }
            } catch (e) {
              /* بی‌صدا */
            }
            // آینه‌ی همیشگی به سامانه‌ی قدیمی: هر تکلیف باید در هر دو سامانه دیده شود
            try {
              await msMirrorLegacyHw(db, { userId: senderId, name: st ? String(st.name || "") : String(senderName || "").trim(), type: msHwKindLabel(), contentText: capText, tgFileId: fileId, mediaKind, msSubId: subId });
            } catch {}
            return true;
          };
          const whoPre = st ? "" : "👤 " + (String(senderName || "").trim() || "کاربر " + (senderId || "ناشناس")) + " (⚠️ شناسایی‌نشده) — ";
          const notifyUnassigned = async (): Promise<void> => {
            if (st) return;
            if (!mgShouldNotify()) return;
            await msTgNotifyTeachers(db, deps, msSchool, "⚠️ تکلیف تلگرامی از «" + (String(senderName || "").trim() || senderId) + "» ثبت شد ولی دانش‌آموز شناسایی نشد. از «صندوق ورودی» در اپ، آن را به دانش‌آموز وصل کنید.");
          };
          if (vidObj) {
            const vfId = String(vidObj.file_id || "");
            const vbuf = await dl(vfId);
            const capV = String(msg.caption || "").trim().slice(0, 300);
            if (vbuf.length > 0 && vbuf.length <= 2200000) {
              const video = "data:video/mp4;base64," + toB64(vbuf);
              const resV: any = await db
                .prepare("INSERT INTO ms_submissions (school_id, assignment_id, student_id, class_id, text, video_b64, late, created_at, tg_from_id) VALUES (?, 0, ?, ?, ?, ?, 0, ?, ?)")
                .bind(msSchool, Number(st ? st.id : 0), Number(st ? st.class_id : 0), whoPre + (capV ? "🎥 " + capV : "🎥 ویدیو (از تلگرام)"), video, nowIso(), senderId)
                .run();
              const subId = Number(resV?.meta?.last_row_id || 0);
              if (subId) {
                const okN = await tgNotifyHwReview(subId, capV, "video", vfId);
                await notifyUnassigned();
                if (okN) return true;
              }
            } else {
              await msTgSend(msToken, chatId, "⚠️ حجم ویدیو زیاد است (حداکثر ۲ مگابایت). لطفاً ویدیوی کوتاه‌تری بفرستید یا از پنل وب ارسال کنید.");
            }
            return true;
          }
          if (isPhotoMsg) {
            const photos: any[] = Array.isArray(msg.photo) && msg.photo.length ? msg.photo : imgDoc ? [imgDoc] : [];
            const good = photos.filter((pp: any) => Number(pp.file_size || 0) <= 900000);
            const pick = good.length ? good[good.length - 1] : photos[photos.length - 1];
            const pbuf = await dl(String(pick.file_id || ""));
            const capP = String(msg.caption || "").trim().slice(0, 300);
            if (pbuf.length > 0 && pbuf.length <= 900000) {
              const photo = "data:image/jpeg;base64," + toB64(pbuf);
              const resP: any = await db
                .prepare("INSERT INTO ms_submissions (school_id, assignment_id, student_id, class_id, text, photo_b64, late, created_at, tg_from_id) VALUES (?, 0, ?, ?, ?, ?, 0, ?, ?)")
                .bind(msSchool, Number(st ? st.id : 0), Number(st ? st.class_id : 0), whoPre + (capP ? "📷 " + capP : "📷 تکلیف عکس (از تلگرام)"), photo, nowIso(), senderId)
                .run();
              const subId = Number(resP?.meta?.last_row_id || 0);
              if (subId) {
                const okN = await tgNotifyHwReview(subId, capP, "photo", String(pick.file_id || ""));
                await notifyUnassigned();
                if (okN) return true;
              }
            } else {
              await msTgSend(msToken, chatId, "⚠️ حجم عکس زیاد است (حداکثر ۹۰۰ کیلوبایت). لطفاً عکس کم‌حجم‌تری بفرستید یا از پنل وب ارسال کنید.");
            }
          }
          // ===== پیام صوتی (ویس) از تلگرام =====
          if (audioObj) {
            const afId = String(audioObj.file_id || "");
            const abuf = await dl(afId);
            const capA = String((msg as any).caption || "").trim().slice(0, 300);
            if (abuf.length > 0 && abuf.length <= 2200000) {
              const audio = "data:audio/ogg;base64," + toB64(abuf);
              const resA: any = await db
                .prepare("INSERT INTO ms_submissions (school_id, assignment_id, student_id, class_id, text, audio_b64, late, created_at, tg_from_id) VALUES (?, 0, ?, ?, ?, ?, 0, ?, ?)")
                .bind(msSchool, Number(st ? st.id : 0), Number(st ? st.class_id : 0), whoPre + "🎤 پیام صوتی (از تلگرام)" + (capA ? " — " + capA : ""), audio, nowIso(), senderId)
                .run();
              const subId = Number(resA?.meta?.last_row_id || 0);
              if (subId) {
                const okN = await tgNotifyHwReview(subId, capA, "audio", afId);
                await notifyUnassigned();
                if (okN) return true;
              }
            } else {
              await msTgSend(msToken, chatId, "⚠️ حجم پیام صوتی زیاد است (حداکثر ۲ مگابایت).");
            }
            return true;
          }
          // ===== تکلیف متنی از تلگرام =====
          if (isTextHw && !isPhotoMsg && !vidObj && !audioObj) {
            const resT: any = await db
              .prepare("INSERT INTO ms_submissions (school_id, assignment_id, student_id, class_id, text, late, created_at, tg_from_id) VALUES (?, 0, ?, ?, ?, 0, ?, ?)")
              .bind(msSchool, Number(st ? st.id : 0), Number(st ? st.class_id : 0), whoPre + "📝 متن تکلیف (از تلگرام): " + text.slice(0, 1500), nowIso(), senderId)
              .run();
            const subId = Number(resT?.meta?.last_row_id || 0);
            if (subId) {
              const okN = await tgNotifyHwReview(subId, text.slice(0, 300), "text", "");
              await notifyUnassigned();
              if (okN) return true;
            }
          }
        }
      } catch (e) {
        /* بی‌صدا */
      }
    }
    return false;
  } catch {
    return false;
  }
}

async function getSchoolRow(db: D1Database, schoolId: number): Promise<any | null> {
  return await db.prepare("SELECT * FROM schools WHERE id = ?").bind(schoolId).first();
}

// ---------------------------------------------------------------------------
// دسترسی به اتاق کلاس زنده برای کاربران چندمدرسه‌ای (فراخوانی از live-class.ts)
// ---------------------------------------------------------------------------
export async function msClassAccess(
  db: D1Database,
  schoolId: number,
  classId: number,
  auth: { role: string; teacherId?: number; studentId?: number }
): Promise<{ ok: boolean; name?: string; myUserId?: number }> {
  const cls = await db
    .prepare("SELECT * FROM ms_classes WHERE id = ? AND school_id = ?")
    .bind(classId, schoolId)
    .first();
  if (!cls) return { ok: false };

  if (auth.role === "ms_student") {
    const st = await db
      .prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ? AND class_id = ?")
      .bind(Number(auth.studentId || 0), schoolId, classId)
      .first();
    if (!st) return { ok: false };
    return { ok: true, name: st.name, myUserId: Number(st.id) };
  }

  if (auth.role === "ms_teacher") {
    const t = await db
      .prepare("SELECT * FROM ms_teachers WHERE id = ? AND school_id = ?")
      .bind(Number(auth.teacherId || 0), schoolId)
      .first();
    if (!t) return { ok: false };
    const subs = parseSubjects(t.subjects);
    if (!(String(classId) in subs)) return { ok: false };
    return { ok: true, name: t.name, myUserId: 0 };
  }

  if (auth.role === "ms_admin" || auth.role === "ms_super") {
    return { ok: true, name: auth.role === "ms_super" ? "مدیر ارشد" : "مدیر مدرسه", myUserId: 0 };
  }

  return { ok: false };
}

export async function msRoomRoster(db: D1Database, schoolId: number, classId: number): Promise<Array<{ user_id: number; name: string }>> {
  const rows = await db
    .prepare("SELECT id, name FROM ms_students WHERE school_id = ? AND class_id = ? ORDER BY name")
    .bind(schoolId, classId)
    .all();
  return (rows.results || []).map((r: any) => ({ user_id: Number(r.id), name: String(r.name) }));
}

export async function msMarkPresent(db: D1Database, schoolId: number, classId: number, uid: number, name: string): Promise<void> {
  const date = todayStr();
  const ex = await db
    .prepare("SELECT id FROM ms_attendance WHERE student_id = ? AND date = ?")
    .bind(uid, date)
    .first();
  if (ex) {
    await db
      .prepare("UPDATE ms_attendance SET status = 'present', updated = ? WHERE id = ?")
      .bind(nowIso(), Number(ex.id))
      .run();
  } else {
    await db
      .prepare(
        "INSERT INTO ms_attendance (school_id, class_id, student_id, date, status, updated) VALUES (?, ?, ?, ?, 'present', ?)"
      )
      .bind(schoolId, classId, uid, date, nowIso())
      .run();
  }
}

export async function msNotifyClassStarted(
  db: D1Database,
  schoolId: number,
  classId: number,
  title: string,
  defaultBotToken: string
): Promise<number> {
  const school = await getSchoolRow(db, schoolId);
  const botToken = String(school?.telegram_bot_token || "").trim() || defaultBotToken;
  const cls = await db
    .prepare("SELECT * FROM ms_classes WHERE id = ? AND school_id = ?")
    .bind(classId, schoolId)
    .first();
  const roster = await db
    .prepare("SELECT name, tg_id FROM ms_students WHERE school_id = ? AND class_id = ?")
    .bind(schoolId, classId)
    .all();
  const label = classLabel(cls || {});
  let sent = 0;
  for (const r of (roster.results || []) as any[]) {
    const tg = String(r.tg_id || "").trim();
    if (!tg) continue;
    const ok = await tgSend(
      botToken,
      tg,
      `🔴 کلاس مجازی زنده شروع شد!\n\n🏫 ${school?.name || "مدرسه"} — کلاس ${label}\n📌 موضوع: ${title}\n\nهمین الان وارد اپلیکیشن شوید ➡️ تب «🎥 کلاس آنلاین»`
    );
    if (ok) sent++;
  }
  return sent;
}

// ---------------------------------------------------------------------------
// هندلر اصلی مسیرهای /api/ms/*
// ---------------------------------------------------------------------------
// ==================== 🔊 TTS رایگان (صدای عصبی مایکروسافت — بدون کلید) ====================
// پورت تأییدشده‌ی الگوریتم drm.py کتابخانه edge-tts (خروجی بیت‌به‌بیت یکسان)
import WebSocket from "ws";
import crypto from "crypto";

const EDGE_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_GEC_VERSION = "2-143.0.3650.75";
const U32M = 0xFFFFFFFF >>> 0;
const _SHA256_INITIAL: number[] = [1779033703,3144134277,1013904242,2773480762,1359893119,2600822924,528734635,1541459225];
const _SHA256_STATE: number[] = [4255104674,2435071207,3192492180,3442351626,1811967817,79508907,4272990180,66059218];
const _SHA256_SCHEDULE: number[] = [3945054110,358115615,2696978146,217723578,2787307148,3520959633,3235718560,4192668342,4039316851,1884868174,1904797190,15051571,3529027680,1920361828];
const _SHA256_ROUND_CONSTANTS: number[] = [1116352408,1899447441,3049323471,3921009573,961987163,1508970993,2453635748,2870763221,3624381080,310598401,607225278,1426881987,1925078388,2162078206,2614888103,3248222580,3835390401,4022224774,264347078,604807628,770255983,1249150122,1555081692,1996064986,2554220882,2821834349,2952996808,3210313671,3336571891,3584528711,113926993,338241895,666307205,773529912,1294757372,1396182291,1695183700,1986661051,2177026350,2456956037,2730485921,2820302411,3259730800,3345764771,3516065817,3600352804,4094571909,275423344,430227734,506948616,659060556,883997877,958139571,1322822218,1537002063,1747873779,1955562222,2024104815,2227730452,2361852424,2428436474,2756734187,3204031479,3329325298];
const _SHA256_ADJUSTMENT = 3386640039;
const _SHA256_SIGMA0_ADJUSTMENT = 94112640;
const _SHA256_SIGMA1_ADJUSTMENT = 758464;
const _CS64_COEFF_A: number[] = [3895366065,1155409094,1005282748,3365689651,2367603217,827258325,3911487921,4037392853,101076211,3665427040,3201434976,2314848760,905590982,3410617286];
const _CS64_COEFF_B: number[] = [3005677776,2296378653,693190712,3005795295,3557143765,652566332,1618477510,2192753147,4199654362,545047652,1010595059,3536931681,3137643201,3311559015];
const _CS64_FACTOR = 2190031155;
const _CS64_ADJUSTMENT0 = 4076407578;
const _CS64_ADJUSTMENT1 = 186253312;

const _rol16 = (v: number) => (((v << 16) | (v >>> 16)) >>> 0);
const _sg0 = (x: number) => (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) >>> 0;
const _sg1 = (x: number) => (((x >>> 17) | (x << 15)) ^ ((x >>> 19) | (x << 13)) ^ (x >>> 10)) >>> 0;

function _edgeWords(buf: Buffer): number[] {
  const pad = ((-buf.length % 4) + 4) % 4;
  const padded = Buffer.concat([buf, Buffer.alloc(pad)]);
  const words: number[] = [];
  for (let i = 0; i < padded.length; i += 4) words.push(padded.readUInt32LE(i));
  if (words.length % 2) words.push(0);
  return words;
}
function _edgeRounds(state: number[], words: number[], firstRound = 0): number[] {
  let [a, b, c, d, e, f, g, h] = state;
  const K = _SHA256_ROUND_CONSTANTS.slice();
  if (firstRound === 14) K[14] = _SHA256_ADJUSTMENT >>> 0;
  const rotr = (x: number, n: number) => ((x >>> n) | (x << (32 - n))) >>> 0;
  for (let i = firstRound; i < 64; i++) {
    const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((g ^ (e & (f ^ g))) >>> 0) + K[i] + words[i]) >>> 0;
    const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + (((a & b) | (c & (a | b))) >>> 0)) >>> 0;
    h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
  }
  return [a, b, c, d, e, f, g, h];
}
function _edgeExpand(words: number[], firstWord = 16) {
  for (let i = firstWord; i < 64; i++) {
    const x = words[i - 2], y = words[i - 15];
    words.push((_sg1(x) + words[i - 7] + _sg0(y) + words[i - 16]) >>> 0);
  }
}
function _edgeShaInit(data: Buffer): number[] {
  const words: number[] = new Array(14).fill(0);
  words.push(((data[0] << 16) | (data[1] << 8) | data[2]) >>> 0);
  words.push(data.readUInt32BE(3));
  for (let index = 16; index < 30; index++) {
    let value = _SHA256_SCHEDULE[index - 16];
    if (index - 2 >= 14) value += index === 16 ? (_sg1(words[index - 2]) ^ _SHA256_SIGMA1_ADJUSTMENT) >>> 0 : _sg1(words[index - 2]);
    if (index - 7 >= 14) value += words[index - 7];
    if (index - 15 >= 14) value += index === 29 ? (_sg0(words[index - 15]) ^ _SHA256_SIGMA0_ADJUSTMENT) >>> 0 : _sg0(words[index - 15]);
    words.push(value >>> 0);
  }
  words.push((_sg1(words[28]) + words[23] + _sg0(words[15]) + words[14] + _SHA256_ADJUSTMENT - _SHA256_ROUND_CONSTANTS[14]) >>> 0);
  _edgeExpand(words, 31);
  const working = _edgeRounds(_SHA256_STATE, words, 14);
  return _SHA256_INITIAL.map((x, i) => (x + working[i]) >>> 0);
}
function _edgeShaDigest(data: Buffer): Buffer {
  const length = 57 + data.length;
  const zeros = (((55 - length) % 64) + 64) % 64;
  const tail = Buffer.alloc(8);
  tail.writeBigUInt64BE(BigInt(length) * 8n);
  const padded = Buffer.concat([data.subarray(7), Buffer.from([0x80]), Buffer.alloc(zeros), tail]);
  let state = _edgeShaInit(data.subarray(0, 7));
  for (let off = 0; off < padded.length; off += 64) {
    const words: number[] = [];
    for (let i = 0; i < 16; i++) words.push(padded.readUInt32BE(off + i * 4));
    _edgeExpand(words);
    const working = _edgeRounds(state, words);
    state = state.map((x, i) => (x + working[i]) >>> 0);
  }
  const out = Buffer.alloc(32);
  state.forEach((x, i) => out.writeUInt32BE(x >>> 0, i * 4));
  return out;
}
function _edgeCs64(data: Buffer, digest: Buffer): [number, number] {
  const keyA = (digest.readUInt32LE(0) | 1) >>> 0;
  const keyB = (digest.readUInt32LE(4) | 1) >>> 0;
  const factors = [Math.imul(keyA, _CS64_FACTOR) >>> 0, Math.imul(keyB, _CS64_FACTOR) >>> 0];
  const terms: number[] = _CS64_COEFF_A.map((coef, i) => Math.imul(coef, factors[i % 2]) >>> 0);
  const offsets: number[] = _CS64_COEFF_B.slice();
  const w4 = _edgeWords(Buffer.concat([Buffer.from([0]), data]));
  for (let index = 0; index < w4.length; index++) {
    const word = w4[index];
    let term = Math.imul(word, index % 2 === 0 ? keyA : keyB);
    let offset = Math.imul(_rol16(word), index % 2 === 0 ? 0xEF0569FB : 0xC31713DB);
    if (index === 0) {
      term = (term + Math.imul(_CS64_ADJUSTMENT0, factors[0])) >>> 0;
      offset = (offset + _CS64_ADJUSTMENT1) >>> 0;
    }
    terms.push(term >>> 0);
    offsets.push(offset >>> 0);
  }
  let swapAcc = 0, swapLast = 0, state = 0, acc = 0;
  for (let index = 0; index < terms.length; index += 2) {
    const x = terms[index], y = terms[index + 1];
    let t = _rol16((offsets[index] + x) >>> 0);
    let q = Math.imul(t, 0x76F50F34) >>> 0;
    swapAcc = (swapAcc + ((Math.imul(_rol16(q), 0xC3EFEA97) + q) >>> 0)) >>> 0;
    t = _rol16((offsets[index + 1] + y) >>> 0);
    q = Math.imul(t, 0x1881CE3C) >>> 0;
    swapLast = (Math.imul(_rol16(q), 0x35BD1EC9) + q) >>> 0;
    swapAcc = (swapAcc + swapLast) >>> 0;
    state = (Math.imul(state, keyA) + x) >>> 0;
    state = Math.imul(_rol16(state), 0xCF98B111) >>> 0;
    state = Math.imul(_rol16(state), 0x87085B9F) >>> 0;
    state = Math.imul(_rol16(state), 0x12CEB96D) >>> 0;
    state = Math.imul(_rol16(state), 0x257E1D83) >>> 0;
    acc = (acc + state) >>> 0;
    t = (Math.imul(state, keyB) + y) >>> 0;
    t = Math.imul(_rol16(t), 0xA27416F5) >>> 0;
    t = Math.imul(_rol16(t), 0xD38396FF) >>> 0;
    state = Math.imul(_rol16(Math.imul(_rol16(t), 0x7C932B89) >>> 0), 0xBFA49F69) >>> 0;
    acc = (acc + state) >>> 0;
  }
  return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0];
}
function edgeSecMsGec(unixTs: number): string {
  let ticks = unixTs + 11644473600;
  ticks -= ticks % 300;
  ticks = ticks * 1e7;
  const strToHash = Buffer.from(Math.round(ticks).toString() + EDGE_TOKEN, "ascii");
  const digest = _edgeShaDigest(strToHash);
  const [w1, w2] = _edgeCs64(strToHash, digest);
  const cs64 = Buffer.alloc(8);
  cs64.writeUInt32LE(w1 >>> 0, 0);
  cs64.writeUInt32LE(w2 >>> 0, 4);
  return cs64.toString("hex").toUpperCase() + "-" + digest.toString("hex").toUpperCase();
}

// سنتز صدا با صداهای عصبی Edge (فارسی/انگلیسی) — رایگان و بدون کلید
function edgeTtsBuffer(text: string, voice: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const gec = edgeSecMsGec(Date.now() / 1000);
      const connId = crypto.randomUUID().replace(/-/g, "");
      const url =
        "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=" +
        EDGE_TOKEN + "&ConnectionId=" + connId + "&Sec-MS-GEC=" + gec + "&Sec-MS-GEC-Version=" + EDGE_GEC_VERSION;
      const ws = new WebSocket(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
          Pragma: "no-cache",
          "Cache-Control": "no-cache",
          Origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
          Cookie: "muid=" + crypto.randomBytes(16).toString("hex").toUpperCase() + ";",
        },
      });
      const chunks: Buffer[] = [];
      let done = false;
      const finish = (err: Error | null, buf?: Buffer) => {
        if (done) return;
        done = true;
        clearTimeout(tm);
        try { ws.close(); } catch {}
        if (err) reject(err);
        else resolve(buf || Buffer.concat(chunks));
      };
      const tm = setTimeout(() => finish(new Error("tts timeout")), 15000);
      ws.on("open", () => {
        const ts = new Date().toUTCString().replace("GMT", "GMT+0000 (Coordinated Universal Time)");
        ws.send(
          "X-Timestamp:" + ts + "\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n" +
          '{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n'
        );
        const rid = crypto.randomUUID().replace(/-/g, "");
        const esc = String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        const ssml =
          "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><voice name='" +
          voice + "'><prosody pitch='+0Hz' rate='+0%' volume='+0%'>" + esc + "</prosody></voice></speak>";
        ws.send("X-RequestId:" + rid + "\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:" + ts + "Z\r\nPath:ssml\r\n\r\n" + ssml);
      });
      ws.on("message", (data: any, isBinary: any) => {
        if (isBinary) {
          const buf: Buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
          const hl = buf.readUInt16BE(0);
          const head = buf.slice(2, 2 + hl).toString();
          if (head.includes("Path:audio") && !head.includes("audio.metadata")) chunks.push(buf.slice(2 + hl));
        } else {
          const s = String(data);
          if (s.includes("Path:turn.end")) {
            const all = Buffer.concat(chunks);
            if (all.length) finish(null, all);
            else finish(new Error("no audio"));
          }
        }
      });
      ws.on("error", (e: any) => finish(e instanceof Error ? e : new Error("wss error")));
      ws.on("close", () => setTimeout(() => finish(new Error("closed")), 200));
    } catch (e) {
      reject(e instanceof Error ? e : new Error("tts init error"));
    }
  });
}
function edgeTtsClip(text: string, lang: string): Promise<string> {
  const voice = lang === "en" ? "en-US-JennyNeural" : "fa-IR-DilaraNeural";
  return edgeTtsBuffer(text, voice).then((buf) => "data:audio/mpeg;base64," + buf.toString("base64"));
}



export async function handleMultiSchoolRequest(
  request: Request,
  url: URL,
  deps: MultiSchoolDeps
): Promise<Response | null> {
  const path = url.pathname;
  if (!path.startsWith("/api/ms/")) return null;

  if (request.method === "OPTIONS") {
    return new Response(null, { headers: CORS_HEADERS });
  }

  const db = deps.db;
  await ensureSchoolTables(db);

  // ==================== جستجوی مدرسه (عمومی) ====================
  if (path === "/api/ms/schools/find" && request.method === "GET") {
    const code = deps.normalizeDigits(url.searchParams.get("code") || "").trim();
    const q = (url.searchParams.get("q") || "").trim();
    let rows: any[] = [];
    if (code) {
      const r = await db
        .prepare("SELECT code, name, city, active, expires_at FROM schools WHERE code = ?")
        .bind(code)
        .all();
      rows = r.results || [];
    } else if (q.length >= 2) {
      const r = await db
        .prepare("SELECT code, name, city, active, expires_at FROM schools WHERE name LIKE ? ORDER BY name LIMIT 8")
        .bind(`%${q}%`)
        .all();
      rows = r.results || [];
    }
    return jsonOut({
      schools: rows.map((s: any) => ({
        code: s.code,
        name: s.name,
        city: s.city || "",
        usable: Number(s.active) === 1 && (!s.expires_at || s.expires_at >= todayStr()),
      })),
    });
  }

  // ==================== ورود ۵ نقشه (public) ====================
  // ==================== ✍️ ثبت‌نام آسان دانش‌آموز (با کد کلاس) ====================
  if (path === "/api/ms/register/student" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as any;
    const schoolCode = String(body.schoolCode || "").trim();
    const joinCode = deps.normalizeDigits(String(body.joinCode || "")).trim();
    const name = String(body.name || "").trim();
    const nationalId = deps.normalizeDigits(String(body.nationalId || "")).trim();
    const birthday = String(body.birthday || "").trim();
    const pin = deps.normalizeDigits(String(body.pin || "")).trim() || "1234";
    if (name.length < 2) return jsonOut({ error: "نام و نام خانوادگی را وارد کنید." }, 400);
    if (nationalId.length < 6) return jsonOut({ error: "کد ملی را به‌درستی وارد کنید (حداقل ۶ رقم)." }, 400);
    if (pin.length < 4) return jsonOut({ error: "رمز باید حداقل ۴ رقم باشد." }, 400);
    const school: any = await db.prepare("SELECT * FROM schools WHERE code = ?").bind(schoolCode).first();
    if (!school) return jsonOut({ error: "مدرسه با این کد یافت نشد." }, 404);
    if (Number(school.active) !== 1) return jsonOut({ error: "این مدرسه موقتاً معلق است." }, 403);
    const cls: any = await db.prepare("SELECT * FROM ms_classes WHERE school_id = ? AND join_code = ?").bind(Number(school.id), joinCode).first();
    if (!cls) return jsonOut({ error: "کد کلاس نادرست است." }, 404);
    const dup = await db.prepare("SELECT id FROM ms_students WHERE school_id = ? AND (student_code = ? OR national_id = ?)").bind(Number(school.id), nationalId, nationalId).first();
    if (dup) return jsonOut({ error: "شما قبلاً با این کد ملی ثبت‌نام کرده‌اید؛ از ورود استفاده کنید." }, 400);
    const codes = await db.prepare("SELECT student_code, parent_code FROM ms_students WHERE school_id = ?").bind(Number(school.id)).all();
    const used = new Set(((codes.results || []) as any[]).map((r) => String(r.student_code)));
    const randCode = () => {
      let c = "";
      do {
        c = String(Math.floor(100000 + Math.random() * 900000));
      } while (used.has(c));
      used.add(c);
      return c;
    };
    const studentCode = randCode();
    const parentCode = randCode();
    const r = await db
      .prepare("INSERT INTO ms_students (school_id, class_id, name, student_code, parent_code, student_pin, national_id, birthday, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(Number(school.id), Number(cls.id), name, studentCode, parentCode, pin, nationalId, birthday || "", nowIso())
      .run();
    if (birthday) {
      try {
        const pp2 = String(birthday).split("-");
        if (pp2.length === 3) {
          const j2: any = (jalaali as any).toJalaali(parseInt(pp2[0]), parseInt(pp2[1]), parseInt(pp2[2]));
          const jf2 = `${j2.jy}-${String(j2.jm).padStart(2, "0")}-${String(j2.jd).padStart(2, "0")}`;
          const ins2: any = await db.prepare("SELECT tg_id FROM ms_students WHERE school_id = ? AND name = ? ORDER BY id DESC LIMIT 1").bind(Number(school.id), name).first();
          if (ins2 && ins2.tg_id) await db.prepare("UPDATE students SET birthday = ? WHERE user_id = ?").bind(jf2, String(ins2.tg_id)).run();
        }
      } catch {}
    }
    return jsonOut({
      ok: true,
      id: Number(r.meta?.last_row_id || 0),
      studentCode,
      parentCode,
      pin,
      schoolName: school.name,
      classLabel: classLabel(cls),
    });
  }

  if (path === "/api/ms/login" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as any;
    const role = String(body.role || "");

    if (role === "super") {
      if (String(body.password || "") !== SUPER_ADMIN_PASSWORD) {
        return jsonOut({ error: "رمز مدیر ارشد اشتباه است." }, 401);
      }
      const token = await deps.signToken({ role: "ms_super" }, deps.secret);
      return jsonOut({ session: { role: "super", kind: "ms", name: "مدیر ارشد سامانه", token } });
    }

    let school: any = null;
    const code = deps.normalizeDigits(String(body.schoolCode || "")).trim();
    const uName = String(body.username || "").trim();
    const uCode = deps.normalizeDigits(String(body.code || "")).trim();
    if (code) {
      school = await db.prepare("SELECT * FROM schools WHERE code = ?").bind(code).first();
      if (!school) return jsonOut({ error: "مدرسه‌ای با این کد یافت نشد. کد مدرسه را دوباره بررسی کنید." }, 404);
    } else {
      let rows: any[] = [];
      if (role === "admin" && uName) {
        rows = ((await db.prepare("SELECT * FROM schools WHERE admin_user = ?").bind(uName).all()).results || []) as any[];
      } else if (role === "teacher" && uName) {
        rows = ((await db.prepare("SELECT s.* FROM schools s JOIN ms_teachers t ON t.school_id = s.id WHERE t.username = ?").bind(uName).all()).results || []) as any[];
      } else if (role === "student" && uCode) {
        rows = ((await db.prepare("SELECT s.* FROM schools s JOIN ms_students st ON st.school_id = s.id WHERE st.student_code = ? OR st.national_id = ?").bind(uCode, uCode).all()).results || []) as any[];
      } else if (role === "parent" && uCode) {
        rows = ((await db.prepare("SELECT s.* FROM schools s JOIN ms_students st ON st.school_id = s.id WHERE st.parent_code = ?").bind(uCode).all()).results || []) as any[];
      } else {
        return jsonOut({ error: "نام کاربری و رمز را وارد کنید." }, 400);
      }
      if (rows.length === 0) return jsonOut({ error: "نام کاربری یا رمز اشتباه است." }, 401);
      if (rows.length > 1) {
        return jsonOut({
          needsSchoolChoice: true,
          schools: rows.map((sc: any) => ({ code: sc.code, name: sc.name, city: sc.city || "" })),
        });
      }
      school = rows[0];
    }
    if (Number(school.active) !== 1) return jsonOut({ error: "این مدرسه موقتاً توسط مدیر ارشد معلق شده است." }, 403);
    if (school.expires_at && String(school.expires_at) < todayStr()) {
      return jsonOut({ error: "اشتراک این مدرسه منقضی شده است؛ لطفاً با مدیر مدرسه یا پشتیبانی تماس بگیرید." }, 403);
    }
    const schoolId = Number(school.id);
    const schoolName = String(school.name);
    msBirthdayGreetings(db, deps, schoolId).catch(() => {});

    if (role === "admin") {
      const u = String(body.username || "").trim();
      const p = String(body.password || "");
      if (!u || p !== String(school.admin_pass) || u !== String(school.admin_user)) {
        return jsonOut({ error: "نام کاربری یا رمز مدیر مدرسه اشتباه است." }, 401);
      }
      const token = await deps.signToken({ role: "ms_admin", schoolId, name: school.admin_name || "مدیر مدرسه" }, deps.secret);
      return jsonOut({
        session: {
          role: "admin",
          kind: "ms",
          schoolId,
          schoolName,
          schoolCode: school.code,
          name: school.admin_name || "مدیر مدرسه",
          token,
        },
      });
    }

    if (role === "teacher") {
      const u = String(body.username || "").trim();
      const p = String(body.password || "");
      const t = await db
        .prepare("SELECT * FROM ms_teachers WHERE school_id = ? AND username = ?")
        .bind(schoolId, u)
        .first();
      if (!t || String(t.password) !== p) {
        return jsonOut({ error: "نام کاربری یا رمز معلم اشتباه است." }, 401);
      }
      const token = await deps.signToken(
        { role: "ms_teacher", schoolId, teacherId: Number(t.id), name: t.name },
        deps.secret
      );
      return jsonOut({
        session: {
          role: "teacher",
          kind: "ms",
          schoolId,
          schoolName,
          schoolCode: school.code,
          teacherId: Number(t.id),
          name: t.name,
          token,
        },
      });
    }

    if (role === "student") {
      const c = deps.normalizeDigits(String(body.code || "")).trim();
      const pin = deps.normalizeDigits(String(body.pin || "")).trim();
      const st = await db
        .prepare("SELECT * FROM ms_students WHERE school_id = ? AND (student_code = ? OR national_id = ?)")
        .bind(schoolId, c, c)
        .first();
      if (!st || String(st.student_pin) !== pin) {
        return jsonOut({ error: "کد دانش‌آموزی یا رمز عبور اشتباه است." }, 401);
      }
      const token = await deps.signToken(
        { role: "ms_student", schoolId, studentId: Number(st.id), classId: Number(st.class_id), name: st.name },
        deps.secret
      );
      return jsonOut({
        session: {
          role: "student",
          kind: "ms",
          schoolId,
          schoolName,
          schoolCode: school.code,
          studentId: Number(st.id),
          classId: Number(st.class_id),
          name: st.name,
          token,
        },
      });
    }

    if (role === "parent") {
      const c = deps.normalizeDigits(String(body.code || "")).trim();
      const st = await db
        .prepare("SELECT * FROM ms_students WHERE school_id = ? AND parent_code = ?")
        .bind(schoolId, c)
        .first();
      if (!st) return jsonOut({ error: "کد اختصاصی والدین معتبر نیست." }, 401);
      const ppin = deps.normalizeDigits(String(body.pin || "")).trim();
      if (st.parent_pin && String(st.parent_pin) !== ppin) {
        return jsonOut({ error: "رمز والدین اشتباه است." }, 401);
      }
      const token = await deps.signToken(
        { role: "ms_parent", schoolId, studentId: Number(st.id), classId: Number(st.class_id), name: st.name },
        deps.secret
      );
      return jsonOut({
        session: {
          role: "parent",
          kind: "ms",
          schoolId,
          schoolName,
          schoolCode: school.code,
          studentId: Number(st.id),
          classId: Number(st.class_id),
          name: `والدین ${st.name}`,
          childName: st.name,
          token,
        },
      });
    }

    return jsonOut({ error: "نقش ورود نامعتبر است." }, 400);
  }

  // ==================== احراز هویت برای بقیه مسیرها ====================
  const rawToken = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  let tok: any = await deps.verifyToken(rawToken, deps.secret);
  if ((!tok || !String(tok.role || "").startsWith("ms_")) && path.indexOf("/api/ms/admin/") === 0 && String(url.searchParams.get("password") || "") === SUPER_ADMIN_PASSWORD) {
    tok = { role: "ms_super", schoolId: 0 };
  }
  if (!tok || !String(tok.role || "").startsWith("ms_")) {
    return jsonOut({ error: "نشست شما منقضی شده است؛ لطفاً دوباره وارد شوید." }, 401);
  }
  const role: string = tok.role;
  const schoolId: number = Number(tok.schoolId || 0);
  const isSuper = role === "ms_super";
  const isAdmin = role === "ms_admin";
  const isTeacher = role === "ms_teacher";
  const isStudent = role === "ms_student";
  const isParent = role === "ms_parent";

  if (!isSuper && !schoolId) return jsonOut({ error: "مدرسه یافت نشد." }, 404);

  // بررسی معتبر بودن اشتراک مدرسه برای همه نقش‌های مدرسه
  let schoolRow: any = null;
  if (!isSuper) {
    schoolRow = await getSchoolRow(db, schoolId);
    if (!schoolRow) return jsonOut({ error: "مدرسه یافت نشد." }, 404);
    if (Number(schoolRow.active) !== 1) return jsonOut({ error: "این مدرسه موقتاً معلق شده است." }, 403);
    if (schoolRow.expires_at && String(schoolRow.expires_at) < todayStr()) {
      return jsonOut({ error: "اشتراک این مدرسه منقضی شده است." }, 403);
    }
  }

  // ==================== اطلاعات خانه (همه نقش‌ها) ====================
  if (path === "/api/ms/home" && request.method === "GET") {
    try {
      const scBd: any = await db.prepare("SELECT id FROM schools WHERE id = ?").bind(Number(tok.schoolId || 0)).first();
      if (scBd) msBirthdayGreetings(db, deps, Number(tok.schoolId)).catch(() => {});
    } catch (e) { /* بی‌صدا */ }
    if (isSuper) {
      const schools = (await db.prepare("SELECT COUNT(*) c FROM schools").first()) as any;
      const students = (await db.prepare("SELECT COUNT(*) c FROM ms_students").first()) as any;
      const teachers = (await db.prepare("SELECT COUNT(*) c FROM ms_teachers").first()) as any;
      const classes = (await db.prepare("SELECT COUNT(*) c FROM ms_classes").first()) as any;
      const active = (await db.prepare("SELECT COUNT(*) c FROM schools WHERE active = 1").first()) as any;
      const liveRooms = (await getLiveRoomsStats(db)).filter((r: any) => r.active);
      return jsonOut({
        stats: {
          schools: Number(schools?.c || 0),
          activeSchools: Number(active?.c || 0),
          students: Number(students?.c || 0),
          teachers: Number(teachers?.c || 0),
          classes: Number(classes?.c || 0),
          liveRooms: liveRooms.length,
        },
        liveRooms,
      });
    }

    const schoolInfo = {
      id: schoolId,
      code: schoolRow.code,
      name: schoolRow.name,
      city: schoolRow.city || "",
      plan: schoolRow.plan || "trial",
      expiresAt: schoolRow.expires_at || "",
    };

    if (isStudent || isParent) {
      const stId = Number(tok.studentId || 0);
      const st = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(stId, schoolId).first();
      if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
      const cls = await db.prepare("SELECT * FROM ms_classes WHERE id = ?").bind(Number(st.class_id)).first();

      // درس‌ها و معلمان این کلاس
      const tRows = await db.prepare("SELECT name, subjects FROM ms_teachers WHERE school_id = ?").bind(schoolId).all();
      const subjects: Array<{ subject: string; teacherName: string }> = [];
      for (const t of (tRows.results || []) as any[]) {
        const subs = parseSubjects(t.subjects);
        const subj = subs[String(st.class_id)];
        if (subj) subjects.push({ subject: subj, teacherName: t.name });
      }

      // حضور و غیاب
      const att = await db
        .prepare("SELECT status, date FROM ms_attendance WHERE student_id = ? ORDER BY date DESC LIMIT 30")
        .bind(stId)
        .all();
      const attRows = (att.results || []) as any[];
      const present = attRows.filter((a) => a.status === "present").length;
      const absent = attRows.filter((a) => a.status === "absent").length;
      const late = attRows.filter((a) => a.status === "late").length;

      // نمرات
      const gr = await db
        .prepare("SELECT subject, title, score, created_at FROM ms_grades WHERE student_id = ? ORDER BY id DESC LIMIT 40")
        .bind(stId)
        .all();

      // امتیازات
      const streakVal = await msGetStreak(db, stId);
      const pts = (await db.prepare("SELECT COALESCE(SUM(delta),0) s FROM ms_points WHERE student_id = ?").bind(stId).first()) as any;
      const ptsLast = await db
        .prepare("SELECT delta, reason, created_at FROM ms_points WHERE student_id = ? ORDER BY id DESC LIMIT 10")
        .bind(stId)
        .all();

      // اطلاعیه‌ها
      const ann = await db
        .prepare(
          `SELECT * FROM ms_announcements WHERE school_id = ? AND (class_id IS NULL OR class_id = ?)
           AND audience IN ('all', ${isParent ? "'all'" : "'students'"}) ORDER BY id DESC LIMIT 12`
        )
        .bind(schoolId, Number(st.class_id))
        .all();

      const liveKey = `s${schoolId}c${Number(st.class_id)}`;
      const classMates = ((await db
        .prepare("SELECT id FROM ms_students WHERE school_id = ? AND class_id = ?")
        .bind(schoolId, Number(st.class_id))
        .all()).results || []) as any[];
      const ptsMap: Record<number, number> = {};
      const ptsRows = ((await db
        .prepare("SELECT student_id, COALESCE(SUM(delta),0) p FROM ms_points WHERE school_id = ? AND class_id = ? GROUP BY student_id")
        .bind(schoolId, Number(st.class_id))
        .all()).results || []) as any[];
      for (const pr of ptsRows) ptsMap[Number(pr.student_id)] = Number(pr.p || 0);
      const classScored = classMates.map((cm: any) => ({ id: Number(cm.id), points: ptsMap[Number(cm.id)] || 0 }));
      classScored.sort((a, b) => b.points - a.points);
      const classRank = classScored.findIndex((x) => x.id === stId) + 1;
      const classTotal = classScored.length;
    return jsonOut({
        school: schoolInfo,
        classRank,
        classTotal,
        class: { id: Number(st.class_id), label: classLabel(cls || {}), grade: cls?.grade_name || "", name: cls?.class_name || "" },
        student: { id: stId, name: st.name, studentCode: st.student_code, parentCode: st.parent_code, pin: st.student_pin, nationalId: st.national_id || "", birthday: st.birthday || "" },
        subjects,
        attendance: {
          present,
          absent,
          late,
          total: attRows.length,
          pct: attRows.length ? Math.round((present / attRows.length) * 100) : 100,
          last: attRows.slice(0, 10),
        },
        grades: (gr.results || []).map((g: any) => ({ subject: g.subject, title: g.title, score: g.score, date: String(g.created_at || "").split("T")[0] })),
        points: {
          total: Number(pts?.s || 0),
          last: (ptsLast.results || []).map((p: any) => ({ delta: p.delta, reason: p.reason, date: String(p.created_at || "").split("T")[0] })),
        },
        streak: streakVal,
        announcements: (ann.results || []).map((a: any) => ({ title: a.title, body: a.body, audience: a.audience, date: String(a.created_at || "").split("T")[0] })),
        live: await getLiveRoomPublicStatus(liveKey, db),
      });
    }

    if (isTeacher) {
      const tId = Number(tok.teacherId || 0);
      const t = await db.prepare("SELECT * FROM ms_teachers WHERE id = ? AND school_id = ?").bind(tId, schoolId).first();
      if (!t) return jsonOut({ error: "معلم یافت نشد." }, 404);
      const subs = parseSubjects(t.subjects);
      const classIds = Object.keys(subs).map(Number);
      const classes: any[] = [];
      for (const cid of classIds) {
        const cls = await db.prepare("SELECT * FROM ms_classes WHERE id = ? AND school_id = ?").bind(cid, schoolId).first();
        if (!cls) continue;
        const cnt = (await db.prepare("SELECT COUNT(*) c FROM ms_students WHERE class_id = ?").bind(cid).first()) as any;
        classes.push({
          id: cid,
          label: classLabel(cls),
          grade: cls.grade_name,
          name: cls.class_name,
          subject: subs[String(cid)],
          studentCount: Number(cnt?.c || 0),
          live: await getLiveRoomPublicStatus(`s${schoolId}c${cid}`, db),
        });
      }
      return jsonOut({ school: schoolInfo, teacher: { id: tId, name: t.name, birthday: t.birthday || "" }, classes, tg: { username: String(t.username || ""), linked: Boolean(t.tg_id) } });
    }

    if (isAdmin) {
      const cCnt = (await db.prepare("SELECT COUNT(*) c FROM ms_classes WHERE school_id = ?").bind(schoolId).first()) as any;
      const tCnt = (await db.prepare("SELECT COUNT(*) c FROM ms_teachers WHERE school_id = ?").bind(schoolId).first()) as any;
      const sCnt = (await db.prepare("SELECT COUNT(*) c FROM ms_students WHERE school_id = ?").bind(schoolId).first()) as any;
      const today = todayStr();
      const absToday = (await db
        .prepare(
          `SELECT COUNT(*) c FROM ms_students s WHERE s.school_id = ? AND s.id NOT IN (
             SELECT student_id FROM ms_attendance WHERE date = ? AND status = 'present'
           )`
        )
        .bind(schoolId, today)
        .first()) as any;
      const ann = await db
        .prepare("SELECT * FROM ms_announcements WHERE school_id = ? ORDER BY id DESC LIMIT 12")
        .bind(schoolId)
        .all();
      const clsRows = await db.prepare("SELECT * FROM ms_classes WHERE school_id = ? ORDER BY grade_name, class_name").bind(schoolId).all();
      const classes: any[] = [];
      for (const cls of (clsRows.results || []) as any[]) {
        const cnt = (await db.prepare("SELECT COUNT(*) c FROM ms_students WHERE class_id = ?").bind(Number(cls.id)).first()) as any;
        classes.push({
          id: Number(cls.id),
          label: classLabel(cls),
          grade: cls.grade_name,
          name: cls.class_name,
          subject: "",
          studentCount: Number(cnt?.c || 0),
          live: await getLiveRoomPublicStatus(`s${schoolId}c${cls.id}`, db),
        });
      }
      return jsonOut({
        school: schoolInfo,
        classes,
        stats: {
          classes: Number(cCnt?.c || 0),
          teachers: Number(tCnt?.c || 0),
          students: Number(sCnt?.c || 0),
          notPresentToday: Number(absToday?.c || 0),
        },
        announcements: (ann.results || []).map((a: any) => ({ title: a.title, body: a.body, audience: a.audience, classId: a.class_id, date: String(a.created_at || "").split("T")[0] })),
      });
    }

    return jsonOut({ error: "نقش نامعتبر." }, 400);
  }

  // ==================== 🔐 تغییر رمز (همه نقش‌ها) ====================
  if (path === "/api/ms/account/password" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as any;
    const oldP = String(body.oldPassword || "");
    const newP = String(body.newPassword || "").trim();
    if (newP.length < 4) return jsonOut({ error: "رمز جدید حداقل ۴ کاراکتر باشد." }, 400);
    if (isAdmin) {
      if (oldP !== String(schoolRow.admin_pass)) return jsonOut({ error: "رمز فعلی اشتباه است." }, 401);
      await db.prepare("UPDATE schools SET admin_pass = ? WHERE id = ?").bind(newP, schoolId).run();
      return jsonOut({ ok: true });
    }
    if (isTeacher) {
      const t: any = await db.prepare("SELECT * FROM ms_teachers WHERE id = ? AND school_id = ?").bind(Number(tok.teacherId || 0), schoolId).first();
      if (!t || String(t.password) !== oldP) return jsonOut({ error: "رمز فعلی اشتباه است." }, 401);
      await db.prepare("UPDATE ms_teachers SET password = ? WHERE id = ?").bind(newP, Number(t.id)).run();
      return jsonOut({ ok: true });
    }
    if (isStudent) {
      const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(Number(tok.studentId || 0), schoolId).first();
      const oldPin = deps.normalizeDigits(oldP).trim();
      const newPin = deps.normalizeDigits(newP).trim();
      if (!st || String(st.student_pin) !== oldPin) return jsonOut({ error: "رمز فعلی اشتباه است." }, 401);
      if (newPin.length < 4) return jsonOut({ error: "رمز جدید حداقل ۴ رقم باشد." }, 400);
      await db.prepare("UPDATE ms_students SET student_pin = ? WHERE id = ?").bind(newPin, Number(st.id)).run();
      return jsonOut({ ok: true });
    }
    if (isParent) {
      const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(Number(tok.studentId || 0), schoolId).first();
      const oldPin = deps.normalizeDigits(oldP).trim();
      const newPin = deps.normalizeDigits(newP).trim();
      if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
      if (st.parent_pin && String(st.parent_pin) !== oldPin) return jsonOut({ error: "رمز فعلی اشتباه است." }, 401);
      if (newPin.length < 4) return jsonOut({ error: "رمز جدید حداقل ۴ رقم باشد." }, 400);
      await db.prepare("UPDATE ms_students SET parent_pin = ? WHERE id = ?").bind(newPin, Number(st.id)).run();
      return jsonOut({ ok: true });
    }
    return jsonOut({ error: "غیرمجاز." }, 403);
  }

  // ==================== 👤 پروفایل: تغییر نام‌کاربری و تاریخ تولد ====================
  if (path === "/api/ms/account/profile" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as any;
    const newUsername = String(body.username || "").trim();
    const birthday = String(body.birthday || "").trim();
    if (birthday && (!/^\d{4}-\d{2}-\d{2}$/.test(birthday))) {
      return jsonOut({ error: "تاریخ تولد نامعتبر است." }, 400);
    }
    if (isTeacher) {
      const t: any = await db.prepare("SELECT * FROM ms_teachers WHERE id = ? AND school_id = ?").bind(Number(tok.teacherId || 0), schoolId).first();
      if (!t) return jsonOut({ error: "معلم یافت نشد." }, 404);
      if (newUsername && newUsername !== String(t.username)) {
        if (newUsername.length < 4) return jsonOut({ error: "نام کاربری باید حداقل ۴ کاراکتر باشد." }, 400);
        const dup = await db.prepare("SELECT id FROM ms_teachers WHERE school_id = ? AND username = ? AND id != ?").bind(schoolId, newUsername, Number(t.id)).first();
        if (dup) return jsonOut({ error: "این نام کاربری قبلاً ثبت شده است." }, 400);
        await db.prepare("UPDATE ms_teachers SET username = ? WHERE id = ?").bind(newUsername, Number(t.id)).run();
      }
      if (body.birthday !== undefined) await db.prepare("UPDATE ms_teachers SET birthday = ? WHERE id = ?").bind(birthday, Number(t.id)).run();
      return jsonOut({ ok: true, username: newUsername || String(t.username) });
    }
    if (isStudent) {
      const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(Number(tok.studentId || 0), schoolId).first();
      if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
      if (newUsername) {
        if (newUsername.length < 6) return jsonOut({ error: "نام کاربری (کد ملی) باید حداقل ۶ رقم باشد." }, 400);
        const dup = await db.prepare("SELECT id FROM ms_students WHERE school_id = ? AND (student_code = ? OR national_id = ?) AND id != ?").bind(schoolId, newUsername, newUsername, Number(st.id)).first();
        if (dup) return jsonOut({ error: "این نام کاربری قبلاً ثبت شده است." }, 400);
        await db.prepare("UPDATE ms_students SET national_id = ? WHERE id = ?").bind(newUsername, Number(st.id)).run();
      }
      if (body.birthday !== undefined) {
        await db.prepare("UPDATE ms_students SET birthday = ? WHERE id = ?").bind(birthday, Number(st.id)).run();
        try {
          const pp = String(birthday).split("-");
          if (pp.length === 3) {
            const j: any = (jalaali as any).toJalaali(parseInt(pp[0]), parseInt(pp[1]), parseInt(pp[2]));
            const jf = `${j.jy}-${String(j.jm).padStart(2, "0")}-${String(j.jd).padStart(2, "0")}`;
            const st2: any = await db.prepare("SELECT tg_id FROM ms_students WHERE id = ?").bind(Number(st.id)).first();
            if (st2 && st2.tg_id) await db.prepare("UPDATE students SET birthday = ? WHERE user_id = ?").bind(jf, String(st2.tg_id)).run();
          }
        } catch {}
      }
      return jsonOut({ ok: true, username: newUsername || String(st.national_id || st.student_code) });
    }
    if (isAdmin) {
      if (newUsername && newUsername !== String(schoolRow.admin_user || "")) {
        if (newUsername.length < 4) return jsonOut({ error: "نام کاربری باید حداقل ۴ کاراکتر باشد." }, 400);
        await db.prepare("UPDATE schools SET admin_user = ? WHERE id = ?").bind(newUsername, schoolId).run();
      }
      return jsonOut({ ok: true, username: newUsername || String(schoolRow.admin_user || "") });
    }
    return jsonOut({ error: "غیرمجاز." }, 403);
  }

    if (path === "/api/ms/admin/students/rename" && request.method === "POST" && (isTeacher || isAdmin)) {
      const body = (await request.json().catch(() => ({}))) as any;
      const sid = Number(body.studentId || 0);
      const newName = String(body.name || "").trim();
      if (newName.length < 2) return jsonOut({ error: "نام جدید کوتاه است." }, 400);
      const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(sid, schoolId).first();
      if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
      if (isTeacher && !isAdmin) {
        const tRow: any = await db.prepare("SELECT subjects FROM ms_teachers WHERE id = ? AND school_id = ?").bind(Number(tok.teacherId || 0), schoolId).first();
        const subsMap = parseSubjects(tRow ? String(tRow.subjects || "{}") : "{}");
        if (!subsMap[String(st.class_id)]) return jsonOut({ error: "این دانش‌آموز در کلاس شما نیست." }, 403);
      }
      await db.prepare("UPDATE ms_students SET name = ? WHERE id = ?").bind(newName, sid).run();
      return jsonOut({ ok: true });
    }

    if (path === "/api/ms/admin/teachers/rename" && request.method === "POST" && isAdmin) {
      const body = (await request.json().catch(() => ({}))) as any;
      const tid = Number(body.teacherId || 0);
      const newName = String(body.name || "").trim();
      if (newName.length < 2) return jsonOut({ error: "نام جدید کوتاه است." }, 400);
      await db.prepare("UPDATE ms_teachers SET name = ? WHERE id = ? AND school_id = ?").bind(newName, tid, schoolId).run();
      return jsonOut({ ok: true });
    }

  // ==================== 📤 ارسال آزاد تکلیف دانش‌آموز ====================
  

    if (path === "/api/ms/student/hw/send" && request.method === "POST" && isStudent) {
    const body = (await request.json().catch(() => ({}))) as any;
    const text = String(body.text || "").trim().slice(0, 4000);
    const photo = String(body.photo || "");
    const video = String(body.video || "");
    const audio = String(body.audio || "");
    if (photo && !photo.startsWith("data:image/")) return jsonOut({ error: "عکس نامعتبر است." }, 400);
    if (photo.length > 900000) return jsonOut({ error: "حجم عکس زیاد است (حداکثر ۹۰۰KB)." }, 400);
    if (video && (!video.startsWith("data:video/") || video.length > 2700000))
      return jsonOut({ error: "ویدیو نامعتبر یا حجمش زیاد است (حداکثر ۲ مگابایت — ویدیوی کوتاه بفرستید)." }, 400);
    if (audio && (!audio.startsWith("data:audio/") || audio.length > 2700000))
      return jsonOut({ error: "ویس نامعتبر یا حجمش زیاد است (حداکثر ۲ مگابایت)." }, 400);
    if (!text && !photo && !video && !audio) return jsonOut({ error: "متن یا عکس یا ویدیو یا ویس تکلیف را وارد کنید." }, 400);
    const stId = Number(tok.studentId || 0);
    const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(stId, schoolId).first();
    if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
    const result = await db
      .prepare("INSERT INTO ms_submissions (school_id, assignment_id, student_id, class_id, text, photo_b64, video_b64, audio_b64, late, created_at) VALUES (?, 0, ?, ?, ?, ?, ?, ?, 0, ?)")
      .bind(schoolId, stId, Number(st.class_id), text, photo, video, audio, nowIso())
      .run();
    const subIdHw = Number((result as any)?.meta?.last_row_id || 0);
    const kbHw = [[
      { text: "✅ تایید تکلیف", callback_data: `ms:ap:${schoolId}:hw:${subIdHw}:approve` },
      { text: "❌ رد", callback_data: `ms:ap:${schoolId}:hw:${subIdHw}:reject` },
    ], [
      { text: "⭐ امتیاز ۳+", callback_data: `ms:ap:${schoolId}:hw:${subIdHw}:p3` },
      { text: "⭐ امتیاز ۵+", callback_data: `ms:ap:${schoolId}:hw:${subIdHw}:p5` },
    ]];
    await msTgNotifyTeachersMapped(db, deps, schoolId, `📤 تکلیف جدید از ${st.name}${text ? "\n📝 " + text.slice(0, 150) : ""}`, "hw", subIdHw, kbHw,
      photo ? { kind: "photo", b64: photo } : video ? { kind: "video", b64: video } : audio ? { kind: "audio", b64: audio } : null);
    return jsonOut({ ok: true, id: subIdHw });
  }

  // ==================== پنل معلم (معلم + مدیر مدرسه) ====================
  if (isTeacher || isAdmin) {
    const tId = Number(tok.teacherId || 0);
    let t: any = null;
    if (isTeacher) {
      t = await db.prepare("SELECT * FROM ms_teachers WHERE id = ? AND school_id = ?").bind(tId, schoolId).first();
      if (!t) return jsonOut({ error: "معلم یافت نشد." }, 404);
    } else {
      t = { id: 0, name: "مدیر مدرسه", subjects: "{}" };
    }
    const subs = parseSubjects(t.subjects);

    const assertClass = async (cid: number) => {
      const cls = await db.prepare("SELECT * FROM ms_classes WHERE id = ? AND school_id = ?").bind(cid, schoolId).first();
      if (!cls) return null;
      if (isAdmin) return cls;
      if (!(String(cid) in subs)) return null;
      return cls;
    };

    if (path === "/api/ms/teacher/class" && request.method === "GET") {
      const cid = Number(url.searchParams.get("classId") || 0);
      const cls = await assertClass(cid);
      if (!cls) return jsonOut({ error: "این کلاس در اختیار شما نیست." }, 403);
      const roster = await db
        .prepare("SELECT id, name, student_code, parent_code, tg_id FROM ms_students WHERE class_id = ? AND school_id = ? ORDER BY name")
        .bind(cid, schoolId)
        .all();
      const ptsRows = await db
        .prepare("SELECT student_id, COALESCE(SUM(delta),0) p FROM ms_points WHERE school_id = ? AND class_id = ? GROUP BY student_id")
        .bind(schoolId, cid)
        .all();
      const ptsMap: Record<number, number> = {};
      for (const pr of (ptsRows.results || []) as any[]) ptsMap[Number(pr.student_id)] = Number(pr.p || 0);
      const today = todayStr();
      const att = await db
        .prepare("SELECT student_id, status FROM ms_attendance WHERE class_id = ? AND date = ?")
        .bind(cid, today)
        .all();
      const attMap: Record<number, string> = {};
      for (const a of (att.results || []) as any[]) attMap[Number(a.student_id)] = a.status;
      const grades = await db
        .prepare("SELECT student_id, title, score, created_at FROM ms_grades WHERE class_id = ? AND subject = ? ORDER BY id DESC LIMIT 60")
        .bind(cid, subs[String(cid)])
        .all();
      return jsonOut({
        class: { id: cid, label: classLabel(cls), subject: subs[String(cid)], joinCode: await ensureJoinCode(db, cls) },
        roster: (roster.results || []).map((s: any) => ({
          id: Number(s.id),
          name: s.name,
          studentCode: s.student_code,
          parentCode: s.parent_code,
          todayStatus: attMap[Number(s.id)] || "",
          points: ptsMap[Number(s.id)] || 0,
        })),
        grades: (grades.results || []).map((g: any) => ({
          studentId: Number(g.student_id),
          title: g.title,
          score: g.score,
          date: String(g.created_at || "").split("T")[0],
        })),
      });
    }

    if (path === "/api/ms/teacher/attendance" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const cid = Number(body.classId || 0);
      const cls = await assertClass(cid);
      if (!cls) return jsonOut({ error: "این کلاس در اختیار شما نیست." }, 403);
      const date = String(body.date || todayStr()).slice(0, 10);
      const entries = Array.isArray(body.entries) ? body.entries : [];
      let saved = 0;
      for (const e of entries) {
        const sid = Number(e.studentId || 0);
        const st = ["present", "absent", "late"].includes(e.status) ? e.status : "";
        if (!sid || !st) continue;
        const ex = await db
          .prepare("SELECT id FROM ms_attendance WHERE student_id = ? AND date = ?")
          .bind(sid, date)
          .first();
        if (ex) {
          await db.prepare("UPDATE ms_attendance SET status = ?, updated = ? WHERE id = ?").bind(st, nowIso(), Number(ex.id)).run();
        } else {
          await db
            .prepare("INSERT INTO ms_attendance (school_id, class_id, student_id, date, status, updated) VALUES (?, ?, ?, ?, ?, ?)")
            .bind(schoolId, cid, sid, date, st, nowIso())
            .run();
        }
        saved++;
      }
      return jsonOut({ ok: true, saved });
    }

    if (path === "/api/ms/teacher/grade" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const cid = Number(body.classId || 0);
      const cls = await assertClass(cid);
      if (!cls) return jsonOut({ error: "این کلاس در اختیار شما نیست." }, 403);
      const sid = Number(body.studentId || 0);
      const score = Number(body.score);
      if (!sid || !isFinite(score)) return jsonOut({ error: "اطلاعات نمره ناقص است." }, 400);
      await db
        .prepare("INSERT INTO ms_grades (school_id, class_id, student_id, subject, title, score, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(schoolId, cid, sid, String(body.subject || "").trim() || subs[String(cid)] || "عمومی", String(body.title || "").trim() || "نمره", score, t.name, nowIso())
        .run();
      await msTgNotifyStudent(db, deps, schoolId, sid, `📝 نمره جدید: ${String(body.title || "نمره")} — ${score}`);
      return jsonOut({ ok: true });
    }

    if (path === "/api/ms/teacher/grades" && request.method === "GET") {
      const cid = Number(url.searchParams.get("classId") || 0);
      const cls = await assertClass(cid);
      if (!cls) return jsonOut({ error: "این کلاس در اختیار شما نیست." }, 403);
      const grades = await db
        .prepare("SELECT student_id, title, score, created_at FROM ms_grades WHERE class_id = ? AND subject = ? ORDER BY id DESC LIMIT 100")
        .bind(cid, subs[String(cid)])
        .all();
      return jsonOut({
        grades: (grades.results || []).map((g: any) => ({
          studentId: Number(g.student_id),
          title: g.title,
          score: g.score,
          date: String(g.created_at || "").split("T")[0],
        })),
      });
    }

    // ---- 📚 تکالیف کلاس ----
    if (path === "/api/ms/teacher/assignments" && request.method === "GET") {
      const cid = Number(url.searchParams.get("classId") || 0);
      const cls = await assertClass(cid);
      if (!cls) return jsonOut({ error: "این کلاس در اختیار شما نیست." }, 403);
      const rows = await db
        .prepare("SELECT * FROM ms_assignments WHERE school_id = ? AND class_id = ? ORDER BY id DESC")
        .bind(schoolId, cid)
        .all();
      const out: any[] = [];
      for (const a of (rows.results || []) as any[]) {
        const cnt = (await db
          .prepare("SELECT COUNT(*) c, SUM(CASE WHEN reviewed_at != '' THEN 1 ELSE 0 END) r FROM ms_submissions WHERE assignment_id = ?")
          .bind(Number(a.id))
          .first()) as any;
        out.push({
          id: Number(a.id),
          title: a.title,
          description: a.description,
          dueDate: a.due_date || "",
          subject: a.subject,
          createdAt: String(a.created_at || "").split("T")[0],
          submissionCount: Number(cnt?.c || 0),
          reviewedCount: Number(cnt?.r || 0),
        });
      }
      return jsonOut({ assignments: out });
    }

    if (path === "/api/ms/teacher/assignments" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const cid = Number(body.classId || 0);
      const cls = await assertClass(cid);
      if (!cls) return jsonOut({ error: "این کلاس در اختیار شما نیست." }, 403);
      const title = String(body.title || "").trim();
      if (title.length < 2) return jsonOut({ error: "عنوان تکلیف کوتاه است." }, 400);
      const r = await db
        .prepare(
          "INSERT INTO ms_assignments (school_id, class_id, teacher_id, subject, title, description, due_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
        )
        .bind(schoolId, cid, tId, subs[String(cid)], title, String(body.description || "").trim(), String(body.dueDate || "").trim(), nowIso())
        .run();
      return jsonOut({ ok: true, id: Number(r.meta?.last_row_id || 0) });
    }

    if (path === "/api/ms/teacher/assignments/delete" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const id = Number(body.id || 0);
      const a = await db.prepare("SELECT * FROM ms_assignments WHERE id = ? AND school_id = ?").bind(id, schoolId).first();
      if (!a) return jsonOut({ error: "تکلیف یافت نشد." }, 404);
      const cls = await assertClass(Number(a.class_id));
      if (!cls) return jsonOut({ error: "این کلاس در اختیار شما نیست." }, 403);
      await db.prepare("DELETE FROM ms_submissions WHERE assignment_id = ?").bind(id).run();
      await db.prepare("DELETE FROM ms_assignments WHERE id = ? AND school_id = ?").bind(id, schoolId).run();
      return jsonOut({ ok: true });
    }

    if (path === "/api/ms/teacher/submissions" && request.method === "GET") {
      const aid = Number(url.searchParams.get("assignmentId") || 0);
      if (aid === 0) {
        const freeRows = await db
          .prepare(
            `SELECT sub.*, COALESCE(st.name, '⚠️ ناشناخته') AS student_name FROM ms_submissions sub LEFT JOIN ms_students st ON st.id = sub.student_id
             WHERE sub.assignment_id = 0 AND sub.school_id = ? ORDER BY sub.id DESC LIMIT 60`
          )
          .bind(schoolId)
          .all();
        return jsonOut({
          assignment: { id: 0, title: "تکالیف آزاد ارسالی", description: "", dueDate: "", subject: "" },
          submissions: ((freeRows.results || []) as any[]).map((s) => ({
            submissionId: Number(s.id),
            studentId: Number(s.student_id),
            name: s.student_name,
            submitted: true,
            text: s.text,
            photo: s.photo_b64 || "",
            video: s.video_b64 || "",
            audio: s.audio_b64 || "",
            score: s.score !== null && s.score !== undefined ? Number(s.score) : null,
            feedback: s.feedback || "",
            reviewed: Boolean(s.reviewed_at),
            late: Number(s.late) === 1,
            createdAt: String(s.created_at || "").split("T")[0],
          })),
        });
      }
      const a: any = await db.prepare("SELECT * FROM ms_assignments WHERE id = ? AND school_id = ?").bind(aid, schoolId).first();
      if (!a) return jsonOut({ error: "تکلیف یافت نشد." }, 404);
      const cls = await assertClass(Number(a.class_id));
      if (!cls) return jsonOut({ error: "این کلاس در اختیار شما نیست." }, 403);
      const roster = await db
        .prepare("SELECT id, name FROM ms_students WHERE school_id = ? AND class_id = ? ORDER BY name")
        .bind(schoolId, Number(a.class_id))
        .all();
      const subsRows = await db
        .prepare("SELECT * FROM ms_submissions WHERE assignment_id = ?")
        .bind(aid)
        .all();
      const subMap: Record<number, any> = {};
      for (const s of (subsRows.results || []) as any[]) subMap[Number(s.student_id)] = s;
      return jsonOut({
        assignment: { id: Number(a.id), title: a.title, description: a.description, dueDate: a.due_date || "", subject: a.subject },
        submissions: (roster.results || []).map((st: any) => {
          const s = subMap[Number(st.id)];
          return {
            submissionId: s ? Number(s.id) : 0,
            studentId: Number(st.id),
            name: st.name,
            submitted: Boolean(s),
            text: s ? s.text : "",
            photo: s ? s.photo_b64 || "" : "",
            video: s ? s.video_b64 || "" : "",
            late: s ? Number(s.late) === 1 : false,
            score: s && s.score !== null && s.score !== undefined ? Number(s.score) : null,
            feedback: s ? s.feedback || "" : "",
            reviewed: s ? Boolean(s.reviewed_at) : false,
            createdAt: s ? String(s.created_at || "").split("T")[0] : "",
          };
        }),
      });
    }

    if (path === "/api/ms/teacher/review" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const sid = Number(body.submissionId || 0);
      const s: any = await db.prepare("SELECT * FROM ms_submissions WHERE id = ? AND school_id = ?").bind(sid, schoolId).first();
      if (!s) return jsonOut({ error: "تکلیفی از دانش‌آموز یافت نشد." }, 404);
      const isFreeHw = Number(s.assignment_id) === 0;
      const a: any = isFreeHw ? null : await db.prepare("SELECT * FROM ms_assignments WHERE id = ?").bind(Number(s.assignment_id)).first();
      if (!isFreeHw && !a) return jsonOut({ error: "تکلیف یافت نشد." }, 404);
      // اتصال تکلیف ناشناخته به دانش‌آموز (اختیاری — از کارت «صندوق ورودی»)
      let stuId = Number(s.student_id) || 0;
      let clsId = Number(isFreeHw ? s.class_id : a.class_id) || 0;
      const assignId = Number(body.assignStudentId || 0);
      if (isFreeHw && assignId && assignId !== stuId) {
        const as: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(assignId, schoolId).first();
        if (!as) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
        stuId = assignId;
        clsId = Number(as.class_id) || clsId;
        await db.prepare("UPDATE ms_submissions SET student_id = ?, class_id = ? WHERE id = ?").bind(stuId, clsId, sid).run();
        if (String(s.tg_from_id || "") && !String(as.tg_id || "")) {
          await db.prepare("UPDATE ms_students SET tg_id = ? WHERE id = ?").bind(String(s.tg_from_id), assignId).run();
        }
      }
      if (clsId > 0) {
        const cls = await assertClass(clsId);
        if (!cls) return jsonOut({ error: "این کلاس در اختیار شما نیست." }, 403);
      }
      const score = msNum(body.score);
      if (!isFinite(score)) return jsonOut({ error: "نمره را وارد کنید (عدد معتبر)." }, 400);
      const fbTxt = String(body.feedback || "").trim();
      // نمره تکلیف به مجموع امتیازات دانش‌آموز هم اضافه می‌شود (اپ + تلگرام)
      // با ثبت دقیق مبلغ اهدایی هر تکلیف، تصحیح مجدد فقط «تفاوت» را اعمال می‌کند (بدون دوباره‌شماری)
      const mkReason = "نمره تکلیف #" + sid;
      const prevRow: any = await db
        .prepare("SELECT COALESCE(SUM(delta),0) AS tot FROM ms_points WHERE school_id = ? AND reason = ?")
        .bind(schoolId, mkReason)
        .first();
      const prevAwarded = Number(prevRow?.tot || 0);
      const ptsDelta = Math.round((score - prevAwarded) * 100) / 100;
      await db
        .prepare("UPDATE ms_submissions SET score = ?, feedback = ?, reviewed_at = ? WHERE id = ?")
        .bind(score, fbTxt, nowIso(), sid)
        .run();
      try { await db.prepare("UPDATE homework SET score = ?, feedback = ? WHERE ms_sub_id = ?").bind(score, fbTxt, sid).run(); } catch {}
      if (ptsDelta !== 0 && stuId > 0) {
        await db
          .prepare("INSERT INTO ms_points (school_id, class_id, student_id, delta, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .bind(schoolId, clsId, stuId, ptsDelta, mkReason, "معلم", nowIso())
          .run();
        await msSyncLegacyScore(db, stuId, ptsDelta);
      }
      if (stuId > 0) await msTgNotifyStudent(
        db,
        deps,
        schoolId,
        stuId,
        "✅ تکلیف شما تصحیح شد" + (isFreeHw ? "" : " («" + a.title + "»)") + "!\n⭐ نمره/امتیاز: " + score +
          (ptsDelta !== 0 ? "\n📥 " + (ptsDelta > 0 ? "+" : "") + ptsDelta + " به مجموع امتیازاتت اضافه شد" : "") +
          (fbTxt ? "\n💬 " + fbTxt : "")
      );
      return jsonOut({ ok: true, pointsAdded: stuId > 0 ? ptsDelta : 0, assigned: assignId > 0 ? stuId : 0 });
    }

    // ---- ✅ تصحیح گروهی «تکالیف یک روزِ یک دانش‌آموز»: یک بازخورد + یک امتیاز برای کل گروه ----
    if (path === "/api/ms/teacher/review-group" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const ids: number[] = (Array.isArray(body.ids) ? body.ids : []).map((x: any) => Number(x) || 0).filter((x: number) => x > 0).slice(0, 60);
      if (!ids.length) return jsonOut({ error: "تکلیفی انتخاب نشده است." }, 400);
      const scoreRaw = body.score === undefined || body.score === null || String(body.score).trim() === "" ? null : msNum(body.score);
      const fbTxt = String(body.feedback || "").trim();
      const subs: any[] = [];
      for (const sid of ids) {
        const s2: any = await db.prepare("SELECT * FROM ms_submissions WHERE id = ? AND school_id = ?").bind(sid, schoolId).first();
        if (s2) subs.push(s2);
      }
      if (!subs.length) return jsonOut({ error: "تکلیفی یافت نشد." }, 404);
      const primary = Number(subs[0].id);
      let stuId = Number(subs[0].student_id) || 0;
      const clsId = Number(subs[0].class_id) || 0;
      if (clsId > 0) {
        const cls = await assertClass(clsId);
        if (!cls) return jsonOut({ error: "این کلاس در اختیار شما نیست." }, 403);
      }
      for (const s2 of subs) {
        await db.prepare("UPDATE ms_submissions SET feedback = ?, reviewed_at = ? WHERE id = ?").bind(fbTxt, nowIso(), Number(s2.id)).run();
        try { await db.prepare("UPDATE homework SET feedback = ? WHERE ms_sub_id = ?").bind(fbTxt, Number(s2.id)).run(); } catch {}
      }
      if (scoreRaw !== null) {
        await db.prepare("UPDATE ms_submissions SET score = ? WHERE id = ?").bind(scoreRaw, primary).run();
        try { await db.prepare("UPDATE homework SET score = ? WHERE ms_sub_id = ?").bind(scoreRaw, primary).run(); } catch {}
      }
      // امتیاز کل گروه فقط یک بار ثبت می‌شود (با منطق تفاوت برای ویرایش بعدی — بدون دوباره‌شماری)
      let ptsDelta = 0;
      if (scoreRaw !== null && stuId > 0) {
        const mkReason = "نمره تکلیف #" + primary;
        const prevRow: any = await db.prepare("SELECT COALESCE(SUM(delta),0) AS tot FROM ms_points WHERE school_id = ? AND reason = ?").bind(schoolId, mkReason).first();
        ptsDelta = Math.round((scoreRaw - Number(prevRow?.tot || 0)) * 100) / 100;
        if (ptsDelta !== 0) {
          await db
            .prepare("INSERT INTO ms_points (school_id, class_id, student_id, delta, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .bind(schoolId, clsId, stuId, ptsDelta, mkReason, "معلم", nowIso())
            .run();
          await msSyncLegacyScore(db, stuId, ptsDelta);
        }
      }
      if (stuId > 0) {
        await msTgNotifyStudent(
          db,
          deps,
          schoolId,
          stuId,
          "✅ تکالیف روز " + String(subs[0].created_at || "").split("T")[0] + " (" + subs.length + " مورد) تصحیح شد!" +
            (scoreRaw !== null ? "\n⭐ امتیاز: " + scoreRaw : "") +
            (ptsDelta !== 0 ? "\n📥 " + (ptsDelta > 0 ? "+" : "") + ptsDelta + " به مجموع امتیازاتت اضافه شد" : "") +
            (fbTxt ? "\n💬 " + fbTxt : "")
        );
      }
      return jsonOut({ ok: true, pointsAdded: ptsDelta, reviewed: subs.length });
    }

    if (path === "/api/ms/teacher/submission/delete" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const sid = Number(body.submissionId || 0);
      const s: any = await db.prepare("SELECT * FROM ms_submissions WHERE id = ? AND school_id = ?").bind(sid, schoolId).first();
      if (!s) return jsonOut({ error: "تکلیف یافت نشد." }, 404);
      const mkReason = "نمره تکلیف #" + sid;
      const mk: any = await db.prepare("SELECT COALESCE(SUM(delta),0) AS tot FROM ms_points WHERE school_id = ? AND reason = ?").bind(schoolId, mkReason).first();
      const mkSum = Number(mk?.tot || 0);
      if (Number(s.score || 0) !== 0 && Math.abs(mkSum) > 0.0001) {
        await db.prepare("DELETE FROM ms_points WHERE school_id = ? AND reason = ?").bind(schoolId, mkReason).run();
        if (Number(s.student_id) > 0) await msSyncLegacyScore(db, Number(s.student_id), -mkSum);
      }
      await db.prepare("DELETE FROM ms_submissions WHERE id = ?").bind(sid).run();
      try {
        await db.prepare("DELETE FROM submission_media WHERE item_type = 'hw' AND item_id IN (SELECT id FROM homework WHERE ms_sub_id = ?)").bind(sid).run();
        await db.prepare("DELETE FROM homework WHERE ms_sub_id = ?").bind(sid).run();
      } catch {}
      return jsonOut({ ok: true });
    }

    if (path === "/api/ms/announce" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const title = String(body.title || "").trim();
      const text = String(body.body || "").trim();
      if (title.length < 2) return jsonOut({ error: "عنوان اطلاعیه کوتاه است." }, 400);
      let cid = body.classId ? Number(body.classId) : null;
      if (cid) {
        const cls = await assertClass(cid);
        if (!cls) return jsonOut({ error: "این کلاس در اختیار شما نیست." }, 403);
      }
      await db
        .prepare("INSERT INTO ms_announcements (school_id, class_id, audience, title, body, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(schoolId, cid, body.audience === "teachers" ? "teachers" : "all", title, text, t.name, nowIso())
        .run();
      if (body.audience !== "teachers") await msTgBroadcast(db, deps, schoolId, cid, `📢 اطلاعیه: ${title}\n${text.slice(0, 300)}`);
      return jsonOut({ ok: true });
    }
  }

  // ==================== 📝 آزمون آنلاین + 🗄 بانک سوال ====================
  const examTeacherOk = async (cid: number): Promise<boolean> => {
    if (isAdmin) return true;
    if (!isTeacher) return false;
    const t: any = await db.prepare("SELECT * FROM ms_teachers WHERE id = ? AND school_id = ?").bind(Number(tok.teacherId || 0), schoolId).first();
    if (!t) return false;
    if (!cid) return true;
    const subs = parseSubjects(t.subjects);
    return String(cid) in subs;
  };
  const examLoad = async (examId: number): Promise<any | null> => {
    const e: any = await db.prepare("SELECT * FROM ms_exams WHERE id = ? AND school_id = ?").bind(examId, schoolId).first();
    return e || null;
  };
  const examQuestions = async (e: any): Promise<any[]> => {
    let ids: any[] = [];
    try { ids = JSON.parse(String(e.question_ids || "[]")); } catch { ids = []; }
    const out: any[] = [];
    for (const qid of ids) {
      const q: any = await db.prepare("SELECT * FROM ms_questions WHERE id = ? AND school_id = ?").bind(Number(qid), schoolId).first();
      if (q) {
        let opts: any[] = [];
        try { opts = JSON.parse(String(q.options || "[]")); } catch { opts = []; }
        out.push({ id: Number(q.id), qtype: String(q.qtype || "mcq"), text: String(q.text || ""), options: opts, answer: String(q.answer ?? "") });
      }
    }
    return out;
  };
  const examDeadline = (e: any, startedAt: string): Date => {
    const dur = Number(e.duration_min || 20) * 60 * 1000;
    let dl = new Date(new Date(startedAt).getTime() + dur);
    if (String(e.end_at || "")) {
      const end = new Date(String(e.end_at));
      if (!isNaN(end.getTime()) && end < dl) dl = end;
    }
    return dl;
  };

  // ---------- 🗄 بانک سوال ----------
  if (path === "/api/ms/teacher/questions" && request.method === "GET" && (isTeacher || isAdmin)) {
    const rows = await db.prepare("SELECT * FROM ms_questions WHERE school_id = ? ORDER BY id DESC LIMIT 300").bind(schoolId).all();
    return jsonOut({
      questions: ((rows.results || []) as any[]).map((q) => {
        let opts: any[] = [];
        try { opts = JSON.parse(String(q.options || "[]")); } catch { opts = []; }
        return { id: Number(q.id), classId: Number(q.class_id || 0), subject: String(q.subject || ""), chapter: String(q.chapter || ""), qtype: String(q.qtype || "mcq"), text: String(q.text || ""), options: opts, answer: String(q.answer ?? ""), createdBy: String(q.created_by || "") };
      }),
    });
  }
  if (path === "/api/ms/teacher/questions" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const qtype = String(body.qtype || "mcq");
    const text = String(body.text || "").trim();
    const subject = String(body.subject || "").trim();
    const chapter = String(body.chapter || "").trim();
    if (!["mcq", "tf", "text"].includes(qtype)) return jsonOut({ error: "نوع سوال نامعتبر است." }, 400);
    if (text.length < 3) return jsonOut({ error: "متن سوال کوتاه است." }, 400);
    let options: string[] = [];
    let answer = String(body.answer ?? "").trim();
    if (qtype === "mcq") {
      options = (Array.isArray(body.options) ? body.options : []).map((o: any) => String(o ?? "").trim()).slice(0, 4);
      while (options.length < 4) options.push("");
      const filled = options.filter((o) => o).length;
      if (filled < 2) return jsonOut({ error: "حداقل دو گزینه لازم است." }, 400);
      const ai = Number(answer);
      if (!isFinite(ai) || ai < 0 || ai > 3 || !options[ai]) return jsonOut({ error: "گزینه‌ی درست را مشخص کنید." }, 400);
      answer = String(ai);
    } else if (qtype === "tf") {
      options = ["درست", "نادرست"];
      if (answer !== "true" && answer !== "false") return jsonOut({ error: "پاسخ «درست/نادرست» را انتخاب کنید." }, 400);
    } else {
      options = [];
      answer = "";
    }
    const r = await db
      .prepare("INSERT INTO ms_questions (school_id, class_id, subject, chapter, qtype, text, options, answer, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(schoolId, Number(body.classId || 0), subject, chapter, qtype, text, JSON.stringify(options), answer, String(body.createdBy || "").trim() || "معلم", nowIso())
      .run();
    return jsonOut({ ok: true, id: Number((r as any)?.meta?.last_row_id || 0) });
  }
  if (path === "/api/ms/teacher/questions/delete" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    await db.prepare("DELETE FROM ms_questions WHERE id = ? AND school_id = ?").bind(Number(body.id || 0), schoolId).run();
    return jsonOut({ ok: true });
  }

  // ---------- 📝 آزمون‌ها ----------
  if (path === "/api/ms/teacher/exams" && request.method === "GET" && (isTeacher || isAdmin)) {
    const rows = await db.prepare("SELECT * FROM ms_exams WHERE school_id = ? ORDER BY id DESC LIMIT 100").bind(schoolId).all();
    const out: any[] = [];
    for (const e of ((rows.results || []) as any[])) {
      const att = await db.prepare("SELECT COUNT(*) c, SUM(CASE WHEN status != 'in_progress' THEN 1 ELSE 0 END) sub FROM ms_exam_attempts WHERE exam_id = ?").bind(Number(e.id)).first();
      const cls: any = await db.prepare("SELECT grade_name, class_name FROM ms_classes WHERE id = ?").bind(Number(e.class_id)).first();
      out.push({
        id: Number(e.id), classId: Number(e.class_id), title: String(e.title || ""), subject: String(e.subject || ""),
        durationMin: Number(e.duration_min || 20), status: String(e.status || "draft"), endAt: String(e.end_at || ""),
        classLabel: cls ? String(cls.grade_name || "") + " - " + String(cls.class_name || "") : "",
        students: Number((att as any)?.c || 0), submitted: Number((att as any)?.sub || 0),
      });
    }
    return jsonOut({ exams: out });
  }
  if (path === "/api/ms/teacher/exams" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const title = String(body.title || "").trim();
    const classId = Number(body.classId || 0);
    const questionIds = (Array.isArray(body.questionIds) ? body.questionIds : []).map(Number).filter((x: number) => isFinite(x) && x > 0);
    const durationMin = Math.max(1, Math.min(240, Number(body.durationMin || 20)));
    if (title.length < 2) return jsonOut({ error: "عنوان آزمون کوتاه است." }, 400);
    if (!classId || !(await examTeacherOk(classId))) return jsonOut({ error: "این کلاس در اختیار شما نیست." }, 403);
    if (!questionIds.length) return jsonOut({ error: "حداقل یک سوال از بانک انتخاب کنید." }, 400);
    for (const qid of questionIds) {
      const q: any = await db.prepare("SELECT id FROM ms_questions WHERE id = ? AND school_id = ?").bind(qid, schoolId).first();
      if (!q) return jsonOut({ error: "یکی از سوال‌ها یافت نشد." }, 404);
    }
    const r = await db
      .prepare("INSERT INTO ms_exams (school_id, class_id, title, subject, question_ids, duration_min, start_at, end_at, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)")
      .bind(schoolId, classId, title, String(body.subject || "").trim(), JSON.stringify(questionIds), durationMin, String(body.startAt || ""), String(body.endAt || ""), String(body.createdBy || "").trim() || "معلم", nowIso())
      .run();
    return jsonOut({ ok: true, id: Number((r as any)?.meta?.last_row_id || 0) });
  }
  if (path === "/api/ms/teacher/exams/publish" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const e = await examLoad(Number(body.examId || 0));
    if (!e) return jsonOut({ error: "آزمون یافت نشد." }, 404);
    if (!(await examTeacherOk(Number(e.class_id || 0)))) return jsonOut({ error: "این کلاس در اختیار شما نیست." }, 403);
    const open = body.open !== false;
    await db.prepare("UPDATE ms_exams SET status = ?, published_at = ? WHERE id = ?").bind(open ? "open" : "closed", open ? nowIso() : String(e.published_at || ""), Number(e.id)).run();
    if (open) {
      await msTgBroadcast(db, deps, schoolId, Number(e.class_id || 0), "📝 آزمون جدید: «" + String(e.title || "") + "»\nمدت: " + Number(e.duration_min || 20) + " دقیقه — از اپ مدرسه شروع کنید." + (String(e.end_at || "") ? "\n⏰ مهلت: " + String(e.end_at).slice(0, 16).replace("T", " ") : ""));
    }
    return jsonOut({ ok: true, status: open ? "open" : "closed" });
  }
  if (path === "/api/ms/teacher/exams/delete" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const e = await examLoad(Number(body.examId || 0));
    if (!e) return jsonOut({ error: "آزمون یافت نشد." }, 404);
    await db.prepare("DELETE FROM ms_exam_attempts WHERE exam_id = ?").bind(Number(e.id)).run();
    await db.prepare("DELETE FROM ms_exams WHERE id = ?").bind(Number(e.id)).run();
    return jsonOut({ ok: true });
  }
  if (path === "/api/ms/teacher/exams/results" && request.method === "GET" && (isTeacher || isAdmin)) {
    const e = await examLoad(Number(url.searchParams.get("examId") || 0));
    if (!e) return jsonOut({ error: "آزمون یافت نشد." }, 404);
    const qs = await examQuestions(e);
    const atts = await db.prepare("SELECT a.*, s.name AS sname FROM ms_exam_attempts a LEFT JOIN ms_students s ON s.id = a.student_id WHERE a.exam_id = ? ORDER BY a.id").bind(Number(e.id)).all();
    const attempts: any[] = ((atts.results || []) as any[]).map((a) => {
      let answers: any = {};
      let manual: any = {};
      try { answers = JSON.parse(String(a.answers || "{}")); } catch {}
      try { manual = JSON.parse(String(a.manual_scores || "{}")); } catch {}
      return {
        studentId: Number(a.student_id), name: String(a.sname || "؟"), answers, manual,
        score: Number(a.score || 0), maxScore: Number(a.max_score || 0), autoScore: Number(a.auto_score || 0),
        status: String(a.status || ""), late: Number(a.late || 0) === 1, submittedAt: String(a.submitted_at || ""),
      };
    });
    const qStats = qs.map((q) => {
      let correct = 0, answered = 0;
      for (const a of attempts) {
        if (a.status === "in_progress") continue;
        answered++;
        const an = String((a.answers || {})[String(q.id)] ?? "");
        if (q.qtype !== "text" && an === q.answer) correct++;
      }
      return { id: q.id, qtype: q.qtype, text: q.text, correct, answered, pct: answered ? Math.round((correct / answered) * 100) : 0 };
    });
    const done = attempts.filter((a) => a.status !== "in_progress");
    const scores = done.map((a) => a.score);
    return jsonOut({
      exam: { id: Number(e.id), title: String(e.title || ""), subject: String(e.subject || ""), classId: Number(e.class_id), durationMin: Number(e.duration_min || 20), status: String(e.status || ""), endAt: String(e.end_at || "") },
      questions: qs,
      attempts,
      qStats,
      stats: {
        total: attempts.length, submitted: done.length,
        avg: scores.length ? Math.round((scores.reduce((x, y) => x + y, 0) / scores.length) * 100) / 100 : 0,
        max: scores.length ? Math.max(...scores) : 0, min: scores.length ? Math.min(...scores) : 0,
      },
    });
  }
  if (path === "/api/ms/teacher/exams/grade" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const e = await examLoad(Number(body.examId || 0));
    if (!e) return jsonOut({ error: "آزمون یافت نشد." }, 404);
    if (!(await examTeacherOk(Number(e.class_id || 0)))) return jsonOut({ error: "این کلاس در اختیار شما نیست." }, 403);
    const att: any = await db.prepare("SELECT * FROM ms_exam_attempts WHERE exam_id = ? AND student_id = ?").bind(Number(e.id), Number(body.studentId || 0)).first();
    if (!att || String(att.status || "") === "in_progress") return jsonOut({ error: "پاسخی از این دانش‌آموز ثبت نشده است." }, 404);
    let manual: any = {};
    try { manual = JSON.parse(String(att.manual_scores || "{}")); } catch {}
    const scoresIn = body.scores && typeof body.scores === "object" ? body.scores : {};
    for (const k of Object.keys(scoresIn)) {
      const v = msNum(scoresIn[k]);
      if (isFinite(v) && v >= 0) manual[String(k)] = v;
    }
    const qs = await examQuestions(e);
    let total = Number(att.auto_score || 0);
    for (const q of qs) if (q.qtype === "text") total += Number(manual[String(q.id)] || 0);
    total = Math.round(total * 100) / 100;
    await db.prepare("UPDATE ms_exam_attempts SET manual_scores = ?, score = ?, status = 'graded' WHERE id = ?").bind(JSON.stringify(manual), total, Number(att.id)).run();
    await msTgNotifyStudent(db, deps, schoolId, Number(body.studentId || 0), "📝 نمره آزمون «" + String(e.title || "") + "»: " + total + " از " + qs.length + "\nاز اپ مدرسه جزئیات را ببین.");
    return jsonOut({ ok: true, score: total });
  }

  // ---------- 📝 آزمون‌های دانش‌آموز ----------
  if (path === "/api/ms/student/exams" && request.method === "GET" && (isStudent || isParent)) {
    const stId = Number(tok.studentId || 0);
    const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(stId, schoolId).first();
    if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
    const rows = await db.prepare("SELECT * FROM ms_exams WHERE school_id = ? AND class_id = ? AND status != 'draft' ORDER BY id DESC LIMIT 50").bind(schoolId, Number(st.class_id)).all();
    const out: any[] = [];
    for (const e of ((rows.results || []) as any[])) {
      const att: any = await db.prepare("SELECT * FROM ms_exam_attempts WHERE exam_id = ? AND student_id = ?").bind(Number(e.id), stId).first();
      let qCount = 0;
      try { qCount = (JSON.parse(String(e.question_ids || "[]")) || []).length; } catch {}
      out.push({
        id: Number(e.id), title: String(e.title || ""), subject: String(e.subject || ""), durationMin: Number(e.duration_min || 20),
        status: String(e.status || ""), endAt: String(e.end_at || ""), questionCount: qCount,
        myAttempt: att ? { status: String(att.status || ""), score: Number(att.score || 0), maxScore: Number(att.max_score || 0), late: Number(att.late || 0) === 1, submittedAt: String(att.submitted_at || "") } : null,
      });
    }
    return jsonOut({ exams: out, now: new Date().toISOString() });
  }
  if (path === "/api/ms/student/exams/start" && request.method === "POST" && isStudent) {
    const body = (await request.json().catch(() => ({}))) as any;
    const e = await examLoad(Number(body.examId || 0));
    if (!e || String(e.status || "") !== "open") return jsonOut({ error: "آزمون در دسترس نیست." }, 404);
    const stId = Number(tok.studentId || 0);
    const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(stId, schoolId).first();
    if (!st || Number(st.class_id) !== Number(e.class_id)) return jsonOut({ error: "این آزمون مال کلاس شما نیست." }, 403);
    let att: any = await db.prepare("SELECT * FROM ms_exam_attempts WHERE exam_id = ? AND student_id = ?").bind(Number(e.id), stId).first();
    if (att && String(att.status || "") !== "in_progress") return jsonOut({ error: "شما قبلاً در این آزمون شرکت کرده‌اید؛ نمره‌ی شما " + Number(att.score || 0) + " از " + Number(att.max_score || 0) + " است." }, 400);
    if (!att) {
      const started = nowIso();
      if (String(e.end_at || "") && new Date() > new Date(String(e.end_at))) return jsonOut({ error: "مهلت آزمون تمام شده است." }, 400);
      const r = await db
        .prepare("INSERT INTO ms_exam_attempts (school_id, exam_id, student_id, started_at, max_score, status) VALUES (?, ?, ?, ?, ?, 'in_progress')")
        .bind(schoolId, Number(e.id), stId, started, 0)
        .run();
      att = { id: Number((r as any)?.meta?.last_row_id || 0), started_at: started };
    }
    const qs = await examQuestions(e);
    await db.prepare("UPDATE ms_exam_attempts SET max_score = ? WHERE id = ?").bind(qs.length, Number(att.id)).run();
    const dl = examDeadline(e, String(att.started_at || nowIso()));
    return jsonOut({
      exam: { id: Number(e.id), title: String(e.title || ""), subject: String(e.subject || ""), durationMin: Number(e.duration_min || 20) },
      deadline: dl.toISOString(),
      now: new Date().toISOString(),
      questions: qs.map((q) => ({ id: q.id, qtype: q.qtype, text: q.text, options: q.options })),
    });
  }
  if (path === "/api/ms/student/exams/submit" && request.method === "POST" && isStudent) {
    const body = (await request.json().catch(() => ({}))) as any;
    const e = await examLoad(Number(body.examId || 0));
    if (!e) return jsonOut({ error: "آزمون یافت نشد." }, 404);
    const stId = Number(tok.studentId || 0);
    const att: any = await db.prepare("SELECT * FROM ms_exam_attempts WHERE exam_id = ? AND student_id = ?").bind(Number(e.id), stId).first();
    if (!att || String(att.status || "") !== "in_progress") return jsonOut({ error: "آزمون شما قبلاً ثبت شده است." }, 400);
    const qs = await examQuestions(e);
    const answersIn = body.answers && typeof body.answers === "object" ? body.answers : {};
    const answers: any = {};
    for (const q of qs) answers[String(q.id)] = String(answersIn[String(q.id)] ?? "").slice(0, 2000);
    let auto = 0;
    for (const q of qs) {
      if (q.qtype === "text") continue;
      if (answers[String(q.id)] === q.answer) auto++;
    }
    const dl = examDeadline(e, String(att.started_at || nowIso()));
    const late = new Date() > new Date(dl.getTime() + 2 * 60 * 1000);
    const hasText = qs.some((q) => q.qtype === "text");
    const status = hasText ? "submitted" : "graded";
    await db
      .prepare("UPDATE ms_exam_attempts SET answers = ?, auto_score = ?, score = ?, status = ?, late = ?, submitted_at = ? WHERE id = ?")
      .bind(JSON.stringify(answers), auto, auto, status, late ? 1 : 0, nowIso(), Number(att.id))
      .run();
    if (!hasText) {
      await msTgNotifyStudent(db, deps, schoolId, stId, "📝 نمره آزمون «" + String(e.title || "") + "»: " + auto + " از " + qs.length + " ⭐\nاز اپ مدرسه جزئیات را ببین.");
    }
    return jsonOut({ ok: true, score: auto, maxScore: qs.length, late, needsGrading: hasText });
  }
  if (path === "/api/ms/student/exams/result" && request.method === "GET" && (isStudent || isParent)) {
    const stId = Number(tok.studentId || 0);
    const e = await examLoad(Number(url.searchParams.get("examId") || 0));
    if (!e) return jsonOut({ error: "آزمون یافت نشد." }, 404);
    const att: any = await db.prepare("SELECT * FROM ms_exam_attempts WHERE exam_id = ? AND student_id = ?").bind(Number(e.id), stId).first();
    if (!att || String(att.status || "") === "in_progress") return jsonOut({ error: "هنوز پاسخی ثبت نشده است." }, 404);
    const qs = await examQuestions(e);
    let answers: any = {};
    let manual: any = {};
    try { answers = JSON.parse(String(att.answers || "{}")); } catch {}
    try { manual = JSON.parse(String(att.manual_scores || "{}")); } catch {}
    return jsonOut({
      exam: { id: Number(e.id), title: String(e.title || ""), subject: String(e.subject || "") },
      score: Number(att.score || 0), maxScore: qs.length, status: String(att.status || ""), late: Number(att.late || 0) === 1,
      questions: qs.map((q) => {
        const mine = String(answers[String(q.id)] ?? "");
        const manV = manual[String(q.id)];
        return {
          id: q.id, qtype: q.qtype, text: q.text, options: q.options, mine,
          correct: q.qtype !== "text" ? q.answer : "",
          isCorrect: q.qtype !== "text" ? mine === q.answer : null,
          manualScore: manV === undefined ? null : Number(manV),
        };
      }),
    });
  }

  // ==================== 📚 چالش کتاب‌خوانی ====================
  if (path === "/api/ms/student/books" && request.method === "GET" && (isStudent || isParent)) {
    const stId = Number(tok.studentId || 0);
    const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(stId, schoolId).first();
    if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
    const mine = await db.prepare("SELECT * FROM ms_books WHERE school_id = ? AND user_role = 'student' AND user_id = ? ORDER BY id DESC LIMIT 50").bind(schoolId, stId).all();
    const board = await db.prepare("SELECT user_id, user_name, COUNT(*) c, COALESCE(SUM(pages),0) pg, COALESCE(SUM(points),0) pts FROM ms_books WHERE school_id = ? AND class_id = ? AND user_role = 'student' AND status = 'approved' GROUP BY user_id ORDER BY c DESC, pg DESC LIMIT 15").bind(schoolId, Number(st.class_id)).all();
    const shelf = await db.prepare("SELECT user_name, title, author, pages FROM ms_books WHERE school_id = ? AND user_role = 'teacher' AND status = 'approved' ORDER BY id DESC LIMIT 12").bind(schoolId).all();
    return jsonOut({
      mine: ((mine.results || []) as any[]).map((b) => ({ id: Number(b.id), title: b.title, author: b.author, pages: Number(b.pages || 0), minutes: Number(b.minutes || 0), summary: b.summary, status: b.status, points: Number(b.points || 0), feedback: b.feedback || "", date: String(b.created_at || "").split("T")[0] })),
      board: ((board.results || []) as any[]).map((b) => ({ userId: Number(b.user_id), name: b.user_name, books: Number(b.c || 0), pages: Number(b.pg || 0), points: Number(b.pts || 0) })),
      shelf: ((shelf.results || []) as any[]).map((b) => ({ name: b.user_name, title: b.title, author: b.author, pages: Number(b.pages || 0) })),
    });
  }
  if (path === "/api/ms/student/books" && request.method === "POST" && isStudent) {
    const body = (await request.json().catch(() => ({}))) as any;
    const stId = Number(tok.studentId || 0);
    const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(stId, schoolId).first();
    if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
    const title = String(body.title || "").trim();
    if (title.length < 2) return jsonOut({ error: "عنوان کتاب کوتاه است." }, 400);
    const r = await db
      .prepare("INSERT INTO ms_books (school_id, class_id, user_role, user_id, user_name, title, author, pages, minutes, summary, status, created_at) VALUES (?, ?, 'student', ?, ?, ?, ?, ?, ?, ?, 'pending', ?)")
      .bind(schoolId, Number(st.class_id), stId, st.name, title, String(body.author || "").trim(), Number(body.pages || 0) || 0, Number(body.minutes || 0) || 0, String(body.summary || "").trim().slice(0, 600), nowIso())
      .run();
    await msTgNotifyTeachers(db, deps, schoolId, "📚 کتاب جدید در چالش کتاب‌خوانی\n👤 " + st.name + "\n📖 " + title + (String(body.author || "").trim() ? " — " + String(body.author).trim() : "") + "\nبرای تایید و امتیاز، به بخش کتاب‌خوانی در اپ بروید.");
    return jsonOut({ ok: true, id: Number((r as any)?.meta?.last_row_id || 0) });
  }
  if (path === "/api/ms/teacher/books" && request.method === "GET" && (isTeacher || isAdmin)) {
    const tId = Number(tok.teacherId || 0);
    const pend = await db.prepare("SELECT * FROM ms_books WHERE school_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 50").bind(schoolId).all();
    const recent = await db.prepare("SELECT * FROM ms_books WHERE school_id = ? AND status != 'pending' ORDER BY id DESC LIMIT 40").bind(schoolId).all();
    const mine = await db.prepare("SELECT * FROM ms_books WHERE school_id = ? AND user_role = 'teacher' AND user_id = ? ORDER BY id DESC LIMIT 30").bind(schoolId, tId).all();
    const board = await db.prepare("SELECT user_id, user_name, COUNT(*) c, COALESCE(SUM(pages),0) pg FROM ms_books WHERE school_id = ? AND user_role = 'student' AND status = 'approved' GROUP BY user_id ORDER BY c DESC, pg DESC LIMIT 15").bind(schoolId).all();
    const mapB = (b: any) => ({ id: Number(b.id), userRole: b.user_role, userId: Number(b.user_id), userName: b.user_name, title: b.title, author: b.author, pages: Number(b.pages || 0), minutes: Number(b.minutes || 0), summary: b.summary, status: b.status, points: Number(b.points || 0), feedback: b.feedback || "", date: String(b.created_at || "").split("T")[0] });
    return jsonOut({
      pending: ((pend.results || []) as any[]).map(mapB),
      recent: ((recent.results || []) as any[]).map(mapB),
      mine: ((mine.results || []) as any[]).map(mapB),
      board: ((board.results || []) as any[]).map((b) => ({ userId: Number(b.user_id), name: b.user_name, books: Number(b.c || 0), pages: Number(b.pg || 0) })),
    });
  }
  if (path === "/api/ms/teacher/books" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const tId = Number(tok.teacherId || 0);
    const tName = String(tok.name || "معلم");
    const title = String(body.title || "").trim();
    if (title.length < 2) return jsonOut({ error: "عنوان کتاب کوتاه است." }, 400);
    const r = await db
      .prepare("INSERT INTO ms_books (school_id, class_id, user_role, user_id, user_name, title, author, pages, minutes, summary, status, created_at) VALUES (?, 0, 'teacher', ?, ?, ?, ?, ?, ?, ?, 'approved', ?)")
      .bind(schoolId, tId, tName, title, String(body.author || "").trim(), Number(body.pages || 0) || 0, Number(body.minutes || 0) || 0, String(body.summary || "").trim().slice(0, 600), nowIso())
      .run();
    return jsonOut({ ok: true, id: Number((r as any)?.meta?.last_row_id || 0) });
  }
  if (path === "/api/ms/teacher/books/approve" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const b: any = await db.prepare("SELECT * FROM ms_books WHERE id = ? AND school_id = ?").bind(Number(body.id || 0), schoolId).first();
    if (!b) return jsonOut({ error: "کتاب یافت نشد." }, 404);
    const approve = body.approve !== false;
    const pts = Math.max(0, msNum(body.points) || 0);
    const fb = String(body.feedback || "").trim();
    await db.prepare("UPDATE ms_books SET status = ?, points = ?, feedback = ? WHERE id = ?").bind(approve ? "approved" : "rejected", approve ? pts : 0, fb, Number(b.id)).run();
    if (approve && String(b.summary || "").trim().length > 40) {
      await db
        .prepare("INSERT INTO ms_read_passages (school_id, class_id, title, author, passage, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(schoolId, Number(b.class_id || 0), String(b.title || ""), String(b.author || ""), String(b.summary || "").trim().slice(0, 3000), String(b.user_name || ""), nowIso())
        .run();
    }
    if (approve && pts > 0 && String(b.user_role) === "student") {
      await db
        .prepare("INSERT INTO ms_points (school_id, class_id, student_id, delta, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(schoolId, Number(b.class_id || 0), Number(b.user_id), pts, "چالش کتاب‌خوانی: " + String(b.title || "").slice(0, 40), "معلم", nowIso())
        .run();
      await msSyncLegacyScore(db, Number(b.user_id), pts);
      await msTgNotifyStudent(db, deps, schoolId, Number(b.user_id), "📚 کتاب «" + String(b.title || "") + "» تایید شد! (+" + pts + " ⭐)" + (fb ? "\n💬 " + fb : ""));
    } else if (!approve && String(b.user_role) === "student") {
      await msTgNotifyStudent(db, deps, schoolId, Number(b.user_id), "📗 ثبت کتاب «" + String(b.title || "") + "» تایید نشد." + (fb ? "\n💬 " + fb : ""));
    }
    return jsonOut({ ok: true });
  }
  if (path === "/api/ms/teacher/books/delete" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    await db.prepare("DELETE FROM ms_books WHERE id = ? AND school_id = ?").bind(Number(body.id || 0), schoolId).run();
    return jsonOut({ ok: true });
  }

  // ==================== ✨ ساخت سوال با هوش مصنوعی ====================
  if (path === "/api/ms/teacher/ai/providers" && request.method === "GET" && (isTeacher || isAdmin)) {
    const keys = await db.prepare("SELECT provider FROM ms_ai_keys WHERE api_key != ''").all();
    const have = new Set(((keys.results || []) as any[]).map((k) => String(k.provider)));
    return jsonOut({
      providers: [
        { id: "auto", name: "✨ هوش سامانه (رایگان — پیش‌فرض)", available: true },
        { id: "gemini", name: "Google Gemini (رایگان)", available: have.has("gemini") },
        { id: "openrouter", name: "OpenRouter (رایگان)", available: have.has("openrouter") },
      ],
      note: "سرویس‌های پولی (مثل Claude) پشتیبانی نمی‌شوند — فقط نسخه‌های رایگان.",
    });
  }
  if (path === "/api/ms/super/ai-keys" && request.method === "GET") {
    if (!isSuper) return jsonOut({ error: "دسترسی ندارید." }, 403);
    const rows = await db.prepare("SELECT provider, updated_at FROM ms_ai_keys").all();
    return jsonOut({ keys: (rows.results || []).map((r: any) => ({ provider: r.provider, hasKey: Boolean(r.api_key), updatedAt: r.updated_at })) });
  }
  if (path === "/api/ms/super/ai-keys" && request.method === "POST") {
    if (!isSuper) return jsonOut({ error: "دسترسی ندارید." }, 403);
    const body = (await request.json().catch(() => ({}))) as any;
    const provider = String(body.provider || "").trim();
    if (!["gemini", "openrouter"].includes(provider)) return jsonOut({ error: "سرویس نامعتبر است." }, 400);
    await db.prepare("INSERT INTO ms_ai_keys (provider, api_key, updated_at) VALUES (?, ?, ?) ON CONFLICT(provider) DO UPDATE SET api_key = excluded.api_key, updated_at = excluded.updated_at").bind(provider, String(body.key || "").trim(), nowIso()).run();
    return jsonOut({ ok: true });
  }
  if (path === "/api/ms/teacher/exams/ai-generate" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const provider = String(body.provider || "auto");
    const subject = String(body.subject || "").trim();
    const topic = String(body.topic || "").trim();
    const grade = String(body.grade || "").trim();
    const count = Math.max(1, Math.min(10, Number(body.count || 5)));
    const kinds = (Array.isArray(body.kinds) ? body.kinds : ["mcq", "tf"]).map(String);
    if (!topic && !subject) return jsonOut({ error: "درس یا موضوع را وارد کنید." }, 400);
    let key = "";
    if (provider === "gemini" || provider === "openrouter") {
      const kr: any = await db.prepare("SELECT api_key FROM ms_ai_keys WHERE provider = ?").bind(provider).first();
      key = String(kr?.api_key || "");
      if (!key) return jsonOut({ error: "کلید رایگان این سرویس هنوز تنظیم نشده است." }, 400);
    }
    const kindFa = kinds.includes("mcq") && kinds.includes("tf") ? "ترکیبی از چهارگزینه‌ای و درست/نادرست" : kinds.includes("tf") ? "درست/نادرست" : "چهارگزینه‌ای";
    const sysP = "تو یک طراح سوال دقیق برای مدرسه‌ی ابتدایی ایران هستی. فقط و فقط JSON خروجی بده، بدون هیچ متن اضافه.";
    const userP = "برای " + (grade ? "پایه‌ی " + grade + " " : "") + "درس " + (subject || "عمومی") + "، درباره‌ی «" + (topic || subject) + "» دقیقاً " + count + " سوال " + kindFa + " طرح کن. خروجی فقط JSON با این ساختار: {\"questions\":[{\"qtype\":\"mcq\",\"text\":\"...\",\"options\":[...4...],\"answer\":1},{...tf...}]}. برای mcq فیلد answer ایندکس عددی گزینه‌ی درست (0 تا 3) و برای tf مقدار true یا false. متن سوال‌ها فارسی روان و کاملاً مرتبط با موضوع باشد؛ هیچ سوال حاشیه‌ای نساز. از نمادهای LaTeX و علامت دلار استفاده نکن؛ کسرها را ساده بنویس (مثلاً 2/3).";
    let raw = "";
    try {
      raw = await msAiCall(deps as any, db, provider, sysP, userP);
    } catch (eA) {
      return jsonOut({ error: "خطا در ارتباط با هوش مصنوعی: " + String((eA as any)?.message || eA).slice(0, 140) }, 502);
    }
    let questions: any[] = [];
    try {
      const i1 = raw.indexOf("{");
      const i2 = raw.lastIndexOf("}");
      const parsed = JSON.parse(i1 >= 0 && i2 > i1 ? raw.slice(i1, i2 + 1) : raw);
      questions = (Array.isArray(parsed) ? parsed : parsed.questions || []).map((q: any) => {
        const qtype = ["mcq", "tf"].includes(String(q.qtype)) ? String(q.qtype) : "mcq";
        const opts = (Array.isArray(q.options) ? q.options : []).map((o: any) => String(o ?? "").trim()).slice(0, 4);
        while (opts.length < 4) opts.push("");
        let answer = q.answer;
        if (qtype === "mcq") {
          const ai2 = Number(answer);
          answer = isFinite(ai2) && ai2 >= 0 && ai2 <= 3 && opts[ai2] ? String(ai2) : "0";
        } else {
          answer = String(answer) === "false" ? "false" : "true";
        }
        return { qtype, text: String(q.text || "").trim(), options: qtype === "mcq" ? opts : ["درست", "نادرست"], answer };
      }).filter((q: any) => q.text.length >= 3);
    } catch (eP) {
      return jsonOut({ error: "پاسخ هوش مصنوعی قابل تفسیر نبود؛ دوباره تلاش کنید." }, 502);
    }
    if (!questions.length) return jsonOut({ error: "هوش مصنوعی سوالی تولید نکرد؛ موضوع را دقیق‌تر بنویسید." }, 502);
    return jsonOut({ ok: true, questions });
  }

  // ==================== 📖 آزمون خواندن (خلاصه + سوال هوش مصنوعی) ====================
  if (path === "/api/ms/student/read" && request.method === "GET" && (isStudent || isParent)) {
    const stId = Number(tok.studentId || 0);
    const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(stId, schoolId).first();
    if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
    const ps = await db.prepare("SELECT id, title, author, translator, passage, added_by FROM ms_read_passages WHERE school_id = ? ORDER BY id DESC LIMIT 30").bind(schoolId).all();
    const qs = await db.prepare("SELECT passage_id, score, total, finished_at FROM ms_read_quizzes WHERE school_id = ? AND student_id = ?").bind(schoolId, stId).all();
    const doneMap = new Map<number, any>();
    for (const q of ((qs.results || []) as any[])) {
      doneMap.set(Number(q.passage_id), { score: Number(q.score || 0), total: Number(q.total || 0), finished: Boolean(String(q.finished_at || "")) });
    }
    return jsonOut({
      passages: ((ps.results || []) as any[]).map((x) => ({
        id: Number(x.id), title: x.title, author: x.author, translator: x.translator || "", addedBy: x.added_by,
        excerpt: String(x.passage || "").slice(0, 220),
        myQuiz: doneMap.get(Number(x.id)) || null,
      })),
    });
  }
  if (path === "/api/ms/student/read/passage" && request.method === "GET" && (isStudent || isParent || isTeacher || isAdmin)) {
    const pid = Number((new URL(request.url)).searchParams.get("id") || 0);
    const x: any = await db.prepare("SELECT id, title, author, translator, passage, added_by FROM ms_read_passages WHERE id = ? AND school_id = ?").bind(pid, schoolId).first();
    if (!x) return jsonOut({ error: "خلاصه یافت نشد." }, 404);
    return jsonOut({ passage: { id: Number(x.id), title: x.title, author: x.author, translator: x.translator || "", passage: x.passage, addedBy: x.added_by } });
  }
  if (path === "/api/ms/student/read/start" && request.method === "POST" && (isStudent || isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const stId = Number(tok.studentId || 0);
    const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(stId, schoolId).first();
    if (!st && isStudent) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
    const pid = Number(body.passageId || 0);
    const x: any = await db.prepare("SELECT * FROM ms_read_passages WHERE id = ? AND school_id = ?").bind(pid, schoolId).first();
    if (!x) return jsonOut({ error: "خلاصه یافت نشد." }, 404);
    const passageText = String(x.passage || "").slice(0, 3000);
    let questions: any[] = [];
    let fromCache = false;
    try {
      const cached = JSON.parse(String(x.questions_def || "[]"));
      if (Array.isArray(cached)) questions = cached.filter((q: any) => q && q.text && Array.isArray(q.options) && q.options.length === 4);
    } catch (eC) { questions = []; }
    if (questions.length < 2) {
      try {
        const share: any = await db.prepare("SELECT questions FROM ms_read_quizzes WHERE passage_id = ? AND student_id = -1").bind(pid).first();
        const cached2 = JSON.parse(String(share?.questions || "[]"));
        if (Array.isArray(cached2)) questions = cached2.filter((q: any) => q && q.text && Array.isArray(q.options) && q.options.length === 4);
      } catch (eC2) { questions = []; }
    }
    fromCache = questions.length >= 2;
    if (questions.length < 2) {
    const sysP = "تو یک طراح سوال دقیق درک مطلب برای دانش‌آموزان ابتدایی ایران هستی. سوال‌ها فقط و فقط از متن داده‌شده ساخته می‌شوند، نه از دانش بیرونی. فقط JSON خروجی بده.";
    const userP = "از متن خلاصه‌ی کتاب زیر دقیقاً 4 سوال چهارگزینه‌ای فارسی بساز. خروجی فقط JSON با این ساختار: {\"questions\":[{\"text\":\"...\",\"options\":[...4 گزینه...],\"answer\":0}]}. فیلد answer ایندکس عددی گزینه‌ی درست (0 تا 3). چهار گزینه هم‌اندازه و معقول باشد؛ سوال‌ها کاملاً به متن وابسته باشند. متن:" + String.fromCharCode(10, 10) + passageText;
    let raw = "";
    try {
      raw = await msAiCall(deps as any, db, "auto", sysP, userP);
    } catch (eA) {
      return jsonOut({ error: "خطا در ساخت سوال‌ها: " + String((eA as any)?.message || eA).slice(0, 140) }, 502);
    }
    try {
      const i1 = raw.indexOf("{");
      const i2 = raw.lastIndexOf("}");
      const parsed = JSON.parse(i1 >= 0 && i2 > i1 ? raw.slice(i1, i2 + 1) : raw);
      questions = (Array.isArray(parsed) ? parsed : parsed.questions || []).map((q: any) => {
        const opts = (Array.isArray(q.options) ? q.options : []).map((o: any) => String(o ?? "").trim()).slice(0, 4);
        while (opts.length < 4) opts.push("");
        const ai2 = Number(q.answer);
        const answer = isFinite(ai2) && ai2 >= 0 && ai2 <= 3 && opts[ai2] ? String(ai2) : "0";
        return { text: String(q.text || "").trim(), options: opts, answer };
      }).filter((q: any) => q.text.length >= 3);
    } catch (eP) {
      return jsonOut({ error: "پاسخ هوش مصنوعی قابل تفسیر نبود؛ دوباره تلاش کنید." }, 502);
    }
    if (questions.length < 2) return jsonOut({ error: "هوش مصنوعی سوال کافی نساخت؛ دوباره تلاش کنید." }, 502);
      const qJson = JSON.stringify(questions);
      try { await db.prepare("UPDATE ms_read_passages SET questions_def = ? WHERE id = ?").bind(qJson, pid).run(); } catch (eU) {}
      try {
        await db
          .prepare("INSERT INTO ms_read_quizzes (school_id, class_id, passage_id, student_id, questions, answers, chosen, score, total, created_at) VALUES (?, 0, ?, -1, ?, '[]', '[]', 0, 0, ?) ON CONFLICT(passage_id, student_id) DO UPDATE SET questions = excluded.questions")
          .bind(schoolId, pid, qJson, nowIso())
          .run();
      } catch (eS) {}
    }
    const total = questions.length;
    await db
      .prepare("INSERT INTO ms_read_quizzes (school_id, class_id, passage_id, student_id, questions, answers, chosen, score, total, created_at) VALUES (?, ?, ?, ?, ?, '[]', '[]', 0, ?, ?) ON CONFLICT(passage_id, student_id) DO UPDATE SET questions = excluded.questions, answers = excluded.answers, chosen = '[]', score = 0, total = excluded.total, created_at = excluded.created_at, finished_at = ''")
      .bind(schoolId, st ? Number(st.class_id || 0) : 0, pid, stId, JSON.stringify(questions), total, nowIso())
      .run();
    return jsonOut({ ok: true, total, fromCache, questions: questions.map((q) => ({ text: q.text, options: q.options })) });
  }
  if (path === "/api/ms/student/read/submit" && request.method === "POST" && (isStudent || isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const stId = Number(tok.studentId || 0);
    const pid = Number(body.passageId || 0);
    const qz: any = await db.prepare("SELECT * FROM ms_read_quizzes WHERE passage_id = ? AND student_id = ? AND school_id = ?").bind(pid, stId, schoolId).first();
    if (!qz) return jsonOut({ error: "آزمونی شروع نشده است." }, 404);
    let questions: any[] = [];
    try { questions = JSON.parse(String(qz.questions || "[]")); } catch (e) { questions = []; }
    const chosen: number[] = (Array.isArray(body.answers) ? body.answers : []).map((v: any) => Number(v));
    let score = 0;
    const review = questions.map((q, i2) => {
      const ch = isFinite(chosen[i2]) ? chosen[i2] : -1;
      const correct = Number(q.answer);
      const isCorrect = ch === correct;
      if (isCorrect) score++;
      return { text: q.text, options: q.options, chosen: ch, answer: correct, isCorrect };
    });
    const total = questions.length;
    await db
      .prepare("UPDATE ms_read_quizzes SET chosen = ?, score = ?, finished_at = ? WHERE id = ?")
      .bind(JSON.stringify(chosen), score, nowIso(), Number(qz.id))
      .run();
    return jsonOut({ ok: true, score, total, review });
  }
  if (path === "/api/ms/teacher/read" && request.method === "GET" && (isTeacher || isAdmin)) {
    const ps = await db.prepare("SELECT id, title, author, translator, added_by, LENGTH(passage) plen, LENGTH(COALESCE(questions_def, '')) qlen FROM ms_read_passages WHERE school_id = ? ORDER BY id DESC LIMIT 30").bind(schoolId).all();
    const qz = await db.prepare("SELECT q.passage_id, q.student_id, q.score, q.total, q.finished_at, s.name FROM ms_read_quizzes q LEFT JOIN ms_students s ON s.id = q.student_id WHERE q.school_id = ? AND q.finished_at != '' AND q.student_id > 0 ORDER BY q.id DESC LIMIT 60").bind(schoolId).all();
    return jsonOut({
      passages: ((ps.results || []) as any[]).map((x) => ({ id: Number(x.id), title: x.title, author: x.author, translator: x.translator || "", addedBy: x.added_by, plen: Number(x.plen || 0), qlen: Number(x.qlen || 0) })),
      results: ((qz.results || []) as any[]).map((x) => ({ passageId: Number(x.passage_id), studentId: Number(x.student_id), studentName: x.name || "", score: Number(x.score || 0), total: Number(x.total || 0) })),
    });
  }
  if (path === "/api/ms/teacher/read/add" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const title = String(body.title || "").trim();
    const passage = String(body.passage || "").trim();
    if (title.length < 2) return jsonOut({ error: "عنوان کوتاه است." }, 400);
    if (passage.length < 60) return jsonOut({ error: "متن خلاصه باید حداقل ۶۰ حرف باشد." }, 400);
    const r = await db
      .prepare("INSERT INTO ms_read_passages (school_id, class_id, title, author, translator, passage, added_by, created_at) VALUES (?, 0, ?, ?, ?, ?, ?, ?)")
      .bind(schoolId, title, String(body.author || "").trim(), String(body.translator || "").trim(), passage.slice(0, 3000), String(tok.name || "معلم"), nowIso())
      .run();
    await msTgBroadcast(db, deps, schoolId, "📖 خلاصه‌ی کتاب جدید در چالش کتاب‌خوانی: «" + title + "»" + String.fromCharCode(10) + "بخوانید و در آزمون خواندن شرکت کنید! 📝");
    return jsonOut({ ok: true, id: Number((r as any)?.meta?.last_row_id || 0) });
  }
  if (path === "/api/ms/teacher/read/delete" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const pid = Number(body.id || 0);
    await db.prepare("DELETE FROM ms_read_quizzes WHERE passage_id = ? AND school_id = ?").bind(pid, schoolId).run();
    await db.prepare("DELETE FROM ms_read_passages WHERE id = ? AND school_id = ?").bind(pid, schoolId).run();
    return jsonOut({ ok: true });
  }

  // ==================== ✨ کتاب پیشنهادی هوش مصنوعی ====================
  if (path === "/api/ms/student/read/ai-book" && request.method === "POST" && (isStudent || isTeacher || isAdmin)) {
    const sysP = "تو کارشناس کتاب‌خوانی مدارس ایران هستی. فقط JSON خروجی بده، بدون هیچ متن اضافه.";
    const userP = "یک کتاب واقعی و مناسب دانش‌آموزان دبستان ایران (پایه 4 تا 6) انتخاب کن و معرفی کن. شرایط: نام دقیق و واقعی کتاب، نویسنده‌ی واقعی، و اگر اثر ترجمه است نام مترجم شناخته‌شده‌ی فارسی را بنویس (اگر اثر ایرانی است مترجم را - بگذار). سپس خلاصه‌ای جذاب و روان بین 600 تا 1100 حرف بنویس که دانش‌آموز با خواندنش فضای داستان و پیام کتاب را بفهمد؛ آخر داستان را لو نده. خروجی فقط JSON با این ساختار: {\"title\":\"...\",\"author\":\"...\",\"translator\":\"...\",\"summary\":\"...\",\"questions\":[{\"text\":\"...\",\"options\":[...4 گزینه...],\"answer\":0}]}}. فیلد questions دقیقاً 4 سوال چهارگزینه‌ای از همان خلاصه باشد (answer ایندکس گزینه‌ی درست از 0 تا 3).";
    let raw = "";
    try {
      raw = await msAiCall(deps as any, db, "auto", sysP, userP);
    } catch (eA) {
      return jsonOut({ error: "خطا در ارتباط با هوش مصنوعی: " + String((eA as any)?.message || eA).slice(0, 140) }, 502);
    }
    let book: any = null;
    try {
      const i1 = raw.indexOf("{");
      const i2 = raw.lastIndexOf("}");
      book = JSON.parse(i1 >= 0 && i2 > i1 ? raw.slice(i1, i2 + 1) : raw);
    } catch (eP) {
      return jsonOut({ error: "پاسخ هوش مصنوعی قابل تفسیر نبود؛ دوباره تلاش کنید." }, 502);
    }
    const title = String(book?.title || "").trim();
    const author = String(book?.author || "").trim();
    const translator = String(book?.translator || "").trim().replace(/^-$/, "");
    const summary = String(book?.summary || "").trim();
    if (title.length < 2 || author.length < 2 || summary.length < 200) {
      return jsonOut({ error: "هوش مصنوعی معرفی کاملی برنگرداند؛ دوباره تلاش کنید." }, 502);
    }
    let aiQuestions: any[] = [];
    try {
      const rawQs = Array.isArray(book?.questions) ? book.questions : [];
      aiQuestions = rawQs.map((q: any) => {
        const opts = (Array.isArray(q.options) ? q.options : []).map((o: any) => String(o ?? "").trim()).slice(0, 4);
        while (opts.length < 4) opts.push("");
        const ai2 = Number(q.answer);
        const answer = isFinite(ai2) && ai2 >= 0 && ai2 <= 3 && opts[ai2] ? String(ai2) : "0";
        return { text: String(q.text || "").trim(), options: opts, answer };
      }).filter((q: any) => q.text.length >= 3 && q.options.length === 4);
    } catch (eQ) { aiQuestions = []; }
    const qDef = aiQuestions.length >= 2 ? JSON.stringify(aiQuestions) : "";
    const dup: any = await db
      .prepare("SELECT id, passage FROM ms_read_passages WHERE school_id = ? AND title = ? AND added_by = '🤖 هوش مصنوعی'")
      .bind(schoolId, title)
      .first();
    let pid = Number(dup?.id || 0);
    if (pid) {
      return jsonOut({ ok: true, id: pid, isNew: false, book: { id: pid, title, author, translator, passage: String(dup?.passage || summary), addedBy: "🤖 هوش مصنوعی" } });
    }
    const r = await db
      .prepare("INSERT INTO ms_read_passages (school_id, class_id, title, author, translator, passage, questions_def, added_by, created_at) VALUES (?, 0, ?, ?, ?, ?, ?, '🤖 هوش مصنوعی', ?)")
      .bind(schoolId, title, author, translator, summary.slice(0, 3000), qDef, nowIso())
      .run();
    pid = Number((r as any)?.meta?.last_row_id || 0);
    return jsonOut({ ok: true, id: pid, isNew: true, book: { id: pid, title, author, translator, passage: summary, addedBy: "🤖 هوش مصنوعی" } });
  }

  // ==================== پنل مدیر مدرسه ====================
  if (isAdmin) {
    if (path === "/api/ms/admin/classes" && request.method === "GET") {
      const rows = await db
        .prepare("SELECT * FROM ms_classes WHERE school_id = ? ORDER BY grade_name, class_name")
        .bind(schoolId)
        .all();
      const out: any[] = [];
      for (const c of (rows.results || []) as any[]) {
        const cnt = (await db.prepare("SELECT COUNT(*) c FROM ms_students WHERE class_id = ?").bind(Number(c.id)).first()) as any;
        out.push({ id: Number(c.id), grade: c.grade_name, name: c.class_name, label: classLabel(c), studentCount: Number(cnt?.c || 0), joinCode: await ensureJoinCode(db, c) });
      }
      return jsonOut({ classes: out });
    }

    if (path === "/api/ms/admin/classes" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const grade = String(body.gradeName || "").trim();
      const name = String(body.className || "").trim();
      if (!grade || !name) return jsonOut({ error: "نام پایه و کلاس را وارد کنید." }, 400);
      const ex = await db
        .prepare("SELECT id FROM ms_classes WHERE school_id = ? AND grade_name = ? AND class_name = ?")
        .bind(schoolId, grade, name)
        .first();
      if (ex) return jsonOut({ error: "این کلاس قبلاً ثبت شده است." }, 400);
      const joinCode = String(Math.floor(100000 + Math.random() * 900000));
      const r = await db
        .prepare("INSERT INTO ms_classes (school_id, grade_name, class_name, join_code, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(schoolId, grade, name, joinCode, nowIso())
        .run();
      return jsonOut({ ok: true, id: Number(r.meta?.last_row_id || 0), joinCode });
    }

    if (path === "/api/ms/admin/classes/delete" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const id = Number(body.id || 0);
      const cnt = (await db.prepare("SELECT COUNT(*) c FROM ms_students WHERE class_id = ?").bind(id).first()) as any;
      if (Number(cnt?.c || 0) > 0) return jsonOut({ error: "این کلاس دانش‌آموز دارد؛ ابتدا دانش‌آموزان را جابه‌جا کنید." }, 400);
      await db.prepare("DELETE FROM ms_classes WHERE id = ? AND school_id = ?").bind(id, schoolId).run();
      return jsonOut({ ok: true });
    }

    if (path === "/api/ms/admin/teachers" && request.method === "GET") {
      const rows = await db
        .prepare("SELECT * FROM ms_teachers WHERE school_id = ? ORDER BY name")
        .bind(schoolId)
        .all();
      const classes = await db.prepare("SELECT * FROM ms_classes WHERE school_id = ? ORDER BY grade_name, class_name").bind(schoolId).all();
      return jsonOut({
        teachers: (rows.results || []).map((t: any) => ({
          id: Number(t.id),
          name: t.name,
          username: t.username,
          password: t.password,
          subjects: parseSubjects(t.subjects),
        })),
        classes: (classes.results || []).map((c: any) => ({ id: Number(c.id), label: classLabel(c) })),
      });
    }

    if (path === "/api/ms/admin/teachers" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const name = String(body.name || "").trim();
      const username = String(body.username || "").trim();
      const password = String(body.password || "").trim();
      if (name.length < 3 || !username || password.length < 4) {
        return jsonOut({ error: "نام، نام کاربری و رمز (حداقل ۴ کاراکتر) لازم است." }, 400);
      }
      const tCnt = (await db.prepare("SELECT COUNT(*) c FROM ms_teachers WHERE school_id = ?").bind(schoolId).first()) as any;
      if (Number(tCnt?.c || 0) >= Number(schoolRow.max_teachers || 30)) {
        return jsonOut({ error: "سقف تعداد معلمان مدرسه پر شده است؛ با مدیر ارشد تماس بگیرید." }, 400);
      }
      const ex = await db
        .prepare("SELECT id FROM ms_teachers WHERE school_id = ? AND username = ?")
        .bind(schoolId, username)
        .first();
      if (ex) return jsonOut({ error: "این نام کاربری قبلاً ثبت شده است." }, 400);
      const r = await db
        .prepare("INSERT INTO ms_teachers (school_id, name, username, password, subjects, national_id, created_at) VALUES (?, ?, ?, ?, '{}', ?, ?)")
        .bind(schoolId, name, username, password, username, nowIso())
        .run();
      return jsonOut({ ok: true, id: Number(r.meta?.last_row_id || 0) });
    }

    if (path === "/api/ms/admin/teachers/assign" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const id = Number(body.teacherId || 0);
      const subjects = body.subjects && typeof body.subjects === "object" ? body.subjects : {};
      const clean: Record<string, string> = {};
      for (const [k, v] of Object.entries(subjects)) {
        const cid = Number(k);
        const subj = String(v || "").trim();
        if (cid && subj) {
          const cls = await db.prepare("SELECT id FROM ms_classes WHERE id = ? AND school_id = ?").bind(cid, schoolId).first();
          if (cls) clean[String(cid)] = subj;
        }
      }
      const r = await db
        .prepare("UPDATE ms_teachers SET subjects = ? WHERE id = ? AND school_id = ?")
        .bind(JSON.stringify(clean), id, schoolId)
        .run();
      if (!r.meta || r.meta.changes === 0) {
        const chk = await db.prepare("SELECT id FROM ms_teachers WHERE id = ? AND school_id = ?").bind(id, schoolId).first();
        if (!chk) return jsonOut({ error: "معلم یافت نشد." }, 404);
      }
      return jsonOut({ ok: true });
    }

    if (path === "/api/ms/admin/teachers/reset" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const id = Number(body.teacherId || 0);
      const password = String(body.password || "").trim();
      if (password.length < 4) return jsonOut({ error: "رمز جدید حداقل ۴ کاراکتر باشد." }, 400);
      await db.prepare("UPDATE ms_teachers SET password = ? WHERE id = ? AND school_id = ?").bind(password, id, schoolId).run();
      return jsonOut({ ok: true });
    }

    if (path === "/api/ms/admin/teachers/delete" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      await db.prepare("DELETE FROM ms_teachers WHERE id = ? AND school_id = ?").bind(Number(body.id || 0), schoolId).run();
      return jsonOut({ ok: true });
    }

    if (path === "/api/ms/admin/students" && request.method === "GET") {
      const cid = Number(url.searchParams.get("classId") || 0);
      let rows: any[];
      if (cid) {
        rows = (
          await db
            .prepare("SELECT * FROM ms_students WHERE school_id = ? AND class_id = ? ORDER BY name")
            .bind(schoolId, cid)
            .all()
        ).results || [];
      } else {
        rows = (
          await db.prepare("SELECT * FROM ms_students WHERE school_id = ? ORDER BY name").bind(schoolId).all()
        ).results || [];
      }
      const classes = await db.prepare("SELECT * FROM ms_classes WHERE school_id = ? ORDER BY grade_name, class_name").bind(schoolId).all();
      const classMap: Record<number, string> = {};
      for (const c of (classes.results || []) as any[]) classMap[Number(c.id)] = classLabel(c);
      return jsonOut({
        students: rows.map((s: any) => ({
          id: Number(s.id),
          classId: Number(s.class_id),
          classLabel: classMap[Number(s.class_id)] || "",
          name: s.name,
          studentCode: s.student_code,
          pin: s.student_pin,
          parentCode: s.parent_code,
          tgId: s.tg_id || "",
        })),
        classes: (classes.results || []).map((c: any) => ({ id: Number(c.id), label: classLabel(c) })),
      });
    }

    if (path === "/api/ms/admin/students" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const name = String(body.name || "").trim();
      const classId = Number(body.classId || 0);
      if (name.length < 3 || !classId) return jsonOut({ error: "نام دانش‌آموز و کلاس لازم است." }, 400);
      const cls = await db.prepare("SELECT id FROM ms_classes WHERE id = ? AND school_id = ?").bind(classId, schoolId).first();
      if (!cls) return jsonOut({ error: "کلاس یافت نشد." }, 404);
      const sCnt = (await db.prepare("SELECT COUNT(*) c FROM ms_students WHERE school_id = ?").bind(schoolId).first()) as any;
      if (Number(sCnt?.c || 0) >= Number(schoolRow.max_students || 300)) {
        return jsonOut({ error: "سقف تعداد دانش‌آموزان مدرسه پر شده است؛ با مدیر ارشد تماس بگیرید." }, 400);
      }
      const pin = deps.normalizeDigits(String(body.pin || "1234")).trim() || "1234";
      const studentCode = await genUniqueCode(db, "student_code", 6);
      const parentCode = await genUniqueCode(db, "parent_code", 6);
      const r = await db
        .prepare(
          "INSERT INTO ms_students (school_id, class_id, name, student_code, student_pin, parent_code, tg_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
        )
        .bind(schoolId, classId, name, studentCode, pin, parentCode, String(body.tgId || "").trim(), nowIso())
        .run();
      return jsonOut({ ok: true, id: Number(r.meta?.last_row_id || 0), studentCode, parentCode, pin });
    }

    if (path === "/api/ms/admin/students/bulk" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const text = String(body.text || "").trim();
      if (!text) return jsonOut({ error: "متنی وارد نشده است." }, 400);
      const classes = await db.prepare("SELECT * FROM ms_classes WHERE school_id = ?").bind(schoolId).all();
      const clsList = (classes.results || []) as any[];
      if (clsList.length === 0) return jsonOut({ error: "ابتدا کلاس‌های مدرسه را بسازید." }, 400);

      const norm = (s: string) => deps.normalizeDigits(s).replace(/[ـ\-_.]+/g, " ").replace(/\s+/g, " ").trim();
      const findClass = (labelRaw: string): any | null => {
        const label = norm(labelRaw);
        if (!label) return null;
        let hit = clsList.find((c) => norm(classLabel(c)) === label);
        if (hit) return hit;
        hit = clsList.find((c) => norm(`${c.grade_name} ${c.class_name}`) === label);
        if (hit) return hit;
        hit = clsList.find((c) => norm(c.class_name) === label);
        if (hit) return hit;
        const byGrade = clsList.filter((c) => norm(c.grade_name) === label);
        if (byGrade.length === 1) return byGrade[0];
        return null;
      };

      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const results: any[] = [];
      let sCount = (await db.prepare("SELECT COUNT(*) c FROM ms_students WHERE school_id = ?").bind(schoolId).first()) as any;
      let total = Number(sCount?.c || 0);
      const maxStudents = Number(schoolRow.max_students || 300);

      for (const line of lines) {
        const parts = line.split(/[,;،\t]/).map((p) => p.trim()).filter(Boolean);
        if (parts.length < 2) {
          results.push({ line, ok: false, error: "قالب: نام, نام کلاس" });
          continue;
        }
        let name = parts[0];
        let nationalId = "";
        let bdayBulk = "";
        if (parts.length >= 3 && /^\d{4}\/\d{1,2}\/\d{1,2}$/.test(deps.normalizeDigits(parts[parts.length - 1]).replace(/[-.]/g, "/"))) {
          const rawB = deps.normalizeDigits(parts.pop()).replace(/[-.]/g, "/");
          const pB = rawB.split("/").map(Number);
          try {
            const gB: any = (jalaali as any).toGregorian(pB[0], pB[1], pB[2]);
            bdayBulk = String(gB.gy) + "-" + String(gB.gm).padStart(2, "0") + "-" + String(gB.gd).padStart(2, "0");
          } catch {}
        }
        if (parts.length >= 3 && /^\d{6,}$/.test(deps.normalizeDigits(parts[parts.length - 1]))) {
          nationalId = deps.normalizeDigits(parts.pop());
        }
        let cls: any = null;
        if (parts.length >= 3) {
          cls = findClass(parts[1] + "-" + parts[2]) || findClass(parts[2]) || findClass(parts[1]);
        } else {
          cls = findClass(parts[1]);
        }
        if (!cls) {
          results.push({ line, ok: false, error: `کلاس «${parts[1]}» پیدا نشد` });
          continue;
        }
        if (name.length < 3) {
          results.push({ line, ok: false, error: "نام کوتاه است" });
          continue;
        }
        if (total >= maxStudents) {
          results.push({ line, ok: false, error: "سقف دانش‌آموز مدرسه پر شد" });
          continue;
        }
        const studentCode = await genUniqueCode(db, "student_code", 6);
        const parentCode = await genUniqueCode(db, "parent_code", 6);
        await db
          .prepare(
            "INSERT INTO ms_students (school_id, class_id, name, student_code, student_pin, parent_code, tg_id, national_id, birthday, created_at) VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?)"
          )
          .bind(schoolId, Number(cls.id), name, studentCode, "1234", parentCode, nationalId, bdayBulk, nowIso())
          .run();
        total++;
        results.push({
          line,
          ok: true,
          name,
          classLabel: classLabel(cls),
          studentCode,
          pin: "1234",
          parentCode,
          missingBirthday: !bdayBulk,
        });
      }
      return jsonOut({ ok: true, results });
    }

    if (path === "/api/ms/admin/students/delete" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      await db.prepare("DELETE FROM ms_students WHERE id = ? AND school_id = ?").bind(Number(body.id || 0), schoolId).run();
      return jsonOut({ ok: true });
    }

    if (path === "/api/ms/admin/students/reset" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const id = Number(body.id || 0);
      const studentCode = await genUniqueCode(db, "student_code", 6);
      const parentCode = await genUniqueCode(db, "parent_code", 6);
      await db
        .prepare("UPDATE ms_students SET student_code = ?, parent_code = ?, student_pin = '1234' WHERE id = ? AND school_id = ?")
        .bind(studentCode, parentCode, id, schoolId)
        .run();
      return jsonOut({ ok: true, studentCode, parentCode, pin: "1234" });
    }

    if (path === "/api/ms/admin/points" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const sid = Number(body.studentId || 0);
      const delta = Number(body.delta || 0);
      if (!sid || !delta) return jsonOut({ error: "دانش‌آموز و مقدار امتیاز لازم است." }, 400);
      const st = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(sid, schoolId).first();
      if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
      await db
        .prepare("INSERT INTO ms_points (school_id, class_id, student_id, delta, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(schoolId, Number(st.class_id), sid, delta, String(body.reason || "").trim(), schoolRow.admin_name || "مدیر مدرسه", nowIso())
        .run();
      await msSyncLegacyScore(db, sid, delta);
      return jsonOut({ ok: true });
    }

    if (path === "/api/ms/admin/reports" && request.method === "GET") {
      const today = todayStr();
      const classes = await db.prepare("SELECT * FROM ms_classes WHERE school_id = ? ORDER BY grade_name, class_name").bind(schoolId).all();
      const absenceToday: any[] = [];
      const attendanceWeek: any[] = [];
      const weekAgo = new Date();
      weekAgo.setDate(weekAgo.getDate() - 7);
      const weekStr = weekAgo.toISOString().split("T")[0];

      for (const c of (classes.results || []) as any[]) {
        const cid = Number(c.id);
        const roster = await db.prepare("SELECT id, name FROM ms_students WHERE class_id = ? ORDER BY name").bind(cid).all();
        const att = await db
          .prepare("SELECT student_id, status FROM ms_attendance WHERE class_id = ? AND date = ?")
          .bind(cid, today)
          .all();
        const attMap: Record<number, string> = {};
        for (const a of (att.results || []) as any[]) attMap[Number(a.student_id)] = a.status;
        const notPresent = (roster.results || [])
          .map((s: any) => ({ name: s.name, status: attMap[Number(s.id)] || "ثبت‌نشده" }))
          .filter((x: any) => x.status !== "present");
        if (notPresent.length > 0) {
          absenceToday.push({ classLabel: classLabel(c), students: notPresent });
        }
        const weekAtt = await db
          .prepare("SELECT status FROM ms_attendance WHERE class_id = ? AND date >= ?")
          .bind(cid, weekStr)
          .all();
        const wRows = (weekAtt.results || []) as any[];
        const wPresent = wRows.filter((r) => r.status === "present").length;
        attendanceWeek.push({
          classLabel: classLabel(c),
          marks: wRows.length,
          pct: wRows.length ? Math.round((wPresent / wRows.length) * 100) : -1,
        });
      }

      const teachers = await db.prepare("SELECT * FROM ms_teachers WHERE school_id = ? ORDER BY name").bind(schoolId).all();
      const teacherActivity: any[] = [];
      for (const t of (teachers.results || []) as any[]) {
        const subs = parseSubjects(t.subjects);
        const cids = Object.keys(subs).map(Number);
        let students = 0;
        for (const cid of cids) {
          const cnt = (await db.prepare("SELECT COUNT(*) c FROM ms_students WHERE class_id = ?").bind(cid).first()) as any;
          students += Number(cnt?.c || 0);
        }
        const gCnt = (await db
          .prepare("SELECT COUNT(*) c FROM ms_grades WHERE school_id = ? AND created_by = ?")
          .bind(schoolId, t.name)
          .first()) as any;
        teacherActivity.push({
          name: t.name,
          classes: cids.length,
          students,
          grades: Number(gCnt?.c || 0),
          subjects: Object.values(subs).join("، "),
        });
      }

      return jsonOut({ absenceToday, attendanceWeek, teacherActivity });
    }

    if (path === "/api/ms/admin/settings" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const name = String(body.name || "").trim() || schoolRow.name;
      const city = String(body.city || "").trim();
      const adminName = String(body.adminName || "").trim();
      const botToken = String(body.telegramBotToken || "").trim();
      await db
        .prepare("UPDATE schools SET name = ?, city = ?, admin_name = ?, telegram_bot_token = ? WHERE id = ?")
        .bind(name, city, adminName, botToken, schoolId)
        .run();
      return jsonOut({ ok: true });
    }

    if (path === "/api/ms/admin/password" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      if (String(body.oldPass || "") !== String(schoolRow.admin_pass)) {
        return jsonOut({ error: "رمز فعلی اشتباه است." }, 401);
      }
      const newPass = String(body.newPass || "");
      if (newPass.length < 5) return jsonOut({ error: "رمز جدید حداقل ۵ کاراکتر باشد." }, 400);
      await db.prepare("UPDATE schools SET admin_pass = ? WHERE id = ?").bind(newPass, schoolId).run();
      return jsonOut({ ok: true });
    }
  }

  // ==================== 📚 تکالیف دانش‌آموز / والدین ====================
  if (path === "/api/ms/student/assignments" && request.method === "GET") {
    if (!isStudent && !isParent) return jsonOut({ error: "غیرمجاز" }, 403);
    const stId = Number(tok.studentId || 0);
    const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(stId, schoolId).first();
    if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
    const rows = await db
      .prepare("SELECT * FROM ms_assignments WHERE school_id = ? AND class_id = ? ORDER BY id DESC")
      .bind(schoolId, Number(st.class_id))
      .all();
    const subsRows = await db
      .prepare("SELECT * FROM ms_submissions WHERE student_id = ? ORDER BY id DESC")
      .bind(stId)
      .all();
    const subMap: Record<number, any> = {};
    for (const s of (subsRows.results || []) as any[]) if (Number(s.assignment_id) !== 0) subMap[Number(s.assignment_id)] = s;
    const freeSubs = ((subsRows.results || []) as any[])
      .filter((x) => Number(x.assignment_id) === 0)
      .map((s) => ({
        id: Number(s.id),
        text: s.text,
        photo: s.photo_b64 || "",
            video: s.video_b64 || "",
            audio: s.audio_b64 || "",
        late: Number(s.late) === 1,
        score: s.score !== null && s.score !== undefined ? Number(s.score) : null,
        feedback: s.feedback || "",
        reviewed: Boolean(s.reviewed_at),
        createdAt: String(s.created_at || "").split("T")[0],
      }));
    return jsonOut({
      studentName: st.name,
      freeSubs,
      assignments: (rows.results || []).map((a: any) => {
        const s = subMap[Number(a.id)];
        return {
          id: Number(a.id),
          title: a.title,
          description: a.description,
          dueDate: a.due_date || "",
          subject: a.subject,
          createdAt: String(a.created_at || "").split("T")[0],
          mySubmission: s
            ? {
                text: s.text,
                photo: s.photo_b64 || "",
            video: s.video_b64 || "",
            audio: s.audio_b64 || "",
                late: Number(s.late) === 1,
                score: s.score !== null && s.score !== undefined ? Number(s.score) : null,
                feedback: s.feedback || "",
                reviewed: Boolean(s.reviewed_at),
                createdAt: String(s.created_at || "").split("T")[0],
              }
            : null,
        };
      }),
    });
  }

  if (path === "/api/ms/student/submit" && request.method === "POST") {
    if (!isStudent) return jsonOut({ error: "فقط دانش‌آموز می‌تواند تکلیف ارسال کند." }, 403);
    const body = (await request.json().catch(() => ({}))) as any;
    const aid = Number(body.assignmentId || 0);
    const a: any = await db.prepare("SELECT * FROM ms_assignments WHERE id = ? AND school_id = ?").bind(aid, schoolId).first();
    if (!a) return jsonOut({ error: "تکلیف یافت نشد." }, 404);
    const stId = Number(tok.studentId || 0);
    const st: any = await db
      .prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ? AND class_id = ?")
      .bind(stId, schoolId, Number(a.class_id))
      .first();
    if (!st) return jsonOut({ error: "این تکلیف برای کلاس شما نیست." }, 403);
    const text = String(body.text || "").trim();
    let photo = String(body.photo || "").trim();
    if (photo && (!photo.startsWith("data:image/") || photo.length > 900000)) {
      return jsonOut({ error: "حجم یا نوع تصویر نامعتبر است (حداکثر ۷۰۰ کیلوبایت)." }, 400);
    }
    const video = String(body.video || "").trim();
    if (video && (!video.startsWith("data:video/") || video.length > 2700000))
      return jsonOut({ error: "ویدیو نامعتبر یا حجمش زیاد است (حداکثر ۲ مگابایت — ویدیوی کوتاه بفرستید)." }, 400);
    const audio = String(body.audio || "").trim();
    if (audio && (!audio.startsWith("data:audio/") || audio.length > 2700000))
      return jsonOut({ error: "ویس نامعتبر یا حجمش زیاد است (حداکثر ۲ مگابایت)." }, 400);
    if (!text && !photo && !video && !audio) return jsonOut({ error: "متن یا تصویر یا ویدیو یا ویس تکلیف را وارد کنید." }, 400);
    const existing: any = await db
      .prepare("SELECT * FROM ms_submissions WHERE assignment_id = ? AND student_id = ?")
      .bind(aid, stId)
      .first();
    const wasReviewed = Boolean(existing && existing.reviewed_at);
    const late = a.due_date && todayStr() > String(a.due_date) ? 1 : 0;
    if (existing) {
      await db
        .prepare("UPDATE ms_submissions SET text = ?, photo_b64 = ?, video_b64 = ?, audio_b64 = ?, late = ?, created_at = ?, reviewed_at = NULL WHERE id = ?")
        .bind(text, photo || String(existing.photo_b64 || ""), video || String(existing.video_b64 || ""), audio || String((existing as any).audio_b64 || ""), late, nowIso(), Number(existing.id))
        .run();
    } else {
      await db
        .prepare(
          "INSERT INTO ms_submissions (school_id, assignment_id, student_id, class_id, text, photo_b64, video_b64, audio_b64, late, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        )
        .bind(schoolId, aid, stId, Number(a.class_id), text, photo, video, audio, late, nowIso())
        .run();
    }
    const subIdAsg = Number((existing ? (existing as any).id : 0) || 0);
    await msTgNotifyTeachersMapped(db, deps, schoolId, `${wasReviewed ? "🔄 ارسال مجدد" : "📤"} تکلیف جدید از ${st.name}\n📚 «${a.title}»${late ? " (با تأخیر)" : ""}${text ? "\n📝 " + text.slice(0, 150) : ""}`, "hw", subIdAsg, null,
      photo ? { kind: "photo", b64: photo } : video ? { kind: "video", b64: video } : audio ? { kind: "audio", b64: audio } : null);
    return jsonOut({ ok: true, late: late === 1, resent: wasReviewed });
  }

  // ==================== اطلاعیه‌ها (خواندن برای همه نقش‌های مدرسه) ====================
  if (path === "/api/ms/announcements" && request.method === "GET") {
    let rows: any[];
    if (isTeacher) {
      rows = (await db
        .prepare("SELECT * FROM ms_announcements WHERE school_id = ? AND (audience IN ('all','teachers') OR class_id IS NOT NULL) ORDER BY id DESC LIMIT 20")
        .bind(schoolId)
        .all()).results || [];
    } else if (isAdmin) {
      rows = (await db
        .prepare("SELECT * FROM ms_announcements WHERE school_id = ? ORDER BY id DESC LIMIT 20")
        .bind(schoolId)
        .all()).results || [];
    } else {
      const cid = Number(tok.classId || 0);
      rows = (await db
        .prepare(
          `SELECT * FROM ms_announcements WHERE school_id = ? AND (class_id IS NULL OR class_id = ?) AND audience IN ('all','students') ORDER BY id DESC LIMIT 20`
        )
        .bind(schoolId, cid)
        .all()).results || [];
    }
    return jsonOut({
      announcements: rows.map((a: any) => ({
        title: a.title,
        body: a.body,
        audience: a.audience,
        classId: a.class_id,
        by: a.created_by,
        date: String(a.created_at || "").split("T")[0],
      })),
    });
  }

  // ==================== اطلاعیه (ارسال — معلم یا مدیر) ====================
  if (path === "/api/ms/announce" && request.method === "POST" && isAdmin) {
    const body = (await request.json().catch(() => ({}))) as any;
    const title = String(body.title || "").trim();
    const text = String(body.body || "").trim();
    if (title.length < 2) return jsonOut({ error: "عنوان اطلاعیه کوتاه است." }, 400);
    const cid = body.classId ? Number(body.classId) : null;
    const audience = ["all", "students", "teachers"].includes(body.audience) ? body.audience : "all";
    await db
      .prepare("INSERT INTO ms_announcements (school_id, class_id, audience, title, body, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(schoolId, cid, audience, title, text, schoolRow.admin_name || "مدیر مدرسه", nowIso())
      .run();
    if (audience !== "teachers") await msTgBroadcast(db, deps, schoolId, cid, `📢 اطلاعیه: ${title}\n${text.slice(0, 300)}`);
    return jsonOut({ ok: true });
  }

  // ==================== 🤖 پرسش و پاسخ هوش مصنوعی + کوییز هوشمند ====================
  // ==================== 💬 گفتگوی کلاس ====================
  if (path === "/api/ms/edu/chat" && request.method === "GET" && (isStudent || isTeacher || isAdmin)) {
    let cid = Number(url.searchParams.get("classId") || 0);
    if (isStudent) {
      const st: any = await db
        .prepare("SELECT class_id FROM ms_students WHERE id = ? AND school_id = ?")
        .bind(Number(tok.studentId || 0), schoolId)
        .first();
      if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
      cid = Number(st.class_id);
    } else if (!isAdmin) {
      const t: any = await db
        .prepare("SELECT subjects FROM ms_teachers WHERE id = ? AND school_id = ?")
        .bind(Number(tok.teacherId || 0), schoolId)
        .first();
      const subs = parseSubjects(t ? t.subjects : "{}");
      if (!cid || !(String(cid) in subs)) return jsonOut({ error: "این کلاس در اختیار شما نیست." }, 403);
    }
    if (!cid) return jsonOut({ error: "کلاس انتخاب نشده است." }, 400);
    const rows = await db
      .prepare("SELECT * FROM ms_class_chat WHERE school_id = ? AND class_id = ? ORDER BY id DESC LIMIT 80")
      .bind(schoolId, cid)
      .all();
    const myId = isStudent ? Number(tok.studentId || 0) : 0;
    return jsonOut({
      classId: cid,
      messages: ((rows.results || []) as any[]).reverse().map((m: any) => ({
        id: Number(m.id),
        name: m.sender_name,
        role: m.role,
        text: m.text,
        date: String(m.created_at || "").slice(0, 16).replace("T", " "),
        mine: isStudent ? Number(m.student_id) === myId : true,
      })),
    });
  }
  if (path === "/api/ms/edu/chat" && request.method === "POST" && (isStudent || isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    let cid = Number(body.classId || 0);
    const text = String(body.text || "").trim().slice(0, 500);
    if (!text) return jsonOut({ error: "متن پیام خالی است." }, 400);
    let senderName = "";
    let role = "student";
    let sid = 0;
    if (isStudent) {
      const st: any = await db
        .prepare("SELECT id, class_id, name FROM ms_students WHERE id = ? AND school_id = ?")
        .bind(Number(tok.studentId || 0), schoolId)
        .first();
      if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
      cid = Number(st.class_id);
      senderName = String(st.name || "");
      sid = Number(st.id);
    } else if (isAdmin) {
      senderName = String(tok.name || "مدیر مدرسه");
      role = "admin";
    } else {
      const t: any = await db
        .prepare("SELECT id, name, subjects FROM ms_teachers WHERE id = ? AND school_id = ?")
        .bind(Number(tok.teacherId || 0), schoolId)
        .first();
      const subs = parseSubjects(t ? t.subjects : "{}");
      if (!cid || !(String(cid) in subs)) return jsonOut({ error: "این کلاس در اختیار شما نیست." }, 403);
      senderName = String(t ? t.name : "معلم");
      role = "teacher";
    }
    if (!cid) return jsonOut({ error: "کلاس انتخاب نشده است." }, 400);
    await db
      .prepare("INSERT INTO ms_class_chat (school_id, class_id, student_id, sender_name, role, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(schoolId, cid, sid, senderName, role, text, nowIso())
      .run();
    return jsonOut({ ok: true });
  }
  if (path === "/api/ms/edu/chat/delete" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    await db.prepare("DELETE FROM ms_class_chat WHERE id = ? AND school_id = ?").bind(Number(body.id || 0), schoolId).run();
    return jsonOut({ ok: true });
  }
  // ==================== 🎤 تبدیل صدا به متن ====================
  if (path === "/api/ms/edu/ai/voice" && request.method === "POST" && (isStudent || isParent || isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const audio = String(body.audio || "");
    if (!audio.startsWith("data:audio/") && !audio.startsWith("data:video/webm")) {
      return jsonOut({ error: "فایل صوتی نامعتبر است." }, 400);
    }
    if (audio.length > 1700000) return jsonOut({ error: "صدای ضبط‌شده خیلی طولانی است (حداکثر ۹۰ ثانیه)." }, 400);
    if (!deps.transcribeAudio) return jsonOut({ error: "سرویس تبدیل صدا به متن فعال نیست." }, 501);
    const txt = String((await deps.transcribeAudio(audio)) || "").trim();
    if (!txt) return jsonOut({ error: "متنی از صدا دریافت نشد — واضح‌تر و نزدیک‌تر صحبت کنید." }, 422);
    return jsonOut({ text: txt });
  }
  // ==================== 🔊 تبدیل متن به صدا (TTS رایگان بدون کلید) ====================
  if (path === "/api/ms/edu/tts" && request.method === "POST" && (isStudent || isParent || isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const text = String(body.text || "").trim().slice(0, 1500);
    const lang = String(body.lang || "fa").toLowerCase().startsWith("en") ? "en" : "fa";
    if (!text) return jsonOut({ error: "متن برای پخش لازم است." }, 400);
    if (deps.textToSpeech) {
      try {
        const one = await deps.textToSpeech(text, lang);
        return jsonOut({ clips: one ? [one] : [] });
      } catch (e: any) {
        return jsonOut({ error: "سرویس صدا در دسترس نیست.", clips: [] }, 502);
      }
    }
    // TTS رایگان و بدون کلید (Google Translate) — تکه‌تکه برای متن‌های بلند
    const chunks: string[] = [];
    let rest = text;
    while (rest.length && chunks.length < 10) {
      if (rest.length <= 170) { chunks.push(rest); break; }
      let cut = -1;
      for (const sep of [".", "!", "؟", "?", "\n", "،", ",", " "]) {
        const idx = rest.lastIndexOf(sep, 170);
        if (idx > 60) { cut = idx + 1; break; }
      }
      if (cut < 0) cut = 170;
      chunks.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    const clips: string[] = [];
    for (const ch of chunks) {
      let clip = "";
      try { clip = await edgeTtsClip(ch, lang); } catch {}
      if (!clip && lang === "en") {
        // پشتیبان: Google TTS (فقط انگلیسی — فارسی را ندارد)
        try {
          const ac = new AbortController();
          const tm = setTimeout(() => ac.abort(), 9000);
          const resp = await fetch(
            "https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=" + lang + "&q=" + encodeURIComponent(ch),
            { headers: { "User-Agent": "Mozilla/5.0 (Linux; Android 12)" }, signal: ac.signal }
          ).catch(() => null);
          clearTimeout(tm);
          if (resp && resp.ok) {
            const buf = new Uint8Array(await resp.arrayBuffer());
            let bin = "";
            for (let k = 0; k < buf.length; k++) bin += String.fromCharCode(buf[k]);
            clip = "data:audio/mpeg;base64," + btoa(bin);
          }
        } catch {}
      }
      if (clip) clips.push(clip);
    }
    if (!clips.length) return jsonOut({ error: "سرویس صدا در دسترس نیست؛ بعداً دوباره تلاش کنید.", clips: [] }, 502);
    return jsonOut({ clips });
  }

  if (path === "/api/ms/ai/ask" && request.method === "POST") {
    if (!deps.askAI) return jsonOut({ error: "سرویس هوش مصنوعی در دسترس نیست." }, 503);
    const body = (await request.json().catch(() => ({}))) as any;
    const question = String(body.question || "").trim();
    if (question.length < 2) return jsonOut({ error: "سوال خود را بنویسید." }, 400);
    const res = await deps.askAI(question);
    if (typeof res === "string") return jsonOut({ answer: res, photoUrl: "" });
    return jsonOut({ answer: (res as any)?.text || "پاسخی دریافت نشد.", photoUrl: (res as any)?.photoUrl || "" });
  }

  if (path === "/api/ms/ai/quiz" && request.method === "POST") {
    if (!deps.generateQuiz) return jsonOut({ error: "سرویس هوش مصنوعی در دسترس نیست." }, 503);
    const body = (await request.json().catch(() => ({}))) as any;
    const topic = String(body.topic || "").trim();
    if (topic.length < 2) return jsonOut({ error: "موضوع کوییز را بنویسید." }, 400);
    const count = Math.min(Math.max(Number(body.count || 3), 1), 5);
    // تلاش مجدد خودکار برای پایداری خروجی هوش مصنوعی
    let q: any = null;
    let lastErr = "پاسخ نامعتبر از هوش مصنوعی.";
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await deps.generateQuiz(topic, count).catch((e: any) => String(e?.message || "خطای هوش مصنوعی"));
      if (Array.isArray(res) && res.length > 0) {
        q = res;
        break;
      }
      lastErr = typeof res === "string" ? res : lastErr;
    }
    if (!q) return jsonOut({ error: lastErr }, 502);
    return jsonOut({ questions: q });
  }

  // ==================== آمار اتاق‌های زنده ====================
  if (path === "/api/ms/live-stats" && request.method === "GET") {
    if (!isSuper && !isAdmin) return jsonOut({ error: "غیرمجاز" }, 403);
    const rooms = await getLiveRoomsStats(db);
    return jsonOut({
      rooms: rooms.filter((r: any) => isSuper || r.schoolId === schoolId),
    });
  }

  // ==================== پنل مدیر ارشد ====================
  if (isSuper) {
    if (path === "/api/ms/super/schools" && request.method === "GET") {
      const rows = (await db.prepare("SELECT * FROM schools ORDER BY id DESC").all()).results || [];
      const out: any[] = [];
      for (const s of rows as any[]) {
        const sc = (await db.prepare("SELECT COUNT(*) c FROM ms_students WHERE school_id = ?").bind(Number(s.id)).first()) as any;
        const tc = (await db.prepare("SELECT COUNT(*) c FROM ms_teachers WHERE school_id = ?").bind(Number(s.id)).first()) as any;
        const cc = (await db.prepare("SELECT COUNT(*) c FROM ms_classes WHERE school_id = ?").bind(Number(s.id)).first()) as any;
        out.push({
          id: Number(s.id),
          code: s.code,
          name: s.name,
          city: s.city || "",
          adminName: s.admin_name || "",
          adminUser: s.admin_user,
          adminPass: s.admin_pass,
          plan: s.plan || "trial",
          expiresAt: s.expires_at || "",
          maxStudents: Number(s.max_students || 300),
          maxTeachers: Number(s.max_teachers || 30),
          active: Number(s.active) === 1,
          students: Number(sc?.c || 0),
          teachers: Number(tc?.c || 0),
          classes: Number(cc?.c || 0),
          botTokenSet: Boolean(String(s.telegram_bot_token || "").trim()),
        });
      }
      return jsonOut({ schools: out });
    }

    if (path === "/api/ms/super/schools" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const name = String(body.name || "").trim();
      if (name.length < 3) return jsonOut({ error: "نام مدرسه کوتاه است." }, 400);
      const adminUser = String(body.adminUser || "").trim() || `admin_${randDigits(4)}`;
      const adminPass = String(body.adminPass || "").trim() || randDigits(6);
      const code = await genUniqueCode(db, "code", 4);
      const days = Number(body.days || 30);
      const r = await db
        .prepare(
          `INSERT INTO schools (code, name, city, admin_name, admin_user, admin_pass, telegram_bot_token, plan, expires_at, max_students, max_teachers, active, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
        )
        .bind(
          code,
          name,
          String(body.city || "").trim(),
          String(body.adminName || "").trim(),
          adminUser,
          adminPass,
          String(body.telegramBotToken || "").trim(),
          String(body.plan || "trial"),
          addDaysIso(days),
          Number(body.maxStudents || 300),
          Number(body.maxTeachers || 30),
          nowIso()
        )
        .run();
      return jsonOut({ ok: true, id: Number(r.meta?.last_row_id || 0), code, adminUser, adminPass });
    }

    if (path === "/api/ms/super/schools/update" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const id = Number(body.id || 0);
      const s = await getSchoolRow(db, id);
      if (!s) return jsonOut({ error: "مدرسه یافت نشد." }, 404);
      const plan = body.plan !== undefined ? String(body.plan) : s.plan;
      const expiresAt = body.expiresAt !== undefined ? String(body.expiresAt) : s.expires_at;
      const maxStudents = body.maxStudents !== undefined ? Number(body.maxStudents) : Number(s.max_students);
      const maxTeachers = body.maxTeachers !== undefined ? Number(body.maxTeachers) : Number(s.max_teachers);
      const active = body.active !== undefined ? (body.active ? 1 : 0) : Number(s.active);
      const name = body.name !== undefined ? String(body.name) : s.name;
      const city = body.city !== undefined ? String(body.city) : s.city;
      await db
        .prepare("UPDATE schools SET plan = ?, expires_at = ?, max_students = ?, max_teachers = ?, active = ?, name = ?, city = ? WHERE id = ?")
        .bind(plan, expiresAt, maxStudents, maxTeachers, active, name, city, id)
        .run();
      return jsonOut({ ok: true });
    }

    if (path === "/api/ms/super/schools/renew" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const id = Number(body.id || 0);
      const days = Number(body.days || 365);
      await db.prepare("UPDATE schools SET expires_at = ?, active = 1 WHERE id = ?").bind(addDaysIso(days), id).run();
      return jsonOut({ ok: true, expiresAt: addDaysIso(days) });
    }

    if (path === "/api/ms/super/schools/reset-admin" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const id = Number(body.id || 0);
      const newPass = String(body.newPass || "").trim() || randDigits(6);
      await db.prepare("UPDATE schools SET admin_pass = ? WHERE id = ?").bind(newPass, id).run();
      return jsonOut({ ok: true, newPass });
    }

    // ==================== 📦 مهاجرت داده‌های کلاس قبلی (legacy → سامانه) ====================
    if (path === "/api/ms/super/migrate-legacy" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const schoolCode = String(body.schoolCode || "").trim();
      const teacherUsername = String(body.teacherUsername || "").trim();
      const classLabel = String(body.classLabel || "").trim();
      const teacherTgId = String(body.teacherTgId || "").trim();
      const skipPhotos = body.skipPhotos === true;
      const summary: any = { points: 0, studentsAdded: 0, studentsMatched: 0, homework: 0, photos: 0, skipped: 0, errors: [] };
      const school: any = schoolCode ? await db.prepare("SELECT * FROM schools WHERE code = ?").bind(schoolCode).first() : null;
      if (!school) return jsonOut({ error: "مدرسه با این کد یافت نشد." }, 404);
      const schoolId = Number(school.id);

      // توکن ربات مدرسه = توکن پیش‌فرض سامانه (رایگان و موجود)
      if (!school.telegram_bot_token && deps.defaultBotToken) {
        await db.prepare("UPDATE schools SET telegram_bot_token = ? WHERE id = ?").bind(String(deps.defaultBotToken), schoolId).run();
      }
      if (teacherTgId && teacherUsername) {
        await db.prepare("UPDATE ms_teachers SET tg_id = ? WHERE school_id = ? AND username = ?").bind(teacherTgId, schoolId, teacherUsername).run();
      }
  

      const normName = (x: string) =>
        String(x || "")
          .replace(/[\u200c\u200d\u200e\u200f]/g, "")
          .replace(/ي/g, "ی")
          .replace(/ك/g, "ک")
          .replace(/\s+/g, "")
          .trim();

      // کلاس مقصد
      let cls: any = null;
      if (classLabel) cls = await db.prepare("SELECT * FROM ms_classes WHERE school_id = ? AND (grade_name || '-' || class_name) = ?").bind(schoolId, classLabel).first();
      if (!cls) cls = await db.prepare("SELECT * FROM ms_classes WHERE school_id = ? ORDER BY id DESC LIMIT 1").bind(schoolId).first();
      if (!cls) return jsonOut({ error: "کلاس مقصد یافت نشد؛ ابتدا کلاس را بسازید." }, 404);
      const classId = Number(cls.id);

      // نقشه دانش‌آموزان فعلی با کلید نرمال‌شده
      const msRows = ((await db.prepare("SELECT * FROM ms_students WHERE school_id = ? AND class_id = ?").bind(schoolId, classId).all()).results || []) as any[];
      const byName: Record<string, any> = {};
      for (const r of msRows) byName[normName(r.name)] = r;

      // دانش‌آموزان قدیمی
      let legacyStudents: any[] = [];
      try {
        legacyStudents = ((await db.prepare("SELECT * FROM students").all()).results || []) as any[];
      } catch (e) {
        return jsonOut({ error: "جدول قدیمی students در دیتابیس یافت نشد." }, 404);
      }
      const legacyById: Record<number, any> = {};
      const usedCodes = new Set(msRows.map((r) => String(r.student_code)));
      const randCode = () => {
        let c = "";
        do {
          c = String(Math.floor(100000 + Math.random() * 900000));
        } while (usedCodes.has(c));
        usedCodes.add(c);
        return c;
      };
      for (const ls of legacyStudents as any[]) {
        const nm = normName(ls.name);
        if (!nm || nm === normName("تست")) continue;
        legacyById[Number(ls.user_id)] = ls;
        let m = byName[nm];
        if (!m) {
          // تطبیق جزئی برای نام‌های کثیف (مثلاً «سلام مهنا...»)
          for (const k of Object.keys(byName)) {
            if ((k.length < nm.length && nm.includes(k)) || (nm.length < k.length && k.includes(nm))) {
              m = byName[k];
              break;
            }
          }
        }
        if (!m) {
          // دانش‌آموز جدید بساز (مثلاً مریم خاتمی)
          const studentCode = randCode();
          const parentCode = randCode();
          const r = await db
            .prepare("INSERT INTO ms_students (school_id, class_id, name, student_code, parent_code, student_pin, created_at) VALUES (?, ?, ?, ?, ?, '1234', ?)")
            .bind(schoolId, classId, String(ls.name || "").replace(/\s+/g, " ").trim(), studentCode, parentCode, nowIso())
            .run();
          m = { id: Number(r.meta?.last_row_id || 0), name: ls.name, class_id: classId, student_code: studentCode, parent_code: parentCode };
          byName[nm] = m;
          summary.studentsAdded++;
        } else {
          summary.studentsMatched++;
        }
      }

      // امتیازهای قبلی — یک ردیف برای هر دانش‌آموز
      for (const uid of Object.keys(legacyById)) {
        const ls = legacyById[Number(uid)];
        const m = byName[normName(ls.name)];
        if (!m || !Number(ls.score)) continue;
        const done = await db.prepare("SELECT key FROM ms_migration_log WHERE key = ?").bind("pts:" + uid).first();
        if (done) continue;
        await db
          .prepare("INSERT INTO ms_points (school_id, class_id, student_id, delta, reason, created_by, created_at) VALUES (?, ?, ?, ?, 'امتیازهای قبلی کلاس', 'مهاجرت', ?)")
          .bind(schoolId, classId, Number(m.id), Number(ls.score), String(ls.joined || nowIso()))
          .run();
        await db.prepare("INSERT OR REPLACE INTO ms_migration_log (key, at) VALUES (?, ?)").bind("pts:" + uid, nowIso()).run();
        summary.points++;
      }

      // تکالیف قبلی → ms_submissions (assignment_id = 0)
      let hwRows: any[] = [];
      try {
        hwRows = ((await db.prepare("SELECT * FROM homework ORDER BY id").all()).results || []) as any[];
      } catch (e) {
        summary.errors.push("جدول homework یافت نشد");
      }
      const token = String(school.telegram_bot_token || deps.defaultBotToken || "");
      for (const hw of hwRows as any[]) {
        const hkey = "hw:" + Number(hw.id);
        const done = await db.prepare("SELECT key FROM ms_migration_log WHERE key = ?").bind(hkey).first();
        if (done) {
          summary.skipped++;
          continue;
        }
        const m = byName[normName(hw.name)];
        if (!m) {
          summary.skipped++;
          await db.prepare("INSERT OR REPLACE INTO ms_migration_log (key, at) VALUES (?, ?)").bind(hkey, nowIso()).run();
          continue;
        }
        let text = "";
        let photo = "";
        try {
          const media: any = await db.prepare("SELECT * FROM submission_media WHERE item_type = 'hw' AND item_id = ?").bind(Number(hw.id)).first();
          if (media) {
            text = String(media.content_text || "").trim();
            const fid = String(media.tg_file_id || "").trim();
            if (fid && token && !skipPhotos) {
              try {
                const gr = await fetch(`https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fid)}`);
                const gj: any = await gr.json().catch(() => ({}));
                const fp = String(gj?.result?.file_path || "");
                if (fp && gr.ok) {
                  const fr = await fetch(`https://api.telegram.org/file/bot${token}/${fp}`);
                  if (fr.ok) {
                    const buf = new Uint8Array(await fr.arrayBuffer());
                    if (buf.length > 0 && buf.length < 650000) {
                      let bin = "";
                      for (let bi = 0; bi < buf.length; bi++) bin += String.fromCharCode(buf[bi]);
                      photo = "data:image/jpeg;base64," + btoa(bin);
                      summary.photos++;
                    }
                  }
                }
              } catch (e) {
                /* دانلود عکس اختیاری است */
              }
            }
          }
        } catch (e) {
          /* بدون مدیا ادامه بده */
        }
        if (!text) text = String(hw.type || "").includes("عکس") ? "📷 تکلیف عکس (از تلگرام)" : "✍️ تکلیف متنی (از تلگرام)";
        const hwScore = Number(hw.score || 0);
        await db
          .prepare("INSERT INTO ms_submissions (school_id, assignment_id, student_id, class_id, text, photo_b64, late, score, feedback, reviewed_at, created_at) VALUES (?, 0, ?, ?, ?, ?, 0, ?, ?, ?, ?)")
          .bind(
            schoolId,
            Number(m.id),
            classId,
            text,
            photo,
            hwScore > 0 ? hwScore : null,
            String(hw.feedback || ""),
            hwScore > 0 ? String(hw.date || nowIso()) : "",
            String(hw.date || nowIso())
          )
          .run();
        await db.prepare("INSERT OR REPLACE INTO ms_migration_log (key, at) VALUES (?, ?)").bind(hkey, nowIso()).run();
        summary.homework++;
      }
      return jsonOut({ ok: true, schoolId, classId, summary });
    }

    // ==================== 🧹 پاک‌سازی مهاجرت (ردیف‌های تکراری/نام‌های کثیف) ====================
    if (path === "/api/ms/super/cleanup-import" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const schoolCode = String(body.schoolCode || "").trim();
      const school: any = schoolCode ? await db.prepare("SELECT * FROM schools WHERE code = ?").bind(schoolCode).first() : null;
      if (!school) return jsonOut({ error: "مدرسه یافت نشد." }, 404);
      const schoolId = Number(school.id);
      const normName = (x: string) =>
        String(x || "")
          .replace(/[\u200c\u200d\u200e\u200f]/g, "")
          .replace(/ي/g, "ی")
          .replace(/ك/g, "ک")
          .replace(/\s+/g, "")
          .trim();
      const out: any = { merged: [], deduped: 0 };

      // ۱) ادغام ردیف‌های تکراری دانش‌آموز (نام‌های کثیف مانند «سلام مهنا...»)
      const students = ((await db.prepare("SELECT * FROM ms_students WHERE school_id = ?").bind(schoolId).all()).results || []) as any[];
      const byKey: Record<string, any> = {};
      for (const st of students) byKey[normName(st.name)] = st;
      for (const st of students) {
        const key = normName(st.name);
        let host: any = null;
        for (const k of Object.keys(byKey)) {
          if (k !== key && k.length < key.length && key.includes(k)) {
            host = byKey[k];
            break;
          }
        }
        if (!host) continue;
        await db.prepare("UPDATE ms_points SET student_id = ? WHERE student_id = ?").bind(Number(host.id), Number(st.id)).run();
        await db.prepare("UPDATE ms_submissions SET student_id = ? WHERE student_id = ?").bind(Number(host.id), Number(st.id)).run();
        await db.prepare("UPDATE ms_missions SET student_id = ? WHERE student_id = ?").bind(Number(host.id), Number(st.id)).run();
        await db.prepare("UPDATE ms_lab SET student_id = ? WHERE student_id = ?").bind(Number(host.id), Number(st.id)).run();
        await db.prepare("UPDATE ms_grades SET student_id = ? WHERE student_id = ?").bind(Number(host.id), Number(st.id)).run();
        await db.prepare("DELETE FROM ms_students WHERE id = ?").bind(Number(st.id)).run();
        out.merged.push({ from: st.name, to: host.name });
      }

      // ۲) حذف تکالیف آزاد تکراری (نگه‌داشتن بهترین نسخه هر مورد)
      const del = await db
        .prepare(
          `DELETE FROM ms_submissions
           WHERE assignment_id = 0 AND id NOT IN (
             SELECT id FROM (
               SELECT id, ROW_NUMBER() OVER (PARTITION BY student_id, created_at, COALESCE(text,'') ORDER BY LENGTH(COALESCE(photo_b64,'')) DESC, id DESC) rn
               FROM ms_submissions WHERE assignment_id = 0
             ) WHERE rn = 1
           )`
        )
        .run();
      out.deduped = Number(del.meta?.changes || 0);
      return jsonOut({ ok: true, ...out });
    }

    if (path === "/api/ms/super/announce" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as any;
      const title = String(body.title || "").trim();
      const text = String(body.body || "").trim();
      if (title.length < 2) return jsonOut({ error: "عنوان اطلاعیه کوتاه است." }, 400);
      const rows = (await db.prepare("SELECT id FROM schools").all()).results || [];
      for (const s of rows as any[]) {
        await db
          .prepare("INSERT INTO ms_announcements (school_id, class_id, audience, title, body, created_by, created_at) VALUES (?, NULL, 'all', ?, ?, ?, ?)")
          .bind(Number(s.id), title, text, "مدیر ارشد سامانه", nowIso())
          .run();
      }
      return jsonOut({ ok: true, sent: rows.length });
    }
  }

  // ====================================================================
  // 🎯🧠🛒📚 ادغام امکانات کامل نسخه قبلی (ماموریت، کارگاه، فروشگاه، کتابخانه، پیام)
  // ====================================================================
  const DAILY_MISSIONS_MS = [
    "امروز ۲۰ دقیقه کتاب غیردرسی بخوان و یک جمله از آن بنویس.",
    "یک درس از امروز را برای خانواده‌ات توضیح بده و بازخوردشان را بنویس.",
    "۱۰ لغت جدید انگلیسی یاد بگیر و در جمله استفاده کن.",
    "تمرین امروز ریاضی را بدون کمک حل کن و راه‌حل را عکس بگیر.",
    "یک آزمایش علمی ساده در خانه انجام بده و گزارش کوتاه بنویس.",
    "دست‌خط خود را ۱۵ دقیقه تمرین کن (رونویسی از یک متن زیبا).",
    "یک خلاصه ۵ خطی از مهم‌ترین درس امروز بنویس.",
    "به یکی از هم‌کلاسی‌هایت در یادگیری درس امروز کمک کن.",
    "۳ سوال امتحانی از درس امروز طراحی کن و جوابش را بنویس.",
    "امروز بدون گوشی، ۳۰ دقیقه مطالعه متمرکز داشته باش.",
  ];
  const isEduStudent = isStudent || isParent;

  const getStudentPoints = async (sid: number): Promise<number> => {
    const r = (await db.prepare("SELECT COALESCE(SUM(delta),0) s FROM ms_points WHERE student_id = ?").bind(sid).first()) as any;
    return Number(r?.s || 0);
  };
  const getPendingOrderCost = async (sid: number): Promise<number> => {
    const r = (await db
      .prepare(
        `SELECT COALESCE(SUM(i.cost),0) s FROM ms_shop_orders o JOIN ms_shop_items i ON i.id = o.item_id
         WHERE o.student_id = ? AND o.status = 'pending'`
      )
      .bind(sid)
      .first()) as any;
    return Number(r?.s || 0);
  };

  if (path === "/api/ms/edu/home" && request.method === "GET" && isEduStudent) {
    const stId = Number(tok.studentId || 0);
    const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(stId, schoolId).first();
    if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
    const today = todayStr();
    let mission: any = await db
      .prepare("SELECT * FROM ms_missions WHERE student_id = ? AND date = ? ORDER BY id DESC LIMIT 1")
      .bind(stId, today)
      .first();
    if (!mission && isStudent) {
      const txt = DAILY_MISSIONS_MS[Math.floor(Math.random() * DAILY_MISSIONS_MS.length)];
      const r = await db
        .prepare("INSERT INTO ms_missions (school_id, class_id, student_id, mission, date, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(schoolId, Number(st.class_id), stId, txt, today, nowIso())
        .run();
      mission = { id: Number(r.meta?.last_row_id || 0), mission: txt, proof: "", status: "open", points: 0, feedback: "", date: today };
    }
    const points = await getStudentPoints(stId);
    const all = await db.prepare("SELECT id, name FROM ms_students WHERE school_id = ? ORDER BY id").bind(schoolId).all();
    const scored: Array<{ id: number; name: string; points: number }> = [];
    for (const s of (all.results || []) as any[]) {
      scored.push({ id: Number(s.id), name: s.name, points: await getStudentPoints(Number(s.id)) });
    }
    scored.sort((a, b) => b.points - a.points);
    const rank = scored.findIndex((x) => x.id === stId) + 1;
    const ptsLast = await db
      .prepare("SELECT delta, reason, created_at FROM ms_points WHERE student_id = ? ORDER BY id DESC LIMIT 12")
      .bind(stId)
      .all();
    return jsonOut({
      student: { id: stId, name: st.name },
      pointsLast: (ptsLast.results || []).map((q: any) => ({ delta: Number(q.delta || 0), reason: String(q.reason || ""), date: String(q.created_at || "").split("T")[0] })),
      mission: mission
        ? { id: Number(mission.id), text: mission.mission, proof: mission.proof || "", status: mission.status || "open", points: Number(mission.points || 0), feedback: mission.feedback || "", date: mission.date || today }
        : null,
      points,
      rank: rank || scored.length,
      totalStudents: scored.length,
      streak: await msGetStreak(db, stId),
    });
  }

  if (path === "/api/ms/edu/mission/submit" && request.method === "POST" && (isStudent || isParent || isTeacher)) {
    if (!isStudent) return jsonOut({ error: "فقط دانش‌آموز می‌تواند گزارش بدهد." }, 403);
    const body = (await request.json().catch(() => ({}))) as any;
    const stId = Number(tok.studentId || 0);
    const today = todayStr();
    const mission: any = await db
      .prepare("SELECT * FROM ms_missions WHERE student_id = ? AND date = ? ORDER BY id DESC LIMIT 1")
      .bind(stId, today)
      .first();
    if (!mission) return jsonOut({ error: "ماموریت امروز یافت نشد." }, 404);
    if (mission.status === "approved") return jsonOut({ error: "این ماموریت تایید شده و قابل تغییر نیست." }, 400);
    const proof = String(body.proof || "").trim();
    if (proof.length < 3) return jsonOut({ error: "گزارش انجام ماموریت را بنویسید." }, 400);
    await db
      .prepare("UPDATE ms_missions SET proof = ?, status = 'pending' WHERE id = ?")
      .bind(proof, Number(mission.id))
      .run();
    await msTgNotifyTeachers(db, deps, schoolId, `🎯 گزارش ماموریت روز از ${tok.name || "دانش‌آموز"}: ${proof.slice(0, 140)}`);
    return jsonOut({ ok: true });
  }

  if (path === "/api/ms/edu/lab" && request.method === "GET" && isEduStudent) {
    const stId = Number(tok.studentId || 0);
    const rows = await db
      .prepare("SELECT * FROM ms_lab WHERE student_id = ? ORDER BY id DESC LIMIT 20")
      .bind(stId)
      .all();
    return jsonOut({
      items: (rows.results || []).map((l: any) => ({
        id: Number(l.id),
        tool: l.tool,
        topic: l.topic,
        summary: l.summary,
        status: l.status,
        points: Number(l.points || 0),
        feedback: l.feedback || "",
        date: String(l.created_at || "").split("T")[0],
      })),
    });
  }

  if (path === "/api/ms/edu/lab/submit" && request.method === "POST" && (isStudent || isParent || isTeacher)) {
    if (!isStudent) return jsonOut({ error: "فقط دانش‌آموز می‌تواند گزارش بدهد." }, 403);
    const body = (await request.json().catch(() => ({}))) as any;
    const stId = Number(tok.studentId || 0);
    const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(stId, schoolId).first();
    if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
    const tool = String(body.tool || "").trim();
    const summary = String(body.summary || "").trim();
    if (!tool || summary.length < 3) return jsonOut({ error: "گزارش کوتاهی از فعالیت بنویسید." }, 400);
    await db
      .prepare("INSERT INTO ms_lab (school_id, class_id, student_id, tool, topic, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(schoolId, Number(st.class_id), stId, tool, String(body.topic || "").trim(), summary, nowIso())
      .run();
    await msTgNotifyTeachers(db, deps, schoolId, `🧠 گزارش کارگاه (${tool}) از ${st.name}: ${summary.slice(0, 140)}`);
    return jsonOut({ ok: true });
  }

  if (path === "/api/ms/edu/shop" && request.method === "GET" && isEduStudent) {
    const stId = Number(tok.studentId || 0);
    const items = await db
      .prepare("SELECT * FROM ms_shop_items WHERE school_id = ? AND active = 1 ORDER BY cost")
      .bind(schoolId)
      .all();
    const orders = await db
      .prepare("SELECT o.*, i.title FROM ms_shop_orders o JOIN ms_shop_items i ON i.id = o.item_id WHERE o.student_id = ? ORDER BY o.id DESC LIMIT 15")
      .bind(stId)
      .all();
    const points = await getStudentPoints(stId);
    const pendingCost = await getPendingOrderCost(stId);
    return jsonOut({
      points,
      pendingCost,
      items: (items.results || []).map((i: any) => ({ id: Number(i.id), title: i.title, cost: Number(i.cost) })),
      orders: (orders.results || []).map((o: any) => ({
        id: Number(o.id),
        title: o.title,
        status: o.status,
        date: String(o.created_at || "").split("T")[0],
      })),
    });
  }

  if (path === "/api/ms/edu/shop/order" && request.method === "POST" && isStudent) {
    const body = (await request.json().catch(() => ({}))) as any;
    const stId = Number(tok.studentId || 0);
    const item: any = await db
      .prepare("SELECT * FROM ms_shop_items WHERE id = ? AND school_id = ? AND active = 1")
      .bind(Number(body.itemId || 0), schoolId)
      .first();
    if (!item) return jsonOut({ error: "جایزه یافت نشد." }, 404);
    const points = await getStudentPoints(stId);
    const pending = await getPendingOrderCost(stId);
    if (points - pending < Number(item.cost)) {
      return jsonOut({ error: `امتیاز شما کافی نیست؛ ${(points - pending).toLocaleString("fa")} امتیاز دارید و این جایزه ${item.cost} امتیاز است.` }, 400);
    }
    await db
      .prepare("INSERT INTO ms_shop_orders (school_id, item_id, student_id, created_at) VALUES (?, ?, ?, ?)")
      .bind(schoolId, Number(item.id), stId, nowIso())
      .run();
    await msTgNotifyTeachers(db, deps, schoolId, `🛒 درخواست خرید جایزه «${item.title}» (${item.cost} ⭐) از ${tok.name || "دانش‌آموز"}`);
    return jsonOut({ ok: true });
  }

  if (path === "/api/ms/edu/leaderboard" && request.method === "GET" && isEduStudent) {
    const stId = Number(tok.studentId || 0);
    const all = await db.prepare("SELECT id, name FROM ms_students WHERE school_id = ?").bind(schoolId).all();
    const scored: Array<{ id: number; name: string; points: number }> = [];
    for (const s of (all.results || []) as any[]) {
      scored.push({ id: Number(s.id), name: s.name, points: await getStudentPoints(Number(s.id)) });
    }
    scored.sort((a, b) => b.points - a.points);
    return jsonOut({ top: scored, myRank: scored.findIndex((x) => x.id === stId) + 1, myPoints: await getStudentPoints(stId) });
  }

  if (path === "/api/ms/edu/library" && request.method === "GET") {
    const rows = await db
      .prepare("SELECT * FROM ms_library WHERE school_id = ? ORDER BY id DESC LIMIT 30")
      .bind(schoolId)
      .all();
    return jsonOut({
      items: (rows.results || []).map((l: any) => ({
        id: Number(l.id),
        title: l.title,
        body: l.body,
        by: l.created_by,
        date: String(l.created_at || "").split("T")[0],
      })),
    });
  }

  if (path === "/api/ms/edu/messages" && request.method === "GET" && (isStudent || isParent || isTeacher || isAdmin)) {
    if (isTeacher || isAdmin) {
      const rows = await db
        .prepare(
          `SELECT m.*, s.name AS student_name FROM ms_messages m JOIN ms_students s ON s.id = m.student_id
           WHERE m.school_id = ? ORDER BY m.id DESC LIMIT 40`
        )
        .bind(schoolId)
        .all();
      return jsonOut({
        messages: (rows.results || []).map((m: any) => ({
          id: Number(m.id),
          studentId: Number(m.student_id),
          studentName: m.student_name,
          fromRole: m.from_role,
          text: m.text,
          date: String(m.created_at || "").split("T")[0],
        })),
      });
    }
    const stId = Number(tok.studentId || 0);
    const rows = await db
      .prepare("SELECT * FROM ms_messages WHERE student_id = ? ORDER BY id DESC LIMIT 40")
      .bind(stId)
      .all();
    return jsonOut({
      messages: (rows.results || [])
        .map((m: any) => ({ id: Number(m.id), fromRole: m.from_role, text: m.text, date: String(m.created_at || "").split("T")[0] }))
        .reverse(),
    });
  }

  if (path === "/api/ms/edu/messages" && request.method === "POST" && (isStudent || isParent || isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const text = String(body.text || "").trim();
    if (text.length < 2) return jsonOut({ error: "متن پیام کوتاه است." }, 400);
    if (isTeacher || isAdmin) {
      const sid = Number(body.studentId || 0);
      const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(sid, schoolId).first();
      if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
      await db
        .prepare("INSERT INTO ms_messages (school_id, class_id, student_id, from_role, text, created_at) VALUES (?, ?, ?, 'teacher', ?, ?)")
        .bind(schoolId, Number(st.class_id), sid, text, nowIso())
        .run();
      return jsonOut({ ok: true });
    }
    const stId = Number(tok.studentId || 0);
    const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(stId, schoolId).first();
    if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
    const fromRole = isParent ? "parent" : "student";
    await db
      .prepare("INSERT INTO ms_messages (school_id, class_id, student_id, from_role, text, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(schoolId, Number(st.class_id), stId, fromRole, text, nowIso())
      .run();
    await msTgNotifyTeachersMapped(db, deps, schoolId, `💬 پیام ${isParent ? "والدین" : "دانش‌آموز"} ${st.name}: ${text.slice(0, 140)}\n(برای پاسخ، روی همین پیام Reply کنید)`, "msg", stId);
    return jsonOut({ ok: true });
  }
  // ---- ⏰ ددلاین‌ها (دانش‌آموز/والد) ----
  if (path === "/api/ms/edu/deadlines" && request.method === "GET" && (isStudent || isParent)) {
    const stId = Number(tok.studentId || 0);
    const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(stId, schoolId).first();
    if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
    const rows = await db.prepare("SELECT * FROM ms_deadlines WHERE class_id = ? AND school_id = ? ORDER BY date").bind(Number(st.class_id), schoolId).all();
    return jsonOut({ deadlines: (rows.results || []).map((d: any) => ({ id: Number(d.id), title: d.title, date: d.date })) });
  }
  // ---- 🆘 مباحث گنگ (دانش‌آموز) ----
  if (path === "/api/ms/edu/muddy" && request.method === "GET" && isStudent) {
    const stId = Number(tok.studentId || 0);
    const rows = await db.prepare("SELECT * FROM ms_muddy WHERE student_id = ? AND school_id = ? ORDER BY id DESC LIMIT 20").bind(stId, schoolId).all();
    return jsonOut({ muddy: (rows.results || []).map((m: any) => ({ id: Number(m.id), topic: m.topic, status: m.status, date: String(m.created_at || "").split("T")[0] })) });
  }
  if (path === "/api/ms/edu/muddy" && request.method === "POST" && isStudent) {
    const body = (await request.json().catch(() => ({}))) as any;
    const topic = String(body.topic || "").trim().slice(0, 300);
    if (topic.length < 3) return jsonOut({ error: "موضوع را کامل بنویسید." }, 400);
    const stId = Number(tok.studentId || 0);
    const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(stId, schoolId).first();
    if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
    await db.prepare("INSERT INTO ms_muddy (school_id, class_id, student_id, topic, status, created_at) VALUES (?, ?, ?, ?, 'open', ?)").bind(schoolId, Number(st.class_id), stId, topic, nowIso()).run();
    return jsonOut({ ok: true });
  }
  // ---- 🏅 لوح تقدیر (دانش‌آموز/والد) ----
  if (path === "/api/ms/edu/certificates" && request.method === "GET" && (isStudent || isParent)) {
    const stId = Number(tok.studentId || 0);
    const rows = await db.prepare("SELECT * FROM ms_certificates WHERE student_id = ? AND school_id = ? ORDER BY id DESC LIMIT 20").bind(stId, schoolId).all();
    return jsonOut({ certificates: (rows.results || []).map((c: any) => ({ id: Number(c.id), title: c.title, body: c.body, date: String(c.created_at || "").split("T")[0] })) });
  }

  // ---- 📸 گالری خاطرات سال تحصیلی (همه نقش‌ها — طبق انتخاب کاربر: همه آزادانه عکس می‌گذارند) ----
  const galRoleOf = (): string => (isStudent ? "student" : isParent ? "parent" : isTeacher ? "teacher" : "admin");
  const galRoleLabel = (r: string): string => ({ student: "🎓", parent: "👪", teacher: "👨‍🏫", admin: "🏫" } as any)[r] || "👤";
  if (path === "/api/ms/gallery/list" && request.method === "GET") {
    const page = Math.max(0, Number(url.searchParams.get("page") || 0));
    const per = 48;
    const rows = await db
      .prepare("SELECT id, title, description, tags, challenge, starred, thumb_b64, uploaded_by, uploaded_role, created_at FROM ms_gallery WHERE school_id = ? ORDER BY id DESC LIMIT ? OFFSET ?")
      .bind(schoolId, per, page * per)
      .all();
    const total: any = await db.prepare("SELECT COUNT(*) c FROM ms_gallery WHERE school_id = ?").bind(schoolId).first();
    return jsonOut({
      photos: ((rows.results || []) as any[]).map((r) => ({
        id: Number(r.id),
        title: String(r.title || ""),
        desc: String(r.description || ""),
        challenge: String(r.challenge || ""),
        starred: Number(r.starred) === 1,
        tags: (() => { try { return JSON.parse(String(r.tags || "[]")) || []; } catch { return []; } })(),
        thumb: String(r.thumb_b64 || ""),
        by: String(r.uploaded_by || ""),
        role: String(r.uploaded_role || ""),
        date: String(r.created_at || "").split("T")[0],
      })),
      total: Number(total?.c || 0),
      page,
      per,
    });
  }

  if (path === "/api/ms/gallery/photo" && request.method === "GET") {
    const id = Number(url.searchParams.get("id") || 0);
    const r: any = await db.prepare("SELECT photo_b64, title, description, tags FROM ms_gallery WHERE id = ? AND school_id = ?").bind(id, schoolId).first();
    if (!r) return jsonOut({ error: "عکس یافت نشد." }, 404);
    return jsonOut({
      photo: String(r.photo_b64 || ""),
      title: String(r.title || ""),
      desc: String(r.description || ""),
      tags: (() => { try { return JSON.parse(String(r.tags || "[]")) || []; } catch { return []; } })(),
    });
  }

  if (path === "/api/ms/gallery/upload" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as any;
    const title = String(body.title || "").trim().slice(0, 120);
    const challenge = String(body.challenge || "").replace(/\s+/g, " ").trim().slice(0, 80);
    const photos = Array.isArray(body.photos) ? body.photos.slice(0, 8) : [];
    if (!photos.length) return jsonOut({ error: "حداقل یک عکس انتخاب کنید." }, 400);
    const whoName = String(tok.name || "کاربر").slice(0, 60);
    const whoRole = galRoleOf();
    const clsId = Number(tok.classId || 0);
    let saved = 0;
    for (const pg of photos) {
      const photo = String((pg && pg.photo) || "");
      let thumb = String((pg && pg.thumb) || "");
      if (!photo.startsWith("data:image/")) continue;
      if (photo.length > 1600000) continue;
      if (!thumb.startsWith("data:image/")) thumb = photo;
      if (thumb.length > 300000) thumb = photo;
      await db
        .prepare("INSERT INTO ms_gallery (school_id, class_id, title, challenge, photo_b64, thumb_b64, uploaded_by, uploaded_role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(schoolId, clsId, title, challenge, photo, thumb, whoName, whoRole, nowIso())
        .run();
      saved++;
    }
    if (!saved) return jsonOut({ error: "عکس‌ها نامعتبر یا حجیم بودند (حداکثر ۱.۶ مگابایت هر عکس)." }, 400);
    return jsonOut({ ok: true, saved });
  }

  if (path === "/api/ms/gallery/delete" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as any;
    const id = Number(body.id || 0);
    const r: any = await db.prepare("SELECT id, uploaded_by, uploaded_role FROM ms_gallery WHERE id = ? AND school_id = ?").bind(id, schoolId).first();
    if (!r) return jsonOut({ error: "عکس یافت نشد." }, 404);
    const canAll = isTeacher || isAdmin || isSuper;
    const isOwn = String(r.uploaded_role) === galRoleOf() && String(r.uploaded_by) === String(tok.name || "");
    if (!canAll && !isOwn) return jsonOut({ error: "فقط معلم/مدیر یا خود فرستنده می‌تواند حذف کند." }, 403);
    await db.prepare("DELETE FROM ms_gallery WHERE id = ?").bind(id).run();
    return jsonOut({ ok: true });
  }

  if (path === "/api/ms/gallery/update" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as any;
    const id = Number(body.id || 0);
    const r: any = await db.prepare("SELECT id, uploaded_by, uploaded_role FROM ms_gallery WHERE id = ? AND school_id = ?").bind(id, schoolId).first();
    if (!r) return jsonOut({ error: "عکس یافت نشد." }, 404);
    const canAll = isTeacher || isAdmin || isSuper;
    const isOwn = String(r.uploaded_role) === galRoleOf() && String(r.uploaded_by) === String(tok.name || "");
    if (!canAll && !isOwn) return jsonOut({ error: "فقط معلم/مدیر یا خود فرستنده می‌تواند ویرایش کند." }, 403);
    const description = String(body.description || "").slice(0, 2000);
    let tags: any[] = [];
    if (Array.isArray(body.tags)) {
      tags = body.tags
        .slice(0, 20)
        .map((t: any) => ({
          x: Math.max(0, Math.min(100, Number(t && t.x) || 0)),
          y: Math.max(0, Math.min(100, Number(t && t.y) || 0)),
          name: String((t && t.name) || "").replace(/\s+/g, " ").trim().slice(0, 60),
        }))
        .filter((t: any) => t.name);
    }
    await db.prepare("UPDATE ms_gallery SET description = ?, tags = ? WHERE id = ?").bind(description, JSON.stringify(tags), id).run();
    return jsonOut({ ok: true, description, tags });
  }

  // ---- 🖼 ستاره‌ی عکس برگزیده (معلم/مدیر) ----
  if (path === "/api/ms/gallery/star" && request.method === "POST") {
    if (!(isTeacher || isAdmin || isSuper)) return jsonOut({ error: "فقط معلم/مدیر می‌تواند عکس برگزیده انتخاب کند." }, 403);
    const body = (await request.json().catch(() => ({}))) as any;
    const id = Number(body.id || 0);
    const r: any = await db.prepare("SELECT id, starred FROM ms_gallery WHERE id = ? AND school_id = ?").bind(id, schoolId).first();
    if (!r) return jsonOut({ error: "عکس یافت نشد." }, 404);
    const st = Number(r.starred) === 1 ? 0 : 1;
    await db.prepare("UPDATE ms_gallery SET starred = ? WHERE id = ?").bind(st, id).run();
    return jsonOut({ ok: true, starred: st });
  }

  // ---- 🕰 کپسول زمان (نامه‌ی دانش‌آموز به خودش در پایان سال) ----
  if (path === "/api/ms/capsule/write" && request.method === "POST") {
    if (!isStudent) return jsonOut({ error: "کپسول زمان مخصوص دانش‌آموزان است." }, 403);
    const body = (await request.json().catch(() => ({}))) as any;
    const text = String(body.text || "").trim().slice(0, 2000);
    if (text.length < 5) return jsonOut({ error: "متن نامه کوتاه است (حداقل ۵ حرف)." }, 400);
    const nowD = new Date();
    let yearEnd = new Date(nowD.getFullYear(), 5, 21).toISOString();
    if (String(yearEnd) < nowIso()) yearEnd = new Date(nowD.getFullYear() + 1, 5, 21).toISOString();
    await db
      .prepare("INSERT INTO ms_capsules (school_id, class_id, student_id, author_name, text, created_at, open_at, opened) VALUES (?, ?, ?, ?, ?, ?, ?, 0)")
      .bind(schoolId, Number(tok.classId || 0), Number(tok.studentId || 0), String(tok.name || ""), text, nowIso(), yearEnd)
      .run();
    return jsonOut({ ok: true, openAt: yearEnd.split("T")[0] });
  }

  if (path === "/api/ms/capsule/list" && request.method === "GET") {
    if (isStudent) {
      const rows = ((await db.prepare("SELECT id, text, created_at, open_at, opened FROM ms_capsules WHERE school_id = ? AND student_id = ? ORDER BY id DESC").bind(schoolId, Number(tok.studentId || 0)).all()).results || []) as any[];
      return jsonOut({
        mine: rows.map((r: any) => ({ id: Number(r.id), text: String(r.text || ""), createdAt: String(r.created_at || "").split("T")[0], openAt: String(r.open_at || "").split("T")[0], opened: Number(r.opened) === 1 })),
      });
    }
    if (!(isTeacher || isAdmin || isSuper)) return jsonOut({ error: "دسترسی نیست." }, 403);
    const all = ((await db.prepare("SELECT id, author_name, text, created_at, open_at, opened FROM ms_capsules WHERE school_id = ? ORDER BY id DESC").bind(schoolId).all()).results || []) as any[];
    const sealed = all.filter((r: any) => Number(r.opened) !== 1);
    return jsonOut({
      total: all.length,
      sealed: sealed.length,
      rows: all.map((r: any) => ({
        id: Number(r.id),
        author: String(r.author_name || ""),
        createdAt: String(r.created_at || "").split("T")[0],
        opened: Number(r.opened) === 1,
        text: Number(r.opened) === 1 ? String(r.text || "") : "",
      })),
    });
  }

  if (path === "/api/ms/capsule/open" && request.method === "POST") {
    if (!(isTeacher || isAdmin || isSuper)) return jsonOut({ error: "فقط معلم/مدیر می‌تواند کپسول‌ها را باز کند." }, 403);
    await db.prepare("UPDATE ms_capsules SET opened = 1 WHERE school_id = ? AND opened = 0").bind(schoolId).run();
    const rows = ((await db.prepare("SELECT id, author_name, text, created_at FROM ms_capsules WHERE school_id = ? AND opened = 1 ORDER BY id DESC").bind(schoolId).all()).results || []) as any[];
    return jsonOut({
      ok: true,
      opened: rows.map((r: any) => ({ id: Number(r.id), author: String(r.author_name || ""), text: String(r.text || ""), createdAt: String(r.created_at || "").split("T")[0] })),
    });
  }

  // ---- 🏆 چالش عکس هفتگی ----
  if (path === "/api/ms/challenge/set" && request.method === "POST") {
    if (!(isTeacher || isAdmin || isSuper)) return jsonOut({ error: "فقط معلم/مدیر می‌تواند چالش تعیین کند." }, 403);
    const body = (await request.json().catch(() => ({}))) as any;
    const theme = String(body.theme || "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (theme.length < 2) return jsonOut({ error: "موضوع چالش را بنویسید." }, 400);
    await db
      .prepare("INSERT INTO ms_challenges (school_id, class_id, theme, week_start, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(schoolId, Number(tok.classId || 0), theme, todayStr(), String(tok.name || ""), nowIso())
      .run();
    if (Number(body.announce) === 1) {
      msTgBroadcast(db, deps, schoolId, 0, "🏆 چالش عکس این هفته: «" + theme + "»\nعکس‌هایتان را در گالری سایت اضافه کنید 📸").catch(() => {});
    }
    return jsonOut({ ok: true, theme });
  }

  if (path === "/api/ms/challenge/current" && request.method === "GET") {
    const c: any = await db.prepare("SELECT id, theme, week_start, created_at FROM ms_challenges WHERE school_id = ? ORDER BY id DESC LIMIT 1").bind(schoolId).first();
    const star: any = await db.prepare("SELECT id, thumb_b64, title FROM ms_gallery WHERE school_id = ? AND starred = 1 ORDER BY id DESC LIMIT 1").bind(schoolId).first();
    return jsonOut({
      challenge: c ? { id: Number(c.id), theme: String(c.theme || ""), weekStart: String(c.week_start || ""), createdAt: String(c.created_at || "").split("T")[0] } : null,
      star: star ? { id: Number(star.id), thumb: String(star.thumb_b64 || ""), title: String(star.title || "") } : null,
    });
  }

  // ---- 🗓 تایم‌لاین سال تحصیلی ----
  if (path === "/api/ms/timeline" && request.method === "GET") {
    const galRows = ((await db.prepare("SELECT id, title, thumb_b64, starred, created_at FROM ms_gallery WHERE school_id = ? ORDER BY id ASC").bind(schoolId).all()).results || []) as any[];
    const certRows = ((await db.prepare("SELECT title, created_at FROM ms_certificates WHERE school_id = ? ORDER BY id ASC").bind(schoolId).all()).results || []) as any[];
    const chRows = ((await db.prepare("SELECT theme, week_start, created_at FROM ms_challenges WHERE school_id = ? ORDER BY id ASC").bind(schoolId).all()).results || []) as any[];
    const months: any = {};
    const jkey = (iso: string): string => {
      try {
        const pp = String(iso || "").split("T")[0].split("-");
        const j: any = (jalaali as any).toJalaali(parseInt(pp[0]), parseInt(pp[1]), parseInt(pp[2]));
        return String(j.jy) + "/" + String(j.jm).padStart(2, "0");
      } catch { return "سایر"; }
    };
    const mget = (k: string): any => {
      if (!months[k]) months[k] = { key: k, photos: [], certs: [], challenges: [] };
      return months[k];
    };
    for (const g of galRows) {
      mget(jkey(String(g.created_at || ""))).photos.push({
        id: Number(g.id),
        thumb: String(g.thumb_b64 || ""),
        title: String(g.title || ""),
        date: String(g.created_at || "").split("T")[0],
        starred: Number(g.starred) === 1,
      });
    }
    for (const c of certRows) mget(jkey(String(c.created_at || ""))).certs.push({ title: String(c.title || ""), date: String(c.created_at || "").split("T")[0] });
    for (const ch of chRows) mget(jkey(String(ch.created_at || ""))).challenges.push({ theme: String(ch.theme || ""), date: String(ch.week_start || String(ch.created_at || "").split("T")[0]) });
    const keys = Object.keys(months).sort().reverse();
    return jsonOut({ months: keys.map((k) => months[k]) });
  }

  // ==== 📅 «امروز چه روزی است؟» — تاریخ شمسی + مناسبت‌ها + رویدادهای تاریخی ====
  if (path === "/api/ms/today" && request.method === "GET") {
    return jsonOut(msTodayInfo());
  }

  // ==== 🎮 بازی‌های سرگرمی — امتیاز بازی (رایگان؛ امتیاز کلاسی فقط با تایید معلم) ====
  const GAME_NAMES = ["word", "wheel", "puzzle", "truefalse", "teamquiz"];
  const gameWho = { id: Number(tok.studentId || 0), name: String(tok.name || ""), role: isStudent ? "student" : isParent ? "parent" : isTeacher ? "teacher" : isAdmin ? "admin" : "super" };

  if (path === "/api/ms/game/score" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as any;
    const game = String(body.game || "");
    if (GAME_NAMES.indexOf(game) < 0) return jsonOut({ error: "بازی نامعتبر است." }, 400);
    const score = Math.max(0, Math.min(1000, Number(body.score || 0)));
    await db
      .prepare("INSERT INTO ms_game_scores (school_id, class_id, student_id, player_name, player_role, game, score, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(schoolId, Number(tok.classId || 0), gameWho.id, gameWho.name, gameWho.role, game, score, String(body.detail || "").slice(0, 120), nowIso())
      .run();
    return jsonOut({ ok: true, score });
  }

  if (path === "/api/ms/game/leaderboard" && request.method === "GET") {
    const out: any = { games: {}, top: [] };
    for (const g of GAME_NAMES) {
      const rows = ((await db.prepare("SELECT player_name, player_role, SUM(score) AS total, COUNT(*) AS plays FROM ms_game_scores WHERE school_id = ? AND game = ? GROUP BY player_name, player_role ORDER BY total DESC LIMIT 8").bind(schoolId, g).all()).results || []) as any[];
      out.games[g] = rows.map((r: any) => ({ name: String(r.player_name || ""), role: String(r.player_role || ""), total: Number(r.total || 0), plays: Number(r.plays || 0) }));
    }
    const top = ((await db.prepare("SELECT player_name, player_role, SUM(score) AS total, COUNT(*) AS plays FROM ms_game_scores WHERE school_id = ? GROUP BY player_name, player_role ORDER BY total DESC LIMIT 10").bind(schoolId).all()).results || []) as any[];
    out.top = top.map((r: any) => ({ name: String(r.player_name || ""), role: String(r.player_role || ""), total: Number(r.total || 0), plays: Number(r.plays || 0) }));
    return jsonOut(out);
  }

  if (path === "/api/ms/game/wheel" && request.method === "POST") {
    const prizes = [
      { label: "⭐ امتیاز +۵", score: 5 }, { label: "🌟 امتیاز +۱۰", score: 10 },
      { label: "💫 امتیاز +۱۵", score: 15 }, { label: "🎁 امتیاز +۲۰", score: 20 },
      { label: "🍀 امتیاز +۲۵", score: 25 }, { label: "🎀 امتیاز +۳۰", score: 30 },
      { label: "🏆 جایزه بزرگ +۵۰", score: 50 }, { label: "🌈 شانس +۸", score: 8 },
    ];
    const q = gameWho.id > 0
      ? await db.prepare("SELECT COUNT(*) AS n FROM ms_game_scores WHERE school_id = ? AND game = 'wheel' AND student_id = ? AND created_at >= ?").bind(schoolId, gameWho.id, todayStr()).first()
      : await db.prepare("SELECT COUNT(*) AS n FROM ms_game_scores WHERE school_id = ? AND game = 'wheel' AND player_name = ? AND created_at >= ?").bind(schoolId, gameWho.name, todayStr()).first();
    if (Number((q as any)?.n || 0) > 0) return jsonOut({ error: "گردونه‌ی امروز را قبلاً چرخانده‌ای! فردا دوباره بیا 🎡" }, 429);
    const idx = Math.floor(Math.random() * prizes.length);
    const prize = prizes[idx];
    await db
      .prepare("INSERT INTO ms_game_scores (school_id, class_id, student_id, player_name, player_role, game, score, detail, created_at) VALUES (?, ?, ?, ?, ?, 'wheel', ?, ?, ?)")
      .bind(schoolId, Number(tok.classId || 0), gameWho.id, gameWho.name, gameWho.role, prize.score, prize.label, nowIso())
      .run();
    return jsonOut({ ok: true, index: idx, prize: prize.label, score: prize.score });
  }

  // ==== 📄 کارنامه‌ی قابل چاپ (PDF از مرورگر — رایگان) ====
  if (path === "/api/ms/report-card" && request.method === "GET") {
    const sid = Number(new URL(request.url).searchParams.get("studentId")) || Number(tok.studentId || 0);
    if (!sid) return jsonOut({ error: "دانش‌آموز مشخص نیست." }, 400);
    if (isStudent && Number(tok.studentId) !== sid) return jsonOut({ error: "فقط کارنامه‌ی خودتان." }, 403);
    if (isParent && Number(tok.studentId) !== sid) return jsonOut({ error: "فقط کارنامه‌ی فرزندتان." }, 403);
    const st: any = await db
      .prepare("SELECT s.name, s.national_id, s.birthday, s.class_id, c.grade_name, c.class_name FROM ms_students s LEFT JOIN ms_classes c ON c.id = s.class_id WHERE s.id = ? AND s.school_id = ?")
      .bind(sid, schoolId)
      .first();
    if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
    const gRows = ((await db.prepare("SELECT subject, title, score, created_at FROM ms_grades WHERE school_id = ? AND student_id = ? ORDER BY id DESC").bind(schoolId, sid).all()).results || []) as any[];
    const subjMap: any = {};
    for (const g of gRows) {
      const sub = String(g.subject || "سایر");
      if (!subjMap[sub]) subjMap[sub] = { subject: sub, scores: [], count: 0, sum: 0 };
      const v = Number(g.score || 0);
      subjMap[sub].scores.push({ title: String(g.title || ""), score: v, date: String(g.created_at || "").split("T")[0] });
      subjMap[sub].count++; subjMap[sub].sum += v;
    }
    const subjects = Object.keys(subjMap).map((k) => ({ subject: k, avg: subjMap[k].count ? Math.round((subjMap[k].sum / subjMap[k].count) * 10) / 10 : 0, items: subjMap[k].scores.slice(0, 6) }));
    let overall = 0;
    if (subjects.length) overall = Math.round((subjects.reduce((a: any, b: any) => a + b.avg, 0) / subjects.length) * 10) / 10;
    const att: any = await db.prepare("SELECT status, COUNT(*) AS n FROM ms_attendance WHERE school_id = ? AND student_id = ? GROUP BY status").bind(schoolId, sid).all();
    const attMap: any = { present: 0, absent: 0, late: 0 };
    for (const r of ((att as any).results || []) as any[]) attMap[String(r.status || "")] = Number(r.n || 0);
    const pts: any = await db.prepare("SELECT COALESCE(SUM(delta),0) AS t FROM ms_points WHERE school_id = ? AND student_id = ?").bind(schoolId, sid).first();
    const certRows = ((await db.prepare("SELECT title, body, created_at FROM ms_certificates WHERE school_id = ? AND student_id = ? ORDER BY id DESC LIMIT 8").bind(schoolId, sid).all()).results || []) as any[];
    const subCount: any = await db.prepare("SELECT COUNT(*) AS n FROM ms_submissions WHERE school_id = ? AND student_id = ?").bind(schoolId, sid).first();
    return jsonOut({
      student: { name: String(st.name || ""), nationalId: String(st.national_id || ""), birthday: String(st.birthday || ""), className: String((st.grade_name || "") + " " + (st.class_name || "")).trim() },
      subjects, overall, att: attMap,
      points: Number((pts as any)?.t || 0),
      subs: Number((subCount as any)?.n || 0),
      certs: certRows.map((c: any) => ({ title: String(c.title || ""), body: String(c.body || ""), date: String(c.created_at || "").split("T")[0] })),
    });
  }

  // ==== 🏆 کوییز زنده تیمی (بدون امتیاز کلاسی — امتیاز بازی) ====
  const tqActiveRow = async (): Promise<any> => {
    return await db.prepare("SELECT * FROM ms_team_quiz WHERE school_id = ? AND status != 'finished' ORDER BY id DESC LIMIT 1").bind(schoolId).first();
  };
  const tqParse = (r: any): any => {
    let teams = [], questions = [];
    try { teams = JSON.parse(String(r.teams || "[]")); } catch {}
    try { questions = JSON.parse(String(r.questions || "[]")); } catch {}
    return { teams, questions };
  };

  if (path === "/api/ms/game/teamquiz/start" && request.method === "POST") {
    if (!(isTeacher || isAdmin || isSuper)) return jsonOut({ error: "فقط معلم/مدیر می‌تواند کوییز برگزار کند." }, 403);
    const existing: any = await tqActiveRow();
    if (existing && String(existing.status) !== "finished") return jsonOut({ error: "یک کوییز در جریان است؛ اول آن را تمام کنید." }, 409);
    const body = (await request.json().catch(() => ({}))) as any;
    const title = String(body.title || "").replace(/\s+/g, " ").trim().slice(0, 60) || "کوییز تیمی";
    const count = Math.max(3, Math.min(10, Number(body.count || 5)));
    let questions: any[] = [];
    const bank = ((await db.prepare("SELECT text, options, answer FROM ms_questions WHERE school_id = ? ORDER BY RANDOM() LIMIT ?").bind(schoolId, count).all()).results || []) as any[];
    for (const b of bank) {
      let opts: any[] = [];
      try { opts = JSON.parse(String(b.options || "[]")); } catch {}
      if (!Array.isArray(opts) || opts.length < 2) continue;
      let ci = Number(b.answer);
      if (isNaN(ci) || ci < 0 || ci >= opts.length) ci = Math.max(0, opts.indexOf(String(b.answer)));
      questions.push({ text: String(b.text || ""), options: opts.map((o: any) => String(o)), correct: ci });
    }
    if (questions.length < 3 && deps.generateQuiz) {
      try {
        const gen = (await deps.generateQuiz(title, count)) as any[];
        for (const q of (gen || []).slice(0, count)) {
          const opts = (q.options || []).map((o: any) => String(o));
          if (opts.length >= 2) questions.push({ text: String(q.question || q.text || ""), options: opts, correct: Math.min(Math.max(Math.round(Number(q.correct) || 1), 1), opts.length) - 1 });
        }
      } catch { /* AI در دسترس نیست */ }
    }
    if (questions.length < 3) {
      questions = [
        { text: "پایتخت ایران کجاست؟", options: ["تهران", "اصفهان", "شیراز", "تبریز"], correct: 0 },
        { text: "نتیجه‌ی ۷ × ۸ چند است؟", options: ["۵۴", "۵۶", "۶۴", "۴۸"], correct: 1 },
        { text: "کدام یک حیوان است؟", options: ["گلدان", "سنجاب", "کتاب", "مداد"], correct: 1 },
        { text: "فصل بعد از پاییز کدام است؟", options: ["بهار", "تابستان", "زمستان", "پاییز"], correct: 2 },
        { text: "آب از چه ساخته شده؟", options: ["هیدروژن و اکسیژن", "اکسیژن و نیتروژن", "کربن", "آهن"], correct: 0 },
      ];
    }
    const teams = [{ name: "🌟 تیم ستاره", ids: [] }, { name: "⚡ تیم برق", ids: [] }];
    await db
      .prepare("INSERT INTO ms_team_quiz (school_id, class_id, status, title, teams, questions, q_index, q_ends_at, created_by, created_at, updated_at) VALUES (?, ?, 'lobby', ?, ?, ?, -1, NULL, ?, ?, ?)")
      .bind(schoolId, Number(tok.classId || 0), title, JSON.stringify(teams), JSON.stringify(questions), String(tok.name || ""), nowIso(), nowIso())
      .run();
    const row: any = await tqActiveRow();
    return jsonOut({ ok: true, id: Number(row?.id || 0), count: questions.length });
  }

  if (path === "/api/ms/game/teamquiz/join" && request.method === "POST") {
    const row: any = await tqActiveRow();
    if (!row) return jsonOut({ error: "کوییز فعالی نیست." }, 404);
    const { teams } = tqParse(row);
    const me = Number(tok.studentId || 0);
    if (!isStudent || !me) return jsonOut({ error: "فقط دانش‌آموزان می‌توانند بپیوندند." }, 403);
    for (const t of teams) if ((t.ids || []).indexOf(me) >= 0) return jsonOut({ ok: true, team: t.name, id: Number(row.id) });
    const smaller = (teams[0].ids || []).length <= (teams[1].ids || []).length ? teams[0] : teams[1];
    smaller.ids = smaller.ids || [];
    smaller.ids.push(me);
    await db.prepare("UPDATE ms_team_quiz SET teams = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(teams), nowIso(), row.id).run();
    return jsonOut({ ok: true, team: smaller.name, id: Number(row.id) });
  }

  if (path === "/api/ms/game/teamquiz/state" && request.method === "GET") {
    const row: any = await tqActiveRow();
    if (!row) return jsonOut({ quiz: null });
    const { teams, questions } = tqParse(row);
    const me = Number(tok.studentId || 0);
    let myTeam = "";
    for (const t of teams) if ((t.ids || []).indexOf(me) >= 0) myTeam = t.name;
    // پیشروی خودکار: همه جواب دادند یا وقت تمام شد
    let qIndex = (row.q_index == null ? -1 : Number(row.q_index));
    let status = String(row.status || "lobby");
    if (status === "active" && qIndex >= 0) {
      const joined = teams.reduce((a: any, t: any) => a + ((t.ids || []).length), 0);
      const ans: any = await db.prepare("SELECT COUNT(*) AS n FROM ms_team_answers WHERE quiz_id = ? AND q_index = ?").bind(row.id, qIndex).first();
      const deadline = String(row.q_ends_at || "");
      const timeUp = deadline ? String(new Date().toISOString()) > deadline : false;
      if ((joined > 0 && Number((ans as any)?.n || 0) >= joined) || timeUp) {
        if (qIndex + 1 < questions.length) {
          qIndex++;
          await db.prepare("UPDATE ms_team_quiz SET q_index = ?, q_ends_at = ?, updated_at = ? WHERE id = ?").bind(qIndex, new Date(Date.now() + 45000).toISOString(), nowIso(), row.id).run();
        } else {
          status = "finished";
          await db.prepare("UPDATE ms_team_quiz SET status = 'finished', updated_at = ? WHERE id = ?").bind(nowIso(), row.id).run();
          // ثبت امتیاز بازی شخصی
          const corr = ((await db.prepare("SELECT student_id, student_name, SUM(correct) AS c FROM ms_team_answers WHERE quiz_id = ? GROUP BY student_id, student_name").bind(row.id).all()).results || []) as any[];
          for (const cr of corr) {
            await db
              .prepare("INSERT INTO ms_game_scores (school_id, class_id, student_id, player_name, player_role, game, score, detail, created_at) VALUES (?, 0, ?, ?, 'student', 'teamquiz', ?, ?, ?)")
              .bind(schoolId, Number(cr.student_id || 0), String(cr.student_name || ""), Number(cr.c || 0) * 20, "کوییز تیمی «" + String(row.title || "") + "»", nowIso())
              .run();
          }
        }
      }
    }
    // امتیاز تیم‌ها
    const rows = ((await db.prepare("SELECT team, SUM(correct) AS c FROM ms_team_answers WHERE quiz_id = ? GROUP BY team").bind(row.id).all()).results || []) as any[];
    const scoreMap: any = {};
    for (const r of rows) scoreMap[String(r.team || "")] = Number(r.c || 0);
    const scoreboard = (teams || []).map((t: any) => ({ name: t.name, score: Number(scoreMap[t.name] || 0), members: (t.ids || []).length }));
    const q = status === "active" && qIndex >= 0 && questions[qIndex] ? questions[qIndex] : null;
    const myAnsRow: any = q ? await db.prepare("SELECT answer FROM ms_team_answers WHERE quiz_id = ? AND q_index = ? AND student_id = ?").bind(row.id, qIndex, me).first() : null;
    const joined = (teams || []).reduce((a: any, t: any) => a + ((t.ids || []).length), 0);
    return jsonOut({
      quiz: {
        id: Number(row.id), status, title: String(row.title || ""), qIndex, total: questions.length,
        question: q ? { text: q.text, options: q.options } : null,
        myAnswer: myAnsRow ? Number(myAnsRow.answer) : null,
        endsIn: row.q_ends_at ? Math.max(0, Math.round((new Date(String(row.q_ends_at)).getTime() - Date.now()) / 1000)) : 0,
        myTeam, joined, scoreboard, isManager: isTeacher || isAdmin || isSuper,
      },
    });
  }

  if (path === "/api/ms/game/teamquiz/answer" && request.method === "POST") {
    const row: any = await tqActiveRow();
    if (!row || String(row.status) !== "active") return jsonOut({ error: "کوییز فعال نیست." }, 400);
    const body = (await request.json().catch(() => ({}))) as any;
    const me = Number(tok.studentId || 0);
    if (!isStudent || !me) return jsonOut({ error: "فقط دانش‌آموزان پاسخ می‌دهند." }, 403);
    const { teams, questions } = tqParse(row);
    const qIndex = (row.q_index == null ? -1 : Number(row.q_index));
    if (qIndex < 0 || !questions[qIndex]) return jsonOut({ error: "سوالی در جریان نیست." }, 400);
    const answer = Math.min(Math.max(Number(body.answer || 0), 0), 3);
    let myTeam = "";
    for (const t of teams) if ((t.ids || []).indexOf(me) >= 0) myTeam = t.name;
    if (!myTeam) return jsonOut({ error: "اول به کوییز بپیوند." }, 400);
    const dup: any = await db.prepare("SELECT id FROM ms_team_answers WHERE quiz_id = ? AND q_index = ? AND student_id = ?").bind(row.id, qIndex, me).first();
    if (dup) return jsonOut({ error: "قبلاً پاسخ داده‌ای." }, 409);
    const correct = Number(questions[qIndex].correct) === answer ? 1 : 0;
    await db
      .prepare("INSERT INTO ms_team_answers (quiz_id, school_id, student_id, student_name, team, q_index, answer, correct, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(row.id, schoolId, me, String(tok.name || ""), myTeam, qIndex, answer, correct, nowIso())
      .run();
    return jsonOut({ ok: true, correct });
  }

  if (path === "/api/ms/game/teamquiz/next" && request.method === "POST") {
    if (!(isTeacher || isAdmin || isSuper)) return jsonOut({ error: "فقط معلم/مدیر." }, 403);
    const row: any = await tqActiveRow();
    if (!row) return jsonOut({ error: "کوییزی نیست." }, 404);
    const { questions } = tqParse(row);
    const nextIdx = (row.q_index == null ? -1 : Number(row.q_index)) + 1;
    if (nextIdx >= questions.length) return jsonOut({ error: "سوالی باقی نمانده؛ کوییز را تمام کنید." }, 400);
    const st = nextIdx === 0 ? "active" : String(row.status);
    await db.prepare("UPDATE ms_team_quiz SET status = ?, q_index = ?, q_ends_at = ?, updated_at = ? WHERE id = ?").bind(st, nextIdx, new Date(Date.now() + 45000).toISOString(), nowIso(), row.id).run();
    return jsonOut({ ok: true, qIndex: nextIdx });
  }

  if (path === "/api/ms/game/teamquiz/finish" && request.method === "POST") {
    if (!(isTeacher || isAdmin || isSuper)) return jsonOut({ error: "فقط معلم/مدیر." }, 403);
    const row: any = await tqActiveRow();
    if (!row) return jsonOut({ error: "کوییزی نیست." }, 404);
    await db.prepare("UPDATE ms_team_quiz SET status = 'finished', updated_at = ? WHERE id = ?").bind(nowIso(), row.id).run();
    const corr = ((await db.prepare("SELECT student_id, student_name, SUM(correct) AS c FROM ms_team_answers WHERE quiz_id = ? GROUP BY student_id, student_name").bind(row.id).all()).results || []) as any[];
    for (const cr of corr) {
      await db
        .prepare("INSERT INTO ms_game_scores (school_id, class_id, student_id, player_name, player_role, game, score, detail, created_at) VALUES (?, 0, ?, ?, 'student', 'teamquiz', ?, ?, ?)")
        .bind(schoolId, Number(cr.student_id || 0), String(cr.student_name || ""), Number(cr.c || 0) * 20, "کوییز تیمی «" + String(row.title || "") + "»", nowIso())
        .run();
    }
    return jsonOut({ ok: true, scored: corr.length });
  }

  // ---- 🤖 ابزارهای هوشمند یادگیری (کارگاه) ----
  if (path === "/api/ms/edu/ai" && request.method === "POST") {
    if (!deps.aiTool) return jsonOut({ error: "سرویس هوش مصنوعی در دسترس نیست." }, 503);
    const body = (await request.json().catch(() => ({}))) as any;
    const tool = String(body.tool || "");
    const allowed = ["flashcards", "essay", "dictation", "science", "english", "mindmap", "summary", "exam", "plan", "scientist", "quizfromtext"];
    if (!allowed.includes(tool)) return jsonOut({ error: "ابزار نامعتبر است." }, 400);
    const result = await deps.aiTool(tool, body);
    if (result && typeof result === "object" && result.error) return jsonOut({ error: result.error }, 502);
    return jsonOut({ result });
  }

  // ==================== 📥 صندوق تایید معلم (ماموریت/کارگاه/فروشگاه) ====================
  if (path === "/api/ms/teacher/inbox" && request.method === "GET" && (isTeacher || isAdmin)) {
    const missions = await db
      .prepare(
        `SELECT m.*, s.name AS student_name FROM ms_missions m JOIN ms_students s ON s.id = m.student_id
         WHERE m.school_id = ? AND m.status = 'pending' ORDER BY m.id DESC LIMIT 30`
      )
      .bind(schoolId)
      .all();
    const labs = await db
      .prepare(
        `SELECT l.*, s.name AS student_name FROM ms_lab l JOIN ms_students s ON s.id = l.student_id
         WHERE l.school_id = ? AND l.status = 'pending' ORDER BY l.id DESC LIMIT 30`
      )
      .bind(schoolId)
      .all();
    const orders = await db
      .prepare(
        `SELECT o.*, s.name AS student_name, i.title AS item_title, i.cost FROM ms_shop_orders o
         JOIN ms_students s ON s.id = o.student_id JOIN ms_shop_items i ON i.id = o.item_id
         WHERE o.school_id = ? AND o.status = 'pending' ORDER BY o.id DESC LIMIT 30`
      )
      .bind(schoolId)
      .all();
    const cidQ = Number(url.searchParams.get("classId") || 0);
    const pendWhere = cidQ ? "(sub.class_id = ? OR sub.assignment_id = 0)" : "1=1";
    const pendBinds: any[] = cidQ ? [schoolId, cidQ] : [schoolId];
    const pendRows = await db
      .prepare(
        `SELECT sub.id, sub.text, sub.photo_b64, sub.video_b64, sub.audio_b64, sub.created_at, COALESCE(st.name, '⚠️ ناشناخته') AS student_name
         FROM ms_submissions sub LEFT JOIN ms_students st ON st.id = sub.student_id
         WHERE sub.school_id = ? AND ${pendWhere} AND COALESCE(sub.reviewed_at, '') = ''
         ORDER BY sub.id DESC`
      )
      .bind(...pendBinds)
      .all();
    const pendList = (pendRows.results || []) as any[];
    const pendingSubs = pendList.length;
    const recentSubs = pendList.slice(0, 5).map((s2: any) => ({
      id: Number(s2.id),
      name: s2.student_name,
      text: String(s2.text || "").slice(0, 60),
      hasPhoto: Boolean(s2.photo_b64),
      hasVideo: Boolean(s2.video_b64),
      hasAudio: Boolean((s2 as any).audio_b64),
      date: String(s2.created_at || "").split("T")[0],
    }));
    return jsonOut({
      pendingSubs,
      recentSubs,
      missions: (missions.results || []).map((m: any) => ({
        id: Number(m.id),
        studentId: Number(m.student_id),
        studentName: m.student_name,
        mission: m.mission,
        proof: m.proof,
        date: m.date,
      })),
      labs: (labs.results || []).map((l: any) => ({
        id: Number(l.id),
        studentId: Number(l.student_id),
        studentName: l.student_name,
        tool: l.tool,
        topic: l.topic,
        summary: l.summary,
        date: String(l.created_at || "").split("T")[0],
      })),
      orders: (orders.results || []).map((o: any) => ({
        id: Number(o.id),
        studentId: Number(o.student_id),
        studentName: o.student_name,
        itemTitle: o.item_title,
        cost: Number(o.cost),
        date: String(o.created_at || "").split("T")[0],
      })),
    });
  }

  if (path === "/api/ms/teacher/inbox/approve" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const kind = String(body.kind || "");
    const id = Number(body.id || 0);
    const approve = body.decision !== "reject";
    const points = Math.max(0, msNum(body.points) || 0);
    const feedback = String(body.feedback || "").trim();
    const givePoints = async (sid: number, pts: number, reason: string) => {
      if (pts > 0) {
        await db
          .prepare("INSERT INTO ms_points (school_id, class_id, student_id, delta, reason, created_by, created_at) VALUES (?, (SELECT class_id FROM ms_students WHERE id = ?), ?, ?, ?, ?, ?)")
          .bind(schoolId, sid, sid, pts, reason, "معلم", nowIso())
          .run();
        await msSyncLegacyScore(db, sid, pts);
      }
    };
    if (kind === "mission") {
      const m: any = await db.prepare("SELECT * FROM ms_missions WHERE id = ? AND school_id = ?").bind(id, schoolId).first();
      if (!m) return jsonOut({ error: "ماموریت یافت نشد." }, 404);
      await db
        .prepare("UPDATE ms_missions SET status = ?, points = ?, feedback = ? WHERE id = ?")
        .bind(approve ? "approved" : "rejected", approve ? points : 0, feedback, id)
        .run();
      if (approve) await givePoints(Number(m.student_id), points, "تایید ماموریت روز");
      await msTgNotifyStudent(db, deps, schoolId, Number(m.student_id), approve ? `✅ ماموریت روز تایید شد (+${points} ⭐)${feedback ? "\n💬 " + feedback : ""}` : `❌ ماموریت روز تایید نشد${feedback ? "\n💬 " + feedback : ""}`);
      return jsonOut({ ok: true });
    }
    if (kind === "lab") {
      const l: any = await db.prepare("SELECT * FROM ms_lab WHERE id = ? AND school_id = ?").bind(id, schoolId).first();
      if (!l) return jsonOut({ error: "گزارش کارگاه یافت نشد." }, 404);
      await db
        .prepare("UPDATE ms_lab SET status = ?, points = ?, feedback = ? WHERE id = ?")
        .bind(approve ? "approved" : "rejected", approve ? points : 0, feedback, id)
        .run();
      if (approve) await givePoints(Number(l.student_id), points, "تایید کارگاه یادگیری");
      await msTgNotifyStudent(db, deps, schoolId, Number(l.student_id), approve ? `✅ گزارش کارگاه تایید شد (+${points} ⭐)${feedback ? "\n💬 " + feedback : ""}` : `❌ گزارش کارگاه تایید نشد${feedback ? "\n💬 " + feedback : ""}`);
      return jsonOut({ ok: true });
    }
    if (kind === "order") {
      const o: any = await db.prepare("SELECT * FROM ms_shop_orders WHERE id = ? AND school_id = ?").bind(id, schoolId).first();
      if (!o) return jsonOut({ error: "سفارش یافت نشد." }, 404);
      if (approve) {
        const item: any = await db.prepare("SELECT * FROM ms_shop_items WHERE id = ?").bind(Number(o.item_id)).first();
        const cost = Number(item?.cost || 0);
        await db.prepare("UPDATE ms_shop_orders SET status = 'approved' WHERE id = ?").bind(id).run();
        await db
          .prepare("INSERT INTO ms_points (school_id, class_id, student_id, delta, reason, created_by, created_at) VALUES (?, (SELECT class_id FROM ms_students WHERE id = ?), ?, ?, ?, ?, ?)")
          .bind(schoolId, Number(o.student_id), Number(o.student_id), -cost, `خرید جایزه: ${item?.title || ""}`, "فروشگاه", nowIso())
          .run();
        await msSyncLegacyScore(db, Number(o.student_id), -cost);
      } else {
        await db.prepare("UPDATE ms_shop_orders SET status = 'rejected' WHERE id = ?").bind(id).run();
      }
      await msTgNotifyStudent(db, deps, schoolId, Number(o.student_id), approve ? "✅ جایزه شما تایید و تحویل شد 🎁" : "❌ سفارش جایزه رد شد.");
      return jsonOut({ ok: true });
    }
    return jsonOut({ error: "نوع نامعتبر." }, 400);
  }

  if (path === "/api/ms/admin/merge-legacy-duplicates" && request.method === "POST" && (isAdmin || isSuper)) {
    // ادغام دانش‌آموزان تکراری تلگرام (چند اکانت با یک نام) → فقط یک ردیف به ازای هر نام
    const normL = (x: string): string => String(x || "").replace(/[\u200c\u200d\u200e\u200f]/g, "").replace(/\s+/g, "").trim();
    const allRows = ((await db.prepare("SELECT user_id, name, score FROM students").all()).results || []) as any[];
    const msTgs = new Set(((await db.prepare("SELECT tg_id FROM ms_students WHERE tg_id != ''").all()).results || []).map((m: any) => String(m.tg_id || "")));
    const groups = new Map<string, any[]>();
    for (const r of allRows) {
      const k = normL(r.name);
      if (k.length < 3) continue;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(r);
    }
    let merged = 0;
    let removed = 0;
    for (const [k, g] of groups) {
      if (g.length < 2) continue;
      g.sort((a, b) => {
        const pa = msTgs.has(String(a.user_id)) ? 2 : 0;
        const pb = msTgs.has(String(b.user_id)) ? 2 : 0;
        if (pa !== pb) return pb - pa;
        return Number(b.score || 0) - Number(a.score || 0);
      });
      const keep = g[0];
      const bestScore = Math.max(...g.map((x: any) => Number(x.score || 0)));
      // مجموع امتیاز واقعی (پنل) را هم در نظر بگیر
      const msAll = ((await db.prepare("SELECT id, name, school_id, class_id FROM ms_students").all()).results || []) as any[];
      const msHit = msAll.find((m: any) => normL(m.name) === k) || null;
      let msTotal = 0;
      if (msHit) {
        const pr: any = await db.prepare("SELECT COALESCE(SUM(delta),0) AS t FROM ms_points WHERE student_id = ?").bind(Number(msHit.id)).first();
        msTotal = Number(pr?.t || 0);
      }
      const finalScore = Math.max(bestScore, msTotal);
      await db.prepare("UPDATE students SET score = ? WHERE user_id = ?").bind(finalScore, Number(keep.user_id)).run();
      for (const d of g.slice(1)) {
        await db.prepare("DELETE FROM students WHERE user_id = ?").bind(Number(d.user_id)).run();
        removed++;
      }
      merged++;
    }
    return jsonOut({ ok: true, merged, removed });
  }

  if (path === "/api/ms/admin/resync-points" && request.method === "POST" && (isAdmin || isSuper)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const rsSchool = Number(body.schoolId || schoolId);
    if (!Number.isFinite(rsSchool) || rsSchool <= 0) return jsonOut({ error: "schoolId لازم است." }, 400);
    const list = ((await db.prepare("SELECT id FROM ms_students WHERE school_id = ?").bind(rsSchool).all()).results || []) as any[];
    const out: any[] = [];
    for (const s2 of list) {
      const one = await msResyncLegacy(db, Number(s2.id));
      if (one) out.push(one);
    }
    return jsonOut({ ok: true, synced: out.length, students: out });
  }

  if (path === "/api/ms/teacher/points" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const sid = Number(body.studentId || 0);
    const delta = msNum(body.delta);
    if (!sid || !delta) return jsonOut({ error: "دانش‌آموز و مقدار امتیاز لازم است." }, 400);
    const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(sid, schoolId).first();
    if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
    await db
      .prepare("INSERT INTO ms_points (school_id, class_id, student_id, delta, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(schoolId, Number(st.class_id), sid, delta, String(body.reason || "").trim() || "امتیاز معلم", "معلم", nowIso())
      .run();
    await msSyncLegacyScore(db, sid, delta);
    const rTxt = String(body.reason || "").trim();
    await msTgNotifyStudent(
      db,
      deps,
      schoolId,
      sid,
      delta > 0
        ? "⭐ " + delta + " امتیاز از طرف معلم دریافت کردی! 🎉" + (rTxt ? "\n💬 " + rTxt : "")
        : "🔻 " + Math.abs(delta) + " امتیاز از امتیازت کسر شد." + (rTxt ? "\n💬 " + rTxt : "")
    );
    return jsonOut({ ok: true });
  }

  // ---- 🛒 فروشگاه (مدیریت معلم) ----
  if (path === "/api/ms/teacher/shop" && request.method === "GET" && (isTeacher || isAdmin)) {
    const rows = await db.prepare("SELECT * FROM ms_shop_items WHERE school_id = ? AND active = 1 ORDER BY cost").bind(schoolId).all();
    return jsonOut({ items: (rows.results || []).map((i: any) => ({ id: Number(i.id), title: i.title, cost: Number(i.cost), active: Number(i.active) === 1 })) });
  }
  if (path === "/api/ms/teacher/shop" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const title = String(body.title || "").trim();
    const cost = Number(body.cost || 0);
    if (title.length < 2 || cost < 1) return jsonOut({ error: "عنوان و امتیاز جایزه را وارد کنید." }, 400);
    await db
      .prepare("INSERT INTO ms_shop_items (school_id, title, cost, created_at) VALUES (?, ?, ?, ?)")
      .bind(schoolId, title, cost, nowIso())
      .run();
    return jsonOut({ ok: true });
  }
  if (path === "/api/ms/teacher/shop/delete" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    await db.prepare("UPDATE ms_shop_items SET active = 0 WHERE id = ? AND school_id = ?").bind(Number(body.id || 0), schoolId).run();
    return jsonOut({ ok: true });
  }

  // ---- 📂 کتابخانه (مدیریت معلم) ----
  if (path === "/api/ms/teacher/library" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const title = String(body.title || "").trim();
    if (title.length < 2) return jsonOut({ error: "عنوان جزوه کوتاه است." }, 400);
    await db
      .prepare("INSERT INTO ms_library (school_id, title, body, created_by, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(schoolId, title, String(body.body || "").trim(), "معلم", nowIso())
      .run();
    return jsonOut({ ok: true });
  }
  if (path === "/api/ms/teacher/library/delete" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    await db.prepare("DELETE FROM ms_library WHERE id = ? AND school_id = ?").bind(Number(body.id || 0), schoolId).run();
    return jsonOut({ ok: true });
  }
  // ---- ⏰ ددلاین‌ها و امتحانات ----
  const teachHasClass = async (cid: number): Promise<boolean> => {
    if (isAdmin) return true;
    const trow: any = await db.prepare("SELECT subjects FROM ms_teachers WHERE id = ? AND school_id = ?").bind(Number(tok.teacherId || tok.userId || 0), schoolId).first();
    if (!trow) return false;
    try {
      const subs = JSON.parse(String(trow.subjects || "{}"));
      return String(cid) in subs;
    } catch {
      return false;
    }
  };
  if (path === "/api/ms/teacher/deadlines" && request.method === "GET" && (isTeacher || isAdmin)) {
    const cid = Number(url.searchParams.get("classId") || 0);
    const cls: any = await db.prepare("SELECT * FROM ms_classes WHERE id = ? AND school_id = ?").bind(cid, schoolId).first();
    if (!cls || !(await teachHasClass(cid))) return jsonOut({ error: "این کلاس در اختیار شما نیست." }, 403);
    const rows = await db.prepare("SELECT * FROM ms_deadlines WHERE class_id = ? AND school_id = ? ORDER BY date").bind(cid, schoolId).all();
    return jsonOut({ deadlines: (rows.results || []).map((d: any) => ({ id: Number(d.id), title: d.title, date: d.date })) });
  }
  if (path === "/api/ms/teacher/deadlines" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const cid = Number(body.classId || 0);
    const cls: any = await db.prepare("SELECT * FROM ms_classes WHERE id = ? AND school_id = ?").bind(cid, schoolId).first();
    if (!cls || !(await teachHasClass(cid))) return jsonOut({ error: "این کلاس در اختیار شما نیست." }, 403);
    const title = String(body.title || "").trim().slice(0, 200);
    const date = String(body.date || "").trim().slice(0, 30);
    if (!title || !date) return jsonOut({ error: "عنوان و تاریخ لازم است." }, 400);
    await db.prepare("INSERT INTO ms_deadlines (school_id, class_id, title, date, created_at) VALUES (?, ?, ?, ?, ?)").bind(schoolId, cid, title, date, nowIso()).run();
    return jsonOut({ ok: true });
  }
  if (path === "/api/ms/teacher/deadlines/delete" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    await db.prepare("DELETE FROM ms_deadlines WHERE id = ? AND school_id = ?").bind(Number(body.id || 0), schoolId).run();
    return jsonOut({ ok: true });
  }
  // ---- 🆘 مباحث گنگ ----
  if (path === "/api/ms/teacher/muddy" && request.method === "GET" && (isTeacher || isAdmin)) {
    const rows = await db
      .prepare(
        `SELECT mm.*, s.name AS student_name, s.class_id FROM ms_muddy mm JOIN ms_students s ON s.id = mm.student_id
         WHERE mm.school_id = ? ORDER BY mm.id DESC LIMIT 50`
      )
      .bind(schoolId)
      .all();
    return jsonOut({
      muddy: (rows.results || []).map((m: any) => ({
        id: Number(m.id), studentId: Number(m.student_id), studentName: m.student_name,
        classId: Number(m.class_id), topic: m.topic, status: m.status,
        date: String(m.created_at || "").split("T")[0],
      })),
    });
  }
  if (path === "/api/ms/teacher/muddy/resolve" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    await db.prepare("UPDATE ms_muddy SET status = 'resolved' WHERE id = ? AND school_id = ?").bind(Number(body.id || 0), schoolId).run();
    return jsonOut({ ok: true });
  }
  // ---- 🏅 لوح تقدیر و افتخارات ----
  if (path === "/api/ms/teacher/certificates" && request.method === "POST" && (isTeacher || isAdmin)) {
    const body = (await request.json().catch(() => ({}))) as any;
    const st: any = await db.prepare("SELECT * FROM ms_students WHERE id = ? AND school_id = ?").bind(Number(body.studentId || 0), schoolId).first();
    if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
    const title = String(body.title || "").trim().slice(0, 200) || "لوح تقدیر";
    const text = String(body.body || "").trim().slice(0, 2000);
    await db
      .prepare("INSERT INTO ms_certificates (school_id, class_id, student_id, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(schoolId, Number(st.class_id), Number(st.id), title, text, nowIso())
      .run();
    return jsonOut({ ok: true });
  }
  if (path === "/api/ms/teacher/certificates" && request.method === "GET" && (isTeacher || isAdmin)) {
    const rows = await db
      .prepare(
        `SELECT c.*, s.name AS student_name FROM ms_certificates c JOIN ms_students s ON s.id = c.student_id
         WHERE c.school_id = ? ORDER BY c.id DESC LIMIT 50`
      )
      .bind(schoolId)
      .all();
    return jsonOut({
      certificates: (rows.results || []).map((c: any) => ({
        id: Number(c.id), studentId: Number(c.student_id), studentName: c.student_name,
        title: c.title, body: c.body, date: String(c.created_at || "").split("T")[0],
      })),
    });
  }

  return jsonOut({ error: "مسیر یافت نشد." }, 404);
}
