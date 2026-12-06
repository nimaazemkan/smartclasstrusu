import { chromium } from "playwright";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext()).newPage();
const problems = [];
page.on("console", (m) => { if (m.type() === "error") problems.push("console: " + m.text().slice(0, 160)); });
page.on("pageerror", (e) => problems.push("pageerror: " + String(e).slice(0, 160)));
page.on("requestfailed", (r) => problems.push("reqfail: " + r.url().slice(-60) + " " + (r.failure() || {}).errorText));

await page.goto("https://smartclass.nimaazemkan.workers.dev/pel/#/login", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1500);
await page.fill('input[type="email"]', "nimi_hop@live.com");
await page.fill('input[type="password"]', "Mina1362");
await page.click('button:has-text("ورود")');
await page.waitForTimeout(2500);

// آیا اسکریپت تزریق شده؟
const injected = await page.evaluate(() => ({
  hasShim: !!window.__PEL_API_BASE__,
  scripts: [...document.querySelectorAll("script")].map(s => (s.textContent || "").slice(0, 40)).filter(t => t),
}));
console.log("INJECTED:", JSON.stringify(injected).slice(0, 300));

await page.goto("https://smartclass.nimaazemkan.workers.dev/pel/#/lessons/fa6-l1", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(4000);
const state = await page.evaluate(() => ({
  hash: location.hash,
  panel: !!document.getElementById("ktb-panel"),
  quick: !!document.getElementById("ktb-quick"),
  tbFetchTest: fetch("data/textbook.json").then(r => r.status).catch(e => "ERR " + e),
}));
const tb = await page.evaluate(() => fetch("data/textbook.json").then(r => r.status).catch(e => "ERR " + String(e).slice(0, 60)));
console.log("STATE:", JSON.stringify(state), "| tb fetch:", tb);
const body = await page.evaluate(() => document.body.innerText.slice(0, 300));
console.log("BODY:", body);
console.log("PROBLEMS:", problems.length ? problems.slice(0, 6) : "0");
await browser.close();
