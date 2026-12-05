import { createClient } from "@libsql/client";
const c = createClient({
  url: "libsql://smartclass-db-nimaazemkan.aws-eu-north-1.turso.io",
  authToken: "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJpYXQiOjE3OTI5NTEyMzEsImlkIjoiMDFhMTc0MzgtNWYwMS03YTQ4LWJhN2YtZGUzODI2NDI2NDA2Iiwia2lkIjoiMTM1QWZ0dHVYdlFQX0FpaUYwVGdTSEFMNjVUdTc4dHBXaUE5NFJIN3ctMCIsInJpZCI6ImVjNzI1OTYxLTM5MWUtNDUyMS04ZGZhLWMzZjJkMTQ3MzRmNSJ9.9QBCa6vLkKUaQX2ot8e3YoSPKUVh0olC3NBQcPSba-G8fshncuUMDCXZwGmejJTxKH49U41_EcuVAkM-1jnCCw",
});
const names = ["دانش‌آموز نمونه", "علی رضایی", "حسین کریمی", "احمد کریمی"];
console.log("== ms_students matched ==");
for (const n of names) {
  const r = await c.execute({ sql: "SELECT id, name, student_code, tg_id FROM ms_students WHERE name = ? OR name LIKE ?", args: [n, "%" + n + "%"] });
  for (const row of r.rows) console.log("  ", JSON.stringify(row));
}
console.log("== legacy students matched ==");
for (const n of names) {
  const r = await c.execute({ sql: "SELECT user_id, name, score FROM students WHERE name = ? OR name LIKE ?", args: [n, "%" + n + "%"] });
  for (const row of r.rows) console.log("  ", JSON.stringify(row));
}
console.log("== related rows for matched ms ids ==");
for (const n of names) {
  const r = await c.execute({ sql: "SELECT id FROM ms_students WHERE name = ? OR name LIKE ?", args: [n, "%" + n + "%"] });
  for (const row of r.rows) {
    const id = row.id;
    for (const tbl of ["ms_points", "ms_submissions", "ms_missions", "ms_lab", "ms_shop_orders", "ms_messages"]) {
      const q = await c.execute({ sql: `SELECT COUNT(*) c FROM ${tbl} WHERE student_id = ?`, args: [id] });
      if (Number(q.rows[0].c) > 0) console.log(`   ${n} (id ${id}): ${tbl} = ${q.rows[0].c}`);
    }
  }
}
console.log("== ALL current ms_students ==");
const all = await c.execute("SELECT id, name, COALESCE((SELECT SUM(delta) FROM ms_points p WHERE p.student_id = ms_students.id),0) pts FROM ms_students ORDER BY id");
for (const row of all.rows) console.log("  ", JSON.stringify(row));
