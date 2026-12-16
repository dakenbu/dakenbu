import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { loadSiteConfig } from "./scripts/site-config.ts";

export default defineConfig(({ mode }) => ({
  define: {
    "import.meta.env.APP_URL": JSON.stringify(loadSiteConfig(mode).appUrl?.origin ?? ""),
  },
  plugins: [react(), tailwindcss(), cloudflare({ persistState: { path: ".wrangler/state" } })],
}));
