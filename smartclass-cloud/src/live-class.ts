// ============================================================================
// 🎥 موتور کلاس مجازی زنده (SmartClass Live Classroom — مشابه Adobe Connect)
// پشتیبانی از: وایت‌برد چندصفحه‌ای همگام، اسلاید عکس و PDF، لیزر، پای‌تخته بردن دانش‌آموز،
// دست بلند کردن (✋)، گفتگوی زنده، نظرسنجی لحظه‌ای و سیگنالینگ WebRTC صوتی/تصویری
// ۱۰۰٪ رایگان، بدون فیلتر و بدون اشغال فضای دیتابیس Turso
// ============================================================================

export interface LiveStrokePoint {
  x: number;
  y: number;
}

export interface LiveStroke {
  seq: number;
  id: string;
  authorId: number;
  authorName: string;
  tool: "pen" | "highlighter" | "eraser" | "line" | "rect" | "circle";
  color: string;
  width: number;
  points: LiveStrokePoint[];
}

export interface LiveBoardPage {
  pageIndex: number;
  bgKind: "blank" | "grid" | "lined" | "green" | "image";
  slideId: string;
  title: string;
  rev: number;
  strokes: LiveStroke[];
}

export interface LiveParticipant {
  key: string; // "teacher" or "st_<uid>"
  role: "teacher" | "student";
  userId: number;
  name: string;
  lastSeen: number;
  handRaised: boolean;
  handRaisedAt: number;
  canSpeak: boolean;
  canDraw: boolean;
  mediaActive: "none" | "audio" | "video" | "screen";
}

export interface LiveChatMsg {
  id: number;
  senderRole: "teacher" | "student";
  senderName: string;
  text: string;
  time: string;
}

export interface LivePollState {
  id: number;
  question: string;
  options: string[];
  active: boolean;
  votes: Record<string, number>; // participantKey -> optionIndex
}

export interface RtcSignalMsg {
  id: number;
  from: string;
  to: string; // target participantKey or "*"
  kind: "offer" | "answer" | "ice" | "bye" | "renegotiate";
  payload: any;
  ts: number;
}

interface LiveClassroomMemory {
  active: boolean;
  roomId: string;
  title: string;
  startedAt: string;
  chatLocked: boolean;
  videoEngine: "webrtc" | "jitsi";
  jitsiRoomName: string;
  currentPage: number;
  strokeSeq: number;
  chatSeq: number;
  signalSeq: number;
  pollSeq: number;
  laser: { x: number; y: number; ts: number; active: boolean };
  pages: LiveBoardPage[];
  slides: Map<string, { bytes: Uint8Array; mime: string }>;
  participants: Map<string, LiveParticipant>;
  attendanceMarked: Set<number>;
  chat: LiveChatMsg[];
  signals: RtcSignalMsg[];
  poll: LivePollState | null;
  relay: { img: string; ts: number; seq: number };
  relayAudio: { seq: number; data: string }[];
  relayAudioSeq: number;
  relayNeededAt: number;
}

function createFreshPage(pageIndex: number): LiveBoardPage {
  return {
    pageIndex,
    bgKind: "blank",
    slideId: "",
    title: `صفحه ${pageIndex + 1}`,
    rev: 1,
    strokes: [],
  };
}

function initMemory(): LiveClassroomMemory {
  return {
    active: false,
    roomId: "",
    title: "کلاس آنلاین هوشمند",
    startedAt: "",
    chatLocked: false,
    videoEngine: "webrtc",
    jitsiRoomName: "",
    currentPage: 0,
    strokeSeq: 0,
    chatSeq: 0,
    signalSeq: 0,
    pollSeq: 0,
    laser: { x: 500, y: 350, ts: 0, active: false },
    pages: [createFreshPage(0)],
    slides: new Map(),
    participants: new Map(),
    attendanceMarked: new Set(),
    chat: [],
    signals: [],
    poll: null,
    relay: { img: "", ts: 0, seq: 0 },
    relayAudio: [],
    relayAudioSeq: 0,
    relayNeededAt: 0,
  };
}

const gAny = globalThis as any;
const MAX_LIVE_ROOMS = 40;
function getRoomsMap(): Map<string, LiveClassroomMemory> {
  if (!gAny.__smartClassLiveRooms) {
    gAny.__smartClassLiveRooms = new Map<string, LiveClassroomMemory>();
  }
  return gAny.__smartClassLiveRooms as Map<string, LiveClassroomMemory>;
}
function getRoom(roomKey: string): LiveClassroomMemory {
  const map = getRoomsMap();
  let room = map.get(roomKey);
  if (!room) {
    // نگهداری حداکثر ۴۰ اتاق هم‌زمان — اتاق‌های پایان‌یافته اولویت حذف دارند
    if (map.size >= MAX_LIVE_ROOMS) {
      for (const [k, v] of map) {
        if (!v.active && k !== roomKey) {
          map.delete(k);
          if (map.size < MAX_LIVE_ROOMS) break;
        }
      }
    }
    room = initMemory();
    map.set(roomKey, room);
  }
  return room;
}
function findSlideInAnyRoom(id: string): { bytes: Uint8Array; mime: string } | null {
  for (const room of getRoomsMap().values()) {
    const item = room.slides.get(id);
    if (item) return item;
  }
  return null;
}

// ===== پایدارسازی وضعیت کلاس زنده در دیتابیس (Workers: حافظه‌ی داخلی بین درخواست‌ها گم می‌شود) =====
function liveB64(bytes: Uint8Array): string {
  let bin = "";
  const CH = 8192;
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CH)) as any);
  return btoa(bin);
}
function liveUnb64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
let liveEventsEnsured = false;
async function liveEnsureEvents(db: any): Promise<void> {
  if (liveEventsEnsured) return;
  try { await db.prepare("CREATE TABLE IF NOT EXISTS ms_live_events (id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT, kind TEXT, from_key TEXT, to_key TEXT, payload TEXT, created TEXT)").run(); liveEventsEnsured = true; } catch {}
}
async function liveAppendEvent(db: any, room: string, kind: string, fromKey: string, toKey: string, payloadObj: any): Promise<number> {
  try {
    await liveEnsureEvents(db);
    const r: any = await db.prepare("INSERT INTO ms_live_events (room, kind, from_key, to_key, payload, created) VALUES (?,?,?,?,?,?)").bind(room, kind, fromKey, toKey, JSON.stringify(payloadObj ?? null), new Date().toISOString()).run();
    return Number(r?.meta?.last_row_id || 0);
  } catch { return 0; }
}
async function liveFindSlide(db: any, id: string): Promise<{ bytes: Uint8Array; mime: string } | null> {
  try {
    const row: any = await db.prepare("SELECT value FROM bot_state WHERE key = ?").bind("livecls_slide_" + id).first();
    if (row && row.value) {
      const d = JSON.parse(String(row.value));
      if (d && d.bytes) return { bytes: liveUnb64(String(d.bytes)), mime: String(d.mime || "image/png") };
    }
  } catch {}
  return null;
}
function liveRoomSig(room: LiveClassroomMemory): string {
  const parts: any[] = [];
  for (const [, p] of room.participants) parts.push([p.key, Math.floor((p.lastSeen || 0) / 10000)]);
  return JSON.stringify({
    active: room.active, roomId: room.roomId, title: room.title, startedAt: room.startedAt,
    chatLocked: room.chatLocked, videoEngine: room.videoEngine, jitsiRoomName: room.jitsiRoomName,
    currentPage: room.currentPage, strokeSeq: room.strokeSeq,
    laser: [Math.round(room.laser.x), Math.round(room.laser.y), room.laser.active ? 1 : 0, Math.floor((room.laser.ts || 0) / 10000)],
    pages: room.pages, participants: parts, attendanceMarked: Array.from(room.attendanceMarked).sort(),
    poll: room.poll, relayNeededAt: Math.floor((room.relayNeededAt || 0) / 10000),
  });
}
function liveRoomSaveState(room: LiveClassroomMemory): string {
  return JSON.stringify({
    active: room.active, roomId: room.roomId, title: room.title, startedAt: room.startedAt,
    chatLocked: room.chatLocked, videoEngine: room.videoEngine, jitsiRoomName: room.jitsiRoomName,
    currentPage: room.currentPage, strokeSeq: room.strokeSeq,
    laser: room.laser, pages: room.pages, participants: Array.from(room.participants.entries()),
    attendanceMarked: Array.from(room.attendanceMarked), poll: room.poll, relayNeededAt: room.relayNeededAt,
  });
}
function liveRoomLoadState(room: LiveClassroomMemory, raw: string): void {
  try {
    const d = JSON.parse(raw);
    room.active = !!d.active; room.roomId = String(d.roomId || ""); room.title = String(d.title || "");
    room.startedAt = String(d.startedAt || ""); room.chatLocked = !!d.chatLocked;
    room.videoEngine = d.videoEngine === "jitsi" ? "jitsi" : "webrtc";
    room.jitsiRoomName = String(d.jitsiRoomName || "");
    room.currentPage = Number(d.currentPage || 0); room.strokeSeq = Number(d.strokeSeq || 0);
    room.laser = d.laser && typeof d.laser.x === "number" ? d.laser : { x: 500, y: 350, ts: 0, active: false };
    room.pages = Array.isArray(d.pages) && d.pages.length ? d.pages : [createFreshPage(0)];
    room.participants = new Map(Array.isArray(d.participants) ? d.participants : []);
    room.attendanceMarked = new Set(Array.isArray(d.attendanceMarked) ? d.attendanceMarked : []);
    room.poll = d.poll || null;
    room.relayNeededAt = Number(d.relayNeededAt || 0);
    room.chat = []; room.signals = [];
  } catch {}
}
async function liveRoomHydrate(db: any, roomKey: string, room: LiveClassroomMemory): Promise<void> {
  try {
    const [row, rr]: any[] = await Promise.all([
      db.prepare("SELECT value FROM bot_state WHERE key = ?").bind("livecls_room_" + roomKey).first(),
      db.prepare("SELECT value FROM bot_state WHERE key = ?").bind("livecls_relay_" + roomKey).first()
    ]);
    if (row && row.value) liveRoomLoadState(room, String(row.value));
    if (rr && rr.value) {
      const rd = JSON.parse(String(rr.value));
      if (rd.relay) room.relay = rd.relay;
      if (Array.isArray(rd.relayAudio)) room.relayAudio = rd.relayAudio;
      room.relayAudioSeq = Number(rd.relayAudioSeq || 0);
    }
  } catch {}
}
async function liveRoomPersist(db: any, roomKey: string, room: LiveClassroomMemory, groups: string[], relayBefore: string): Promise<void> {
  try {
    if (groups.length) {
      // read-merge-write تازه: فقط فیلدهای گروهِ همین درخواست نوشته می‌شود تا نوشتنِ کهنه، state تازه را overwrite نکند
      let cur: any = {};
      try {
        const row: any = await db.prepare("SELECT value FROM bot_state WHERE key = ?").bind("livecls_room_" + roomKey).first();
        if (row && row.value) cur = JSON.parse(String(row.value));
      } catch {}
      if (groups.indexOf("control") >= 0) {
        cur.active = room.active; cur.roomId = room.roomId; cur.title = room.title; cur.startedAt = room.startedAt;
        cur.chatLocked = room.chatLocked; cur.videoEngine = room.videoEngine; cur.jitsiRoomName = room.jitsiRoomName;
      }
      if (groups.indexOf("board") >= 0) {
        cur.pages = room.pages; cur.currentPage = room.currentPage; cur.strokeSeq = room.strokeSeq;
      }
      if (groups.indexOf("people") >= 0) {
        cur.participants = Array.from(room.participants.entries());
        cur.attendanceMarked = Array.from(room.attendanceMarked);
        // relayNeededAt باید max-merge شود تا نوشتنِ کهنه با ۰، درخواستِ تازه‌ی relay را پاک نکند؛
        // start/stop (گروه control) مستقیم مقدار را می‌نویسند تا پایان کلاس ریست شود
        if (groups.indexOf("control") >= 0) cur.relayNeededAt = room.relayNeededAt;
        else cur.relayNeededAt = Math.max(Number(cur.relayNeededAt) || 0, Number(room.relayNeededAt) || 0);
      }
      if (groups.indexOf("poll") >= 0) {
        cur.poll = room.poll; cur.laser = room.laser;
      }
      await db.prepare("INSERT INTO bot_state (key, value, updated) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated = excluded.updated").bind("livecls_room_" + roomKey, JSON.stringify(cur), new Date().toISOString()).run();
      if (groups.indexOf("control") >= 0 && !room.active) {
        try {
          const slideIds = new Set<string>();
          for (const pg of (Array.isArray(cur.pages) ? cur.pages : room.pages) || []) if (pg && pg.slideId) slideIds.add(String(pg.slideId));
          for (const sid of slideIds) await db.prepare("DELETE FROM bot_state WHERE key = ?").bind("livecls_slide_" + sid).run();
        } catch {}
      }
    }
    const relayAfter = JSON.stringify({ relay: room.relay, relayAudio: room.relayAudio.slice(-10), relayAudioSeq: room.relayAudioSeq });
    if (relayAfter !== relayBefore) {
      await db.prepare("INSERT INTO bot_state (key, value, updated) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated = excluded.updated").bind("livecls_relay_" + roomKey, relayAfter, new Date().toISOString()).run();
    }
  } catch {}
}

export async function getLiveRoomsStats(db?: any): Promise<Array<{ roomKey: string; active: boolean; title: string; online: number; schoolId: number; classId: number }>> {
  const out: Array<{ roomKey: string; active: boolean; title: string; online: number; schoolId: number; classId: number }> = [];
  const seen = new Set<string>();
  for (const [k, v] of getRoomsMap()) {
    const m = /^s(\d+)c(\d+)$/.exec(k);
    out.push({
      roomKey: k,
      active: v.active,
      title: v.title,
      online: v.participants.size,
      schoolId: m ? Number(m[1]) : 0,
      classId: m ? Number(m[2]) : 0,
    });
    seen.add(k);
  }
  if (db) {
    try {
      const rows: any = await db.prepare("SELECT key, value FROM bot_state WHERE key LIKE 'livecls_room_%'").all();
      for (const rw of ((rows.results || []) as any[])) {
        const k = String(rw.key).slice("livecls_room_".length);
        if (!k || seen.has(k)) continue;
        try {
          const d = JSON.parse(String(rw.value || "{}"));
          const m = /^s(\d+)c(\d+)$/.exec(k);
          out.push({
            roomKey: k,
            active: !!d.active,
            title: String(d.title || ""),
            online: Array.isArray(d.participants) ? d.participants.length : 0,
            schoolId: m ? Number(m[1]) : 0,
            classId: m ? Number(m[2]) : 0,
          });
        } catch {}
      }
    } catch {}
  }
  return out;
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

function jsonOut(data: any, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...CORS_HEADERS,
    },
  });
}

function decodeDataUrl(dataUrl: string): { bytes: Uint8Array; mime: string } | null {
  try {
    let mime = "image/jpeg";
    let b64 = dataUrl;
    if (dataUrl.includes(",")) {
      const [hdr, rest] = dataUrl.split(",");
      b64 = rest;
      const m = hdr.match(/data:([^;]+)/i);
      if (m && m[1]) mime = m[1];
    }
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return { bytes: out, mime };
  } catch {
    return null;
  }
}

function nowHHMM(): string {
  try {
    return new Intl.DateTimeFormat("fa-IR", {
      timeZone: "Asia/Tehran",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(11, 16);
  }
}

function pruneStale(room: LiveClassroomMemory) {
  const cutoff = Date.now() - 25000;
  for (const [k, p] of room.participants.entries()) {
    if (p.lastSeen < cutoff) {
      room.participants.delete(k);
    }
  }
  const sigCutoff = Date.now() - 30000;
  if (room.signals.length > 300) {
    room.signals = room.signals.filter((s) => s.ts >= sigCutoff).slice(-200);
  }
}

function buildPollSummary(poll: LivePollState | null) {
  if (!poll) return null;
  const counts = poll.options.map(() => 0);
  let total = 0;
  for (const optIdx of Object.values(poll.votes)) {
    if (optIdx >= 0 && optIdx < counts.length) {
      counts[optIdx]++;
      total++;
    }
  }
  return {
    id: poll.id,
    question: poll.question,
    options: poll.options,
    active: poll.active,
    counts,
    total,
  };
}

export async function getLiveRoomPublicStatus(roomKey: string = "default", db?: any) {
  const room = getRoom(roomKey);
  if (db) { try { await liveRoomHydrate(db, roomKey, room); } catch {} }
  pruneStale(room);
  return {
    active: room.active,
    roomId: room.roomId,
    title: room.title,
    startedAt: room.startedAt,
    onlineCount: room.participants.size,
    roomKey,
  };
}

export interface LiveClassDeps {
  db?: any;
  verifyAuth: (req: Request, url: URL) => Promise<{ role: string; userId?: number; studentId?: number; schoolId?: number; classId?: number; teacherId?: number; name?: string } | null>;
  getStudent: (userId: number) => Promise<{ user_id: number; name: string } | null>;
  getAllStudents: () => Promise<Array<{ user_id: number; name: string }>>;
  markStudentPresentToday: (userId: number, name: string) => Promise<void>;
  notifyTelegramClassStarted: (title: string) => Promise<number>;
  teacherName: string;
  // ---- پشتیبانی چندمدرسه‌ای (اختیاری) ----
  classAccess?: (schoolId: number, classId: number, auth: { role: string; teacherId?: number; studentId?: number }) => Promise<{ ok: boolean; name?: string; myUserId?: number }>;
  classRoster?: (schoolId: number, classId: number) => Promise<Array<{ user_id: number; name: string }>>;
  markClassStudentPresent?: (schoolId: number, classId: number, uid: number, name: string) => Promise<void>;
  notifyClassStarted?: (schoolId: number, classId: number, title: string) => Promise<number>;
}

async function handleLiveClassRequestInner(
  request: Request,
  url: URL,
  deps: LiveClassDeps,
  roomOverride?: LiveClassroomMemory | null
): Promise<Response | null> {
  const path = url.pathname;
  if (!path.startsWith("/api/app/live/")) return null;

  if (request.method === "OPTIONS") {
    return new Response(null, { headers: CORS_HEADERS });
  }

  // ۱. سرو تصویر اسلاید تخته (با کش مرورگر برای مصرف نزدیک به صفر اینترنت)
  if (path === "/api/app/live/slide-img" && request.method === "GET") {
    const id = (url.searchParams.get("id") || "").trim();
    let item = findSlideInAnyRoom(id);
    if (!item && deps.db) item = await liveFindSlide(deps.db, id);
    if (!item) return jsonOut({ error: "اسلاید یافت نشد" }, 404);
    return new Response(item.bytes as any, {
      status: 200,
      headers: {
        "Content-Type": item.mime,
        "Cache-Control": "public, max-age=7200",
        ...CORS_HEADERS,
      },
    });
  }

  // احراز هویت معلم یا دانش‌آموز (تک‌مدرسه‌ای قدیمی یا چندمدرسه‌ای)
  const auth = await deps.verifyAuth(request, url);
  const role = String((auth as any)?.role || "");
  const isLegacyTeacher = role === "teacher";
  const isLegacyStudent = role === "student";
  const isMs = role.startsWith("ms_");
  if (!auth || (!isLegacyTeacher && !isLegacyStudent && !isMs)) {
    return jsonOut({ error: "لطفاً وارد حساب کاربری خود شوید." }, 401);
  }
  if (role === "ms_parent") {
    return jsonOut({ error: "والدین به اتاق کلاس زنده دسترسی ندارند." }, 403);
  }

  // کلید اتاق: «default» برای کلاس قبلی | «s{schoolId}c{classId}» برای مدارس
  const roomKeyRaw = (url.searchParams.get("room") || "").trim();
  const roomKey = roomKeyRaw || "default";
  const mKey = /^s(\d+)c(\d+)$/.exec(roomKey);
  const roomSchoolId = mKey ? Number(mKey[1]) : 0;
  const roomClassId = mKey ? Number(mKey[2]) : 0;

  let isTeacher = isLegacyTeacher;
  let myKey = "teacher";
  let myUserId = 0;
  let myName = deps.teacherName || "استاد کلاس";

  if (isMs) {
    if (!mKey) return jsonOut({ error: "اتاق کلاس نامعتبر است." }, 403);
    if (Number((auth as any).schoolId || 0) !== roomSchoolId) {
      return jsonOut({ error: "شما به این کلاس دسترسی ندارید." }, 403);
    }
    isTeacher = role === "ms_teacher" || role === "ms_admin" || role === "ms_super";
    if (deps.classAccess) {
      const acc = await deps.classAccess(roomSchoolId, roomClassId, {
        role,
        teacherId: Number((auth as any).teacherId || 0),
        studentId: Number((auth as any).studentId || 0),
      });
      if (!acc.ok) return jsonOut({ error: "شما به این کلاس دسترسی ندارید." }, 403);
      myName = acc.name || myName;
      if (!isTeacher) {
        myUserId = Number(acc.myUserId || (auth as any).studentId || 0);
        myKey = `st_${myUserId}`;
      }
    } else if (!isTeacher) {
      myUserId = Number((auth as any).studentId || 0);
      myKey = `st_${myUserId}`;
      myName = (auth as any).name || myName;
    }
  } else {
    // کلاس قبلی (تک‌مدرسه‌ای) فقط در اتاق default
    if (mKey) return jsonOut({ error: "شما به این کلاس دسترسی ندارید." }, 403);
    if (!isTeacher) {
      myUserId = Number(auth.userId || 0);
      const st = await deps.getStudent(myUserId);
      if (!st) return jsonOut({ error: "دانش‌آموز یافت نشد." }, 404);
      myKey = `st_${myUserId}`;
      myName = st.name;
    }
  }

  const room = roomOverride || getRoom(roomKey);

  const markPresent = async () => {
    try {
      if (mKey) {
        if (deps.markClassStudentPresent) {
          await deps.markClassStudentPresent(roomSchoolId, roomClassId, myUserId, myName);
        }
      } else {
        await deps.markStudentPresentToday(myUserId, myName);
      }
    } catch {}
  };
  const notifyStart = async (title: string): Promise<number> => {
    if (mKey && deps.notifyClassStarted) {
      return await deps.notifyClassStarted(roomSchoolId, roomClassId, title);
    }
    return await deps.notifyTelegramClassStarted(title);
  };

  // ۲. شروع کلاس آنلاین توسط معلم
  if (path === "/api/app/live/start" && request.method === "POST") {
    if (!isTeacher) return jsonOut({ error: "فقط معلم می‌تواند کلاس را شروع کند." }, 403);
    const body = (await request.json().catch(() => ({}))) as any;
    const title = String(body.title || "کلاس آنلاین هوشمند").trim() || "کلاس آنلاین هوشمند";
    const notifyTelegram = body.notifyTelegram !== false;

    const randSuffix = Math.random().toString(36).slice(2, 8);
    room.active = true;
    room.roomId = `room_${Date.now()}_${randSuffix}`;
    room.title = title;
    room.startedAt = nowHHMM();
    room.chatLocked = false;
    room.videoEngine = "webrtc";
    room.jitsiRoomName = `SmartClassIran_${Date.now().toString(36)}_${randSuffix}`;
    room.currentPage = 0;
    room.strokeSeq = 0;
    room.chatSeq = 0;
    room.signalSeq = 0;
    room.laser = { x: 500, y: 350, ts: 0, active: false };
    room.pages = [createFreshPage(0)];
    room.slides.clear();
    room.participants.clear();
    room.attendanceMarked.clear();
    room.relay = { img: "", ts: 0, seq: 0 };
    room.relayAudio = [];
    room.relayAudioSeq = 0;
    room.relayNeededAt = 0;
    room.chat = [
      {
        id: ++room.chatSeq,
        senderRole: "teacher",
        senderName: myName,
        text: `🟢 کلاس «${title}» آغاز شد! خوش آمدید 🌟`,
        time: nowHHMM(),
      },
    ];
    if (deps.db) {
      const hidW = await liveAppendEvent(deps.db, roomKey, "chat", "teacher", "", room.chat[0]);
      if (hidW) room.chat[0].id = hidW;
    }
    room.signals = [];
    room.poll = null;
    room.relay = { img: "", ts: 0, seq: 0 };
    room.relayAudio = [];
    room.relayAudioSeq = 0;
    room.relayNeededAt = 0;

    room.participants.set("teacher", {
      key: "teacher",
      role: "teacher",
      userId: 0,
      name: myName,
      lastSeen: Date.now(),
      handRaised: false,
      handRaisedAt: 0,
      canSpeak: true,
      canDraw: true,
      mediaActive: "none",
    });

    let notified = 0;
    if (notifyTelegram) {
      notified = await notifyStart(title).catch(() => 0);
    }

    return jsonOut({ ok: true, roomId: room.roomId, notified });
  }

  // ۳. پایان کلاس آنلاین توسط معلم
  if (path === "/api/app/live/stop" && request.method === "POST") {
    if (!isTeacher) return jsonOut({ error: "غیرمجاز" }, 403);
    room.active = false;
    room.slides.clear();
    room.signals = [];
    room.participants.clear();
    room.poll = null;
    return jsonOut({ ok: true });
  }

  // ۴. همگام‌سازی لحظه‌ای وضعیت کلاس، تخته، چت، حاضرین و سیگنالینگ WebRTC
  if (path === "/api/app/live/relay" && request.method === "POST") {
    if (!isTeacher) return jsonOut({ error: "فقط معلم" }, 403);
    const body: any = await request.json().catch(() => ({}));
    const img = String(body.img || "");
    if (!img || img.length > 200000) return jsonOut({ error: "فریم نامعتبر" }, 400);
    room.relay = { img, ts: Date.now(), seq: room.relay.seq + 1 };
    return jsonOut({ ok: true, seq: room.relay.seq });
  }
  if (path === "/api/app/live/relay" && request.method === "GET") {
    const since = Number((new URL(request.url)).searchParams.get("since") || 0);
    return jsonOut({
      img: room.relay.seq > since ? room.relay.img : "",
      seq: room.relay.seq,
      ts: room.relay.ts,
      needed: Date.now() - room.relayNeededAt < 25000,
    });
  }
  if (path === "/api/app/live/relay-audio" && request.method === "POST") {
    if (!isTeacher) return jsonOut({ error: "فقط معلم" }, 403);
    const body: any = await request.json().catch(() => ({}));
    const data = String(body.data || "");
    if (!data || data.length > 120000) return jsonOut({ error: "صدا نامعتبر" }, 400);
    room.relayAudioSeq += 1;
    room.relayAudio.push({ seq: room.relayAudioSeq, data });
    if (room.relayAudio.length > 30) room.relayAudio = room.relayAudio.slice(-30);
    return jsonOut({ ok: true, seq: room.relayAudioSeq });
  }
  if (path === "/api/app/live/relay-audio" && request.method === "GET") {
    const since = Number((new URL(request.url)).searchParams.get("since") || 0);
    return jsonOut({
      chunks: room.relayAudio.filter((c) => c.seq > since),
      needed: Date.now() - room.relayNeededAt < 25000,
    });
  }

  if (path === "/api/app/live/sync") {
    pruneStale(room);

    if (!room.active) {
      return jsonOut({ active: false });
    }

    let body: any = {};
    if (request.method === "POST") {
      body = await request.json().catch(() => ({}));
    }

    // ثبت حضور لحظه‌ای کاربر در اتاق + ثبت خودکار حاضری امروز در دیتابیس
    let me = room.participants.get(myKey);
    if (!me) {
      me = {
        key: myKey,
        role: isTeacher ? "teacher" : "student",
        userId: myUserId,
        name: myName,
        lastSeen: Date.now(),
        handRaised: false,
        handRaisedAt: 0,
        canSpeak: isTeacher,
        canDraw: isTeacher,
        mediaActive: "none",
      };
      room.participants.set(myKey, me);
    } else {
      me.lastSeen = Date.now();
      me.name = myName;
    }

    if (body.wantRelay) room.relayNeededAt = Date.now();

    if (typeof body.mediaActive === "string") {
      if (isTeacher || me.canSpeak || body.mediaActive === "none") {
        me.mediaActive = body.mediaActive as any;
      } else {
        me.mediaActive = "none";
      }
    }

    // ثبت خودکار حضور دانش‌آموز در جدول حضوروغیاب امروز (فقط یک‌بار در هر جلسه)
    if (!isTeacher && myUserId > 0 && !room.attendanceMarked.has(myUserId)) {
      room.attendanceMarked.add(myUserId);
      markPresent();
    }

    // دریافت حرکات لیزر از معلم (در صورت ارسال همراه sync یا جداگانه)
    if (isTeacher && body.laser && typeof body.laser.x === "number") {
      room.laser = {
        x: body.laser.x,
        y: body.laser.y,
        ts: Date.now(),
        active: Boolean(body.laser.active),
      };
    }

    const clientPage = Number(body.pageIndex ?? -1);
    const clientPageRev = Number(body.pageRev ?? 0);
    const sinceStrokeSeq = Number(body.sinceStrokeSeq ?? 0);
    const sinceChatId = Number(body.sinceChatId ?? 0);
    const sinceSignalId = Number(body.sinceSignalId ?? 0);

    const curPage = room.pages[room.currentPage] || room.pages[0];
    const needFullBoard = clientPage !== room.currentPage || clientPageRev !== curPage.rev;

    const deltaStrokes = needFullBoard
      ? curPage.strokes
      : curPage.strokes.filter((s) => s.seq > sinceStrokeSeq);

    let newChats: LiveChatMsg[] = sinceChatId === 0 ? room.chat.slice(-40) : room.chat.filter((c) => c.id > sinceChatId);
    let mySignals: any[] = room.signals.filter(
      (s) => s.id > sinceSignalId && s.from !== myKey && (s.to === myKey || s.to === "*")
    );
    let maxSigId = room.signals.length > 0 ? room.signals[room.signals.length - 1].id : sinceSignalId;
    if (deps.db) {
      // سیگنال‌ها و چت در جدول append-only نگه می‌داریم تا در race چند isolate چیزی گم نشود
      try {
        await liveEnsureEvents(deps.db);
        const chatP = sinceChatId === 0
          ? deps.db.prepare("SELECT id, payload FROM ms_live_events WHERE room = ? AND kind = 'chat' ORDER BY id DESC LIMIT 40").bind(roomKey).all()
          : deps.db.prepare("SELECT id, payload FROM ms_live_events WHERE room = ? AND kind = 'chat' AND id > ? ORDER BY id LIMIT 60").bind(roomKey, sinceChatId).all();
        const sigP = deps.db.prepare("SELECT id, from_key, to_key, payload FROM ms_live_events WHERE room = ? AND kind = 'signal' AND id > ? AND from_key != ? AND (to_key = ? OR to_key = '*') ORDER BY id LIMIT 200").bind(roomKey, sinceSignalId, myKey, myKey).all();
        const [chatRes, sigRes]: any[] = await Promise.all([chatP, sigP]);
        const chatRows = ((chatRes && chatRes.results) || []) as any[];
        newChats = (sinceChatId === 0 ? chatRows.slice().reverse() : chatRows).map((rw: any) => { const m = JSON.parse(String(rw.payload)); m.id = Number(rw.id); return m; });
        const sigRows = ((sigRes && sigRes.results) || []) as any[];
        mySignals = sigRows.map((rw: any) => {
          const d = JSON.parse(String(rw.payload));
          return { id: Number(rw.id), from: String(rw.from_key), to: String(rw.to_key), kind: d.kind, payload: d.payload, ts: d.ts || 0 };
        });
        // مهم: latestSignalId فقط تا آخرین ردیفِ *دریافت‌شده* جلو می‌رود تا سیگنال‌های مازاد بر LIMIT در پاسخ بعدی بیایند و هرگز گم نشوند
        if (sigRows.length > 0) maxSigId = Math.max(maxSigId, Number(sigRows[sigRows.length - 1].id));
      } catch {}
    }

    const participantsList = Array.from(room.participants.values()).sort((a, b) => {
      if (a.role === "teacher") return -1;
      if (b.role === "teacher") return 1;
      if (a.handRaised !== b.handRaised) return a.handRaised ? -1 : 1;
      return a.name.localeCompare(b.name, "fa");
    });

    const laserActive = room.laser.active && Date.now() - room.laser.ts < 4500;

    return jsonOut({
      active: true,
      roomId: room.roomId,
      title: room.title,
      startedAt: room.startedAt,
      myKey,
      myPermissions: {
        canSpeak: isTeacher || me.canSpeak,
        canDraw: isTeacher || me.canDraw,
        handRaised: me.handRaised,
      },
      chatLocked: room.chatLocked,
      videoEngine: room.videoEngine,
      jitsiRoomName: room.jitsiRoomName,
      currentPage: room.currentPage,
      totalPages: room.pages.length,
      pageMeta: {
        pageIndex: curPage.pageIndex,
        bgKind: curPage.bgKind,
        slideId: curPage.slideId,
        title: curPage.title,
        rev: curPage.rev,
      },
      fullBoard: needFullBoard,
      strokes: deltaStrokes,
      latestStrokeSeq: room.strokeSeq,
      laser: laserActive ? { x: room.laser.x, y: room.laser.y, active: true } : { active: false },
      relayNeeded: Date.now() - room.relayNeededAt < 25000,
      participants: participantsList,
      chats: newChats,
      signals: mySignals,
      latestSignalId: maxSigId,
      poll: buildPollSummary(room.poll),
      myPollVote: room.poll ? (room.poll.votes[myKey] ?? -1) : -1,
    });
  }

  if (!room.active) {
    return jsonOut({ error: "کلاس آنلاین در حال حاضر فعال نیست." }, 400);
  }

  const me = room.participants.get(myKey);

  // ۵. عملیات وایت‌برد (رسم خط، شکل، پاک‌کن، واگرد، تغییر صفحه، پس‌زمینه و لیزر)
  if (path === "/api/app/live/board" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as any;
    const action = String(body.action || "");
    const curPage = room.pages[room.currentPage] || room.pages[0];

    if (action === "laser" && isTeacher) {
      room.laser = {
        x: Number(body.x || 500),
        y: Number(body.y || 350),
        ts: Date.now(),
        active: Boolean(body.active),
      };
      return jsonOut({ ok: true });
    }

    if (action === "stroke") {
      if (!isTeacher && !me?.canDraw) {
        return jsonOut({ error: "اجازه نوشتن روی تخته فعال نیست." }, 403);
      }
      const rawPts = Array.isArray(body.points) ? body.points : [];
      if (rawPts.length === 0) return jsonOut({ ok: true });
      const cleanPts: LiveStrokePoint[] = rawPts.slice(0, 600).map((p: any) => ({
        x: Math.round(Number(p.x || 0) * 10) / 10,
        y: Math.round(Number(p.y || 0) * 10) / 10,
      }));
      const stItem: LiveStroke = {
        seq: ++room.strokeSeq,
        id: String(body.id || `st_${room.strokeSeq}`),
        authorId: myUserId,
        authorName: myName,
        tool: body.tool || "pen",
        color: String(body.color || "#1E293B"),
        width: Math.max(1, Math.min(42, Number(body.width || 4))),
        points: cleanPts,
      };
      curPage.strokes.push(stItem);
      if (curPage.strokes.length > 800) {
        curPage.strokes = curPage.strokes.slice(-800);
      }
      return jsonOut({ ok: true, seq: stItem.seq });
    }

    if (!isTeacher) {
      return jsonOut({ error: "فقط معلم می‌تواند تنظیمات صفحات تخته را تغییر دهد." }, 403);
    }

    if (action === "undo") {
      curPage.strokes.pop();
      curPage.rev++;
      return jsonOut({ ok: true });
    }

    if (action === "clear") {
      curPage.strokes = [];
      curPage.rev++;
      return jsonOut({ ok: true });
    }

    if (action === "bg") {
      const bgKind = body.bgKind || "blank";
      curPage.bgKind = bgKind;
      if (bgKind !== "image") curPage.slideId = "";
      curPage.rev++;
      return jsonOut({ ok: true });
    }

    if (action === "set-page") {
      const target = Number(body.pageIndex ?? 0);
      if (target >= 0 && target < room.pages.length) {
        room.currentPage = target;
      }
      return jsonOut({ ok: true, currentPage: room.currentPage });
    }

    if (action === "new-page") {
      if (room.pages.length >= 35) {
        return jsonOut({ error: "حداکثر ۳۵ صفحه در هر جلسه قابل ایجاد است." }, 400);
      }
      const nextIdx = room.pages.length;
      room.pages.push(createFreshPage(nextIdx));
      room.currentPage = nextIdx;
      return jsonOut({ ok: true, currentPage: room.currentPage, totalPages: room.pages.length });
    }

    return jsonOut({ ok: true });
  }

  // ۶. بارگذاری اسلاید عکس یا صفحات PDF روی تخته توسط معلم
  if (path === "/api/app/live/slide" && request.method === "POST") {
    if (!isTeacher) return jsonOut({ error: "فقط معلم می‌تواند فایل روی تخته قرار دهد." }, 403);
    const body = (await request.json().catch(() => ({}))) as any;
    const decoded = decodeDataUrl(String(body.imageB64 || ""));
    if (!decoded) return jsonOut({ error: "فرمت تصویر اسلاید معتبر نیست." }, 400);

    if (room.slides.size >= 40) {
      const oldestKey = room.slides.keys().next().value;
      if (oldestKey) room.slides.delete(oldestKey);
    }

    const slideId = `sl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    room.slides.set(slideId, decoded);
    try {
      await deps.db?.prepare("INSERT INTO bot_state (key, value, updated) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated = excluded.updated")
        .bind("livecls_slide_" + slideId, JSON.stringify({ mime: decoded.mime, bytes: liveB64(decoded.bytes) }), new Date().toISOString()).run();
    } catch {}

    const mode = String(body.mode || "current"); // "current" | "append"
    const slideTitle = String(body.title || "").trim();

    if (mode === "append" && room.pages.length < 35) {
      const idx = room.pages.length;
      const p = createFreshPage(idx);
      p.bgKind = "image";
      p.slideId = slideId;
      if (slideTitle) p.title = slideTitle;
      room.pages.push(p);
      if (body.jumpTo === true) room.currentPage = idx;
      return jsonOut({ ok: true, slideId, pageIndex: idx, totalPages: room.pages.length });
    } else {
      const curPage = room.pages[room.currentPage] || room.pages[0];
      curPage.bgKind = "image";
      curPage.slideId = slideId;
      if (slideTitle) curPage.title = slideTitle;
      curPage.rev++;
      return jsonOut({ ok: true, slideId, pageIndex: curPage.pageIndex, totalPages: room.pages.length });
    }
  }

  // ۷. دست بلند کردن دانش‌آموز و مدیریت مجوز میکروفون / تخته توسط معلم
  if (path === "/api/app/live/hand" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as any;

    if (!isTeacher) {
      if (me) {
        me.handRaised = Boolean(body.raised);
        me.handRaisedAt = me.handRaised ? Date.now() : 0;
      }
      return jsonOut({ ok: true, handRaised: me?.handRaised || false });
    }

    // دستورات مدیریتی معلم روی دانش‌آموزان یا موتور ویدیو
    const targetKey = String(body.targetKey || "");
    const cmd = String(body.cmd || "");

    if (cmd === "video-engine") {
      room.videoEngine = body.engine === "jitsi" ? "jitsi" : "webrtc";
      return jsonOut({ ok: true, videoEngine: room.videoEngine });
    }

    if (cmd === "mute-all") {
      for (const p of room.participants.values()) {
        if (p.role === "student") {
          p.canSpeak = false;
          p.handRaised = false;
          p.mediaActive = "none";
        }
      }
      {
        const hidB = deps.db ? await liveAppendEvent(deps.db, roomKey, "signal", "teacher", "*", { kind: "bye", payload: { reason: "mute-all" }, ts: Date.now() }) : 0;
        room.signals.push({
          id: hidB || ++room.signalSeq,
          from: "teacher",
          to: "*",
          kind: "bye",
          payload: { reason: "mute-all" },
          ts: Date.now(),
        });
      }
      return jsonOut({ ok: true });
    }

    const target = room.participants.get(targetKey);
    if (!target) return jsonOut({ error: "دانش‌آموز در کلاس آنلاین نیست." }, 404);

    if (cmd === "toggle-speak") {
      target.canSpeak = !target.canSpeak;
      if (target.canSpeak) target.handRaised = false;
      else {
        target.mediaActive = "none";
        {
          const hidB2 = deps.db ? await liveAppendEvent(deps.db, roomKey, "signal", "teacher", targetKey, { kind: "bye", payload: { reason: "muted-by-teacher" }, ts: Date.now() }) : 0;
          room.signals.push({
            id: hidB2 || ++room.signalSeq,
            from: "teacher",
            to: targetKey,
            kind: "bye",
            payload: { reason: "muted-by-teacher" },
            ts: Date.now(),
          });
        }
      }
    } else if (cmd === "toggle-draw") {
      target.canDraw = !target.canDraw;
    } else if (cmd === "lower-hand") {
      target.handRaised = false;
    }

    return jsonOut({
      ok: true,
      canSpeak: target.canSpeak,
      canDraw: target.canDraw,
      handRaised: target.handRaised,
    });
  }

  // ۸. گفتگوی متنی زنده کلاس (با قابلیت قفل و پاکسازی توسط معلم)
  if (path === "/api/app/live/chat" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as any;

    if (isTeacher && body.action === "toggle-lock") {
      room.chatLocked = !room.chatLocked;
      return jsonOut({ ok: true, chatLocked: room.chatLocked });
    }
    if (isTeacher && body.action === "clear") {
      room.chat = [];
      try { await deps.db?.prepare("DELETE FROM ms_live_events WHERE room = ? AND kind = 'chat'").bind(roomKey).run(); } catch {}
      return jsonOut({ ok: true });
    }

    if (!isTeacher && room.chatLocked) {
      return jsonOut({ error: "گفتگوی کلاس در حال حاضر توسط معلم قفل شده است." }, 403);
    }

    const txt = String(body.text || "").trim().slice(0, 500);
    if (!txt) return jsonOut({ ok: true });

    const msg: LiveChatMsg = {
      id: ++room.chatSeq,
      senderRole: isTeacher ? "teacher" : "student",
      senderName: myName,
      text: txt,
      time: nowHHMM(),
    };
    if (deps.db) {
      const hidC = await liveAppendEvent(deps.db, roomKey, "chat", myKey, "", msg);
      if (hidC) msg.id = hidC;
    }
    room.chat.push(msg);
    if (room.chat.length > 120) room.chat = room.chat.slice(-120);
    return jsonOut({ ok: true, msg });
  }

  // ۹. نظرسنجی و پرسش چهارگزینه‌ای لحظه‌ای وسط تدریس (Live Poll)
  if (path === "/api/app/live/poll" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as any;
    const action = String(body.action || "");

    if (action === "create" && isTeacher) {
      const q = String(body.question || "آیا این مبحث را کامل متوجه شدید؟").trim();
      const opts = Array.isArray(body.options) && body.options.length >= 2
        ? body.options.map((x: any) => String(x).trim()).filter(Boolean).slice(0, 5)
        : ["✅ بله، کاملاً متوجه شدم", "🤔 نیاز به یک مثال دیگر دارم", "❓ متوجه نشدم، لطفاً دوباره توضیح دهید"];
      room.poll = {
        id: ++room.pollSeq,
        question: q,
        options: opts,
        active: true,
        votes: {},
      };
      return jsonOut({ ok: true, poll: buildPollSummary(room.poll) });
    }

    if (action === "close" && isTeacher) {
      if (room.poll) room.poll.active = false;
      return jsonOut({ ok: true });
    }

    if (action === "clear" && isTeacher) {
      room.poll = null;
      return jsonOut({ ok: true });
    }

    if (action === "vote") {
      if (!room.poll || !room.poll.active) {
        return jsonOut({ error: "نظرسنجی فعال نیست." }, 400);
      }
      const optIdx = Number(body.optionIndex ?? -1);
      if (optIdx >= 0 && optIdx < room.poll.options.length) {
        room.poll.votes[myKey] = optIdx;
      }
      return jsonOut({ ok: true, poll: buildPollSummary(room.poll) });
    }
  }

  // ۱۰. پیام‌رسان سیگنالینگ WebRTC (Offer / Answer / ICE Candidate)
  if (path === "/api/app/live/signal" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as any;
    const to = String(body.to || "").trim();
    const kind = body.kind;
    if (!to || !kind) return jsonOut({ error: "پارامتر ناقص" }, 400);

    const sigTs = Date.now();
    const sigPayload = body.payload ?? null;
    let sigId = ++room.signalSeq;
    if (deps.db) {
      const hid = await liveAppendEvent(deps.db, roomKey, "signal", myKey, to, { kind, payload: sigPayload, ts: sigTs });
      if (hid) sigId = hid;
    }
    room.signals.push({ id: sigId, from: myKey, to, kind, payload: sigPayload, ts: sigTs });
    return jsonOut({ ok: true, id: sigId });
  }

  return jsonOut({ error: "مسیر نامعتبر" }, 404);
}

// ===== لایه‌ی پایدارسازی: هیدرات از دیتابیس قبل از پردازش + ذخیره بعد از آن =====
export async function handleLiveClassRequest(
  request: Request,
  url: URL,
  deps: LiveClassDeps
): Promise<Response | null> {
  const path = url.pathname;
  if (!path.startsWith("/api/app/live/")) return null;
  const db: any = deps.db || null;
  const roomKey = ((url.searchParams.get("room") || "").trim()) || "default";
  let relayBefore = "";
  // هر درخواستِ دارای db، یک «کپی تازه» از state می‌گیرد تا hydrateِ هم‌زمانِ درخواست دیگر،
  // شیء در حال پردازش را overwrite نکند (ریشه‌ی race بین poll و start روی یک isolate)
  let reqRoom: LiveClassroomMemory | null = null;
  if (db && path !== "/api/app/live/slide-img") {
    try {
      reqRoom = initMemory();
      await liveRoomHydrate(db, roomKey, reqRoom);
      relayBefore = JSON.stringify({ relay: reqRoom.relay, relayAudio: reqRoom.relayAudio.slice(-10), relayAudioSeq: reqRoom.relayAudioSeq });
    } catch { reqRoom = reqRoom || initMemory(); }
  }
  let resp: Response | null = null;
  try {
    resp = await handleLiveClassRequestInner(request, url, deps, reqRoom);
  } catch (e: any) {
    try { console.log("live-err", path, String((e && e.stack) || e).slice(0, 600)); } catch {}
    resp = jsonOut({ error: "خطای داخلی کلاس زنده", detail: String((e && e.message) || e).slice(0, 200) }, 500);
  }
  if (db && path !== "/api/app/live/slide-img" && resp && resp.status < 500) {
    try {
      const groups: string[] =
        path.endsWith("/start") || path.endsWith("/stop") ? ["control", "board", "people", "poll"] :
        path.endsWith("/board") || path.endsWith("/slide") ? ["board"] :
        path.endsWith("/hand") ? ["people", "control"] :
        path.endsWith("/chat") ? ["control"] :
        path.endsWith("/poll") ? ["poll"] :
        path.endsWith("/sync") ? ["people", "poll"] : [];
      await liveRoomPersist(db, roomKey, reqRoom || getRoom(roomKey), groups, relayBefore);
    } catch {}
  }
  return resp;
}
