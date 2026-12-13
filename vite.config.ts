import { existsSync, readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";

const overrides = new URL("./src/worker/private/worker.json", import.meta.url);
const config = existsSync(overrides) ? JSON.parse(readFileSync(overrides, "utf8")) : {};

export default defineConfig({
  plugins: [react(), tailwindcss(), cloudflare({ config })],
});
