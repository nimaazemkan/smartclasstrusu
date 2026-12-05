// مسیر دقیق کاربر: پایه‌ها → ریاضی → جلسه → تمرین
import { chromium } from "playwright";
const B = "https://smartclass.nimaazemkan.workers.dev";
const problems = [];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 420, height: 860 } });
page.on("response", (r) => { const u = r.url().replace(B, ""); if (r.status() >= 400) problems.push(`HTTP ${r.status()} ${u}`); });
page.on("console", (m) => { if (m.type() === "error") problems.push("console: " + m.text().slice(0, 140)); });
page.on("pageerror", (e) => problems.push("pageerror: " + String(e).slice(0, 140)));

await page.goto(B + "/pel/", { waitUntil: "networkidle", timeout: 60000 });
// ثبت‌نام سریع
await page.click("a[href='#/register']");
await page.waitForTimeout(1200);
await page.locator("input[type=text]:visible").first().fill("کاربر مسیر دوم");
await page.locator("input[type=email]:visible").first().fill("flow2-" + Date.now() + "@pel.ir");
await page.locator("input[type=password]:visible").first().fill("Test123456");
await page.click("button:has-text('ثبت‌نام به‌عنوان دانش‌آموز')");
await page.waitForTimeout(2500);

for (const step of ["پایه‌ها و دروس"]) {
  await page.click(`text=${step}`);
  await page.waitForTimeout(2500);
}
await page.screenshot({ path: "/var/tmp/mstest/f2-grades.png", fullPage: true });
console.log("=== پایه‌ها ===", (await page.evaluate(() => document.body.innerText)).slice(0, 700).replace(/\n+/g, " | "));

// کلیک «پایه دوم»
await page.click("text=پایه دوم");
await page.waitForTimeout(2500);
await page.screenshot({ path: "/var/tmp/mstest/f2-grade2.png", fullPage: true });
console.log("=== پایه دوم ===", (await page.evaluate(() => document.body.innerText)).slice(0, 800).replace(/\n+/g, " | "));

// کلیک «ریاضی»
await page.click("text=ریاضی");
await page.waitForTimeout(2500);
await page.screenshot({ path: "/var/tmp/mstest/f2-math.png", fullPage: true });
const mathText = await page.evaluate(() => document.body.innerText);
console.log("=== ریاضی ===", mathText.slice(0, 900).replace(/\n+/g, " | "));

// کلیک اولین جلسه
const items = page.locator("a,button,h3,h4");
let done = false;
for (let i = 0; i < await items.count() && !done; i++) {
  const t = ((await items.nth(i).innerText().catch(() => "")) || "").trim();
  if (/نگاره|درس|جلسه/.test(t) && t.length < 70 && !/پایه‌ها و دروس/.test(t)) {
    await items.nth(i).click().then(() => { done = true; console.log("→ clicked:", t); }).catch(() => {});
  }
}
await page.waitForTimeout(3000);
await page.screenshot({ path: "/var/tmp/mstest/f2-lesson.png", fullPage: true });
const lessonText = await page.evaluate(() => document.body.innerText);
console.log("=== جلسه ===", lessonText.slice(0, 900).replace(/\n+/g, " | "));

// دکمه‌های تمرین/آزمون داخل جلسه
const exBtn = page.locator("button:has-text('تمرین'), a:has-text('تمرین'), button:has-text('شروع')").first();
if (await exBtn.count()) {
  await exBtn.click().catch(() => {});
  await page.waitForTimeout(2500);
  await page.screenshot({ path: "/var/tmp/mstest/f2-exercise.png", fullPage: true });
  console.log("=== تمرین ===", (await page.evaluate(() => document.body.innerText)).slice(0, 700).replace(/\n+/g, " | "));
}
console.log("\nPROBLEMS:", problems.length ? problems.join("\n") : "none 🎉");
await browser.close();
