import { createClient } from "@libsql/client";
const c = createClient({
  url: "libsql://smartclass-db-nimaazemkan.aws-eu-north-1.turso.io",
  authToken: "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJpYXQiOjE3OTI5NTEyMzEsImlkIjoiMDFhMTc0MzgtNWYwMS03YTQ4LWJhN2YtZGUzODI2NDI2NDA2Iiwia2lkIjoiMTM1QWZ0dHVYdlFQX0FpaUYwVGdTSEFMNjVUdTc4dHBXaUE5NFJIN3ctMCIsInJpZCI6ImVjNzI1OTYxLTM5MWUtNDUyMS04ZGZhLWMzZjJkMTQ3MzRmNSJ9.9QBCa6vLkKUaQX2ot8e3YoSPKUVh0olC3NBQcPSba-G8fshncuUMDCXZwGmejJTxKH49U41_EcuVAkM-1jnCCw",
});
// فقط ردیف‌هایی که محتوایشان فشردن دکمه‌ی منو بوده (باگ قدیمی) — نه تکالیف واقعی
const menus = ["🌟 امتیاز من", "🏆 رتبه من", "📅 تاریخچه من", "🏅 نشان‌های من", "🔥 استریک من", "📈 نمودار من", "🎂 تولد من", "🏅 سطح من", "🎯 ماموریت روز", "🎮 رقابت و جوایز", "🧠 کارگاه یادگیری"];
let total = 0;
for (const m of menus) {
  const r = await c.execute({ sql: "DELETE FROM ms_submissions WHERE text LIKE '%(از تلگرام): ' || ? || '%' AND (photo_b64 = '' OR photo_b64 IS NULL) AND (video_b64 = '' OR video_b64 IS NULL)", args: [m] });
  total += r.rowsAffected || 0;
}
console.log("deleted menu-artifact rows:", total);
const left = await c.execute("SELECT COUNT(*) c FROM ms_submissions WHERE text LIKE '%(از تلگرام): %' AND text LIKE '%من' AND text NOT LIKE '%تکلیف%' AND text NOT LIKE '%تمرین%'");
console.log("remaining suspicious:", left.rows[0].c);
