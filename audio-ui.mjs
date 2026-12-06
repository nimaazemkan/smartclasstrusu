import { chromium } from "playwright";
const BASE = "https://smartclass.nimaazemkan.workers.dev";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
const errs = [];
page.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 120)); });
page.on("pageerror", (e) => errs.push("PAGEERROR " + String(e).slice(0, 120)));
const step = (ok, label, extra = "") => console.log(`${ok ? "PASS" : "FAIL"} - ${label} ${extra}`);

await page.goto(BASE + "/pel/#/login", { waitUntil: "domcontentloaded", timeout: 60000 });
await page.waitForTimeout(1500);
await page.fill('input[type="email"]', "nimi_hop@live.com");
await page.fill('input[type="password"]', "Mina1362");
await page.click('button:has-text("ورود")');
await page.waitForTimeout(4500);
const hash = await page.evaluate(() => location.hash);
step(true, "login", hash);

// رفتن به درس ۱ فارسی ششم از مسیر کلیکی: درس‌ها → فارسی ششم → درس اول
// اول deep-link امتحان؛ اگر redirect شد کلیکی
await page.evaluate(() => { location.hash = "#/lessons/fa6-l1"; });
await page.waitForTimeout(2200);
let h2 = await page.evaluate(() => location.hash);
console.log("hash after deep-link:", h2);

// پیدا کردن دکمه/بخش «کتاب گویا»
let hasBook = await page.locator("text=کتاب گویا").count();
console.log("کتاب گویا occurrences:", hasBook);
if (!hasBook) {
  // مسیر کلیکی: تب درس‌ها
  for (const t of ["درس‌ها", "مواد درسی", "محتوا", "Subjects"]) {
    const el = page.locator(`button:has-text("${t}"), a:has-text("${t}")`).first();
    if (await el.count()) { await el.click().catch(() => {}); await page.waitForTimeout(1500); break; }
  }
  const fa6 = page.locator("text=فارسی ششم").first();
  if (await fa6.count()) { await fa6.click(); await page.waitForTimeout(1800); }
  const l1 = page.locator("text=درس 1").first();
  if (await l1.count()) { await l1.click(); await page.waitForTimeout(1800); }
  hasBook = await page.locator("text=کتاب گویا").count();
  console.log("after clicks کتاب گویا occurrences:", hasBook, "hash:", await page.evaluate(() => location.hash));
}

// باز کردن پنل کتاب گویا
const toggle = page.locator('button:has-text("کتاب گویا")').first();
if (await toggle.count()) {
  await toggle.click();
  await page.waitForTimeout(1200);
}
// آپلود فایل
const fileInput = page.locator('input[type="file"]').first();
const hasInput = await fileInput.count();
step(hasInput > 0, "file input visible");
if (hasInput) {
  await fileInput.setInputFiles("/home/user/test-lesson-audio.mp3");
  await page.waitForTimeout(400);
  const upBtn = page.locator('button:has-text("بارگذاری"), button:has-text("آپلود"), button[type="submit"]').first();
  await upBtn.click();
  await page.waitForTimeout(1000);
  const okMsg = await page.locator("text=با موفقیت بارگذاری").count();
  step(okMsg > 0, "SUCCESS message shown");
  await page.screenshot({ path: "/home/user/audio-ui-ok.png", fullPage: true });
  // بررسی پخش صوت
  await page.waitForTimeout(2500);
  const audioSrc = await page.evaluate(() => {
    const a = document.querySelector("audio");
    return a ? (a.currentSrc || a.src || "") : "(no audio element)";
  });
  step(String(audioSrc).includes("pel-audio"), "audio element src", String(audioSrc).slice(0, 80));
}
console.log("ERRORS:", errs.length, errs.slice(0, 5));
await browser.close();
