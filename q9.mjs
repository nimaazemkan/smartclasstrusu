import { createClient } from "@libsql/client";
const c = createClient({
  url: "libsql://smartclass-db-nimaazemkan.aws-eu-north-1.turso.io",
  authToken: "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJpYXQiOjE3OTI5NTEyMzEsImlkIjoiMDFhMTc0MzgtNWYwMS03YTQ4LWJhN2YtZGUzODI2NDI2NDA2Iiwia2lkIjoiMTM1QWZ0dHVYdlFQX0FpaUYwVGdTSEFMNjVUdTc4dHBXaUE5NFJIN3ctMCIsInJpZCI6ImVjNzI1OTYxLTM5MWUtNDUyMS04ZGZhLWMzZjJkMTQ3MzRmNSJ9.9QBCa6vLkKUaQX2ot8e3YoSPKUVh0olC3NBQcPSba-G8fshncuUMDCXZwGmejJTxKH49U41_EcuVAkM-1jnCCw",
});
const cols = await c.execute("PRAGMA table_info(ms_students)");
console.log("== ms_students columns ==");
console.log(" ", cols.rows.map((r) => r.name).join(", "));
const r = await c.execute("SELECT * FROM ms_students ORDER BY id");
console.log("== full rows (recent ids) ==");
for (const row of r.rows) {
  if (Number(row.id) >= 11 || Number(row.id) === 1) console.log("  ", JSON.stringify(row).slice(0, 260));
}
// کلاس این‌ها چیست؟
const cls = await c.execute("SELECT id, name, school_id FROM classes");
console.log("== classes ==");
for (const row of cls.rows) console.log("  ", JSON.stringify(row));
