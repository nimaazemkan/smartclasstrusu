import { createClient } from "@libsql/client";
const db = createClient({ url: "libsql://smartclass-db-nimaazemkan.aws-eu-north-1.turso.io", authToken: "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJpYXQiOjE3OTI5NTEyMzEsImlkIjoiMDFhMTc0MzgtNWYwMS03YTQ4LWJhN2YtZGUzODI2NDI2NDA2Iiwia2lkIjoiMTM1QWZ0dHVYdlFQX0FpaUYwVGdTSEFMNjVUdTc4dHBXaUE5NFJIN3ctMCIsInJpZCI6ImVjNzI1OTYxLTM5MWUtNDUyMS04ZGZhLWMzZjJkMTQ3MzRmNSJ9.9QBCa6vLkKUaQX2ot8e3YoSPKUVh0olC3NBQcPSba-G8fshncuUMDCXZwGmejJTxKH49U41_EcuVAkM-1jnCCw" });
await db.execute("UPDATE students SET user_id = 8019101341 WHERE user_id = 803561473");
await db.execute("UPDATE ms_students SET tg_id = '8019101341' WHERE id = 4");
await db.execute("DELETE FROM bot_state WHERE key = 'reg_step_8019101341'");
const r = await db.execute("SELECT user_id, name, score, grade FROM students WHERE name LIKE '%نرگس%'");
const r2 = await db.execute("SELECT id, name, tg_id, student_code FROM ms_students WHERE name LIKE '%نرگس%'");
const r3 = await db.execute("SELECT key FROM bot_state WHERE key LIKE 'reg_%'");
console.log("students:", JSON.stringify(r.rows), "| ms:", JSON.stringify(r2.rows), "| reg states:", JSON.stringify(r3.rows));
