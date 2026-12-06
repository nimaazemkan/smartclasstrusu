import { chromium } from "playwright";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext()).newPage();
const errors = [], reqs = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 250)); });
page.on("pageerror", (e) => errors.push("PAGEERROR: " + String(e).slice(0, 400)));
page.on("requestfailed", (r) => reqs.push("FAILED " + r.url().slice(0, 90) + " :: " + ((r.failure() || {}).errorText || "")));
page.on("response", (r) => { if (r.status() >= 400) reqs.push(r.status() + " " + r.url().slice(0, 90)); });

await page.goto("https://smartclass.nimaazemkan.workers.dev/pel/#/login", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1500);
await page.fill('input[type="email"]', "nimi_hop@live.com");
await page.fill('input[type="password"]', "Mina1362");
await page.click('button:has-text("ورود")');
await page.waitForTimeout(5000);
console.log("hash:", await page.evaluate(() => location.hash));

const nav = await page.evaluate(() => [...document.querySelectorAll("a")].map(a => (a.getAttribute("href") || "") + " | " + (a.textContent || "").trim().slice(0, 16)).filter(x => x.startsWith("#/")).slice(0, 25));
console.log("NAV:", JSON.stringify(nav, null, 0).slice(0, 900));

// click «مدیریت» wherever it is
const clicked = await page.evaluate(() => {
  const a = [...document.querySelectorAll("a,button")].find(x => (x.textContent || "").includes("مدیریت"));
  if (a) { a.click(); return (a.getAttribute("href") || a.tagName) + " :: " + (a.textContent || "").trim().slice(0, 24); }
  return "NOT FOUND";
});
console.log("clicked:", clicked);
await page.waitForTimeout(6000);
console.log("hash now:", await page.evaluate(() => location.hash));
const body = await page.evaluate(() => {
  const main = document.querySelector("main") || document.body;
  return main.innerText.slice(0, 600);
});
console.log("MAIN TEXT:", JSON.stringify(body));
console.log("ERRORS:", JSON.stringify(errors.slice(0, 8), null, 1));
console.log("REQS:", JSON.stringify(reqs.slice(0, 15), null, 1));
await page.screenshot({ path: "/home/user/ms-e2e-tests/admin-bug.png", fullPage: true });
await browser.close();
