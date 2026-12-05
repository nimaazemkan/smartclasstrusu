const base = "https://smartclass.nimaazemkan.workers.dev/webhook";
const TG = 930777888;
const cmdEnt = [{ type: "bot_command", offset: 0, length: 6 }];
const mk = (id, text, ent) => ({ update_id: id, message: { message_id: id, date: Math.floor(Date.now() / 1000), chat: { id: TG, type: "private" }, from: { id: TG, is_bot: false, first_name: "تست" }, text, ...(ent ? { entities: ent } : {}) } });
const steps = [[987001, "/start", cmdEnt], [987002, "تست ربات", null], [987003, "ششم", null]];
for (const [id, text, ent] of steps) {
  const r = await fetch(base, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(mk(id, text, ent)) });
  console.log("«" + text + "» ->", r.status);
  await new Promise((res) => setTimeout(res, 2500));
}
console.log("done");
