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

// open admin panel
await page.click('a[href="#/admin"]');
await page.waitForTimeout(5000);
console.log("hash:", await page.evaluate(() => location.hash));
const first = await page.evaluate(() => {
  const m = document.querySelector("main") || document.body;
  return { len: m.innerText.length, head: m.innerText.slice(0, 260) };
});
console.log("ADMIN STATS VIEW:", JSON.stringify(first));

// tabs present?
const tabs = await page.evaluate(() => [...document.querySelectorAll("button, a")].map(b => (b.textContent || "").trim()).filter(t => t.length > 2 && t.length < 25 && /آمار|کاربر|فروش|فعالیت|محتوا|گزارش|لاگ|audit|paper/i.test(t)).slice(0, 12));
console.log("TAB-LIKE:", JSON.stringify(tabs));

// click through admin tab buttons (they are likely buttons inside the panel)
const tabNames = await page.evaluate(() => {
  const btns = [...document.querySelectorAll("button")].map((b, i) => ({ i, t: (b.textContent || "").trim().slice(0, 20) })).filter(x => x.t && !/ورود|خروج|ثبت/.test(x.t));
  return btns.slice(0, 15);
});
console.log("BUTTONS:", JSON.stringify(tabNames));

for (const tname of ["کاربران", "فعالیت", "فروش"]) {
  const ok = await page.evaluate((tn) => {
    const b = [...document.querySelectorAll("button")].find(x => (x.textContent || "").includes(tn));
    if (b) { b.click(); return true; } return false;
  }, tname);
  await page.waitForTimeout(900);
  const view = await page.evaluate(() => {
    const m = document.querySelector("main") || document.body;
    return m.innerText.slice(0, 180).replace(/\n+/g, " | ");
  });
  console.log(`TAB ${tname} (clicked=${ok}):`, JSON.stringify(view));
}
await page.screenshot({ path: "/home/user/ms-e2e-tests/admin-fixed.png", fullPage: true });
console.log("ERRORS:", errors.length ? JSON.stringify(errors.slice(0, 5)) : "0 🎉");
await browser.close();
