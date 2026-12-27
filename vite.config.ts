import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

/** Port of the local functions server started by `npm run dev:api` (see scripts/dev.mjs). */
const FUNCTIONS_PORT = 9999;

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "offline-scoreboard",
      apply: "build",
      writeBundle({ dir }, bundle) {
        if (!dir) return;
        // Only the static entry graph is needed for offline scores. Fetching lazy pages
        // here would compete with scores on the very connections we split them for.
        const assets = new Set<string>();
        function addStartupAsset(name: string) {
          const chunk = bundle[name];
          if (!chunk || assets.has(name)) return;
          assets.add(name);
          if (chunk.type === "chunk") {
            chunk.imports.forEach(addStartupAsset);
            chunk.viteMetadata?.importedCss.forEach(addStartupAsset);
          }
        }
        for (const item of Object.values(bundle)) {
          if (item.type === "chunk" && item.isEntry) addStartupAsset(item.fileName);
        }
        const shell = ["/index.html", "/theme-init.js", ...Array.from(assets, (name) => "/" + name)];
        const hash = createHash("sha256");
        for (const file of shell) hash.update(readFileSync(path.join(dir, file)));
        const cache = "pickems-shell-" + hash.digest("hex").slice(0, 16);
        writeFileSync(path.join(dir, "sw.js"),
          `const CACHE = ${JSON.stringify(cache)}, SHELL = ${JSON.stringify(shell)};\n` +
          readFileSync("scripts/service-worker.js", "utf8"));
      },
    },
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "@shared": path.resolve(__dirname, "./shared"),
    },
  },
  server: {
    // Local dev only: forward /api/* to the functions server, like public/_redirects does in
    // production. Host is left unchanged so the API's same-origin check still passes.
    proxy: {
      "/api": {
        target: `http://localhost:${FUNCTIONS_PORT}`,
        rewrite: (p) => p.replace(/^\/api/, "/.netlify/functions/api"),
      },
    },
  },
});
