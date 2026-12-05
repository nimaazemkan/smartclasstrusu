import { createClient } from "@libsql/client";
const db = createClient({ url: "libsql://smartclass-db-nimaazemkan.aws-eu-north-1.turso.io", authToken: "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJpYXQiOjE3OTI5NTEyMzEsImlkIjoiMDFhMTc0MzgtNWYwMS03YTQ4LWJhN2YtZGUzODI2NDI2NDA2Iiwia2lkIjoiMTM1QWZ0dHVYdlFQX0FpaUYwVGdTSEFMNjVUdTc4dHBXaUE5NFJIN3ctMCIsInJpZCI6ImVjNzI1OTYxLTM5MWUtNDUyMS04ZGZhLWMzZjJkMTQ3MzRmNSJ9.9QBCa6vLkKUaQX2ot8e3YoSPKUVh0olC3NBQcPSba-G8fshncuUMDCXZwGmejJTxKH49U41_EcuVAkM-1jnCCw" });
const q = async (l, sql) => { try { const r = await db.execute(sql); console.log(l, JSON.stringify(r.rows).slice(0, 400)); } catch (e) { console.log(l, "ERR", e.message); } };
await q("reg states", "SELECT key, value FROM bot_state WHERE key LIKE 'reg_%'");
await q("narges legacy", "SELECT user_id, name, score FROM students WHERE user_id IN (803561473, 8019101341) OR name LIKE '%نرگس%'");
await q("narges ms", "SELECT id, name, tg_id, school_id FROM ms_students WHERE name LIKE '%نرگس%'");
