import { createClient } from "@libsql/client";
const c = createClient({
  url: "libsql://smartclass-db-nimaazemkan.aws-eu-north-1.turso.io",
  authToken: "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJpYXQiOjE3OTI5NTEyMzEsImlkIjoiMDFhMTc0MzgtNWYwMS03YTQ4LWJhN2YtZGUzODI2NDI2NDA2Iiwia2lkIjoiMTM1QWZ0dHVYdlFQX0FpaUYwVGdTSEFMNjVUdTc4dHBXaUE5NFJIN3ctMCIsInJpZCI6ImVjNzI1OTYxLTM5MWUtNDUyMS04ZGZhLWMzZjJkMTQ3MzRmNSJ9.9QBCa6vLkKUaQX2ot8e3YoSPKUVh0olC3NBQcPSba-G8fshncuUMDCXZwGmejJTxKH49U41_EcuVAkM-1jnCCw",
});
const qs = [
  ["legacy students schema", "SELECT * FROM students LIMIT 3"],
  ["ms_submissions schema", "SELECT * FROM ms_submissions ORDER BY rowid DESC LIMIT 3"],
  ["ms_points recent", "SELECT student_id, delta, reason FROM ms_points ORDER BY id DESC LIMIT 5"],
];
for (const [label, sql] of qs) {
  try {
    const r = await c.execute(sql);
    console.log("== " + label + " ==");
    for (const row of r.rows) console.log("  ", JSON.stringify(row).slice(0, 300));
  } catch (e) { console.log("== " + label + " == ERR:", String(e.message || e).slice(0, 80)); }
}
