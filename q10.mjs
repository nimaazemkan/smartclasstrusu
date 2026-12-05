import { createClient } from "@libsql/client";
const c = createClient({
  url: "libsql://smartclass-db-nimaazemkan.aws-eu-north-1.turso.io",
  authToken: "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJpYXQiOjE3OTI5NTEyMzEsImlkIjoiMDFhMTc0MzgtNWYwMS03YTQ4LWJhN2YtZGUzODI2NDI2NDA2Iiwia2lkIjoiMTM1QWZ0dHVYdlFQX0FpaUYwVGdTSEFMNjVUdTc4dHBXaUE5NFJIN3ctMCIsInJpZCI6ImVjNzI1OTYxLTM5MWUtNDUyMS04ZGZhLWMzZjJkMTQ3MzRmNSJ9.9QBCa6vLkKUaQX2ot8e3YoSPKUVh0olC3NBQcPSba-G8fshncuUMDCXZwGmejJTxKH49U41_EcuVAkM-1jnCCw",
});
const s = await c.execute("SELECT id, name, code, active FROM schools");
console.log("== schools ==");
for (const row of s.rows) console.log("  ", JSON.stringify(row));
const k = await c.execute("SELECT id, name, school_id FROM ms_students ORDER BY id");
console.log("== students by school ==");
for (const row of k.rows) console.log("  ", JSON.stringify(row));
const t = await c.execute("SELECT id, name, username, school_id, tg_id FROM ms_teachers");
console.log("== teachers ==");
for (const row of t.rows) console.log("  ", JSON.stringify(row));
const cl = await c.execute("SELECT id, name, school_id, join_code FROM ms_classes");
console.log("== classes ==");
for (const row of cl.rows) console.log("  ", JSON.stringify(row));
