import { readFileSync, writeFileSync, existsSync } from "fs";
const BASE = "https://smartclass.nimaazemkan.workers.dev/api/pel";
const manifest = JSON.parse(readFileSync("/home/user/audio-manifest.json", "utf8"));

function stripId3(buf) {
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33 && buf.length > 10) {
    const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
    buf = buf.subarray(10 + size);
  }
  if (buf.length > 128 && buf[buf.length - 128] === 0x54 && buf[buf.length - 127] === 0x41 && buf[buf.length - 126] === 0x47) {
    buf = buf.subarray(0, buf.length - 128);
  }
  return buf;
}
function buildFile(paths) {
  if (paths.length === 1) return readFileSync(paths[0]);
  const parts = paths.map((p, i) => (i === 0 ? readFileSync(p) : stripId3(readFileSync(p))));
  return Buffer.concat(parts);
}

const r = await fetch(BASE + "/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "nimi_hop@live.com", password: "Mina1362" }) });
const tok = (await r.json()).accessToken;

let done = 0, ok = 0, fail = 0;
const results = [];
for (const m of manifest) {
  const label = `[${m.grade}] ${m.title.slice(0, 34)} → ${m.sectionId || m.lessonId}`;
  let attempt = 0, success = false, lastErr = "";
  while (attempt < 3 && !success) {
    try {
      const buf = buildFile(m.paths);
      const fd = new FormData();
      fd.append("audioFile", new Blob([buf], { type: "audio/mpeg" }), (m.title + ".mp3").slice(0, 120));
      fd.append("lessonId", m.lessonId);
      if (m.sectionId) fd.append("sectionId", m.sectionId);
      const res = await fetch(BASE + "/audio/upload", { method: "POST", headers: { "Authorization": "Bearer " + tok }, body: fd });
      const txt = await res.text();
      if (res.status === 201) { success = true; ok++; results.push({ ...m, status: 201, size: buf.length }); }
      else { lastErr = res.status + " " + txt.slice(0, 80); if (res.status === 401) { const rl = await fetch(BASE + "/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "nimi_hop@live.com", password: "Mina1362" }) }); tok = (await rl.json()).accessToken; } }
    } catch (e) { lastErr = String(e).slice(0, 90); }
    attempt++;
    if (!success) await new Promise(r => setTimeout(r, 1500 * attempt));
  }
  if (!success) { fail++; results.push({ ...m, status: "FAIL", err: lastErr }); }
  done++;
  if (done % 10 === 0 || !success) console.log(`${done}/${manifest.length} ok=${ok} fail=${fail} :: ${label} ${success ? "✓" : "✗ " + lastErr}`);
}
writeFileSync("/home/user/upload-results.json", JSON.stringify(results, null, 1));
console.log(`\nDONE: ${ok}/${manifest.length} uploaded, ${fail} failed`);
for (const r of results.filter(x => x.status === "FAIL")) console.log("FAIL:", r.title.slice(0, 40), r.err);
