import { createClient } from "@libsql/client";
const c = createClient({
  url: "libsql://smartclass-db-nimaazemkan.aws-eu-north-1.turso.io",
  authToken: "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJpYXQiOjE3OTI5NTEyMzEsImlkIjoiMDFhMTc0MzgtNWYwMS03YTQ4LWJhN2YtZGUzODI2NDI2NDA2Iiwia2lkIjoiMTM1QWZ0dHVYdlFQX0FpaUYwVGdTSEFMNjVUdTc4dHBXaUE5NFJIN3ctMCIsInJpZCI6ImVjNzI1OTYxLTM5MWUtNDUyMS04ZGZhLWMzZjJkMTQ3MzRmNSJ9.9QBCa6vLkKUaQX2ot8e3YoSPKUVh0olC3NBQcPSba-G8fshncuUMDCXZwGmejJTxKH49U41_EcuVAkM-1jnCCw",
});
const r = await c.execute("SELECT id, student_id, substr(text,1,60) t FROM ms_submissions WHERE text LIKE '%🌟 امتیاز من%' ORDER BY id DESC LIMIT 5");
console.log("rows with menu-as-homework text:", r.rows.length);
for (const row of r.rows) console.log("  ", JSON.stringify(row));
const c1 = await c.execute("SELECT COUNT(*) c FROM ms_submissions WHERE text LIKE '%987654321%' OR (tg_from_id = '987654321')");
console.log("rows from test user 987654321:", c1.rows[0].c);
