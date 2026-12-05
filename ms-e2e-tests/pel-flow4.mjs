import { chromium } from "playwright";
const B = "https://smartclass.nimaazemkan.workers.dev";
const problems = [];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 420, height: 860 } });
page.on("response", (r) => { const u = r.url().replace(B, ""); if (r.status() >= 400) problems.push(`HTTP ${r.status()} ${u}`); });
page.on("console", (m) => { if (m.type() === "error") problems.push("console: " + m.text().slice(0, 150)); });
page.on("pageerror", (e) => problems.push("pageerror: " + String(e).slice(0, 150)));

// ورود
await page.goto(B + "/pel/#/register", { waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(1200);
await page.locator("input[type=text]:visible").first().fill("کاربر آزمون");
await page.locator("input[type=email]:visible").first().fill("ex-" + Date.now() + "@pel.ir");
await page.locator("input[type=password]:visible").first().fill("Test123456");
await page.click("button:has-text('ثبت‌نام به‌عنوان دانش‌آموز')");
await page.waitForTimeout(2500);

// ===== آزمون‌ها مستقیم =====
await page.goto(B + "/pel/#/exams", { waitUntil: "networkidle" });
await page.waitForTimeout(3000);
await page.screenshot({ path: "/var/tmp/mstest/y1-exams.png", fullPage: true });
let t = await page.evaluate(() => document.body.innerText);
console.log("=== #/exams ===");
console.log(t.slice(t.indexOf("خروج") + 3, t.indexOf("خروج") + 900).replace(/\n+/g, " | "));
if (/اتاق آزمون|آزمون/.test(t) === false || t.slice(t.indexOf("خروج")).length < 150) problems.push("exams page empty");

// ===== باز کردن یک آزمون =====
const examLink = page.locator("button:has-text('شروع'), a:has-text('شروع'), button:has-text('شرکت')").first();
if (await examLink.count()) {
  await examLink.click();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: "/var/tmp/mstest/y2-exam-open.png", fullPage: true });
  t = await page.evaluate(() => document.body.innerText);
  console.log("\n=== داخل آزمون ===");
  console.log(t.slice(t.indexOf("خروج") + 3, t.indexOf("خروج") + 600).replace(/\n+/g, " | "));
}

// ===== nav لینک آزمون‌ها از داخل اپ =====
await page.click("a[href='#/exams']");
await page.waitForTimeout(2000);
console.log("nav a[href='#/exams'] ok, hash:", await page.evaluate(() => location.hash));

// ===== صفحه بازی + دکمه بازگشت داخل آن =====
await page.goto(B + "/riazi2-gam-be-gam.html", { waitUntil: "load", timeout: 90000 });
await page.waitForTimeout(3000);
await page.screenshot({ path: "/var/tmp/mstest/y3-game.png" });
t = await page.evaluate(() => document.body.innerText);
console.log("\n=== صفحه بازی ریاضی ۲ ===", t.slice(0, 300).replace(/\n+/g, " | "));
// دکمه بازگشت داخل بازی
const backBtns = await page.evaluate(() => Array.from(document.querySelectorAll("a,button")).map(e => ({ t: (e.textContent || "").trim().slice(0, 25), h: e.getAttribute("href") || "", oc: (e.getAttribute("onclick") || "").slice(0, 40) })).filter(x => /بازگشت|قبلی|منو|back/i.test(x.t + x.h + x.oc)).slice(0, 6));
console.log("game back buttons:", JSON.stringify(backBtns));

console.log("\nPROBLEMS (" + problems.length + "):", problems.join("\n") || "none 🎉");
await browser.close();
