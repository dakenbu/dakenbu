import { challengeWords } from "./scripts/challenge-words.ts";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [challengeWords()],
  test: {
    include: ["src/**/*.test.ts", "scripts/*.test.mjs"],
  },
});
