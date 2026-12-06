import { chromium } from "playwright";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext()).newPage();
await page.goto("https://smartclass.nimaazemkan.workers.dev/pel/#/login", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1200);
await page.fill('input[type="email"]', "nimi_hop@live.com");
await page.fill('input[type="password"]', "Mina1362");
await page.click('button:has-text("ورود")');
await page.waitForTimeout(2000);
await page.goto("https://smartclass.nimaazemkan.workers.dev/pel/#/lessons/fa6-l1", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2500);
const text = await page.evaluate(() => {
  const main = document.querySelector("main") || document.body;
  return main.innerText.slice(0, 3000);
});
console.log("LESSON FA6-L1:\n" + text.split("شعله پایداری")[0]);
await browser.close();
