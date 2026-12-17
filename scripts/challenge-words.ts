import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import type { Plugin } from "vite";
import { mapChallenges } from "../src/shared/challenges.ts";
import { parseChallengeCsv } from "../src/shared/challenge-csv.ts";
import { compileCheers } from "../src/shared/training-cheers.ts";
import { compileTrainingCourse, checkPublicReadings } from "../src/shared/training-course.ts";

// Compile once per build target, keeping CSV parsing out of the game and score API.
export function challengeWords(): Plugin {
  const name = "virtual:challenge-words";
  const cheers = "virtual:training-cheers";
  const training = "virtual:training-course";
  return {
    name: "challenge-words",
    resolveId(id) {
      if (id === name || id === training || id === cheers) return "\0" + id;
    },
    load(id) {
      if (id !== "\0" + name && id !== "\0" + training && id !== "\0" + cheers) return;
      const read = (path: string) => {
        this.addWatchFile(resolve(path));
        return readFileSync(path, "utf8");
      };
      if (id === "\0" + cheers) {
        return "export default " + JSON.stringify(compileCheers(read("data/training-cheers.csv")));
      }
      const course = id === "\0" + training
        ? compileTrainingCourse(JSON.parse(read("data/training.json")), read("data/training.csv"))
        : null;
      const banks = mapChallenges((key, course) => {
        const path = `data/challenges/${key}.csv`;
        return parseChallengeCsv(path, key, course.wordCount, read(path));
      });
      if (course) {
        for (const [subject, words] of Object.entries(banks)) checkPublicReadings(course, subject, words);
      }
      return "export default " + JSON.stringify(course ?? banks);
    },
  };
}
