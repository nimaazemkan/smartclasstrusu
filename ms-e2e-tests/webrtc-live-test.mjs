// تست زنده WebRTC کلاس آنلاین — اثبات رفع «صفحه سیاه» (دانش‌آموز استاد را می‌بیند)
// اجرا: node webrtc-live-test.mjs   (نیازمند playwright + chromium + install-deps)
// نکته: مرورگر دانش‌آموز با --autoplay-policy=user-gesture-required اجرا می‌شود
// (همان سخت‌گیری WebView اندروید برای پخش با صدا) تا رفع واقعی باگ محک بخورد.
import { chromium } from "playwright";

const BASE = "https://smartclass.nimaazemkan.workers.dev";
const SCHOOL = "4915";
const CLASS_ID = 3; // کلاس هستی (مدرسه ۴۹۱۵)
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) { pass++; console.log("  ✅ " + l); } else { fail++; console.log("  ❌ " + l); } };

async function login(body) {
  const r = await fetch(BASE + "/api/ms/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!j.session) throw new Error("login failed: " + JSON.stringify(j));
  return j.session;
}

const teacher = await login({ role: "teacher", schoolCode: SCHOOL, username: "nimaazemkan", password: "1234" });
const student = await login({ role: "student", schoolCode: SCHOOL, code: "440544", pin: "1234" });
console.log("logins ok:", teacher.name, "|", student.name);

// پاک‌سازی اتاق مانده از اجرای قبلی — تست باید از وضعیت تمیز شروع شود
try {
  const cl = await fetch(BASE + "/api/app/live/stop?room=s2c3", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + teacher.token },
    body: "{}"
  });
  console.log("clean-slate: leftover room stop ->", cl.status);
} catch (e) { console.log("clean-slate skip:", e.message); }

const fakeMediaArgs = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"];
const teacherBrowser = await chromium.launch({ args: fakeMediaArgs });
const studentBrowser = await chromium.launch({ args: [...fakeMediaArgs, "--autoplay-policy=user-gesture-required"] });

async function bootPage(browser, session) {
  const ctx = await browser.newContext({ viewport: { width: 430, height: 860 }, locale: "fa-IR" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("  [pageerror]", String(e).slice(0, 140)));
  await page.addInitScript((sess) => {
    try {
      localStorage.setItem("ms_session", JSON.stringify(sess));
      localStorage.removeItem("ms_api_base");
      localStorage.setItem("ms_class", "3");
    } catch (e) {}
  }, session);
  await page.goto(BASE + "/school", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForFunction(() => typeof window.renderApp === "function", null, { timeout: 30000 }).catch(() => {});
  return page;
}

try {
  // ===== معلم: ورود به تب کلاس زنده (مسیر واقعی UI) =====
  const tp = await bootPage(teacherBrowser, teacher);
  ok(true, "معلم: صفحه /school بوت شد");
  await tp.evaluate(async () => { try { await Promise.race([window.ensureHome(), new Promise((r) => setTimeout(r, 12000))]); } catch (e) {} });
  await tp.evaluate(() => { window.activeTab = "live"; window.renderApp(); });
  let roomKey = "";
  for (let i = 0; i < 20; i++) {
    roomKey = await tp.evaluate(() => window.LIVE_ROOM_KEY || "");
    if (/^s\d+c\d+$/.test(roomKey)) break;
    await tp.waitForTimeout(1000);
  }
  ok(/^s\d+c\d+$/.test(roomKey), "معلم: کلید اتاق کلاس ساخته شد — " + roomKey);

  // فرم شروع کلاس (بدون اعلان تلگرام) + شروع از مسیر واقعی دکمه
  let formOk = false;
  for (let i = 0; i < 15; i++) {
    formOk = await tp.evaluate(() => !!document.getElementById("liveClassTitleInp") || !!(window.liveState && window.liveState.active));
    if (formOk) break;
    await tp.waitForTimeout(1000);
  }
  const startState = await tp.evaluate(async () => {
    const t = document.getElementById("liveClassTitleInp");
    if (!t) return "NO_FORM";
    t.value = "🧪 تست فنی (عیب‌یابی) — به‌زودی بسته می‌شود";
    const c = document.getElementById("liveNotifyTgChk");
    if (c) c.checked = false;
    window.confirm = () => true;
    window.__apiLog = [];
    try {
      var origApi = window.liveApi;
      window.liveApi = function (p, b) {
        return origApi(p, b).then(function (r) {
          window.__apiLog.push(p + " => OK " + JSON.stringify(r).slice(0, 120));
          return r;
        }, function (err) {
          window.__apiLog.push(p + " => ERR " + (err && err.message));
          throw err;
        });
      };
      await window.startLiveClassByTeacher();
    } catch (e) { return "THROW:" + (e && e.message) + "|" + JSON.stringify(window.__apiLog || []); }
    var probe = "n/a";
    try { var pd = await window.liveApi("/api/app/live/sync", {}); probe = pd && pd.active ? "on" : "off"; } catch (e) { probe = "err"; }
    return (window.liveState && window.liveState.active ? "ACTIVE" : "NOT_ACTIVE") + "|probe=" + probe + "|ep=" + (window.liveState && window.liveState.epoch) + "|" + JSON.stringify(window.__apiLog || []).slice(0, 400);
  });
  ok(String(startState).indexOf("ACTIVE") === 0, "معلم: کلاس زنده شروع شد (startLiveClassByTeacher) — " + startState);

  const camRes = await tp.evaluate(async () => {
    try { await window.startMyLiveMedia("video"); } catch (e) { return "ERR:" + e.message; }
    return window.liveState && window.liveState.localMediaKind;
  });
  ok(camRes === "video", "معلم: دوربین و میکروفون فعال شد (localMediaKind=video)");
  await tp.waitForTimeout(1500);

  // ===== دانش‌آموز: ورود به کلاس و دریافت ویدیوی استاد =====
  const sp = await bootPage(studentBrowser, student);
  ok(true, "دانش‌آموز: صفحه /school بوت شد");
  await sp.evaluate(async () => { try { await Promise.race([window.ensureHome(), new Promise((r) => setTimeout(r, 12000))]); } catch (e) {} });
  await sp.evaluate(() => { window.activeTab = "live"; window.renderApp(); });

  let tileSeen = false;
  for (let i = 0; i < 25; i++) {
    tileSeen = await sp.evaluate(() => !!document.getElementById("vid_rem_teacher"));
    if (tileSeen) break;
    await sp.waitForTimeout(1000);
  }
  ok(tileSeen, "دانش‌آموز: کاشی ویدیوی استاد ظاهر شد (#vid_rem_teacher)");

  let frames = -1, connState = "", mutedAtStart = null;
  for (let i = 0; i < 30; i++) {
    const st = await sp.evaluate(() => {
      const v = document.getElementById("vid_rem_teacher");
      const pcs = Object.values((window.liveState && window.liveState.inPeers) || {});
      return {
        w: v ? v.videoWidth : -1,
        muted: v ? v.muted : null,
        conn: pcs.length ? (pcs[0].connectionState + "/" + pcs[0].iceConnectionState) : "none",
        streams: Object.keys((window.liveState && window.liveState.remoteStreams) || {}).length,
      };
    });
    frames = st.w; connState = st.conn;
    if (mutedAtStart === null && st.w > 0) mutedAtStart = st.muted;
    if (st.w > 0) break;
    await sp.waitForTimeout(1000);
  }
  console.log("  [conn]", connState, "| videoWidth:", frames);
  if (!(frames > 0)) {
    try {
      const diag = await sp.evaluate(() => {
        const rs = Object.values((window.liveState && window.liveState.remoteStreams) || {});
        return JSON.stringify({
          remTracks: rs.map((s) => s.getTracks().map((t) => t.kind + ":" + t.readyState + (t.muted ? ":muted" : ""))),
          inPcs: Object.keys((window.liveState && window.liveState.inPeers) || {}).length,
        });
      });
      const tdiag = await tp.evaluate(() => {
        const out = (window.liveState && window.liveState.outPeers) || {};
        const ls = window.liveState && window.liveState.localStream;
        return JSON.stringify({
          local: ls ? ls.getTracks().map((t) => t.kind + ":" + t.readyState + (t.muted ? ":muted" : "")) : "none",
          senders: Object.keys(out).map((k) => k + "=>" + out[k].getSenders().map((s) => s.track ? s.track.kind + ":" + s.track.readyState : "null").join(",")),
        });
      });
      console.log("  [diag-student]", diag);
      console.log("  [diag-teacher]", tdiag);
    } catch (e) { console.log("  [diag-err]", e.message); }
  }
  ok(frames > 0, "دانش‌آموز: فریم واقعی ویدیوی استاد دریافت شد (videoWidth=" + frames + ") — صفحه سیاه نیست!");
  ok(mutedAtStart === true, "دانش‌آموز: ویدیو ابتدا بی‌صداست (پخش خودکار تضمینی WebView) — muted=" + mutedAtStart);
  ok(String(connState).includes("connected"), "دانش‌آموز: اتصال WebRTC وصل است — " + connState);

  const soundBtnVisible = await sp.evaluate(() => {
    const b = document.getElementById("liveSoundBtn");
    return !!(b && b.style.display !== "none");
  });
  ok(soundBtnVisible, "دانش‌آموز: دکمه «🔈 روشن کردن صدای کلاس» نمایان است");
  await sp.evaluate(() => { const b = document.getElementById("liveSoundBtn"); if (b) b.click(); });
  await sp.waitForTimeout(600);
  const afterSound = await sp.evaluate(() => {
    const v = document.getElementById("vid_rem_teacher");
    return { muted: v ? v.muted : null, w: v ? v.videoWidth : -1 };
  });
  ok(afterSound.muted === false, "دانش‌آموز: با لمس دکمه، صدا باز شد (muted=false)");
  ok(afterSound.w > 0, "دانش‌آموز: ویدیو بعد از باز کردن صدا همچنان در حال پخش است");

  // ===== سناریوی 📡 پخش اضطراری: دانش‌آموزی که P2P برایش ممکن نیست (شبکه‌ی فیلترشده) =====
  const blockedCtx = await studentBrowser.newContext({ viewport: { width: 430, height: 860 }, locale: "fa-IR" });
  const bp = await blockedCtx.newPage();
  bp.on("pageerror", (e) => console.log("  [blocked-pageerror]", String(e).slice(0, 120)));
  await bp.addInitScript((sess) => {
    try {
      localStorage.setItem("ms_session", JSON.stringify(sess));
      localStorage.removeItem("ms_api_base");
      localStorage.setItem("ms_class", "3");
    } catch (e) {}
    // قطع عمدی P2P — شبیه‌سازی شبکه‌ای که UDP/STUN در آن بسته است
    window.RTCPeerConnection = function () {
      this.localDescription = null;
      this.remoteDescription = null;
      this.signalingState = "stable";
      this.connectionState = "new";
      this.iceConnectionState = "new";
      this.ontrack = null;
      this.onicecandidate = null;
      this._pendingIce = [];
      this.addTrack = function () { return { getParameters: function () { return {}; }, setParameters: async function () {} }; };
      this.createOffer = async function () { return { type: "offer", sdp: "v=0" }; };
      this.createAnswer = async function () { return { type: "answer", sdp: "v=0" }; };
      this.setLocalDescription = async function () {};
      this.setRemoteDescription = async function () {};
      this.addIceCandidate = async function () {};
      this.close = function () {};
      this.getStats = async function () { return { forEach: function () {} }; };
    };
  }, student);
  await bp.goto(BASE + "/school", { waitUntil: "domcontentloaded", timeout: 60000 });
  await bp.waitForFunction(() => typeof window.renderApp === "function", null, { timeout: 30000 }).catch(() => {});
  await bp.evaluate(async () => { try { await Promise.race([window.ensureHome(), new Promise((r) => setTimeout(r, 12000))]); } catch (e) {} });
  await bp.evaluate(() => { window.activeTab = "live"; window.renderApp(); });
  let relayImgSeen = false, relayBadgeSeen = false;
  for (let i = 0; i < 30; i++) {
    await bp.waitForTimeout(1000);
    const st = await bp.evaluate(() => {
      var img = document.querySelector('img[id^="vimg_"]');
      return {
        img: !!(img && img.getAttribute("src") && img.getAttribute("src").indexOf("data:image") === 0),
        badge: document.body.innerHTML.indexOf("پخش اضطراری از طریق سرور") > 0
      };
    });
    relayImgSeen = st.img; relayBadgeSeen = st.badge;
    if (relayImgSeen) break;
  }
  if (!relayImgSeen) {
    try {
      const dbgT = await tp.evaluate(() => window._liveRelayDbg ? window._liveRelayDbg() : "no-dbg");
      const dbgB = await bp.evaluate(() => window._liveRelayDbg ? window._liveRelayDbg() : "no-dbg");
      console.log("  [dbg teacher]", JSON.stringify(dbgT));
      console.log("  [dbg blocked]", JSON.stringify(dbgB));
    } catch (e) {}
  }
  ok(relayImgSeen, "دانش‌آموز بدون P2P: تصویر استاد از «پخش اضطراری از طریق سرور» نمایش داده شد");
  ok(relayBadgeSeen, "دانش‌آموز بدون P2P: نشان «📡 پخش اضطراری از طریق سرور» دیده می‌شود");
  await blockedCtx.close();

  // ===== پاکسازی: پایان کلاس =====
  const stopState = await tp.evaluate(async () => {
    window.confirm = () => true;
    try { await window.stopLiveClassByTeacher(); } catch (e) { return "ERR:" + e.message; }
    return "STOPPED";
  });
  ok(stopState === "STOPPED", "معلم: کلاس تست پایان یافت (وضعیت پاک شد) — " + stopState);
} catch (e) {
  fail++;
  console.log("  ❌ EXCEPTION: " + (e && e.stack ? e.stack.split("\n").slice(0, 3).join(" | ") : e));
}

await teacherBrowser.close().catch(() => {});
await studentBrowser.close().catch(() => {});
console.log("\nWebRTC LIVE TEST: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
