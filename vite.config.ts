/// <reference types="vitest/config" />
import { fileURLToPath, URL } from "node:url";

import { defineConfig } from "vite";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  // three.js alone is ~600 kB minified; one chunk is fine for a game.
  build: { chunkSizeWarningLimit: 1200 },
  // The settlement agent (npm run server) serves the HSP payment API.
  server: { proxy: { "/api": "http://127.0.0.1:8787" } },
  test: {
    include: ["tests/**/*.test.ts"],
  },
});
