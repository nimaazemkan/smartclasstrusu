export default {
  async fetch() {
    const out = {};
    const t0 = Date.now();
    try {
      const r = await Promise.race([
        fetch("https://api.telegram.org/bot8896172756:AAF-KYUEPl_Eaaf9fUSbWWUfOuJdt8kI-XA/getMe"),
        new Promise((_, rej) => setTimeout(() => rej(new Error("PLAIN_TIMEOUT_6S")), 6000)),
      ]);
      out.plainMs = Date.now() - t0;
      out.plainStatus = r.status;
    } catch (e) { out.plainErr = String(e).slice(0, 80); }
    const t1 = Date.now();
    try {
      const https = await import("node:https");
      const r2 = await Promise.race([
        fetch("https://api.telegram.org/bot8896172756:AAF-KYUEPl_Eaaf9fUSbWWUfOuJdt8kI-XA/getMe", { agent: new https.Agent() }),
        new Promise((_, rej) => setTimeout(() => rej(new Error("AGENT_TIMEOUT_6S")), 6000)),
      ]);
      out.agentMs = Date.now() - t1;
      out.agentStatus = r2.status;
    } catch (e) { out.agentErr = String(e).slice(0, 80); }
    return new Response(JSON.stringify(out, null, 1));
  },
};
