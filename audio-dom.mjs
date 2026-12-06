import { chromium } from "playwright";
const BASE = "https://smartclass.nimaazemkan.workers.dev";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
await page.goto(BASE + "/pel/#/login", { waitUntil: "domcontentloaded", timeout: 60000 });
await page.waitForTimeout(1500);
await page.fill('input[type="email"]', "nimi_hop@live.com");
await page.fill('input[type="password"]', "Mina1362");
await page.click('button:has-text("ورود")');
await page.waitForTimeout(4500);
await page.evaluate(() => { location.hash = "#/lessons/fa6-l1"; });
await page.waitForTimeout(2500);
const info = await page.evaluate(() => {
  const out = [];
  document.querySelectorAll("*").forEach((el) => {
    const t = (el.textContent || "").trim();
    if (el.children.length === 0 && t && /کتاب گویا|بارگذاری|آپلود|فایل صوتی/.test(t)) {
      out.push({ tag: el.tagName, cls: el.className && String(el.className).slice(0, 60), text: t.slice(0, 60) });
    }
  });
  const inputs = [...document.querySelectorAll("input")].map((i) => ({ type: i.type, accept: i.accept || "", cls: String(i.className).slice(0, 40), hidden: i.offsetParent === null }));
  const wraps = [...document.querySelectorAll(".audio-book-wrapper, [class*=audio-book], [class*=upload]")].map((w) => ({ cls: String(w.className).slice(0, 70), html: w.outerHTML.slice(0, 400) }));
  return { out: out.slice(0, 20), inputs, wraps: wraps.slice(0, 4) };
});
console.log(JSON.stringify(info, null, 1).slice(0, 3500));
await page.screenshot({ path: "/home/user/audio-dom.png", fullPage: true });
await browser.close();
