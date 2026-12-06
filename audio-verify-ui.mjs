import { chromium } from "playwright";
const BASE = "https://smartclass.nimaazemkan.workers.dev";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
const errs = [], audioLoads = [];
page.on("pageerror", (e) => errs.push(String(e).slice(0, 100)));
page.on("response", (r) => { if (r.url().includes("pel-audio")) audioLoads.push(r.status() + " " + r.url().split("/").pop().slice(0, 30)); });
const step = (ok, label, extra = "") => console.log(`${ok ? "PASS" : "FAIL"} - ${label} ${extra}`);

await page.goto(BASE + "/pel/#/login", { waitUntil: "domcontentloaded", timeout: 60000 });
await page.waitForTimeout(1500);
await page.fill('input[type="email"]', "nimi_hop@live.com");
await page.fill('input[type="password"]', "Mina1362");
await page.click('button:has-text("ورود")');
await page.waitForTimeout(4000);

for (const lid of ["fa4-l1", "fa5-l1", "fa6-l17"]) {
  await page.evaluate((h) => { location.hash = h; }, "#/lessons/" + lid);
  await page.waitForTimeout(2500);
  const badges = await page.evaluate(() => {
    const wraps = [...document.querySelectorAll(".audio-book-wrapper")];
    return wraps.map(w => {
      const btn = w.querySelector(".btn-audio-book-toggle");
      const has = btn && btn.className.includes("has-audio");
      const label = (btn && btn.getAttribute("aria-label") || "").slice(0, 34);
      return { has: !!has, label };
    });
  });
  const withAudio = badges.filter(b => b.has).length;
  step(withAudio >= 2, `${lid}: ${withAudio}/${badges.length} کتاب‌گویا فعال`);
  // باز کردن اولین پخش‌کننده و بررسی لود صوت
  const t = page.locator('.btn-audio-book-toggle.has-audio').first();
  if (await t.count()) {
    await t.click();
    await page.waitForTimeout(3500);
    const src = await page.evaluate(() => { const a = document.querySelector("audio"); return a ? (a.currentSrc || a.src || "").split("/").pop() : "(none)"; });
    step(String(src).includes("audio-"), `${lid}: player src`, String(src).slice(0, 44));
  }
  await page.screenshot({ path: `/home/user/ui-${lid}.png`, fullPage: true });
}
console.log("audio HTTP:", audioLoads.slice(0, 8));
console.log("ERRORS:", errs.length, errs.slice(0, 3));
await browser.close();
