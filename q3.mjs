import { createClient } from "@libsql/client";
const c = createClient({
  url: "libsql://smartclass-db-nimaazemkan.aws-eu-north-1.turso.io",
  authToken: "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJpYXQiOjE3OTI5NTEyMzEsImlkIjoiMDFhMTc0MzgtNWYwMS03YTQ4LWJhN2YtZGUzODI2NDI2NDA2Iiwia2lkIjoiMTM1QWZ0dHVYdlFQX0FpaUYwVGdTSEFMNjVUdTc4dHBXaUE5NFJIN3ctMCIsInJpZCI6ImVjNzI1OTYxLTM5MWUtNDUyMS04ZGZhLWMzZjJkMTQ3MzRmNSJ9.9QBCa6vLkKUaQX2ot8e3YoSPKUVh0olC3NBQcPSba-G8fshncuUMDCXZwGmejJTxKH49U41_EcuVAkM-1jnCCw",
});
const qs = [
  ["legacy students (id,name,user_id,score)", "SELECT id, name, user_id, score FROM students ORDER BY id LIMIT 12"],
  ["ms_students (id,name,code,tg_id)", "SELECT id, name, student_code, tg_id FROM ms_students ORDER BY id LIMIT 12"],
  ["ms_points count", "SELECT COUNT(*) c, SUM(delta) s FROM ms_points"],
  ["ms_submissions recent", "SELECT id, student_id, status, substr(created_at,1,10) d FROM ms_submissions ORDER BY id DESC LIMIT 6"],
  ["legacy homework count", "SELECT COUNT(*) c FROM homework"],
  ["ms_teachers tg", "SELECT id, name, username, tg_id FROM ms_teachers LIMIT 5"],
];
for (const [label, sql] of qs) {
  try {
    const r = await c.execute(sql);
    console.log("== " + label + " ==");
    for (const row of r.rows) console.log("  ", JSON.stringify(row));
  } catch (e) { console.log("== " + label + " == ERR:", String(e.message || e).slice(0, 70)); }
}
