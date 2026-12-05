import { createClient } from "@libsql/client";
const AUTH = "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJpYXQiOjE3OTI5NTEyMzEsImlkIjoiMDFhMTc0MzgtNWYwMS03YTQ4LWJhN2YtZGUzODI2NDI2NDA2Iiwia2lkIjoiMTM1QWZ0dHVYdlFQX0FpaUYwVGdTSEFMNjVUdTc4dHBXaUE5NFJIN3ctMCIsInJpZCI6ImVjNzI1OTYxLTM5MWUtNDUyMS04ZGZhLWMzZjJkMTQ3MzRmNSJ9.9QBCa6vLkKUaQX2ot8e3YoSPKUVh0olC3NBQcPSba-G8fshncuUMDCXZwGmejJTxKH49U41_EcuVAkM-1jnCCw";
const URL = "libsql://smartclass-db-nimaazemkan.aws-eu-north-1.turso.io";
const rep = createClient({ url: "file:/tmp/rep-poll.db", syncUrl: "https://smartclass-db-nimaazemkan.aws-eu-north-1.turso.io", authToken: AUTH, readYourWrites: true, syncInterval: 0 });
const dir = createClient({ url: URL, authToken: AUTH });
const id = Date.now() * 1000 + 99;
// 1) INSERT via replica — does it reach the primary?
await rep.execute({ sql: "INSERT INTO ms_http_jobs (id, method, url, headers, body, status, created_at) VALUES ('?','GET','x','{}','', 'pending', 0)".replace("?", String(id)), args: [] });
const seenByDirect = await dir.execute({ sql: "SELECT status FROM ms_http_jobs WHERE id = ?", args: [id] });
console.log("1) insert via replica -> visible to direct client:", seenByDirect.rows.length ? "YES" : "NO !!!");
// 2) direct client (like Render drainer) marks done — does replica see it via sync()?
await dir.execute({ sql: "UPDATE ms_http_jobs SET status='done' WHERE id = ?", args: [id] });
const beforeSync = await rep.execute({ sql: "SELECT status FROM ms_http_jobs WHERE id = ?", args: [id] });
console.log("2) replica BEFORE sync sees:", beforeSync.rows[0]?.status);
await rep.sync();
const afterSync = await rep.execute({ sql: "SELECT status FROM ms_http_jobs WHERE id = ?", args: [id] });
console.log("3) replica AFTER sync() sees:", afterSync.rows[0]?.status);
await dir.execute({ sql: "DELETE FROM ms_http_jobs WHERE id = ?", args: [id] });
