import { chromium } from "playwright";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext()).newPage();
await page.goto("https://smartclass.nimaazemkan.workers.dev/school", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(3000);
for (const tab of ["books", "library"]) {
  await page.evaluate((t) => window.goTab && window.goTab(t), tab);
  await page.waitForTimeout(1500);
  const text = await page.evaluate(() => document.body.innerText.slice(0, 700));
  console.log(`=== TAB ${tab} ===\n` + text + "\n");
}
await browser.close();
