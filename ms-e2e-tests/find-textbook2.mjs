import { chromium } from "playwright";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext()).newPage();
await page.goto("https://smartclass.nimaazemkan.workers.dev/pel/#/grades", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2500);
const links = await page.evaluate(() => [...document.querySelectorAll("a")].map(a => (a.getAttribute("href") || "") + " | " + (a.textContent || "").trim().slice(0, 45)));
console.log("GRADES PAGE LINKS:\n" + links.join("\n"));
// برو داخل پایه‌ی ششم
await page.goto("https://smartclass.nimaazemkan.workers.dev/pel/#/grades/g6", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2000);
const links2 = await page.evaluate(() => [...document.querySelectorAll("a")].map(a => (a.getAttribute("href") || "") + " | " + (a.textContent || "").trim().slice(0, 45)));
console.log("\nG6 PAGE LINKS:\n" + links2.join("\n").slice(0, 1500));
const text2 = await page.evaluate(() => document.body.innerText.slice(0, 900));
console.log("\nG6 TEXT:\n" + text2);
await browser.close();
