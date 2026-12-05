import { createClient } from "@libsql/client";
const c = createClient({
  url: "libsql://smartclass-db-nimaazemkan.aws-eu-north-1.turso.io",
  authToken: "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJpYXQiOjE3OTI5NTEyMzEsImlkIjoiMDFhMTc0MzgtNWYwMS03YTQ4LWJhN2YtZGUzODI2NDI2NDA2Iiwia2lkIjoiMTM1QWZ0dHVYdlFQX0FpaUYwVGdTSEFMNjVUdTc4dHBXaUE5NFJIN3ctMCIsInJpZCI6ImVjNzI1OTYxLTM5MWUtNDUyMS04ZGZhLWMzZjJkMTQ3MzRmNSJ9.9QBCa6vLkKUaQX2ot8e3YoSPKUVh0olC3NBQcPSba-G8fshncuUMDCXZwGmejJTxKH49U41_EcuVAkM-1jnCCw",
});
console.log("== ms_students LIKE کریم / احمد ==");
for (const pat of ["%کریم%", "%احمد%"]) {
  const r = await c.execute({ sql: "SELECT id, name, student_code FROM ms_students WHERE name LIKE ?", args: [pat] });
  for (const row of r.rows) console.log("  ", JSON.stringify(row));
}
console.log("== ALL legacy students ==");
const all = await c.execute("SELECT user_id, name, score FROM students ORDER BY rowid");
for (const row of all.rows) console.log("  ", JSON.stringify(row));
console.log("== any table with name 'احمد کریمی' (ms_messages text) ==");
const m = await c.execute({ sql: "SELECT id, substr(text,1,50) t FROM ms_messages WHERE text LIKE ?", args: ["%کریمی%"] });
for (const row of m.rows) console.log("  ", JSON.stringify(row));
const h = await c.execute({ sql: "SELECT id, substr(text,1,60) t FROM ms_submissions WHERE text LIKE ?", args: ["%احمد کریمی%"] });
for (const row of h.rows) console.log("  sub:", JSON.stringify(row));
