import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import type { Plugin } from "vite";
import { mapChallenges } from "../src/shared/challenges.ts";
import { parseChallengeCsv } from "../src/shared/challenge-csv.ts";
// Compile once per build target, keeping CSV parsing out of the game and score API.
export function challengeWords(): Plugin {
  const name = "virtual:challenge-words";
  return {
    name: "challenge-words",
    resolveId(id) {
      if (id === name) return "\0" + id;
    },
    load(id) {
      if (id !== "\0" + name) return;
      const read = (path: string) => {
        this.addWatchFile(resolve(path));
        return readFileSync(path, "utf8");
      };
      const banks = mapChallenges((key, course) => {
        const path = `data/challenges/${key}.csv`;
        return parseChallengeCsv(path, key, course.wordCount, read(path));
      });
      return "export default " + JSON.stringify(banks);
    },
  };
}
