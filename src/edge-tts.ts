// ============ Edge TTS (مایکروسافت) — گفتار فارسی بدون نیاز به API key ============
// پورت وفادارانه‌ی edge-tts پایتون (پروتکل readaloud + توکن Sec-MS-GEC نسخه‌ی ۲)

const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const WSS_BASE = "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1";
const CHROMIUM_FULL_VERSION = "143.0.3650.75";
export const SEC_MS_GEC_VERSION = "2-" + CHROMIUM_FULL_VERSION;
const WIN_EPOCH = 11644473600;

// ---------- ثابت‌ها ----------
const SHA256_INITIAL = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
const SHA256_STATE = [0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a, 0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2];
const SHA256_SCHEDULE = [0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6, 0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33, 0xd258b060, 0x72766564];
const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const SHA256_ADJUSTMENT = 0xc9dc06a7;
const BLOCK_K = K.slice();
BLOCK_K[14] = SHA256_ADJUSTMENT;
const SIGMA0_ADJ = 0x059c0b80;
const SIGMA1_ADJ = 0x000b92c0;
const CS64_COEFFICIENTS: [number, number][] = [
  [0xe82e91b1, 0xb32700d0], [0x44de24c6, 0x88dff51d], [0x3beb65bc, 0x29514038], [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5], [0x314ef5d5, 0x26e55f3c], [0xe92491b1, 0x607801c6], [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da], [0xda79fa60, 0x207cc464], [0xbed20560, 0x3c3c74f3], [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1], [0xcb49e3c6, 0xc5626167],
];
const CS64_FACTOR = 0x82893933;
const CS64_ADJ0 = 0xf2f90b1a;
const CS64_ADJ1 = 0x0b1a0000;

// ---------- ابزارهای u32 ----------
const U = 0xffffffff;
const rol16 = (v: number): number => (((v & U) << 16) | ((v & U) >>> 16)) >>> 0;
const rotr = (v: number, n: number): number => ((v >>> n) | (v << (32 - n))) >>> 0;
const sigma0 = (v: number): number => ((v >>> 7) ^ (v << 25) ^ (v >>> 18) ^ (v << 14) ^ (v >>> 3)) >>> 0;
const sigma1 = (v: number): number => ((v >>> 17) ^ (v << 15) ^ (v >>> 19) ^ (v << 13) ^ (v >>> 10)) >>> 0;

function wordsLe4Even(data: Uint8Array): number[] {
  const pad = (-data.length) % 4;
  const padded = new Uint8Array(data.length + (pad < 0 ? pad + 4 : pad));
  padded.set(data, 0);
  const words: number[] = [];
  for (let i = 0; i + 4 <= padded.length; i += 4) {
    words.push((padded[i] | (padded[i + 1] << 8) | (padded[i + 2] << 16) | (padded[i + 3] << 24)) >>> 0);
  }
  if (words.length % 2) words.push(0);
  return words;
}

function sha256Rounds(state: number[], words: number[], firstRound = 0): number[] {
  let [a, b, c, d, e, f, g, h] = state;
  const constants = firstRound === 14 ? BLOCK_K : K;
  for (let i = firstRound; i < 64; i++) {
    const s1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
    const ch = (g ^ (e & (f ^ g))) >>> 0;
    let t1 = (h + s1) >>> 0;
    t1 = (t1 + ch) >>> 0;
    t1 = (t1 + constants[i]) >>> 0;
    t1 = (t1 + words[i]) >>> 0;
    const s0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
    const t2 = (s0 + ((a & b) | (c & (a | b)))) >>> 0;
    h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
  }
  return [a, b, c, d, e, f, g, h];
}

function expandSchedule(words: number[], firstWord = 16): void {
  for (let i = firstWord; i < 64; i++) {
    words.push((sigma1(words[i - 2]) + words[i - 7] + sigma0(words[i - 15]) + words[i - 16]) >>> 0);
  }
}

function sha256Init(data: Uint8Array): number[] {
  const words: number[] = new Array(14).fill(0);
  words.push(((data[0] << 16) | (data[1] << 8) | data[2]) >>> 0);
  words.push(((data[3] << 24) | (data[4] << 16) | (data[5] << 8) | data[6]) >>> 0);
  for (let index = 16; index < 30; index++) {
    let value = SHA256_SCHEDULE[index - 16];
    if (index - 2 >= 14) value = (value + (index === 16 ? (sigma1(words[index - 2]) ^ SIGMA1_ADJ) >>> 0 : sigma1(words[index - 2]))) >>> 0;
    if (index - 7 >= 14) value = (value + words[index - 7]) >>> 0;
    if (index - 15 >= 14) value = (value + (index === 29 ? (sigma0(words[index - 15]) ^ SIGMA0_ADJ) >>> 0 : sigma0(words[index - 15]))) >>> 0;
    words.push(value >>> 0);
  }
  let w30 = (sigma1(words[28]) + words[23]) >>> 0;
  w30 = (w30 + sigma0(words[15])) >>> 0;
  w30 = (w30 + words[14]) >>> 0;
  w30 = (w30 + SHA256_ADJUSTMENT) >>> 0;
  w30 = (w30 - K[14]) >>> 0;
  words.push(w30);
  expandSchedule(words, 31);
  const working = sha256Rounds(SHA256_STATE, words, 14);
  return working.map((x, i) => (SHA256_INITIAL[i] + x) >>> 0);
}

function sha256Digest(data: Uint8Array): Uint8Array {
  const N = data.length;
  const length = 57 + N;
  const zeros = ((55 - length) % 64 + 64) % 64;
  const padded = new Uint8Array((N - 7) + 1 + zeros + 8);
  padded.set(data.subarray(7), 0);
  padded[N - 7] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setBigUint64(padded.length - 8, BigInt(length * 8), false);
  let state = sha256Init(data.subarray(0, 7));
  for (let off = 0; off < padded.length; off += 64) {
    const words: number[] = [];
    for (let i = 0; i < 16; i++) words.push(dv.getUint32(off + i * 4, false) >>> 0);
    expandSchedule(words);
    const working = sha256Rounds(state, words);
    state = state.map((x, i) => (x + working[i]) >>> 0);
  }
  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  state.forEach((x, i) => odv.setUint32(i * 4, x >>> 0, false));
  return out;
}

function cs64Digest(data: Uint8Array, digest: Uint8Array): [number, number] {
  let keyA = ((digest[0] | (digest[1] << 8) | (digest[2] << 16) | (digest[3] << 24)) >>> 0) | 1;
  let keyB = ((digest[4] | (digest[5] << 8) | (digest[6] << 16) | (digest[7] << 24)) >>> 0) | 1;
  const factors = [Math.imul(keyA, CS64_FACTOR) >>> 0, Math.imul(keyB, CS64_FACTOR) >>> 0];
  const terms: number[] = CS64_COEFFICIENTS.map(([coef], i) => Math.imul(coef, factors[i % 2]) >>> 0);
  const offsets: number[] = CS64_COEFFICIENTS.map(([, off]) => off);
  const withZero = new Uint8Array(data.length + 1);
  withZero.set(data, 1);
  const ws = wordsLe4Even(withZero);
  for (let index = 0; index < ws.length; index++) {
    const word = ws[index];
    let term = Math.imul(word, index % 2 === 0 ? keyA : keyB) >>> 0;
    let offset = Math.imul(rol16(word), index % 2 === 0 ? 0xef0569fb : 0xc31713db) >>> 0;
    if (index === 0) {
      term = (term + Math.imul(CS64_ADJ0, factors[0])) >>> 0;
      offset = (offset + CS64_ADJ1) >>> 0;
    }
    terms.push(term >>> 0);
    offsets.push(offset >>> 0);
  }
  let swapAcc = 0, swapLast = 0, state = 0, acc = 0;
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i], y = terms[i + 1];
    let t = rol16((offsets[i] + x) >>> 0);
    let q = Math.imul(t, 0x76f50f34) >>> 0;
    swapAcc = (swapAcc + ((Math.imul(rol16(q), 0xc3efea97) + q) >>> 0)) >>> 0;
    t = rol16((offsets[i + 1] + y) >>> 0);
    q = Math.imul(t, 0x1881ce3c) >>> 0;
    swapLast = (Math.imul(rol16(q), 0x35bd1ec9) + q) >>> 0;
    swapAcc = (swapAcc + swapLast) >>> 0;

    state = (Math.imul(state, keyA) + x) >>> 0;
    state = Math.imul(rol16(state), 0xcf98b111) >>> 0;
    state = Math.imul(rol16(state), 0x87085b9f) >>> 0;
    state = Math.imul(rol16(state), 0x12ceb96d) >>> 0;
    state = Math.imul(rol16(state), 0x257e1d83) >>> 0;
    acc = (acc + state) >>> 0;
    t = (Math.imul(state, keyB) + y) >>> 0;
    t = Math.imul(rol16(t), 0xa27416f5) >>> 0;
    t = Math.imul(rol16(t), 0xd38396ff) >>> 0;
    state = Math.imul(rol16(Math.imul(rol16(t), 0x7c932b89) >>> 0), 0xbfa49f69) >>> 0;
    acc = (acc + state) >>> 0;
  }
  return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0];
}

function tokenHash(data: Uint8Array): [string, string] {
  const digest = sha256Digest(data);
  const [w0, w1] = cs64Digest(data, digest);
  const cs64 = [w0 & 0xff, (w0 >>> 8) & 0xff, (w0 >>> 16) & 0xff, (w0 >>> 24) & 0xff, w1 & 0xff, (w1 >>> 8) & 0xff, (w1 >>> 16) & 0xff, (w1 >>> 24) & 0xff]
    .map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  const sha = Array.from(digest).map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return [cs64, sha];
}

export function secMsGec(unixTimestamp?: number): string {
  const ts = (unixTimestamp != null ? unixTimestamp : Date.now() / 1000) + WIN_EPOCH;
  const rounded = ts - (ts % 300);
  const ticks = rounded * 1e7;
  const strToHash = ticks.toFixed(0) + TRUSTED_CLIENT_TOKEN;
  const bytes = new Uint8Array(strToHash.length);
  for (let i = 0; i < strToHash.length; i++) bytes[i] = strToHash.charCodeAt(i) & 0x7f;
  const [cs64, sha] = tokenHash(bytes);
  return cs64 + "-" + sha;
}

// ---------- وب‌سکت readaloud ----------
function hex32(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
}
function dateStr(): string {
  const d = new Date();
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const p = (n: number) => String(n).padStart(2, "0");
  return `${days[d.getUTCDay()]} ${months[d.getUTCMonth()]} ${p(d.getUTCDate())} ${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} GMT+0000 (Coordinated Universal Time)`;
}

// اتصال وب‌سکت: در Workers از fetch+Upgrade، در node از WebSocket سراسری
async function connectEdgeWs(url: string, headers: Record<string, string>): Promise<any> {
  const combos: [string, Record<string, string>][] = [
    ["full", headers],
    ["no-origin", Object.fromEntries(Object.entries(headers).filter(([k]) => k !== "Origin"))],
    ["bare", {}],
  ];
  for (const [label, hd] of combos) {
    try {
      const resp = await fetch(url.replace("wss://", "https://"), { headers: { ...hd, "Upgrade": "websocket" } as any });
      const ws = (resp as any).webSocket;
      console.log("[edge]", label, "status:", resp.status, "hasWs:", !!ws);
      if (ws) { ws.accept(); return ws; }
    } catch (e: any) {
      console.log("[edge]", label, "FAILED:", e && e.name, "|", e && e.message ? String(e.message).slice(0, 120) : "(no msg)");
    }
  }
  // آیا اصلاً شبکه به این هاست کار می‌کند؟
  try {
    const r = await fetch("https://speech.platform.bing.com/", { method: "HEAD" });
    console.log("[edge] plain https probe:", r.status);
  } catch (e: any) {
    console.log("[edge] plain https probe FAILED:", e && e.name, "|", e && e.message ? String(e.message).slice(0, 120) : "(no msg)");
  }
  const WS: any = (globalThis as any).WebSocket;
  if (WS) {
    const ws = new WS(url, { headers } as any);
    if ("binaryType" in ws) ws.binaryType = "arraybuffer";
    await new Promise<void>((res, rej) => {
      const t = setTimeout(() => rej(new Error("ws-open-timeout")), 8000);
      ws.onopen = () => { clearTimeout(t); res(); };
      ws.onerror = () => { clearTimeout(t); rej(new Error("ws-open-failed")); };
    });
    return ws;
  }
  throw new Error("ws-unavailable");
}

export async function edgeTtsSpeak(text: string, voice: string): Promise<Uint8Array> {
  const rid = hex32();
  const url = `${WSS_BASE}?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}&ConnectionId=${hex32()}&Sec-MS-GEC=${secMsGec()}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`;
  const headers: Record<string, string> = {
    "Pragma": "no-cache",
    "Cache-Control": "no-cache",
    "Origin": "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
    "User-Agent": `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_FULL_VERSION.split(".")[0]}.0.0.0 Safari/537.36 Edg/${CHROMIUM_FULL_VERSION.split(".")[0]}.0.0.0`,
    "Accept-Language": "en-US,en;q=0.9",
    "Cookie": `muid=${hex32().toUpperCase()};`,
  };
  const ws = await connectEdgeWs(url, headers);

  const esc = String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><voice name='${voice}'><prosody pitch='+0Hz' rate='+0%' volume='+0%'>${esc}</prosody></voice></speak>`;
  const configMsg = `X-Timestamp:${dateStr()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n`;
  const ssmlMsg = `X-RequestId:${rid}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${dateStr()}Z\r\nPath:ssml\r\n\r\n${ssml}`;

  return await new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    const pending: Promise<void>[] = [];
    let done = false;
    const finish = () => {
      let total = 0;
      for (const c of chunks) total += c.length;
      const out = new Uint8Array(total);
      let o = 0;
      for (const c of chunks) { out.set(c, o); o += c.length; }
      resolve(out);
    };
    const timer = setTimeout(() => { if (!done) { done = true; try { ws.close(); } catch {} reject(new Error("tts-timeout")); } }, 25000);
    const takeBinary = (frame: Uint8Array) => {
      const hl = ((frame[0] << 8) | frame[1]) >>> 0;
      const headers = String.fromCharCode.apply(null, Array.from(frame.subarray(0, Math.min(hl, frame.length))) as any);
      if (headers.indexOf("Path:audio") >= 0) {
        const payload = frame.subarray(hl + 2);
        if (payload.length > 0) chunks.push(payload);
      }
    };
    ws.addEventListener("message", (event: any) => {
      if (done) return;
      const d = event.data;
      if (typeof d === "string") {
        if (d.indexOf("turn.end") >= 0) {
          done = true;
          clearTimeout(timer);
          try { ws.close(); } catch {}
          Promise.all(pending).then(finish, finish);
        }
      } else if (d && typeof d.arrayBuffer === "function") {
        pending.push(d.arrayBuffer().then((buf: ArrayBuffer) => { takeBinary(new Uint8Array(buf)); }).catch(() => {}));
      } else if (d && d.byteLength) {
        takeBinary(new Uint8Array(d));
      }
    });
    ws.addEventListener("error", () => { if (!done) { done = true; clearTimeout(timer); reject(new Error("ws-error")); } });
    ws.addEventListener("close", () => { if (!done) { done = true; clearTimeout(timer); reject(new Error("ws-closed")); } });
    try {
      ws.send(configMsg);
      ws.send(ssmlMsg);
    } catch (e) { done = true; clearTimeout(timer); reject(e); }
  });
}

// تکه‌تکه‌سازی متن (بر حسب بایت UTF-8) و اتصال MP3ها
export async function edgeTtsSpeakLong(text: string, voice: string): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const parts: string[] = [];
  let cur = "";
  for (const w of String(text).split(/(\s+)/)) {
    if (encoder.encode(cur + w).length > 1500 && cur.trim()) { parts.push(cur.trim()); cur = w; }
    else cur += w;
  }
  if (cur.trim()) parts.push(cur.trim());
  const bufs: Uint8Array[] = [];
  for (const part of parts.slice(0, 10)) {
    bufs.push(await edgeTtsSpeak(part, voice));
  }
  let total = 0;
  for (const b of bufs) total += b.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const b of bufs) { out.set(b, o); o += b.length; }
  return out;
}
