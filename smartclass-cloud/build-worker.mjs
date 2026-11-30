import esbuild from "esbuild";
import { fileURLToPath } from "url";
const webEntry = fileURLToPath(new URL("./node_modules/@libsql/client/lib-esm/web.js", import.meta.url));
await esbuild.build({
  entryPoints: ["api/index.ts"],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile: "dist-worker/server.mjs",
  logLevel: "error",
  minify: true,
  banner: { js: "// smartclass cloudflare worker bundle\nimport { createRequire } from 'node:module';\nconst require = createRequire('/smartclass.mjs');" },
  plugins: [
    {
      name: "libsql-web-only",
      setup(b) {
        b.onResolve({ filter: /^@libsql\/client$/ }, () => ({ path: webEntry }));
      },
    },
  ],
});
console.log("worker bundle OK");
