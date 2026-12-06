import { chromium } from "playwright";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext()).newPage();
const problems = [];
page.on("console", (m) => { if (m.type() === "error") problems.push("console: " + m.text().slice(0, 120)); });
await page.goto("https://smartclass.nimaazemkan.workers.dev/pel/", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2500);
// صفحه‌ی اصلی: همه‌ی متن‌ها و لینک‌ها
const home = await page.evaluate(() => {
  const links = [...document.querySelectorAll("a")].map(a => (a.getAttribute("href") || "") + " | " + (a.textContent || "").trim().slice(0, 40));
  const buttons = [...document.querySelectorAll("button")].map(b => (b.textContent || "").trim().slice(0, 40)).filter(t => t);
  const bodyText = document.body.innerText.slice(0, 1500);
  return { links: links.slice(0, 40), buttons: buttons.slice(0, 30), bodyText };
});
console.log("=== HOME LINKS ===");
console.log(home.links.join("\n"));
console.log("=== BUTTONS ===");
console.log(home.buttons.join(" | "));
console.log("=== BODY (1500) ===");
console.log(home.bodyText.slice(0, 800));
console.log("PROBLEMS:", problems.length ? problems.slice(0, 3) : "0");
await browser.close();
