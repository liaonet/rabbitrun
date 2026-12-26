// vite.config.mjs: build configuration for RabbitRun (run `npm run build` in app/, output in app/dist).
// Output: a static page (index.html plus one JS bundle) that the Even Hub CLI packs into a .ehpk for upload.
import { defineConfig } from "vite";
import fs from "node:fs";
const APP = JSON.parse(fs.readFileSync(new URL("./app.json", import.meta.url), "utf8"));
const WL = APP.permissions.find((p) => p.name === "network").whitelist;
// Guard: the app may reach rabbit OS3 and nothing else. A change to the list fails the build until this line changes too.
if (JSON.stringify(WL) !== JSON.stringify(["https://os3.rabbit.tech"])) throw new Error("app.json network whitelist must be exactly https://os3.rabbit.tech");
export default defineConfig({
  base: "./",
  define: { __VERSION__: JSON.stringify(APP.version) },
  build: { outDir: "dist", emptyOutDir: true, target: "es2019", assetsInlineLimit: 0 },
});
