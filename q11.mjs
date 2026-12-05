import { createClient } from "@libsql/client";
const c = createClient({
  url: "libsql://smartclass-db-nimaazemkan.aws-eu-north-1.turso.io",
  authToken: "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJpYXQiOjE3OTI5NTEyMzEsImlkIjoiMDFhMTc0MzgtNWYwMS03YTQ4LWJhN2YtZGUzODI2NDI2NDA2Iiwia2lkIjoiMTM1QWZ0dHVYdlFQX0FpaUYwVGdTSEFMNjVUdTc4dHBXaUE5NFJIN3ctMCIsInJpZCI6ImVjNzI1OTYxLTM5MWUtNDUyMS04ZGZhLWMzZjJkMTQ3MzRmNSJ9.9QBCa6vLkKUaQX2ot8e3YoSPKUVh0olC3NBQcPSba-G8fshncuUMDCXZwGmejJTxKH49U41_EcuVAkM-1jnCCw",
});
const IDS = "1,13,14,15";
// پیدا کردن همه‌ی جدول‌های دارای student_id
const tabs = await c.execute("SELECT name FROM sqlite_master WHERE type='table'");
const targets = [];
for (const t of tabs.rows) {
  const n = String(t.name);
  try {
    const cols = await c.execute("PRAGMA table_info(" + n + ")");
    if (cols.rows.some((r) => r.name === "student_id")) targets.push(n);
  } catch {}
}
console.log("tables with student_id:", targets.join(", "));
let total = 0;
for (const n of targets) {
  const r = await c.execute("DELETE FROM " + n + " WHERE student_id IN (" + IDS + ")");
  if (r.rowsAffected) { console.log("  " + n + ": -" + r.rowsAffected); total += r.rowsAffected; }
}
const m = await c.execute("DELETE FROM ms_tg_msgmap WHERE ref_id IN (" + IDS + ") AND kind = 'msg'");
if (m.rowsAffected) { console.log("  ms_tg_msgmap: -" + m.rowsAffected); total += m.rowsAffected; }
const s = await c.execute("DELETE FROM ms_students WHERE id IN (" + IDS + ")");
console.log("  ms_students: -" + s.rowsAffected); total += s.rowsAffected;
console.log("TOTAL deleted rows:", total);
const left = await c.execute("SELECT id, name, COALESCE((SELECT SUM(delta) FROM ms_points p WHERE p.student_id = ms_students.id),0) pts FROM ms_students WHERE school_id = 2 ORDER BY pts DESC");
console.log("== remaining REAL students (sorted) ==");
for (const row of left.rows) console.log("  ", JSON.stringify(row));
const demo = await c.execute("SELECT COUNT(*) c FROM ms_students WHERE school_id = 1");
console.log("demo school students left:", demo.rows[0].c);
