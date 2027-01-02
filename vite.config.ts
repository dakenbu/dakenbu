import { loadCommentary } from "./scripts/ogura-commentary.ts";
import { existsSync, readFileSync } from "node:fs";
import { challengeWords } from "./scripts/challenge-words.ts";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { loadSiteConfig } from "./scripts/site-config.ts";
import { trainingPreload } from "./scripts/training-preload.ts";
import { extraDatabase } from "./scripts/worker-config.ts";

const extension = new URL("./src/worker/private/worker.json", import.meta.url);
const local = existsSync(extension) ? JSON.parse(readFileSync(extension, "utf8")) : {};
const usage = (mode: string) => local.usage === true && local.database && extraDatabase(mode, local.database);

export default defineConfig(({ mode }) => ({
  define: {
    __OGURA_COMMENTARY__: JSON.stringify(loadCommentary()),
    "import.meta.env.ANONYMOUS_USAGE": JSON.stringify(usage(mode) ? "1" : ""),
    "import.meta.env.OFFER_PHRASE_REVEAL": JSON.stringify(loadSiteConfig(mode).offerPhraseReveal ? "1" : ""),
    "import.meta.env.APP_URL": JSON.stringify(loadSiteConfig(mode).appUrl?.origin ?? ""),
  },
  plugins: [challengeWords(), trainingPreload, react(), tailwindcss(), cloudflare({ persistState: { path: ".wrangler/state" } })],
}));
