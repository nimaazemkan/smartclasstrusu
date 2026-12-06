// تأیید نهایی: کاربرگ هفت‌خان رستم + املای صوتی با TTS سرور + بازگشت
import { chromium } from "playwright";
const B = "https://smartclass.nimaazemkan.workers.dev";
const problems = [];
let ttsCalls = [];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 420, height: 860 } });
page.on("response", (r) => {
  const u = r.url().replace(B, "");
  if (r.url().includes("/tts")) ttsCalls.push(r.status() + " " + (r.headers()["content-type"] || ""));
  if (r.status() >= 400) problems.push(`HTTP ${r.status()} ${u}`);
});
page.on("console", (m) => { if (m.type() === "error") problems.push("console: " + m.text().slice(0, 150)); });
page.on("pageerror", (e) => problems.push("pageerror: " + String(e).slice(0, 150)));

// ورود
await page.goto(B + "/pel/#/register", { waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(1200);
await page.locator("input[type=text]:visible").first().fill("کاربر نهایی");
await page.locator("input[type=email]:visible").first().fill("fin-" + Date.now() + "@pel.ir");
await page.locator("input[type=password]:visible").first().fill("Test123456");
await page.click("button:has-text('ثبت‌نام به‌عنوان دانش‌آموز')");
await page.waitForTimeout(2500);

// ===== ۱) فارسی ششم → درس ۵ → تب کاربرگ → باز کردن =====
await page.goto(B + "/pel/#/subject/fa6", { waitUntil: "networkidle" });
await page.waitForTimeout(2500);
// کلیک «مشاهده درس و واژگان ←» مربوط به درس ۵ — ابتدا متن کارت درس ۵ را پیدا می‌کنیم
const cards = page.locator("text=مشاهده درس و واژگان");
const nCards = await cards.count();
console.log("lesson cards:", nCards);
// درس پنجم = کارت ۵ (ترتیبی)
if (nCards >= 5) { await cards.nth(4).click(); }
else if (nCards > 0) { await cards.first().click(); }
await page.waitForTimeout(3000);
await page.screenshot({ path: "/var/tmp/mstest/z1-lesson.png", fullPage: true });
let t = await page.evaluate(() => document.body.innerText);
const hash1 = await page.evaluate(() => location.hash);
console.log("lesson hash:", hash1);
const hasWsTab = await page.locator(".tab-btn-worksheets, button:has-text('کاربرگ')").count();
console.log("worksheets tab exists:", hasWsTab > 0);
if (hasWsTab) {
  await page.locator(".tab-btn-worksheets, button:has-text('کاربرگ')").first().click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: "/var/tmp/mstest/z2-ws-tab.png", fullPage: true });
  t = await page.evaluate(() => document.body.innerText);
  const i = t.indexOf("کاربرگ");
  console.log("=== تب کاربرگ ===", t.slice(i, i + 500).replace(/\n+/g, " | "));
  // دکمه‌های کاربرگ
  const btns = page.locator("button:has-text('مشاهده'), button:has-text('باز کردن'), button:has-text('چاپ'), button:has-text('دانلود')");
  console.log("ws buttons:", await btns.count());
  if (await btns.count()) {
    // بیننده‌ی کاربرگ معمولاً modal با iframe است
    await btns.first().click();
    await page.waitForTimeout(3000);
    await page.screenshot({ path: "/var/tmp/mstest/z3-ws-viewer.png", fullPage: true });
    const frames = await page.evaluate(() => Array.from(document.querySelectorAll("iframe")).map(f => f.src.slice(0, 90)));
    console.log("iframes:", JSON.stringify(frames));
    const viewerText = await page.evaluate(() => (document.querySelector(".worksheet-viewer-card") || document.body).innerText.slice(0, 300));
    console.log("=== بیننده‌ی کاربرگ ===", viewerText.replace(/\n+/g, " | "));
    if (frames.length === 0 && !/کاربرگ/.test(viewerText)) problems.push("worksheet viewer empty");
  }
}

// ===== ۲) املای صوتی — کلیک پخش و انتظار برای /tts =====
await page.goto(B + "/pel/#/dictation", { waitUntil: "networkidle" });
await page.waitForTimeout(2000);
// انتخاب پایه ششم (select) + اولین درس
const gradeSel = page.locator("select").first();
if (await gradeSel.count()) { await gradeSel.selectOption("g6").catch(() => {}); }
else { await page.click("text=پایه ششم").catch(() => {}); }
await page.waitForTimeout(1800);
const lessonSel = page.locator("select, button:has-text('درس اول')").first();
if (await lessonSel.count()) { await lessonSel.click().catch(() => {}); await page.waitForTimeout(1000); }
await page.screenshot({ path: "/var/tmp/mstest/z4-dictation.png", fullPage: true });
const playBtn = page.locator("button:has-text('پخش'), button:has-text('بشنو'), button:has-text('▶')").first();
if (await playBtn.count()) {
  ttsCalls = [];
  await playBtn.click();
  await page.waitForTimeout(6000);
  console.log("=== TTS calls ===", JSON.stringify(ttsCalls));
  if (ttsCalls.length === 0) problems.push("dictation: هیچ درخواست /tts ارسال نشد (polyfill فعال نشد)");
  else if (!ttsCalls.some((x) => x.startsWith("200"))) problems.push("dictation: /tts پاسخ 200 نداد: " + ttsCalls.join(","));
} else {
  console.log("play button not found — page text:");
  console.log((await page.evaluate(() => document.body.innerText)).slice(0, 500).replace(/\n+/g, " | "));
}
await page.screenshot({ path: "/var/tmp/mstest/z5-dictation-played.png", fullPage: true });

// ===== ۳) بازگشت از درس =====
await page.goto(B + "/pel/#/grades", { waitUntil: "networkidle" });
await page.waitForTimeout(1500);
await page.click("text=پایه ششم");
await page.waitForTimeout(2000);
await page.click("text=فارسی");
await page.waitForTimeout(2000);
const c2 = page.locator("text=مشاهده درس و واژگان");
if (await c2.count()) {
  await c2.first().click();
  await page.waitForTimeout(2500);
  await page.goBack();
  await page.waitForTimeout(2000);
  t = await page.evaluate(() => document.body.innerText);
  console.log("=== بعد از بازگشت [" + (await page.evaluate(() => location.hash)) + "] ===", t.slice(t.indexOf("خروج") + 3, t.indexOf("خروج") + 250).replace(/\n+/g, " | "));
  if (t.slice(t.indexOf("خروج")).length < 100) problems.push("back: صفحه خالی");
}

console.log("\nPROBLEMS (" + problems.length + "):", problems.join("\n") || "none 🎉");
await browser.close();
