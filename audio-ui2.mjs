import { chromium } from "playwright";
const BASE = "https://smartclass.nimaazemkan.workers.dev";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
const errs = [];
const apiCalls = [];
page.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 120)); });
page.on("pageerror", (e) => errs.push("PAGEERROR " + String(e).slice(0, 120)));
page.on("response", (r) => { if (r.url().includes("audio")) apiCalls.push(r.status() + " " + r.url().slice(-46)); });
const step = (ok, label, extra = "") => console.log(`${ok ? "PASS" : "FAIL"} - ${label} ${extra}`);

await page.goto(BASE + "/pel/#/login", { waitUntil: "domcontentloaded", timeout: 60000 });
await page.waitForTimeout(1500);
await page.fill('input[type="email"]', "nimi_hop@live.com");
await page.fill('input[type="password"]', "Mina1362");
await page.click('button:has-text("ورود")');
await page.waitForTimeout(4500);
step((await page.evaluate(() => location.hash)) === "#/dashboard", "login");

await page.evaluate(() => { location.hash = "#/lessons/fa6-l1"; });
await page.waitForTimeout(2500);
step(await page.locator(".audio-book-wrapper").count() > 0, "کتاب گویا panel rendered");

// ۱) دکمه‌ی «بارگذاری صوت» مدیر
await page.click(".admin-upload-btn");
await page.waitForTimeout(1000);
const fileInput = page.locator('input[type="file"]').first();
step(await fileInput.count() > 0, "upload form opened (file input)");
await page.screenshot({ path: "/home/user/audio-ui-form.png", fullPage: true });

// ۲) انتخاب mp3 واقعی
await fileInput.setInputFiles("/home/user/test-lesson-audio.mp3");
await page.waitForTimeout(500);

// ۳) دکمه‌ی ارسال داخل فرم/مدال
const submit = page.locator('button:has-text("بارگذاری فایل"), button:has-text("ارسال"), form button[type="submit"]').first();
const submitTxt = await submit.textContent().catch(() => "");
console.log("submit button:", JSON.stringify((submitTxt || "").trim().slice(0, 40)));
await submit.click();

// ۴) پیام موفقیت
await page.waitForTimeout(6000);
const okMsg = await page.locator("text=با موفقیت بارگذاری").count();
step(okMsg > 0, "SUCCESS message «✅ فایل صوتی کتاب گویا…»");
await page.screenshot({ path: "/home/user/audio-ui-ok.png", fullPage: true });

// ۵) باز شدن پخش‌کننده با URL صوتی
await page.waitForTimeout(1500);
const audioSrc = await page.evaluate(() => {
  const a = document.querySelector("audio");
  return a ? (a.currentSrc || a.src || "") : "(none)";
});
step(String(audioSrc).includes("pel-audio"), "audio player src", String(audioSrc).slice(0, 70));
console.log("audio API:", apiCalls);
console.log("ERRORS:", errs.length, errs.slice(0, 4));
await browser.close();
