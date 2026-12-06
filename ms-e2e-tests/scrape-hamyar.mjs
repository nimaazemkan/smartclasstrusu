// اسکریپر کتاب درسی از hamyar.me (v2) → pel-django/data/textbook.json
// فارسی ۲..۶: متن درس / لغات و معنی / سوالات و جواب (گام به گام) + لینک منابع
import { writeFileSync, readFileSync } from "fs";

const BASE = "https://hamyar.me";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// جدول ایندکس‌ها (کشف‌شده از صفحات پایه‌ها)
const CFG = {
  fa6: { grade: 6, name: "فارسی ششم", matn: "matn-farsi-6-all", mean: "mean6-farsi", gam: "gambegam-6-farsi", soal: ["soal6-farsi-n1", "soal6-farsi-n2"] },
  fa5: { grade: 5, name: "فارسی پنجم", matn: "matn-farsi-5-all", mean: "mean5-farsi", gam: "gambegam-5-farsi", soal: ["soal-farsi5-n1", "soal-farsi5-n2"] },
  fa4: { grade: 4, name: "فارسی چهارم", matn: "matn-farsi-4-all", mean: "mean4farsi", gam: "gambgam-4-farsi", soal: ["soal-4farsi-n1"] },
  fa3: { grade: 3, name: "فارسی سوم", matn: "matn-farsi-3-all", mean: "معنی-فارسی-سوم", gam: "gambgam-3farsi", soal: ["nemonesoal-sevom-farsi-n1", "nemonesoal-sevom-farsi-n2"] },
  fa2: { grade: 2, name: "فارسی دوم", matn: "matn-farsi-2-all", mean: "mean-2farsi", gam: "gambgam-2farsi", soal: ["soal-nobat1-farsi-dowom", "soal-nobat2-farsi-dowom"] },
  fa1: { grade: 1, name: "فارسی اول", matn: null, mean: null, gam: null, soal: [] },
};

async function get(url) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch("https://r.jina.ai/" + encodeURI(url), { headers: { "X-Return-Format": "html", "user-agent": "Mozilla/5.0" } });
      if (!r.ok) { await sleep(1500); continue; }
      return await r.text();
    } catch { await sleep(1500); }
  }
  return "";
}

const strip = (s) => s
  .replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "")
  .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&#\d+;/g, " ").replace(/&\w+;/g, " ").replace(/\s+/g, " ").trim();

const faDigits = (s) => String(s).replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d));

function lessonNum(title) {
  const t = faDigits(title);
  let m = /درس\s+(\d+)/.exec(t);
  if (m) return Number(m[1]);
  const words = { "اول": 1, "دوم": 2, "سوم": 3, "چهارم": 4, "پنجم": 5, "ششم": 6, "هفتم": 7, "هشتم": 8, "نهم": 9, "دهم": 10, "یازدهم": 11, "دوازدهم": 12, "سیزدهم": 13, "چهاردهم": 14, "پانزدهم": 15, "شانزدهم": 16, "هفدهم": 17, "هجدهم": 18, "نوزدهم": 19, "بیستم": 20 };
  m = /درس\s+(بیست و یکم|بیستم|نوزدهم|هجدهم|هفدهم|شانزدهم|پانزدهم|چهاردهم|سیزدهم|دوازدهم|یازدهم|دهم|نهم|هشتم|هفتم|ششم|پنجم|چهارم|سوم|دوم|اول)/.exec(t);
  return m ? words[m[1]] : 0;
}

function extractContent(html) {
  let area = html.split(/همین حالا همیار را نصب کنید|برای مشاهده سوالات و گام به گام/)[0];
  area = area.split(/<footer|<aside/)[0];
  const blocks = [];
  let cur = { h: "", p: [] };
  const parts = area.split(/(<h[234][^>]*>[\s\S]*?<\/h[234]>|<p[^>]*>[\s\S]*?<\/p>|<li[^>]*>[\s\S]*?<\/li>)/i);
  for (const part of parts) {
    if (!part) continue;
    const hm = /^<(h[234])[^>]*>([\s\S]*?)<\/h[234]>$/i.exec(part.trim());
    if (hm) {
      const h = strip(hm[2]);
      if (h && h.length < 140) {
        if (cur.h || cur.p.length) blocks.push(cur);
        cur = { h, p: [] };
        continue;
      }
    }
    const t = strip(part);
    if (t && t.length > 1 && !/^(hamyar|بازگشت به بالا)$/.test(t)) cur.p.push(/^<li/i.test(part.trim()) ? "• " + t : t);
  }
  if (cur.h || cur.p.length) blocks.push(cur);
  return blocks.filter((b) => {
    const txt = b.h + " " + b.p.join(" ");
    if (/نظر بگذارید|ارسال دیدگاه|نصب از مایکت|دانلود اپلیکیشن|انتخاب سریع|گفت:|پاسخ به|لغو پاسخ|رضا گفت|بازگشت به بالا/.test(txt)) return false;
    return b.p.length > 0;
  });
}

function linksOf(html) {
  const out = [];
  const re = /<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const title = strip(m[2]);
    if (title) out.push({ href: m[1], title });
  }
  return out;
}

// تقسیم متن گام به گام بر اساس «درس N»
function splitByLesson(blocks) {
  const out = {};
  let curN = 0;
  for (const b of blocks) {
    const n = lessonNum(b.h || "");
    if (n) curN = n;
    if (!curN) continue;
    (out[curN] = out[curN] || []).push(b);
  }
  return out;
}

// تطبیق صفحات معنیِ شعر/حکایت با درس‌ها از روی عنوان درس‌های اپ
function matchLesson(title, lessonTitles) {
  const stop = new Set(["معنی", "شعر", "حکایت", "فارسی", "ششم", "پنجم", "چهارم", "سوم", "دوم", "درس", "صفحه", "کتاب", "ابتدایی", "بخوان", "بیندیش", "و", "کلمات", "متضاد", "هم", "خانواده", "صفحه"]);
  const words = faDigits(title).split(/[\s،()\d+✅]+/).filter((w) => w.length > 2 && !stop.has(w));
  let best = 0, bestScore = 0;
  for (const [n, lt] of Object.entries(lessonTitles)) {
    const score = words.reduce((acc, w) => acc + (lt.includes(w) ? 1 : 0), 0);
    if (score > bestScore) { bestScore = score; best = Number(n); }
  }
  return bestScore >= 1 ? best : 0;
}

async function main() {
  // عنوان درس‌های اپ برای تطبیق
  const appContent = JSON.parse(readFileSync("/home/user/pel-django/data/content.json", "utf8"));
  const out = { source: "hamyar.me", generated: new Date().toISOString(), subjects: {}, extraLinks: {} };

  for (const [sid, cfg] of Object.entries(CFG)) {
    const subj = { grade: cfg.grade, name: cfg.name, lessons: {}, links: { hamyar: `${BASE}/topics/${encodeURIComponent("پایه " + ["اول", "دوم", "سوم", "چهارم", "پنجم", "ششم"][cfg.grade - 1])}/`, chap: "http://www.chap.sch.ir/" }, extras: [] };
    out.subjects[sid] = subj;
    const appSubj = appContent.find((s) => s.id === sid);
    const lessonTitles = {};
    (appSubj?.lessons || []).forEach((l, i) => { lessonTitles[i + 1] = l.title; });
    const L = (n) => (subj.lessons[n] = subj.lessons[n] || { n, matn: [], vocab: [], questions: [], links: {} });
    console.log(`== ${sid} (${cfg.name}) ==`);
    if (!cfg.matn) { console.log("  (محتوایی در hamyar ندارد)"); continue; }

    // 1) متن درس‌ها
    const matnHtml = await get(`${BASE}/${cfg.matn}/`);
    subj.links.matnIndex = `${BASE}/${cfg.matn}/`;
    const matnItems = linksOf(matnHtml).map((l) => ({ ...l, n: lessonNum(l.title) })).filter((l) => l.n > 0 && /متن/.test(l.title) && !/topics/.test(l.href));
    console.log(`  متن: ${matnItems.length} صفحه`);
    for (const it of matnItems.slice(0, 26)) {
      await sleep(120);
      const blocks = extractContent(await get(it.href));
      if (blocks.length) {
        const li = L(it.n);
        li.matn.push({ title: it.title.replace(/🎵.*$/g, "").replace(/[()\s]*فایل صوتی[)\s]*/g, " ").trim(), blocks });
        li.links.matn = it.href;
      }
    }

    // 2) لغات و معنی
    const meanHtml = await get(`${BASE}/${cfg.mean}/`);
    subj.links.meanIndex = `${BASE}/${cfg.mean}/`;
    const meanItems = linksOf(meanHtml).map((l) => ({ ...l, n: lessonNum(l.title) })).filter((l) => /معنی/.test(l.title) && !/topics/.test(l.href));
    console.log(`  لغات: ${meanItems.length} صفحه`);
    for (const it of meanItems.slice(0, 42)) {
      await sleep(120);
      const blocks = extractContent(await get(it.href));
      if (!blocks.length) continue;
      let n = it.n;
      if (!n) n = matchLesson(it.title, lessonTitles);
      if (n) {
        const li = L(n);
        li.vocab.push({ title: it.title, blocks });
        li.links.vocab = li.links.vocab || it.href;
      } else {
        subj.extras.push({ kind: "vocab", title: it.title, blocks, url: it.href });
      }
    }

    // 3) سوالات و جواب — صفحات «جواب درس N» (گام به گام)
    const gamHtml = await get(`${BASE}/${cfg.gam}/`);
    subj.links.gambegam = `${BASE}/${cfg.gam}/`;
    const gamItems = linksOf(gamHtml).map((l) => ({ ...l, n: lessonNum(l.title) })).filter((l) => l.n > 0 && /جواب|سوال/.test(l.title) && !/topics/.test(l.href));
    console.log(`  گام به گام: ${gamItems.length} صفحه`);
    for (const it of gamItems.slice(0, 26)) {
      await sleep(120);
      const blocks = extractContent(await get(it.href));
      if (blocks.length) {
        const li = L(it.n);
        li.questions.push({ title: it.title, blocks: blocks.slice(0, 30) });
        li.links.gambegam = it.href;
      }
    }

    // 4) نمونه سوالات (لینک‌های سطح پایه)
    subj.links.soal = cfg.soal.map((s) => ({ t: s.replace(/-/g, " "), u: `${BASE}/${s}/` }));

    console.log(`  درس‌ها: ${Object.keys(subj.lessons).length} | extras: ${subj.extras.length}`);
    await sleep(250);
  }

  writeFileSync("/home/user/pel-django/data/textbook.json", JSON.stringify(out));
  console.log(`\n✅ textbook.json (${(JSON.stringify(out).length / 1024).toFixed(0)} KB)`);
}

main();
