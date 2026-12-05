import { secMsGec } from "/home/user/ms-e2e-tests/edge-tts-test.mjs";
const refs = [
  [1760000000, "6D50DDDB91812C33-DD68EFB01898B0750C9797D51A5FF93471DFDAE6888A1039D532CBDCCE54545D"],
  [1760000123, "BAF4076F572BFE4E-2D6FBE5C0E24F56622EB94F37395F2D153C6C0C451DAAE2249A459BB3AFAD62C"],
  [1760000299, "BAF4076F572BFE4E-2D6FBE5C0E24F56622EB94F37395F2D153C6C0C451DAAE2249A459BB3AFAD62C"],
];
let okAll = true;
for (const [ts, ref] of refs) {
  const got = secMsGec(ts);
  const ok = got === ref;
  okAll = okAll && ok;
  console.log(ok ? "✅" : "❌", ts, got, ok ? "" : "\n   expected: " + ref);
}
process.exit(okAll ? 0 : 1);
