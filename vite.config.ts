import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react";

/** Imports .wasm files as modules, like Convex does. Convex Auth needs it. */
const wasmForTests: Plugin = {
  name: "wasm-for-tests",
  enforce: "pre",
  apply: () => process.env.VITEST !== undefined,
  load(id) {
    if (!id.endsWith(".wasm")) return;
    const base64 = readFileSync(id).toString("base64");
    return `export default new WebAssembly.Module(
      Uint8Array.from(atob("${base64}"), (c) => c.charCodeAt(0)));`;
  },
};

export default defineConfig({
  plugins: [react(), wasmForTests],
  // The editor itself is about 1 MB and is loaded on demand.
  build: { chunkSizeWarningLimit: 2000 },
  test: {
    environment: "edge-runtime",
    server: { deps: { inline: [/password-hash-wasm/] } },
    include: ["tests/**/*.test.ts"],
    // Convex Auth checks token issuers against it.
    env: { CONVEX_CLOUD_URL: "http://convex.test" },
  },
});
