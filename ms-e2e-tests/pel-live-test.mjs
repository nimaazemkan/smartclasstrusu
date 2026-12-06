// pel-live-test.mjs — تست کلیکی کامل «پل یادگیری» روی Worker مستقر
import { chromium } from "playwright";

const B = "https://smartclass.nimaazemkan.workers.dev";
const problems = [];
const netlog = [];
const banners = [];

function watch(page, tag) {
  page.on("response", (r) => {
    const u = r.url().replace(B, "");
    if (r.status() >= 400) { problems.push(`[${tag}] HTTP ${r.status()} ${u}`); netlog.push(`[${tag}] ${r.status()} ${u}`); }
    else if (u.startsWith("/api/pel") || u.startsWith("/api/")) netlog.push(`[${tag}] ${r.status()} ${u}`);
  });
  page.on("console", (m) => { if (m.type() === "error") problems.push(`[${tag}] console: ${m.text().slice(0, 160)}`); });
  page.on("pageerror", (e) => problems.push(`[${tag}] pageerror: ${String(e).slice(0, 160)}`));
}

// متن‌های toast/alert در DOM را شکار می‌کند
async function snapBanners(page, tag) {
  const t = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll("div,span,p")) {
      const txt = (el.textContent || "").trim();
      const cls = (el.className && el.className.toString) ? el.className.toString() : "";
      if (txt && txt.length < 120 && (/وارد|دسترسی|خطا|error|toast|alert|⚠|❌/i.test(txt + cls)) && el.children.length === 0) out.push(txt);
    }
    return [...new Set(out)].slice(0, 8);
  });
  for (const x of t) banners.push(`[${tag}] ${x}`);
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 420, height: 860 } });
watch(page, "boot");
page.on("dialog", async (d) => { banners.push(`[dialog] ${d.message()}`); await d.dismiss().catch(() => {}); });

// ===== ۱) بارگذاری =====
await page.goto(B + "/pel/", { waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(2000);
await snapBanners(page, "boot");
await page.screenshot({ path: "/var/tmp/mstest/p1-boot.png" });
console.log("boot links:", JSON.stringify(await page.evaluate(() => Array.from(document.querySelectorAll("a")).map(a => a.getAttribute("href")).filter(Boolean))));

// ===== ۲) «شروع رایگان» در حالت خروج از حساب (همان پیامی که کاربر دید) =====
try {
  await page.click("text=شروع رایگان", { timeout: 6000 });
  await page.waitForTimeout(2500);
  await snapBanners(page, "start-free");
  await page.screenshot({ path: "/var/tmp/mstest/p2-startfree.png" });
  console.log("after 'شروع رایگان' hash:", await page.evaluate(() => location.hash), "| body head:", (await page.evaluate(() => document.body.innerText.slice(0, 200))).replace(/\n/g, " | "));
} catch (e) { problems.push("[start-free] " + String(e).slice(0, 150)); }

// ===== ۳) صفحه‌های عمومی: نمونه سوالات + تماس =====
for (const [name, sel] of [["sample-exams", "a:has-text('نمونه سوالات')"], ["contact", "a:has-text('ارتباط با ما')"]]) {
  try {
    await page.click(sel, { timeout: 6000 });
    await page.waitForTimeout(2000);
    await snapBanners(page, name);
    const t = await page.evaluate(() => document.body.innerText.slice(0, 250));
    console.log(`--- ${name} [${await page.evaluate(() => location.hash)}]:`, t.replace(/\n/g, " | ").slice(0, 200));
    if (t.trim().length < 30) problems.push(`[${name}] صفحه خالی`);
    await page.goto(B + "/pel/", { waitUntil: "networkidle" }).catch(() => {});
    await page.waitForTimeout(1200);
  } catch (e) { problems.push(`[${name}] ` + String(e).slice(0, 150)); }
}

// ===== ۴) ثبت‌نام =====
const email = "uitest" + Date.now() + "@pel.ir";
try {
  await page.click("a[href='#/register']", { timeout: 8000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: "/var/tmp/mstest/p3-register.png" });
  await page.locator("input[type=text]:visible").first().fill("کاربر تست رابط");
  await page.locator("input[type=email]:visible").first().fill(email);
  await page.locator("input[type=password]:visible").first().fill("Test123456");
  await page.click("button:has-text('ثبت‌نام به‌عنوان دانش‌آموز')", { timeout: 8000 });
  await page.waitForTimeout(3500);
  await snapBanners(page, "register");
  await page.screenshot({ path: "/var/tmp/mstest/p4-after-register.png" });
  const after = await page.evaluate(() => document.body.innerText.slice(0, 700));
  console.log("=== AFTER REGISTER [", await page.evaluate(() => location.hash), "] ===\n" + after.slice(0, 500) + "\n===");
  if (/برای ادامهٔ یادگیری وارد شوید/.test(after)) problems.push("[register] هنوز صفحه‌ی ورود!");
} catch (e) { problems.push("[register] " + String(e).slice(0, 200)); await page.screenshot({ path: "/var/tmp/mstest/p-err-register.png" }); }

// ===== ۵) ریاضی =====
try {
  await page.click("text=/ریاضی/", { timeout: 8000 });
  await page.waitForTimeout(3000);
  await snapBanners(page, "math");
  await page.screenshot({ path: "/var/tmp/mstest/p5-math.png", fullPage: true });
  const t = await page.evaluate(() => document.body.innerText.slice(0, 1100));
  console.log("=== MATH [", await page.evaluate(() => location.hash), "] ===\n" + t.slice(0, 900) + "\n===");
  if (t.trim().length < 50) problems.push("[math] صفحه خالی");
} catch (e) { problems.push("[math] " + String(e).slice(0, 200)); await page.screenshot({ path: "/var/tmp/mstest/p-err-math.png" }); }

// ===== ۶) باز کردن اولین جلسه/درس =====
try {
  const cands = page.locator("a,button,h3,h2,div[role=button]");
  const cnt = await cands.count();
  let clicked = false;
  for (let i = 0; i < cnt && !clicked; i++) {
    const txt = ((await cands.nth(i).innerText().catch(() => "")) || "").trim();
    if (/نگاره|درس|جلسه|فصل/.test(txt) && txt.length < 60) {
      await cands.nth(i).click({ timeout: 4000 }).then(() => { clicked = true; }).catch(() => {});
      if (clicked) console.log("clicked lesson candidate:", txt);
    }
  }
  await page.waitForTimeout(3000);
  await snapBanners(page, "lesson");
  await page.screenshot({ path: "/var/tmp/mstest/p6-lesson.png", fullPage: true });
  const t = await page.evaluate(() => document.body.innerText.slice(0, 1100));
  console.log("=== LESSON [", await page.evaluate(() => location.hash), "] ===\n" + t.slice(0, 900) + "\n===");
  if (t.trim().length < 50) problems.push("[lesson] صفحه خالی");
} catch (e) { problems.push("[lesson] " + String(e).slice(0, 200)); }

// ===== ۷) خروج و ورود دوباره =====
try {
  await page.goto(B + "/pel/#/login", { waitUntil: "networkidle" });
  await page.waitForTimeout(1500);
  await page.locator("input[type=email]:visible").first().fill(email);
  await page.locator("input[type=password]:visible").first().fill("Test123456");
  await page.click("button:has-text('ورود')", { timeout: 8000 });
  await page.waitForTimeout(3000);
  await snapBanners(page, "login");
  await page.screenshot({ path: "/var/tmp/mstest/p7-login.png" });
  const t = await page.evaluate(() => document.body.innerText.slice(0, 400));
  console.log("=== LOGIN BACK [", await page.evaluate(() => location.hash), "] ===\n" + t.slice(0, 300) + "\n===");
} catch (e) { problems.push("[login-back] " + String(e).slice(0, 200)); }

console.log("\n=== NETWORK ===");
console.log(netlog.join("\n"));
console.log("\n=== BANNERS/TOASTS ===");
console.log([...new Set(banners)].join("\n") || "(none)");
console.log("\n=== PROBLEMS (" + problems.length + ") ===");
console.log(problems.join("\n") || "none 🎉");
await browser.close();
process.exit(problems.length ? 1 : 0);
