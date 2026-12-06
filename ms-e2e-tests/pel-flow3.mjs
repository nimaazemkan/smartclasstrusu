// بررسی ۴ مشکل گزارش‌شده: کاربرگ، بازگشت، املای صوتی، آزمون‌ها
import { chromium } from "playwright";
const B = "https://smartclass.nimaazemkan.workers.dev";
const problems = [];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 420, height: 860 } });
page.on("response", (r) => { const u = r.url().replace(B, ""); if (r.status() >= 400) problems.push(`HTTP ${r.status()} ${u}`); });
page.on("console", (m) => { if (m.type() === "error") problems.push("console: " + m.text().slice(0, 150)); });
page.on("pageerror", (e) => problems.push("pageerror: " + String(e).slice(0, 150)));

// ورود (حساب قبلی تست مرورگری)
await page.goto(B + "/pel/#/login", { waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(1200);
const emails = await page.evaluate(() => Object.keys(localStorage).length ? localStorage : {});
// ثبت‌نام تازه برای اطمینان
await page.goto(B + "/pel/#/register", { waitUntil: "networkidle" });
await page.waitForTimeout(1200);
await page.locator("input[type=text]:visible").first().fill("کاربر چهار مشکل");
await page.locator("input[type=email]:visible").first().fill("four-" + Date.now() + "@pel.ir");
await page.locator("input[type=password]:visible").first().fill("Test123456");
await page.click("button:has-text('ثبت‌نام به‌عنوان دانش‌آموز')");
await page.waitForTimeout(2500);

// ===== ۱) آزمون‌ها =====
await page.click("text=آزمون‌ها");
await page.waitForTimeout(3000);
await page.screenshot({ path: "/var/tmp/mstest/x1-exams.png", fullPage: true });
let t = await page.evaluate(() => document.body.innerText);
console.log("=== آزمون‌ها [" + (await page.evaluate(() => location.hash)) + "] ===");
console.log(t.slice(t.indexOf("خروج") + 3, t.indexOf("خروج") + 800).replace(/\n+/g, " | "));
if (t.slice(t.indexOf("خروج")).length < 120) problems.push("exams: صفحه خالی/کوتاه");

// ===== ۲) املای صوتی =====
await page.click("a:has-text('املای صوتی')");
await page.waitForTimeout(3000);
await page.screenshot({ path: "/var/tmp/mstest/x2-dictation.png", fullPage: true });
t = await page.evaluate(() => document.body.innerText);
console.log("\n=== املای صوتی [" + (await page.evaluate(() => location.hash)) + "] ===");
console.log(t.slice(t.indexOf("خروج") + 3, t.indexOf("خروج") + 800).replace(/\n+/g, " | "));
// بررسی speechSynthesis و کلیک دکمه‌ی پخش
const speechState = await page.evaluate(() => ({ has: "speechSynthesis" in window, voices: (window.speechSynthesis?.getVoices?.() || []).length }));
console.log("speechSynthesis:", JSON.stringify(speechState));
const playBtn = page.locator("button:has-text('پخش'), button:has-text('▶'), button:has-text('بشنو')").first();
if (await playBtn.count()) {
  await playBtn.click().catch(() => {});
  await page.waitForTimeout(1500);
  const after = await page.evaluate(() => (window.__pelSpeakCount = (window.__pelSpeakCount || 0), document.body.innerText.slice(0, 100)));
  console.log("after play click ok");
} else console.log("(دکمه‌ی پخش پیدا نشد)");

// ===== ۳) فارسی ششم → درس هفت‌خان رستم → کاربرگ =====
await page.goto(B + "/pel/#/grades", { waitUntil: "networkidle" });
await page.waitForTimeout(1500);
await page.click("text=پایه ششم");
await page.waitForTimeout(2000);
await page.click("text=فارسی");
await page.waitForTimeout(2500);
await page.screenshot({ path: "/var/tmp/mstest/x3-fa6.png", fullPage: true });
t = await page.evaluate(() => document.body.innerText);
console.log("\n=== فارسی ششم ===");
console.log(t.slice(t.indexOf("خروج") + 3, t.indexOf("خروج") + 700).replace(/\n+/g, " | "));
// کلیک درس «هفت خان» یا «درس پنجم»
const lesson5 = page.locator("text=/هفت.?خان|درس پنجم/").first();
if (await lesson5.count()) {
  await lesson5.click();
  await page.waitForTimeout(3000);
  await page.screenshot({ path: "/var/tmp/mstest/x4-lesson5.png", fullPage: true });
  t = await page.evaluate(() => document.body.innerText);
  console.log("\n=== درس پنجم (هفت‌خان رستم) ===");
  console.log(t.slice(t.indexOf("خروج") + 3, t.indexOf("خروج") + 700).replace(/\n+/g, " | "));
  // تب کاربرگ‌ها
  const wsTab = page.locator("button:has-text('کاربرگ'), .tab-btn-worksheets").first();
  if (await wsTab.count()) {
    await wsTab.click();
    await page.waitForTimeout(2000);
    await page.screenshot({ path: "/var/tmp/mstest/x5-worksheets-tab.png", fullPage: true });
    t = await page.evaluate(() => document.body.innerText);
    const wsPart = t.slice(t.indexOf("کاربرگ"));
    console.log("\n=== تب کاربرگ‌ها ===");
    console.log(wsPart.slice(0, 600).replace(/\n+/g, " | "));
    // کلیک «مشاهده کاربرگ»
    const viewBtn = page.locator("button:has-text('مشاهده'), button:has-text('باز کردن'), a:has-text('کاربرگ')").first();
    if (await viewBtn.count()) {
      const [popup] = await Promise.all([
        page.waitForEvent("popup", { timeout: 5000 }).catch(() => null),
        viewBtn.click().catch(() => {}),
      ]);
      await page.waitForTimeout(2500);
      const target = popup || page;
      await target.screenshot({ path: "/var/tmp/mstest/x6-worksheet.png", fullPage: true }).catch(() => {});
      const ptext = await target.evaluate(() => document.body.innerText.slice(0, 400)).catch(() => "(iframe/popup)");
      console.log("\n=== کاربرگ بازشده ===");
      console.log(ptext.replace(/\n+/g, " | "));
    } else {
      // iframe داخل بیننده؟
      const ifr = await page.evaluate(() => Array.from(document.querySelectorAll("iframe")).map(f => f.src));
      console.log("iframes:", JSON.stringify(ifr));
    }
  }
}

// ===== ۴) دکمه بازگشت =====
try {
  await page.goBack();
  await page.waitForTimeout(2000);
  await page.screenshot({ path: "/var/tmp/mstest/x7-back.png" });
  t = await page.evaluate(() => document.body.innerText);
  console.log("\n=== بعد از back [" + (await page.evaluate(() => location.hash)) + "] ===");
  console.log(t.slice(t.indexOf("خروج") + 3, t.indexOf("خروج") + 400).replace(/\n+/g, " | "));
  if (t.trim().length < 120) problems.push("back: صفحه خالی بعد از بازگشت");
} catch (e) { problems.push("back: " + String(e).slice(0, 150)); }

console.log("\nPROBLEMS (" + problems.length + "):", problems.join("\n") || "none 🎉");
await browser.close();
