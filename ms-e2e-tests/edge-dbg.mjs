import WebSocket from "ws";
globalThis.WebSocket = WebSocket;
const { secMsGec } = await import("/home/user/ms-e2e-tests/edge-tts-test.mjs");
const rid = [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, "0")).join("");
const url = `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=6A5AA1D4EAFF4E9FB37E23D68491D6F4&ConnectionId=${rid}&Sec-MS-GEC=${secMsGec()}&Sec-MS-GEC-Version=2-143.0.3650.75`;
const ws = new WebSocket(url, { headers: {
  "Pragma": "no-cache", "Cache-Control": "no-cache",
  "Origin": "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
  "Cookie": `muid=${rid.toUpperCase()};`,
}, perMessageDeflate: false });
ws.binaryType = "arraybuffer";
const dstr = () => new Date().toUTCString().replace("GMT", "GMT+0000 (Coordinated Universal Time)");
await new Promise(r => ws.onopen = r);
console.log("open ✓");
ws.send(`X-Timestamp:${dstr()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n`);
const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><voice name='fa-IR-DilaraNeural'><prosody pitch='+0Hz' rate='+0%' volume='+0%'>سلام</prosody></voice></speak>`;
ws.send(`X-RequestId:${rid}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${dstr()}Z\r\nPath:ssml\r\n\r\n${ssml}`);
let audio = 0, count = 0;
ws.onmessage = (ev) => {
  const d = ev.data;
  if (typeof d === "string") {
    console.log("TEXT:", d.slice(0, 200).replace(/\r\n/g, " | "));
  } else {
    const f = new Uint8Array(d);
    const hl = (f[0] << 8) | f[1];
    const hdrs = String.fromCharCode(...f.subarray(0, Math.min(hl, 60)));
    const payload = f.subarray(hl + 2);
    console.log("BIN: len=", f.length, "hl=", hl, "hdr=", JSON.stringify(hdrs.slice(0, 60)), "payload=", payload.length);
    audio += payload.length;
    if (++count > 8) { console.log("audio total:", audio); process.exit(0); }
  }
};
setTimeout(() => { console.log("timeout, audio:", audio); process.exit(0); }, 15000);
