import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { fixtures } from "./fixtures/plugin.ts";

const apiTarget = process.env.TRACELYTH_API_URL ?? "http://localhost:4000";

export default defineConfig({
  plugins: [react(), tailwindcss(), ...(process.env.TRACELYTH_FIXTURES ? [fixtures()] : [])],
  resolve: { alias: { "@": new URL("./src", import.meta.url).pathname } },
  server: {
    port: 5173,
    proxy: {
      "/api": apiTarget,
      "/v1": apiTarget,
      "/healthz": apiTarget,
    },
  },
  build: { outDir: "dist", sourcemap: false },
});
