import { chromium } from "playwright";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext()).newPage();
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => errors.push("PAGEERROR: " + String(e).slice(0, 300)));

await page.goto("https://smartclass.nimaazemkan.workers.dev/pel/#/login", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1500);
await page.fill('input[type="email"]', "nimi_hop@live.com");
await page.fill('input[type="password"]', "Mina1362");
await page.click('button:has-text("ورود")');
await page.waitForTimeout(4500);
await page.click('a[href="#/admin"]');
await page.waitForTimeout(5000);

for (const t of ["📊 داشبورد و آمار", "👥 مدیریت کاربران", "📚 نظارت بر محتوا", "📑 بازارچه نمونه", "🛡️ لاگ‌های امنیتی"]) {
  const clicked = await page.evaluate((tn) => {
    const b = [...document.querySelectorAll("button")].find(x => (x.textContent || "").includes(tn));
    if (b) { b.click(); return true; } return false;
  }, t);
  await page.waitForTimeout(1000);
  const v = await page.evaluate(() => ({
    rows: document.querySelectorAll("tbody tr").length,
    cards: document.querySelectorAll(".stat-card, [class*=stat]").length,
    text: (document.querySelector("main") || document.body).innerText.length,
    sample: (document.querySelector("tbody tr") || {}).innerText ?
      (document.querySelector("tbody tr").innerText || "").replace(/\n+/g, " | ").slice(0, 110) : null,
  }));
  console.log(`${t} (clicked=${clicked}) rows=${v.rows} cards=${v.cards} len=${v.text} firstRow=${JSON.stringify(v.sample)}`);
}
await page.screenshot({ path: "/home/user/ms-e2e-tests/admin-tabs.png", fullPage: true });
console.log("ERRORS:", errors.length ? JSON.stringify(errors.slice(0, 5)) : "0 🎉");
await browser.close();
