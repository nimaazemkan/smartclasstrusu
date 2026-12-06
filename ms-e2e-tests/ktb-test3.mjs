import { chromium } from "playwright";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext()).newPage();
const problems = [];
page.on("console", (m) => { if (m.type() === "error") problems.push("console: " + m.text().slice(0, 140)); });
page.on("pageerror", (e) => problems.push("pageerror: " + String(e).slice(0, 140)));

await page.goto("https://smartclass.nimaazemkan.workers.dev/pel/#/login", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1800);
await page.fill('input[type="email"]', "nimi_hop@live.com");
await page.fill('input[type="password"]', "Mina1362");
await page.click('button:has-text("ورود")');
await page.waitForTimeout(2500);

// ناوبری واقعی: درس‌ها ← پایه ششم ← درس ۱
await page.click('a[href="#/grades"]');
await page.waitForTimeout(1200);
await page.click('a[href="#/grades/g6"]');
await page.waitForTimeout(1200);
await page.click('a[href="#/subjects/fa6"]');
await page.waitForTimeout(1500);

// کارت سریع کتاب درسی
const quick = await page.evaluate(() => {
  const el = document.getElementById("ktb-quick");
  return el ? { exists: true, links: el.querySelectorAll("a").length, head: el.textContent.slice(0, 70) } : { exists: false };
});
console.log("QUICK:", JSON.stringify(quick));

await page.click('a[href="#/lessons/fa6-l1"]');
await page.waitForTimeout(3500);
const panel = await page.evaluate(() => {
  const el = document.getElementById("ktb-panel");
  if (!el) return { exists: false, hash: location.hash };
  return {
    exists: true, hash: location.hash,
    top: el.querySelector(".ktb-top").textContent.trim(),
    tabs: [...el.querySelectorAll(".ktb-tab")].map(b => b.textContent.trim()),
    bodyHead: (document.getElementById("ktb-body") || {}).innerText.slice(0, 220),
    links: [...el.querySelectorAll(".ktb-links a")].map(a => (a.textContent || "").trim().slice(0, 26)),
  };
});
console.log("PANEL:", JSON.stringify(panel, null, 1).slice(0, 1100));

if (panel.exists) {
  await page.click('#ktb-panel .ktb-tab[data-k="vocab"]');
  await page.waitForTimeout(500);
  console.log("\nVOCAB:", (await page.evaluate(() => (document.getElementById("ktb-body") || {}).innerText.slice(0, 200))));
  await page.click('#ktb-panel .ktb-tab[data-k="questions"]');
  await page.waitForTimeout(500);
  console.log("\nQUESTIONS:", (await page.evaluate(() => (document.getElementById("ktb-body") || {}).innerText.slice(0, 240))));
  await page.screenshot({ path: "/home/user/ms-e2e-tests/ktb-panel.png" });
}
console.log("\nPROBLEMS:", problems.length ? problems.slice(0, 5) : "0 🎉");
await browser.close();
