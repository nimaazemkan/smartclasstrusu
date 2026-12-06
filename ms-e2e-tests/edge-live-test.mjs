import WebSocket from "ws";
globalThis.WebSocket = WebSocket;
const { edgeTtsSpeakLong, secMsGec } = await import("/home/user/ms-e2e-tests/edge-tts-test.mjs");
const { writeFileSync } = await import("fs");
console.log("gec(now):", secMsGec().slice(0, 20) + "...");
try {
  const mp3 = await edgeTtsSpeakLong("کاربر عزیز، تکالیف شما با موفقیت ثبت شد و معلم آن را بررسی می‌کند.", "fa-IR-DilaraNeural");
  console.log("MP3 bytes:", mp3.length);
  writeFileSync("/home/user/ms-e2e-tests/edge-live.mp3", mp3);
  console.log("head:", Array.from(mp3.slice(0, 8)).map(x => x.toString(16).padStart(2, "0")).join(" "));
  console.log(mp3.length > 1000 ? "✅ صدا ساخته شد" : "⚠️ خروجی کوچک");
} catch (e) {
  console.log("❌ خطا:", e.message);
  process.exit(1);
}
