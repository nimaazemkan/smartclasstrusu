import { chromium } from "playwright";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext()).newPage();
const problems = [];
page.on("console", (m) => { if (m.type() === "error") problems.push("console: " + m.text().slice(0, 120)); });
page.on("pageerror", (e) => problems.push("pageerror: " + String(e).slice(0, 120)));

// 1) صفحه‌ی درس — پنل کتاب درسی
await page.goto("https://smartclass.nimaazemkan.workers.dev/pel/#/lessons/fa6-l1", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(3500);
const panel = await page.evaluate(() => {
  const el = document.getElementById("ktb-panel");
  if (!el) return { exists: false };
  const body = (document.getElementById("ktb-body") || {}).innerText || "";
  const tabs = [...el.querySelectorAll(".ktb-tab")].map(b => b.textContent.trim());
  const links = [...el.querySelectorAll(".ktb-links a")].map(a => a.getAttribute("href") + "|" + a.textContent.trim().slice(0, 30));
  return { exists: true, top: el.querySelector(".ktb-top").textContent.trim(), tabs, bodyHead: body.slice(0, 220), links };
});
console.log("PANEL:", JSON.stringify(panel, null, 1).slice(0, 1200));

// 2) تب لغات
await page.click('#ktb-panel .ktb-tab[data-k="vocab"]');
await page.waitForTimeout(600);
const vocab = await page.evaluate(() => (document.getElementById("ktb-body") || {}).innerText.slice(0, 220));
console.log("\nVOCAB TAB:", vocab);

// 3) تب سوالات
await page.click('#ktb-panel .ktb-tab[data-k="questions"]');
await page.waitForTimeout(600);
const q = await page.evaluate(() => (document.getElementById("ktb-body") || {}).innerText.slice(0, 260));
console.log("\nQUESTIONS TAB:", q);

// 4) صفحه‌ی درس‌ها — کارت سریع
await page.goto("https://smartclass.nimaazemkan.workers.dev/pel/#/subjects/fa6", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2500);
const quick = await page.evaluate(() => {
  const el = document.getElementById("ktb-quick");
  if (!el) return { exists: false };
  return { exists: true, links: [...el.querySelectorAll("a")].length, head: el.textContent.slice(0, 80) };
});
console.log("\nQUICK CARD:", JSON.stringify(quick));

// 5) کلیک واقعی روی «درس ۵» → پنل درس ۵
await page.click('#ktb-quick a:nth-child(5)');
await page.waitForTimeout(3000);
const l5 = await page.evaluate(() => {
  const el = document.getElementById("ktb-panel");
  return { hash: location.hash, top: el ? el.querySelector(".ktb-top").textContent.trim() : "(none)", body: (document.getElementById("ktb-body") || {}).innerText.slice(0, 150) };
});
console.log("\nLESSON 5:", JSON.stringify(l5, null, 1));
console.log("\nPROBLEMS:", problems.length ? problems.slice(0, 5) : "0 🎉");
await browser.close();
