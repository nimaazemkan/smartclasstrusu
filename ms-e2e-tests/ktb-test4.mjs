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

async function go(hashSel, wait = 1400) {
  await page.click(`a[href="${hashSel}"]`);
  await page.waitForTimeout(wait);
}

// ===== fa6 lesson 1 =====
await go("#/grades"); await go("#/grades/g6"); await go("#/subjects/fa6", 1600);
const quick = await page.evaluate(() => {
  const el = document.getElementById("ktb-quick");
  if (!el) return { exists: false };
  const as = [...el.querySelectorAll("a")];
  return {
    exists: true,
    bookBtn: as.filter(a => (a.textContent || "").includes("PDF کتاب")).map(a => a.href)[0] || null,
    lessonLinks: as.slice(0, 4).map(a => (a.textContent || "").trim()),
  };
});
console.log("QUICK fa6:", JSON.stringify(quick));

await go("#/lessons/fa6-l1", 3200);
const p6 = await page.evaluate(() => {
  const el = document.getElementById("ktb-panel");
  if (!el) return { exists: false };
  const bk = el.querySelector(".ktb-links a.a-book");
  return {
    exists: true,
    bookBtn: bk ? { label: bk.textContent.trim(), href: bk.href } : null,
    chap: (el.querySelector(".ktb-links a.a-chap") || {}).href || null,
  };
});
console.log("PANEL fa6-l1:", JSON.stringify(p6));
if (!p6.bookBtn || !p6.bookBtn.href.includes("C603.pdf#page=10")) problems.push("fa6-l1 book href WRONG: " + JSON.stringify(p6.bookBtn));
if (!p6.bookBtn || !p6.bookBtn.label.includes("صفحات ۱۰") && !p6.bookBtn.label.includes("صفحات 10")) problems.push("fa6-l1 label WRONG: " + (p6.bookBtn || {}).label);
if (!p6.chap || !p6.chap.includes("chap.sch.ir/books/14185")) problems.push("fa6 chap link WRONG: " + p6.chap);

// ===== fa2 lesson 1 (different #page offset) =====
await go("#/grades"); await go("#/grades/g2"); await go("#/subjects/fa2", 1600);
await go("#/lessons/fa2-l1", 3200);
const p2 = await page.evaluate(() => {
  const el = document.getElementById("ktb-panel");
  const bk = el && el.querySelector(".ktb-links a.a-book");
  return bk ? { label: bk.textContent.trim(), href: bk.href } : null;
});
console.log("PANEL fa2-l1:", JSON.stringify(p2));
if (!p2 || !p2.href.includes("C203.pdf#page=10")) problems.push("fa2-l1 book href WRONG (want #page=10): " + JSON.stringify(p2));

// ===== fa5 lesson 11 (regression: was missing in map) =====
await go("#/grades"); await go("#/grades/g5"); await go("#/subjects/fa5", 1600);
await go("#/lessons/fa5-l11", 3200);
const p5 = await page.evaluate(() => {
  const el = document.getElementById("ktb-panel");
  const bk = el && el.querySelector(".ktb-links a.a-book");
  return bk ? { label: bk.textContent.trim(), href: bk.href } : null;
});
console.log("PANEL fa5-l11:", JSON.stringify(p5));
if (!p5 || !p5.href.includes("C503.pdf#page=83")) problems.push("fa5-l11 book href WRONG (want #page=83): " + JSON.stringify(p5));

await page.screenshot({ path: "/home/user/ms-e2e-tests/ktb-book.png" });
console.log("\nPROBLEMS:", problems.length ? problems.slice(0, 6) : "0 🎉");
await browser.close();
